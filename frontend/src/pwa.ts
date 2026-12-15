import { readCache } from './api/offline'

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
