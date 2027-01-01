import { cacheableRead, outbox, readCache, type QueuedRequest } from './offline'
import { session } from './session'
import { isDesktop, startLocalServer } from '../desktop/bridge'

export class ApiError extends Error {
  code: string
  status: number
  details: { field: string; message: string }[]

  constructor(status: number, code: string, message: string, details: ApiError['details'] = []) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }

  get fieldErrors(): Record<string, string> {
    const map: Record<string, string> = {}
    for (const item of this.details) {
      if (item.field && item.field !== 'non_field_errors' && item.field !== 'detail') {
        map[item.field] = item.message
      }
    }
    return map
  }
}

export type Net = 'online' | 'offline' | 'syncing' | 'error'

type QueryValue = string | number | boolean | null | undefined
export type Query = Record<string, QueryValue | QueryValue[]>

/**
 * Adresse de l'API. La valeur compilée (`VITE_API_BASE`) sert de défaut, mais elle peut être
 * écrasée à l'exécution : le serveur local choisit son port au démarrage et un poste peut
 * devoir basculer vers une autre machine sans recompiler l'application.
 */
const API_BASE_KEY = 'netpharma.api_base'
const COMPILED_BASE = (import.meta.env.VITE_API_BASE ?? '/api/v1').replace(/\/$/, '')

function normalizeBase(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  // Le gérant peut saisir « 192.168.1.10:8000 » ou l'URL complète : on range vers /api/v1.
  if (/^https?:\/\//i.test(trimmed)) return trimmed.endsWith('/api/v1') ? trimmed : `${trimmed}/api/v1`
  if (trimmed.startsWith('/')) return trimmed
  return `http://${trimmed}/api/v1`
}

let baseOverride = (() => {
  try {
    return localStorage.getItem(API_BASE_KEY) ?? ''
  } catch {
    return ''
  }
})()

let autoBase = ''

export function apiBase(): string {
  return baseOverride || autoBase || COMPILED_BASE
}

export function setApiBase(value: string | null): string {
  const next = value === null ? '' : normalizeBase(value)
  baseOverride = next
  try {
    if (next) localStorage.setItem(API_BASE_KEY, next)
    else localStorage.removeItem(API_BASE_KEY)
  } catch {
    /* stockage indisponible (navigation privée) : l'adresse ne vaut que pour la session. */
  }
  return next
}

export const defaultApiBase = COMPILED_BASE

/** Même clé que `licenseStore` : le jeton signé remis à l'activation du poste ou du navigateur. */
const LICENSE_TOKEN_KEY = 'pos.license.token'

function licenseHeaders(): Record<string, string> {
  try {
    const token = localStorage.getItem(LICENSE_TOKEN_KEY)
    return token ? { 'X-License-Token': token } : {}
  } catch {
    return {}
  }
}

/**
 * Le serveur local congèle son port à chaque démarrage : si le 8000 est déjà pris sur le poste,
 * il publie le 8001. Plutôt que d'exiger du client qu'il rouvre un fichier de configuration, la
 * caisse balaye les ports habituels et retient celui dont la réponse vient bien de NetPharma+.
 * Rien n'est mémorisé : le port peut changer au prochain redémarrage.
 *
 * La fenêtre doit couvrir celle du lanceur (`backend/desktop_server.py` : 8000 à 8019). Un poste
 * encombré — plusieurs logiciels qui écoutent, plusieurs caisses ouvertes — atterrit au-delà de
 * 8007, et une caisse qui ne balaye que huit ports conclut alors « serveur injoignable » alors que
 * la caisse tourne très bien à côté.
 */
const LOCAL_PORTS = Array.from({ length: 20 }, (_, index) => 8000 + index)

/**
 * Le dernier port local qui a répondu. Au démarrage suivant, on le sonde en premier : s'il est
 * toujours bon, la caisse est connectée en une requête au lieu de reparcourir vingt ports.
 */
const LOCAL_PORT_KEY = 'netpharma.local_port'

function rememberedPort(): number | null {
  try {
    const port = Number(localStorage.getItem(LOCAL_PORT_KEY))
    return LOCAL_PORTS.includes(port) ? port : null
  } catch {
    return null
  }
}

function rememberPort(port: number | null): void {
  try {
    if (port === null) localStorage.removeItem(LOCAL_PORT_KEY)
    else localStorage.setItem(LOCAL_PORT_KEY, String(port))
  } catch {
    /* stockage indisponible : le port ne vaut que pour la session */
  }
}

/**
 * Un serveur qui répond mais ne se déclare pas NetPharma+ ne doit recevoir aucune écriture :
 * il pourrait acquiescer un ticket sans jamais l'enregistrer, et la vente serait perue comme envoyée.
 */
let trustedServer = true
let trustKnown = false

export function serverBlocked(): boolean {
  return trustKnown && !trustedServer
}

/** Ce que le serveur joint vient de déclarer sur `/health/`. */
function rememberTrust(identity: ServerIdentity): void {
  if (!identity.reachable) return
  trustedServer = identity.ours
  trustKnown = true
}

let localPort: number | null = null

export function serverPort(): number | null {
  return localPort
}

let sidecarError = ''

/** Ce que le shell Windows a répondu quand le serveur local n'a pas pu démarrer. */
export function sidecarMessage(): string {
  return sidecarError
}

/**
 * La caisse adopte l'adresse du serveur qui a réellement répondu : sinon elle afficherait « serveurs
 * valide » à partir d'un port découvert tout en écrivant sur l'adresse enregistrée.
 */
function adoptBase(base: string): void {
  autoBase = base
  if (!baseOverride || normalizeBase(baseOverride) === base) return
  const origin = base.replace(/\/api\/v1$/, '')
  setApiBase(origin)
  try {
    if (localStorage.getItem('mc.serverUrl')) localStorage.setItem('mc.serverUrl', origin)
  } catch {
    /* stockage indisponible : l'adresse ne vaut que pour la session */
  }
}

export async function discoverLocalServer(): Promise<ServerIdentity | null> {
  // 1. Le port retenu la dernière fois reste le plus probable : une seule requête courte.
  const saved = rememberedPort()
  if (saved !== null) {
    const identity = await checkServerIdentity(`http://127.0.0.1:${saved}/api/v1`, { timeoutMs: 800 })
    if (identity.ours) {
      adoptBase(`http://127.0.0.1:${saved}/api/v1`)
      localPort = saved
      return identity
    }
  }
  // 2. Sinon les autres ports en parallèle, et on s'arrête au premier qui se déclare NetPharma+.
  //    Sans cette sortie anticipée, un port muet retenait la réponse deux secondes de plus.
  const candidates = LOCAL_PORTS.filter((port) => port !== saved)
  const controller = new AbortController()
  let found: { port: number; identity: ServerIdentity } | null = null
  await Promise.all(
    candidates.map(async (port) => {
      const identity = await checkServerIdentity(`http://127.0.0.1:${port}/api/v1`, {
        signal: controller.signal,
        timeoutMs: 800,
      })
      if (identity.ours && found === null) {
        found = { port, identity }
        controller.abort()
      }
    }),
  )
  if (found === null) {
    rememberPort(null)
    return null
  }
  const winner = found as { port: number; identity: ServerIdentity }
  adoptBase(`http://127.0.0.1:${winner.port}/api/v1`)
  localPort = winner.port
  rememberPort(winner.port)
  return winner.identity
}

/** Adresse voulue, sinon serveur local découvert ; renvoie l'identité finale du serveur joint. */
export async function ensureServer(): Promise<ServerIdentity> {
  // L'écran de connexion et le shell desktop peuvent demander le serveur en même temps :
  // une seule résolution suffit, au lieu de relancer le balayage des ports en double.
  pendingEnsure ??= resolveServer().finally(() => {
    pendingEnsure = null
  })
  const identity = await pendingEnsure
  rememberTrust(identity)
  return identity
}

let pendingEnsure: Promise<ServerIdentity> | null = null

async function resolveServer(): Promise<ServerIdentity> {
  const direct = await checkServerIdentity()
  if (direct.ours) {
    localPort = portOfApiBase()
    if (localPort !== null && /^https?:\/\/(127\.0\.0\.1|localhost|\[?::1\]?)(:\d+)?(\/|$)/i.test(apiBase())) {
      rememberPort(localPort)
    }
    return direct
  }
  // Une adresse choisie par le gérant fait foi : si elle désigne une autre machine, on ne lui
  // impose pas un serveur trouvé tout seul, et on ne réveille pas un serveur local inutile.
  const boucleLocale = !baseOverride || /^https?:\/\/(127\.0\.0\.1|localhost|\[?::1\]?)(:\d+)?(\/|$)/i.test(baseOverride)
  // Rien n'y répond ? le serveur local a sans doute changé de port, on le retrouve.
  // Elle répond mais pour un autre logiciel ? c'est cette réponse qu'il faut montrer : la caisse
  // doit s'arrêter avant d'encaisser, pas se rabattre en silence sur un serveur voisin.
  if (baseOverride && (direct.reachable || !boucleLocale)) return direct
  // Dans la caisse .exe, le shell Windows porte le serveur congelé : il le démarre et publie son
  // port, ce qui évite d'attendre un balayage pendant une première migration qui prend une minute.
  if (isDesktop()) {
    const published = await startLocalServer().then(
      (info) => info,
      (error: unknown) => {
        sidecarError = error instanceof Error ? error.message : String(error)
        return null
      },
    )
    if (published) {
      const identity = await checkServerIdentity(`http://127.0.0.1:${published.port}/api/v1`)
      if (identity.ours) {
        adoptBase(`http://127.0.0.1:${published.port}/api/v1`)
        localPort = published.port
        rememberPort(published.port)
        sidecarError = ''
        return identity
      }
    }
  }
  // Sans choix explicite, le 8000 compilé peut fort bien être occupé par un autre logiciel du
  // poste (c'est le cas sur beaucoup de machines) : le nôtre a dû publier le 8001.
  const found = await discoverLocalServer()
  return found ?? direct
}

function portOfApiBase(): number | null {
  try {
    const url = new URL(apiBase(), window.location.origin)
    return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  } catch {
    return null
  }
}

export type ServerIdentity = {
  ours: boolean
  reachable: boolean
  product: string
  label: string
  version: string
  edition: string
  configured: boolean
  company: string | null
  licenseGate: boolean
}

/**
 * Avant de se connecter, la caisse vérifie qu'elle parle bien à NetPharma+ : un port laissé
 * libre puis repris par une autre application du poste répond en HTTP et ferait échouer le
 * login pour une raison incompréhensible.
 *
 * Le délai est court et explicite : sans borne, un pare-feu qui laisse tomber les paquets
 * faisait tourner l'écran de connexion pendant des dizaines de secondes.
 */
const HEALTH_TIMEOUT_MS = 2000

export async function checkServerIdentity(
  base = apiBase(),
  { signal, timeoutMs = HEALTH_TIMEOUT_MS }: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ServerIdentity> {
  const unknown: ServerIdentity = {
    ours: false,
    reachable: false,
    product: '',
    label: '',
    version: '',
    edition: '',
    configured: false,
    company: null,
    licenseGate: false,
  }
  const timeout = AbortSignal.timeout(timeoutMs)
  const anySignal = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any
  try {
    const response = await fetch(`${base}/health/`, {
      headers: { Accept: 'application/json' },
      signal: signal && anySignal ? anySignal([signal, timeout]) : timeout,
    })
    const body = (await response.json().catch(() => null)) as
      | (Partial<Omit<ServerIdentity, 'ours' | 'reachable' | 'licenseGate'>> & { license_gate?: boolean })
      | null
    if (!body) return unknown
    return {
      ours: body.product === 'netpharma',
      reachable: true,
      product: body.product ?? '',
      label: body.label ?? '',
      version: body.version ?? '',
      edition: body.edition ?? '',
      configured: Boolean(body.configured),
      company: body.company ?? null,
      licenseGate: Boolean(body.license_gate),
    }
  } catch {
    return unknown
  }
}

let status: Net = navigator.onLine ? 'online' : 'offline'
const statusListeners = new Set<(value: Net) => void>()

function setStatus(next: Net): void {
  if (status === next) return
  status = next
  for (const listener of statusListeners) listener(next)
}

export const network = {
  get state(): Net {
    return status
  },
  subscribe(listener: (value: Net) => void): () => void {
    statusListeners.add(listener)
    listener(status)
    return () => statusListeners.delete(listener)
  },
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => setStatus('offline'))
  window.addEventListener('online', () => {
    if (!session.isAuthenticated) return
    setStatus('online')
    void sync()
  })
}

export function qs(query: Query = {}): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') continue
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item))
    else params.set(key, String(value))
  }
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

async function parse(response: Response): Promise<unknown> {
  if (response.status === 204) return null
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return { error: { code: 'invalid_response', message: decrirePageRecue(text, response), details: [] } }
  }
}

/**
 * Une page HTML au lieu des données attendues vient de deux situations, jamais d'une erreur de saisie
 * du gérant : un autre programme du poste utilise la même adresse que la caisse, ou le serveur de la
 * caisse tourne sur une version plus ancienne que l'écran demandé. Recoller `<!doctype html> … Not
 * Found …` dans une carte ne lui apprend rien ; on traduit, en gardant le titre de la page comme indice.
 */
function decrirePageRecue(text: string, response: Response): string {
  const pageWeb = /<\s*(!doctype|html|body|head)/i.test(text)
  const titre = pageWeb
    ? (/<title[^>]*>([^<]{1,80})<\/title>/i.exec(text)?.[1] ?? '').trim()
    : text.replace(/\s+/g, ' ').trim().slice(0, 80)
  const indice = titre ? ` La caisse a répondu : « ${titre} ».` : ''
  if (response.status === 404) {
    return (
      'Le moteur de la caisse ne répond pas sur cette adresse.' +
      `${indice} Relancez la caisse : elle tourne peut-être sur une version plus ancienne que cet écran.`
    )
  }
  if (!pageWeb) return `Le moteur de la caisse ne répond pas correctement.${indice}`
  return (
    "Ce n'est pas la caisse qui répond à cette adresse : un autre programme du poste utilise la même adresse." +
    `${indice} Vérifiez l'adresse de la caisse dans Paramètres.`
  )
}

/**
 * Trois corps d'erreur se croisent sur ce serveur : l'enveloppe maison `{error:{…}}`, le
 * `{detail}` de Django REST et les erreurs plates `{password:["…"]}` que renvoie l'assistant de
 * première configuration. S'il ne reste que « L'opération n'a pas abouti. », le gérant ne sait pas
 * quoi corriger : on remet donc chaque corps sous la forme `{field, message}` que les écrans savent
 * afficher champ par champ.
 */
function collectFieldErrors(value: unknown, field: string, out: ApiError['details']): void {
  if (typeof value === 'string' || typeof value === 'number') {
    out.push({ field, message: String(value) })
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFieldErrors(item, field, out)
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      // Clés brutes conservées (`min_stock` reste `min_stock`) ; les messages globaux
      // (`non_field_errors`, `detail`) remontent sur le champ parent (vide à la racine).
      const nextField =
        key === 'non_field_errors' || key === 'detail' ? field : field ? `${field}.${key}` : key
      collectFieldErrors(item, nextField, out)
    }
  }
}

/** Nettoie `error.details` de l'enveloppe (issu de `_flatten`) sans toucher aux clés métier. */
function normalizeEnvelopeDetails(raw: unknown): ApiError['details'] {
  const out: ApiError['details'] = []
  if (!Array.isArray(raw)) return out
  for (const entry of raw) {
    if (entry && typeof entry === 'object') {
      const row = entry as { field?: unknown; message?: unknown }
      const message = row.message === undefined || row.message === null ? '' : String(row.message)
      if (!message) continue
      let field = typeof row.field === 'string' ? row.field : ''
      if (field === 'non_field_errors' || field === 'detail') field = ''
      else if (field.endsWith('.non_field_errors')) field = field.slice(0, -'.non_field_errors'.length)
      out.push({ field, message })
    } else if (typeof entry === 'string' && entry) {
      out.push({ field: '', message: entry })
    }
  }
  return out
}

async function toError(response: Response): Promise<ApiError> {
  const body = (await parse(response)) as Record<string, unknown> | null
  const fallback = 'L’opération n’a pas abouti.'
  const envelope = body?.error as { code?: string; message?: string; details?: unknown } | undefined
  if (envelope && typeof envelope === 'object') {
    const details: ApiError['details'] = []
    if (Array.isArray(envelope.details)) details.push(...normalizeEnvelopeDetails(envelope.details))
    else if (envelope.details !== undefined && envelope.details !== null) {
      collectFieldErrors(envelope.details, '', details)
    }
    return new ApiError(
      response.status,
      envelope.code ?? 'api_error',
      typeof envelope.message === 'string' && envelope.message ? envelope.message : fallback,
      details,
    )
  }
  const details: ApiError['details'] = []
  if (body && typeof body === 'object') collectFieldErrors(body, '', details)
  // `detail` reste dans `details` (field '') et dans `message` : `describeFailure` ne le dira qu'une fois.
  const detail = typeof body?.detail === 'string' ? body.detail : ''
  const message = detail || (details.length ? 'Données invalides.' : fallback)
  return new ApiError(response.status, response.status === 404 ? 'not_found' : 'invalid_data', message, details)
}

/** Libellés français des champs rencontrés dans les formulaires (clés backend brutes). */
const FIELD_LABELS: Record<string, string> = {
  name: 'Désignation',
  sku: 'Code article (SKU)',
  sale_price: 'Prix de vente',
  price: 'Prix',
  cost_price: 'Coût d’achat',
  cost: 'Coût d’achat',
  min_stock: 'Stock minimum',
  category: 'Catégorie',
  base_unit: 'Unité de base',
  unit: 'Unité',
  tax: 'TVA',
  tax_rate: 'Taux de TVA',
  phone: 'Téléphone',
  credit_limit: 'Plafond de crédit',
  receipt_url: 'Justificatif',
  barcode: 'Code-barres',
  lines: 'Lignes',
  items: 'Articles',
  matrix_variants: 'Variantes',
  amount: 'Montant',
  quantity: 'Quantité',
  password: 'Mot de passe',
  new_password: 'Nouveau mot de passe',
  old_password: 'Mot de passe actuel',
  current_password: 'Mot de passe actuel',
  confirm_password: 'Confirmation du mot de passe',
  email: 'Adresse e-mail',
  username: 'Identifiant',
  login_identifier: 'Identifiant de connexion',
  opening_fund: 'Fond de caisse',
  counted_cash: 'Espèces comptées',
  reason: 'Motif',
  variant: 'Article / variante',
  branch: 'Branche',
  customer: 'Client',
  image: 'Photo',
  code: 'Code',
  parent: 'Rayon parent',
  payment_method: 'Mode de paiement',
  payment_terms: 'Conditions de paiement',
  supplier: 'Fournisseur',
  supplier_invoice_number: 'N° facture fournisseur',
  expected_date: 'Date prévue de réception',
  notes: 'Notes internes',
  contact: 'Interlocuteur',
  address: 'Adresse',
  device_label: 'Écran de caisse',
  label: 'Libellé',
  register: 'Tiroir-caisse',
  refund_method: 'Mode de remboursement',
  pin: 'Code PIN',
  company: 'Société',
  currency: 'Devise',
  rate: 'Taux',
}

function humanizeFieldKey(key: string): string {
  const words = key.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : ''
}

/** Libellé affiché uniquement : ne modifie jamais `details[i].field` (clé brute utilisée par `fieldErrors`). */
function fieldLabel(field: string): string {
  if (FIELD_LABELS[field]) return FIELD_LABELS[field]
  const parts = field
    .split('.')
    .filter((part) => part && !/^\d+$/.test(part))
  if (parts.length === 0) return ''
  const leaf = parts[parts.length - 1]
  if (FIELD_LABELS[leaf]) return FIELD_LABELS[leaf]
  return parts.map(humanizeFieldKey).join(' · ')
}

/**
 * Construit le texte complet pour l'écran : en-tête court puis une ligne par erreur (`\n`),
 * dédupliqué, sans jamais répéter `message`/`detail` une seconde fois dans la liste.
 */
function describeFailure(failure: ApiError): string {
  const rawBase = (failure.message || '').trim()
  const genericBase =
    rawBase === '' || rawBase === 'Données invalides.' || rawBase === 'L’opération n’a pas abouti.'
  const seen = new Set<string>()
  const lines: string[] = []

  for (const item of failure.details ?? []) {
    const text = String(item.message ?? '').trim()
    if (!text) continue
    // Le message de base non générique (ou déjà placé en en-tête) n'est jamais répété tel quel.
    if (rawBase && text === rawBase) continue
    const field =
      item.field && item.field !== 'non_field_errors' && item.field !== 'detail' ? item.field : ''
    const line = field ? `${fieldLabel(field) || field} : ${text}` : text
    if (seen.has(line)) continue
    seen.add(line)
    lines.push(line)
  }

  if (lines.length === 0) return rawBase || 'L’opération n’a pas abouti.'
  const header = rawBase === 'Données invalides.' ? 'Données invalides :' : genericBase ? '' : rawBase
  return header ? [header, ...lines].join('\n') : lines.join('\n')
}

/** Message lisible d'une erreur, détails par champ en français et séparés par `\n`, sans le mot « API ». */
export function apiFailure(error: unknown): string {
  if (error instanceof ApiError) return describeFailure(error)
  return error instanceof Error ? error.message : 'L’opération n’a pas abouti.'
}

let refreshFlight: Promise<RefreshOutcome> | null = null
let refreshCooldownUntil = 0
let refreshCooldownToken: string | null = null

/** Délai avant de retenter un rafraîchissement injoignable (évite les rafales de 401 pendant une panne). */
const REFRESH_RETRY_COOLDOWN_MS = 20_000

/**
 * Un rafraîchissement qui n'aboutit pas ne dit pas la même chose selon le motif : « dead », le
 * refresh token est vraiment mort et il faut reconnecter le poste ; « unreachable », le serveur
 * local ne répond pas et le jeton reste utilisable dès qu'il revient.
 */
type RefreshOutcome = 'ok' | 'dead' | 'unreachable'

async function refreshAccessToken(): Promise<RefreshOutcome> {
  const token = session.refresh
  if (!token) return 'dead'
  if (refreshFlight) return refreshFlight
  // Pendant le délai de grâce après une panne, on répond « injoignable » sans rappeler le réseau.
  if (refreshCooldownToken === token && Date.now() < refreshCooldownUntil) return 'unreachable'
  refreshFlight = (async () => {
    try {
      const response = await fetch(`${apiBase()}/auth/refresh/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...licenseHeaders() },
        body: JSON.stringify({ refresh: token }),
      })
      if (unreachable(response)) {
        refreshCooldownToken = token
        refreshCooldownUntil = Date.now() + REFRESH_RETRY_COOLDOWN_MS
        return 'unreachable'
      }
      if (!response.ok) {
        refreshCooldownUntil = 0
        refreshCooldownToken = null
        return 'dead'
      }
      const body = (await response.json()) as { access?: string; refresh?: string }
      if (!body.access) {
        refreshCooldownUntil = 0
        refreshCooldownToken = null
        return 'dead'
      }
      // Le serveur fait tourner le refresh token et met l'ancien sur liste noire : sans memorisation
      // du nouveau, le deuxieme rafraichissement du poste echoue et deconnecte le caissier en plein ticket.
      session.setTokens({ access: body.access, refresh: body.refresh ?? '' })
      refreshCooldownUntil = 0
      refreshCooldownToken = null
      return 'ok'
    } catch {
      refreshCooldownToken = token
      refreshCooldownUntil = Date.now() + REFRESH_RETRY_COOLDOWN_MS
      return 'unreachable'
    } finally {
      // Libère immédiatement la promesse en vol ; seul le cooldown horodaté freine les rafales.
      refreshFlight = null
    }
  })()
  return refreshFlight
}

type SendOptions = {
  query?: Query
  branchId?: number | null
  auth?: boolean
  /** Le POST est rejouable hors-ligne : il part dans l'outbox si le réseau manque. */
  queue?: { dedupeKey: string; label: string }
  /** Corps JSON optionnel pour un DELETE (jamais de mot de passe dans l'URL). */
  body?: unknown
  signal?: AbortSignal
}

/**
 * Une vente mise en file n'a pas pu être confirmée par le serveur : elle devient officiellement
 * « hors-ligne », ce que le backend traduit par « espèces uniquement » et rattachement à la caisse
 * du jour réel du ticket. Le moment réel est figé ici, pas à la reconnexion.
 */
function stampOfflineSale(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body
  const sale = body as { source?: string; occurred_at?: string; payments?: { method: string }[] }
  if (!Array.isArray(sale.payments)) return body
  return { ...sale, source: 'offline', occurred_at: sale.occurred_at ?? new Date().toISOString() }
}

/**
 * « Serveur injoignable » côté client : soit le fetch casse (le .exe appelle le backend en direct),
 * soit un proxy local (vite, nginx) répond 502/503/504 parce que le backend est tombé. Dans les
 * deux cas la requête n'a jamais atteint Django : une vente POSTée est donc rejouable en file.
 */
function unreachable(response: Response): boolean {
  return response.status === 502 || response.status === 503 || response.status === 504
}

function isAbortError(cause: unknown): boolean {
  return Boolean(cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError')
}

/**
 * Endpoints joignables sans jeton d'accès (connexion, rafraîchissement, code oublié, initialisation,
 * état de la caisse, activation licence, vérification publique d'un ticket).
 * Jamais `/auth/me/`, `/auth/password/change/` ni `/auth/confirm-password/`, qui exigent la session.
 */
function isPublicEndpoint(path: string): boolean {
  const raw = path.split('?')[0]
  const clean = raw.replace(/\/+$/, '') || '/'
  return (
    clean === '/auth/refresh' ||
    clean === '/auth/logout' ||
    clean === '/auth/pin-operators' ||
    clean === '/health' ||
    clean === '/setup' ||
    clean === '/licensing/activate' ||
    clean === '/licensing/resume' ||
    clean === '/licensing/heartbeat' ||
    clean.startsWith('/auth/login') ||
    clean.startsWith('/auth/password/forgot') ||
    clean.startsWith('/auth/password/reset') ||
    raw.startsWith('/sales/verify/')
  )
}

async function send<T>(method: string, path: string, body: unknown, options: SendOptions, retry = true): Promise<T> {
  // Sans jeton d'accès, inutile d'appeler un endpoint protégé : il répondrait 401/403 en boucle.
  // On laisse passer les endpoints publics et tout appel explicitement non authentifié (`auth: false`).
  if (options.auth !== false && !session.access && !isPublicEndpoint(path)) {
    throw new ApiError(401, 'auth_required', 'Votre session a expiré. Reconnectez-vous pour continuer.')
  }

  // FormData (import de fichiers) : ne pas forcer Content-Type, le navigateur pose la boundary multipart.
  const isForm = body instanceof FormData
  const headers: Record<string, string> = { Accept: 'application/json', ...licenseHeaders() }
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json'
  if (options.auth !== false && session.access) headers.Authorization = `Bearer ${session.access}`
  const branchId = options.branchId === undefined ? session.branchId : options.branchId
  if (branchId) headers['X-Branch-Id'] = String(branchId)
  const url = `${path}${qs(options.query ?? {})}`
  // La clé inclut le compte connecté : sans cela, un caissier qui se connecte après un gérant
  // relisait le catalogue ou les réglages mis en cache pour l'autre compte hors-ligne.
  const cacheKey = `${session.user?.id ?? 'anon'}:${branchId ?? '-'} ${url}`

  let response: Response | null = null
  try {
    response = await fetch(`${apiBase()}${url}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      signal: options.signal,
    })
    if (unreachable(response)) response = null
  } catch (cause) {
    // Une requête annulée par l'écran (changement de saisie, démontage) n'est pas une panne réseau.
    if (isAbortError(cause)) throw cause
    response = null
  }

  if (!response) {
    if (method === 'POST' && options.queue && !isForm) {
      return queueOffline<T>(path, body, options, branchId)
    }
    // Une lecture du socle d'encaissement se rejoue depuis IndexedDB : sans ça, la caisse perd son
    // catalogue à la première coupure et le gérant entend « Chargement impossible » au comptoir.
    if (method === 'GET' && cacheableRead(path)) {
      const cached = await readCache.load(cacheKey)
      if (cached !== undefined) {
        setStatus('offline')
        return cached as T
      }
    }
    setStatus(navigator.onLine ? 'error' : 'offline')
    throw new ApiError(0, 'network_error', 'Le moteur de la caisse ne répond pas sur ce poste.')
  }
  return finish<T>(method, path, body, options, response, retry, cacheKey)
}

async function queueOffline<T>(
  path: string,
  body: unknown,
  options: SendOptions,
  branchId: number | null,
): Promise<T> {
  setStatus('offline')
  const row = await outbox.push({
    dedupeKey: options.queue!.dedupeKey,
    method: 'POST',
    path,
    body: path === '/sales/' ? stampOfflineSale(body) : body,
    branchId: branchId ?? null,
    label: options.queue!.label,
  })
  // Si seul le trajet vers le serveur distant est tombé, le serveur local peut encore garder une
  // copie de la vente sur disque : le ticket ne dépendra plus du seul stockage du navigateur.
  void mirror(row)
  return { queued: true } as T
}

async function finish<T>(
  method: string,
  path: string,
  body: unknown,
  options: SendOptions,
  response: Response,
  retry: boolean,
  cacheKey: string,
): Promise<T> {
  if (response.status === 401 && options.auth !== false && !isPublicEndpoint(path)) {
    if (retry && session.refresh) {
      const outcome = await refreshAccessToken()
      if (outcome === 'ok') {
        // Si le second essai reçoit encore 401, `finish` (retry=false) purge la session plus bas.
        return await send<T>(method, path, body, options, false)
      }
      // « unreachable » : le poste principal ne répond pas, on garde la session (mode hors-ligne).
      // « dead » : le refresh est mort, la reconnexion est réelle.
      if (outcome === 'dead') session.clear()
    } else {
      // Pas de refresh ou second 401 après rafraîchissement : déconnexion propre vers /login.
      session.clear()
    }
  }
  if (!response.ok) throw await toError(response)
  // Une lecture qui réussit ne innocente pas la file : sans ce garde-fou, le premier GET du tableau
  // de bord remettait « En ligne » pendant qu'une vente refusée attendait encore le gérant.
  if (status !== 'online' && outbox.pending === 0) setStatus('online')
  const value = await parse(response)
  if (method === 'GET' && cacheableRead(path)) void readCache.save(cacheKey, value)
  return value as T
}

export const api = {
  get: <T>(path: string, options: SendOptions = {}) => send<T>('GET', path, undefined, options),
  post: <T>(path: string, body?: unknown, options: SendOptions = {}) => send<T>('POST', path, body, options),
  patch: <T>(path: string, body?: unknown, options: SendOptions = {}) => send<T>('PATCH', path, body, options),
  put: <T>(path: string, body?: unknown, options: SendOptions = {}) => send<T>('PUT', path, body, options),
  del: <T>(path: string, options: SendOptions = {}) => send<T>('DELETE', path, options.body, options),
}

export type Paged<T> = { count: number; next: string | null; previous: string | null; results: T[] }

/** Une seule page serveur : pour les listes longues ou les sélecteurs, sans télécharger tout le catalogue. */
export function listPage<T>(
  path: string,
  query: Query = {},
  options: { signal?: AbortSignal } = {},
): Promise<Paged<T>> {
  return api.get<Paged<T>>(path, { query, signal: options.signal })
}

export async function list<T>(path: string, query: Query = {}): Promise<T[]> {
  const first = await api.get<Paged<T>>(path, { query: { ...query, page: 1, page_size: 500 } })
  const collected: T[] = [...(first.results ?? [])]
  if (!first.next || collected.length >= first.count) return collected
  // Le serveur peut plafonner la taille de page : on déduit la taille réellement accordée.
  const size = Math.max(1, first.results?.length ?? 1)
  const pages = Math.ceil(first.count / size)
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
      api.get<Paged<T>>(path, { query: { ...query, page: index + 2, page_size: 500 } }),
    ),
  )
  for (const body of rest) collected.push(...(body.results ?? []))
  return collected
}

let syncFlight: Promise<number> | null = null

/** Nombre d'essais avant qu'une écriture mise de côté soit présentée au gérant plutôt que rejouée. */
export const MAX_ATTEMPTS = 8

/** Le jeton d'acces dure 15 minutes : on le repare avant la file, pas apres un 401 repeté. */
const TOKEN_MARGIN_MS = 30_000

let needsRelogin = false

/** Date d'expiration d'un JWT, decodée localement (seule l'heure sert ici, pas la signature). */
function tokenExpiryMs(token: string | null): number | null {
  if (!token) return null
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number }
    return typeof decoded.exp === 'number' ? decoded.exp * 1000 : null
  } catch {
    return null
  }
}

/**
 * Une file vide ne prouve pas que le serveur est vivant : sans ce sondage, un poste dont la file
 * vient de se vider pendant une panne resterait affiché « En ligne » alors que rien ne répond.
 */
async function probe(): Promise<boolean> {
  const identity = await checkServerIdentity()
  rememberTrust(identity)
  return identity.reachable && identity.ours
}

/**
 * Journal sur disque du serveur : l'IndexedDB du navigateur n'est qu'un tampon.
 *
 * Le stockage local d'un navigateur se vide (nettoyeur de disque, changement de poste,
 * réinstallation du client) et une journée de tickets peut disparaître avec lui. Chaque écriture
 * en attente est donc copiée dans `<données>/outbox/` côté serveur dès que le serveur est joignable,
 * et retirée quand elle a été appliquée. Ces appels sont secondaires : ils échouent en silence.
 */
type JournalEntry = {
  dedupe_key: string
  method: string
  path: string
  label: string
  branch_id: number | null
  queued_at: string
  body: unknown
}

export async function mirror(row: QueuedRequest): Promise<void> {
  // Le journal vit derrière l'authentification : sans session, l'appel ne peut que échouer.
  if (!session.access) return
  const entry: JournalEntry = {
    dedupe_key: row.dedupeKey,
    method: row.method,
    path: row.path,
    label: row.label,
    branch_id: row.branchId,
    queued_at: row.createdAt,
    body: row.body,
  }
  try {
    await api.post('/outbox/journal/', entry)
  } catch {
    /* serveur tombé : la copie attendra la prochaine synchro */
  }
}

async function unmirror(key: string): Promise<void> {
  if (!session.access) return
  try {
    await api.del(`/outbox/journal/${key}/`)
  } catch {
    /* rien de grave : rejouer une écriture déjà appliquée est inoffensif grâce à la clé d'idempotence */
  }
}

/** Copie sur le disque du serveur les écritures en file que la coupure avait empêchées. */
async function catchUpJournal(rows: QueuedRequest[]): Promise<void> {
  let body: { entries: JournalEntry[] }
  try {
    body = await api.get<{ entries: JournalEntry[] }>('/outbox/journal/')
  } catch {
    return
  }
  const known = new Set(body.entries.map((entry) => entry.dedupe_key))
  await Promise.all(rows.filter((row) => !known.has(row.dedupeKey)).map((row) => mirror(row)))
}

/** Rouvre le journal du serveur et réemet ce que le poste a perdu. */
export async function recoverJournal(): Promise<number> {
  if (!session.access) return 0
  let body: { entries: JournalEntry[] }
  try {
    body = await api.get<{ entries: JournalEntry[] }>('/outbox/journal/')
  } catch {
    return 0
  }
  let restored = 0
  for (const entry of body.entries) {
    if (await outbox.has(entry.dedupe_key)) continue
    await outbox.push({
      dedupeKey: entry.dedupe_key,
      method: 'POST',
      path: entry.path,
      body: entry.body,
      branchId: entry.branch_id,
      label: entry.label || 'écriture récupérée du journal',
    })
    restored += 1
  }
  return restored
}

/**
 * Revit l'outbox dans l'ordre d'entrée ; les clés d'idempotence protègent contre les doublons.
 *
 * Une écriture refusée par le serveur (stock devenu insuffisant, caisse déjà fermée) est marquée
 * en échec et la file CONTINUE : sinon un seul panier bloquant figerait toutes les ventes
 * suivantes. Après MAX_ATTEMPTS essais l'entrée est mise en quarantaine et relève du gérant.
 */
export function sync(): Promise<number> {
  // Déconnecté : ni sonde `/health/` ni passage « online » (qui relancerait tous les écrans).
  if (!session.isAuthenticated) return Promise.resolve(0)
  if (syncFlight) return syncFlight
  syncFlight = (async () => {
    if (!session.isAuthenticated) return 0
    if (serverBlocked()) {
      // La file reste en attente : l'envoyer à un logiciel tiers la marquerait comme partie alors
      // qu'aucun ticket ne serait enregistré. Le bandeau rouge du haut explique comment corriger.
      setStatus('error')
      return 0
    }
    const rows = await outbox.all()
    if (!session.isAuthenticated) return 0
    if (rows.length === 0) {
      // File vide : le réveil périodique ne fait que vérifier que le serveur répond. Afficher
      // « Envoi au serveur en cours » toutes les 45 secondes alors que rien n'est en attente
      // ferait croire à une activité qui n'existe pas.
      needsRelogin = false
      const alive = await probe()
      if (!session.isAuthenticated) return 0
      setStatus(alive ? 'online' : navigator.onLine ? 'error' : 'offline')
      return 0
    }
    setStatus('syncing')
    if (!session.access) {
      // Brûler des essais contre un serveur qui réclame une session ne ferait que rapprocher la
      // vente de la quarantaine : on attend le gérant, le compteur reste à ce qu'il était.
      needsRelogin = true
      setStatus('error')
      return 0
    }
    // Une vente mise en file pendant la coupure n'a pas pu être copiée sur le disque du serveur :
    // on rattrape cette copie avant de rejouer, sinon le tampon IndexedDB reste le seul endroit où
    // elle existe — exactement ce que le journal doit éviter.
    await catchUpJournal(rows)
    const expiry = tokenExpiryMs(session.access)
    if (expiry !== null && expiry - Date.now() < TOKEN_MARGIN_MS) {
      const outcome = await refreshAccessToken()
      if (outcome === 'ok') needsRelogin = false
      else {
        // Le jeton est trop vieux pour partir tel quel. Mort → on réclame une reconnexion ;
        // injoignable → on brûle aucun essai et on laisse le réveil périodique rejouer la file.
        needsRelogin = outcome === 'dead'
        setStatus(needsRelogin || navigator.onLine ? 'error' : 'offline')
        return 0
      }
    }
    let sent = 0
    let rejected = 0
    for (const row of rows) {
      if (row.attempts >= MAX_ATTEMPTS) continue
      try {
        await send('POST', row.path, row.body, { branchId: row.branchId })
        await outbox.drop(row.id)
        void unmirror(row.dedupeKey)
        sent += 1
      } catch (error) {
        const failure = error as ApiError
        if (failure.status === 401) {
          needsRelogin = true
          setStatus('error')
          break
        }
        if (failure.status === 0 || failure.status === 408 || failure.status === 425 || failure.status === 429 || failure.status >= 500) {
          // Réseau tombé, serveur surchargé (429) ou momentanément indisponible (5xx) : la vente
          // n'est pas fautive. Brûler un essai la pousserait vers la quarantaine pour une panne
          // passagère ; on laisse la file intacte et le réveil périodique réessaiera.
          setStatus(navigator.onLine ? 'error' : 'offline')
          break
        }
        await outbox.markFailed(row, describeFailure(failure))
        // Le serveur joint refuse cette écriture : autant la garder sur disque pendant qu'il répond,
        // sinon la quarantaine ne vit plus que dans le navigateur.
        void mirror(row)
        rejected += 1
      }
    }
    const remaining = await outbox.all()
    if (!session.isAuthenticated) return sent
    if (remaining.length === 0) {
      needsRelogin = false
      setStatus('online')
    } else if (rejected > 0 || remaining.every((row) => row.attempts >= MAX_ATTEMPTS)) {
      // Le serveur répond mais refuse cette écriture : afficher « En ligne » laisserait le poste
      // croire que tout est rentré, alors que la vente attend l'intervention du gérant.
      setStatus('error')
    } else if (status === 'syncing') {
      const alive = await probe()
      if (!session.isAuthenticated) return sent
      setStatus(alive ? 'online' : 'error')
    }
    recordSync(sent, rejected)
    return sent
  })().finally(() => {
    syncFlight = null
  })
  return syncFlight
}

const QUEUE_RETRY_MS = 45_000
let watchdogStarted = false

/**
 * Horodatage de la dernière synchro qui a réellement transporté quelque chose : le bandeau
 * « 3 ventes en attente · Dernière synchronisation : 12:41 » doit dire au gérant depuis quand
 * son poste n'a plus parlé au serveur, pas simplement qu'une tentative a eu lieu.
 */
const SYNC_LOG_KEY = 'netpharma.last_sync'

export type SyncReport = { at: number; sent: number; rejected: number }

let lastReport: SyncReport | null = (() => {
  try {
    const raw = localStorage.getItem(SYNC_LOG_KEY)
    return raw ? (JSON.parse(raw) as SyncReport) : null
  } catch {
    return null
  }
})()

function recordSync(sent: number, rejected: number): void {
  if (sent === 0 && rejected === 0) return
  lastReport = { at: Date.now(), sent, rejected }
  try {
    localStorage.setItem(SYNC_LOG_KEY, JSON.stringify(lastReport))
  } catch {
    /* stockage plein : le bandeau affichera simplement « inconnue » */
  }
}

/**
 * Un serveur local qui redémarre ne change rien à l'état « en ligne » du navigateur : sans réveil
 * périodique, la file attendrait le prochain vrai coupure réseau — donc des heures, voire la fin du
 * service. Le réveil tente aussi un envoi dès que la caisse revient au premier plan.
 */
export function startSyncWatchdog(): void {
  if (watchdogStarted || typeof window === 'undefined') return
  watchdogStarted = true
  const pump = () => {
    if (!session.isAuthenticated || status === 'syncing') return
    // File vide aussi : sans ecriture en attente, le seul moyen de savoir que le serveur local est
    // retombe (navigator.onLine ne bouge pas) reste ce sondage periodique.
    void sync()
  }
  window.setInterval(pump, QUEUE_RETRY_MS)
  window.addEventListener('focus', pump)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pump()
  })
  // Reprise immédiate à la connexion (sans attendre les 45 s du prochain battement).
  let wasAuthenticated = session.isAuthenticated
  session.subscribe(() => {
    const nowAuthenticated = session.isAuthenticated
    if (nowAuthenticated && !wasAuthenticated) pump()
    wasAuthenticated = nowAuthenticated
  })
}

/**
 * Fichier à sauvegarder : l'endpoint exige le jeton, donc un simple lien ne suffirait pas.
 * Le nom demandé compte en repli — le serveur le connaît mieux (rapport-2026-09.pdf) et l'impose
 * dans `Content-Disposition`, ce qui évite que deux postes nomment la même période différemment.
 */
export async function fetchBlob(path: string, query: Query = {}): Promise<Blob> {
  const headers: Record<string, string> = { ...licenseHeaders() }
  if (session.access) headers.Authorization = `Bearer ${session.access}`
  if (session.branchId) headers['X-Branch-Id'] = String(session.branchId)
  const response = await fetch(`${apiBase()}${path}${qs(query)}`, { headers })
  if (!response.ok) throw await toError(response)
  return response.blob()
}

export async function downloadFile(
  path: string,
  filename: string,
  options: { accept?: string; query?: Query } = {},
): Promise<string> {
  const attendu = options.accept ?? 'application/zip'
  // DRF négocie l'Accept avant d'entrer dans la vue binaire : le JSON en repli garantit que la
  // requête passe même face à un ancien serveur qui ne connaît pas application/pdf.
  const headers: Record<string, string> = {
    Accept: `${attendu}, application/json;q=0.9, */*;q=0.1`,
    ...licenseHeaders(),
  }
  if (session.access) headers.Authorization = `Bearer ${session.access}`
  if (session.branchId) headers['X-Branch-Id'] = String(session.branchId)
  const response = await fetch(`${apiBase()}${path}${qs(options.query ?? {})}`, { headers })
  if (!response.ok) throw await toError(response)
  const declare = /filename="?([^";]+)"?/i.exec(response.headers.get('Content-Disposition') ?? '')?.[1]
  const nom = declare?.trim() || filename
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = nom
  link.click()
  URL.revokeObjectURL(url)
  return nom
}

export const queue = {
  /** Vrai quand la file attend que le poste se reconnecte (jeton impossible à renouveler). */
  get needsRelogin(): boolean {
    return needsRelogin
  },
  /** Dernière synchro ayant transporté des écritures ; null depuis le premier jour du poste. */
  get last(): SyncReport | null {
    return lastReport
  },
}

export type { QueuedRequest }
