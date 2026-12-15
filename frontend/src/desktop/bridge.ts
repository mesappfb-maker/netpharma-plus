/** Pont avec le shell Windows : c'est lui qui porte le serveur local congelé. */

export type LocalServerInfo = {
  product: string
  version: string
  host: string
  port: number
  url: string
  api_base: string
  pid: number
  started_at: string
  database: string
  migrated: boolean
  listening: boolean
}

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core')
  return core.invoke<T>(command, args)
}

/** Ce que le serveur local a publié dans `server.json`, ou `null` s'il n'a encore rien écrit. */
export async function localServerInfo(): Promise<LocalServerInfo | null> {
  try {
    return await invoke<LocalServerInfo | null>('server_status')
  } catch {
    return null
  }
}

/**
 * Démarre le serveur congelé et attend son écoute.
 *
 * Le premier démarrage crée le dossier de données, la clé secrète, migre la base et collecte les
 * fichiers statiques : cela peut durer une minute, pendant laquelle la caisse doit rester ouverte.
 * Rien n'est acquis ici : le port publié peut avoir été repris par une autre application, donc
 * l'appelant vérifie l'identité du serveur joint avant de s'en contenter.
 */
export async function startLocalServer(timeoutMs = 180_000): Promise<LocalServerInfo | null> {
  let failure = ''
  try {
    await invoke('start_server')
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
  }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const info = await localServerInfo()
    if (info?.listening && info.product === 'netpharma') return info
    if (Date.now() > deadline) {
      throw new Error(failure || 'Le moteur local met trop de temps à démarrer. Redémarrez la caisse.')
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}

export async function autostartStatus(): Promise<boolean> {
  try {
    return await invoke<boolean>('autostart_status')
  } catch {
    return false
  }
}

export async function setAutostart(enabled: boolean): Promise<boolean> {
  return invoke<boolean>('autostart', { enabled })
}

const AUTOSTART_KEY = 'netpharma.autostart'

/**
 * Un poste de caisse qui attend le gérant : la première ouverture de Windows doit trouver le
 * serveur debout. Une seule prise de décision, puis le réglage de l'écran Paramètres a la main.
 */
export async function seedAutostart(): Promise<void> {
  if (!isDesktop()) return
  try {
    if (localStorage.getItem(AUTOSTART_KEY)) return
    await setAutostart(true)
    localStorage.setItem(AUTOSTART_KEY, '1')
  } catch {
    /* refusé par une stratégie d'entreprise : la caisse s'ouvre quand même, à la main */
  }
}

/** État du démarrage automatique, tel que l'écran Paramètres doit le montrer. */
export async function readAutostart(): Promise<boolean> {
  const stored = await autostartStatus()
  if (stored) localStorage.setItem(AUTOSTART_KEY, '1')
  return stored
}

export async function writeAutostart(enabled: boolean): Promise<boolean> {
  localStorage.setItem(AUTOSTART_KEY, enabled ? '1' : '0')
  return setAutostart(enabled)
}

/**
 * Ferme la caisse après que le serveur a lancé le script d'installation silencieuse.
 * Le script attend la fin de NetPharmaPlus.exe et de netpharma-serveur.exe, installe puis relance.
 */
export async function quitForUpdate(): Promise<void> {
  if (!isDesktop()) return
  try {
    await invoke('quit_for_update')
  } catch {
    /* commande absente d'une version antérieure : le gérant ferme la caisse à la main */
  }
}
