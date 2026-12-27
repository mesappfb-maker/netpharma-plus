/** Licence desktop : le poste s'active auprès du serveur, puis vit sur ses jetons signés (grâce hors-ligne 30 j). */

import { apiBase } from '../api/client'
import { isDesktop } from './bridge'

export type LicenseInfo = {
  key: string
  company: string
  label: string
  expires_at: string
  max_devices: number
  seats_used: number
}

export type ActivationPayload = {
  license: LicenseInfo
  device: { fingerprint: string; name: string }
  token: string
  offline_until: string
}

export type LicenseMeta = LicenseInfo & { fingerprint: string; device_name: string; offline_until: string }

export class LicenseError extends Error {
  code: string
  status: number

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'LicenseError'
    this.status = status
    this.code = code
  }

  /** Serveur injoignable ou momentanément KO : la caisse peut continuer dans la fenêtre de grâce. */
  get unreachable(): boolean {
    return this.status === 0 || this.status === 429 || this.status === 502 || this.status === 503 || this.status === 504 || this.status >= 500
  }
}

const TOKEN_KEY = 'pos.license.token'
const META_KEY = 'pos.license.meta'

/** Miroir serveur : django ``signing.loads(max_age=…)`` refuse au-delà. */
export const OFFLINE_GRACE_DAYS = 30

export { isDesktop }

const BROWSER_KEY = 'pos.license.browser'

/**
 * Empreinte d'un navigateur (téléphone du réseau, poste sans caisse) : identifiant aléatoire
 * propre à ce navigateur, préfixé `web:` pour que le serveur ne le compte pas comme un siège
 * de caisse. Il s'active une fois avec la clé, puis vit sur son jeton.
 */
export function browserFingerprint(): string {
  let id = localStorage.getItem(BROWSER_KEY)
  if (!id) {
    const alea =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
    id = `web:${alea}`
    localStorage.setItem(BROWSER_KEY, id)
  }
  return id
}

export async function machineFingerprint(): Promise<string> {
  if (!isDesktop()) return browserFingerprint()
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string>('machine_id')
}

/** Jeton signé du poste, joint en en-tête des appels API et en `?t=` des URL de médias. */
export function licenseToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export const licenseStore = {
  get token(): string | null {
    return licenseToken()
  },
  get meta(): LicenseMeta | null {
    try {
      return JSON.parse(localStorage.getItem(META_KEY) ?? 'null') as LicenseMeta | null
    } catch {
      return null
    }
  },
  save(payload: ActivationPayload): void {
    localStorage.setItem(TOKEN_KEY, payload.token)
    const meta: LicenseMeta = {
      ...payload.license,
      fingerprint: payload.device.fingerprint,
      device_name: payload.device.name,
      offline_until: payload.offline_until,
    }
    localStorage.setItem(META_KEY, JSON.stringify(meta))
  },
  clear(): void {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(META_KEY)
  },
}

async function call<T>(path: string, body: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new LicenseError(0, 'network_error', 'Le service d’activation ne répond pas depuis ce poste. Vérifiez le réseau de l’atelier, puis réessayez.')
  }
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: { code?: string; message?: string } })
    | null
  if (!response.ok) {
    const error = payload?.error ?? {}
    throw new LicenseError(response.status, error.code ?? 'license_error', error.message ?? `Échec de l’opération (${response.status}).`)
  }
  return payload as T
}

export function activate(key: string, fingerprint: string, deviceName: string): Promise<ActivationPayload> {
  return call<ActivationPayload>('/licensing/activate/', { key, fingerprint, device_name: deviceName })
}

/**
 * Reprise d'un poste déjà activé : le serveur retrouve l'activation par l'empreinte de la
 * machine. Indispensable après une mise à jour qui change le dossier WebView2, ou si le cache
 * du poste a été vidé : le gérant ne doit pas ressaisir une clé qu'il n'a plus sous les yeux.
 */
export function resume(fingerprint: string): Promise<ActivationPayload> {
  return call<ActivationPayload>('/licensing/resume/', { fingerprint })
}

export function heartbeat(token: string): Promise<ActivationPayload> {
  return call<ActivationPayload>('/licensing/heartbeat/', { token })
}

export function graceRemaining(meta: LicenseMeta | null): number {
  if (!meta) return 0
  return Math.max(0, Math.ceil((Date.parse(meta.offline_until) - Date.now()) / 86_400_000))
}
