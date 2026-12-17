import { readCache } from './api/offline'

type InstallEvent = Event & {
  prompt?: () => Promise<void>
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export type InstallState = {
  canPrompt: boolean
  standalone: boolean
  ios: boolean
  desktop: boolean
}

const installListeners = new Set<() => void>()
let deferredPrompt: InstallEvent | null = null
let installedEvent = false
let installInitialized = false

const emitInstall = () => {
  for (const listener of installListeners) listener()
}

export function isDesktopShell(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const iosStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  return window.matchMedia('(display-mode: standalone)').matches || iosStandalone
}

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

export function installState(): InstallState {
  return {
    canPrompt: Boolean(deferredPrompt),
    standalone: installedEvent || isStandalone(),
    ios: isIOS(),
    desktop: isDesktopShell(),
  }
}

export function subscribeInstall(listener: () => void): () => void {
  installListeners.add(listener)
  return () => {
    installListeners.delete(listener)
  }
}

export function initPwaInstall(): void {
  if (installInitialized || typeof window === 'undefined' || isDesktopShell()) return
  installInitialized = true
  window.addEventListener('beforeinstallprompt', (event) => {
    // Sans ce preventDefault, Chrome affiche sa propre mini-barre et l'invite maison ne voit rien.
    event.preventDefault()
    deferredPrompt = event as InstallEvent
    emitInstall()
  })
  window.addEventListener('appinstalled', () => {
    installedEvent = true
    deferredPrompt = null
    emitInstall()
  })
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferredPrompt
  if (!event?.prompt) return 'unavailable'
  deferredPrompt = null
  emitInstall()
  await event.prompt()
  const choice = await event.userChoice
  return choice?.outcome ?? 'dismissed'
}

/** Le service worker ne sert que les build production : en dev il casserait le HMR de Vite. */
export function registerPwa(): void {
  // Dans l'application desktop, les fichiers sont embarqués : un service worker n'apporte rien
  // et peut resservir l'ancien shell après une mise à jour. On retire celui d'une version passée.
  if ('__TAURI_INTERNALS__' in window) {
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistrations().then((registrations) => {
        for (const registration of registrations) void registration.unregister()
      })
    }
    return
  }
  initPwaInstall()
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' })
  })
}

/** Les GET /api/v1 sont mis en cache pour la consultation hors-ligne : on purge à la déconnexion. */
export function purgeApiCache(): void {
  void readCache.clear().catch(() => undefined)
  if (!('serviceWorker' in navigator)) return
  void navigator.serviceWorker.ready
    .then((registration) => registration.active?.postMessage({ type: 'purge-api-cache' }))
    .catch(() => undefined)
}
