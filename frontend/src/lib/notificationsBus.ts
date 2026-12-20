/**
 * Petit bus d'événements pour les notifications internes.
 *
 * La cloche de l'en-tête et l'écran Notifications lisent le même flux : dès que l'un marque une
 * notification lue (ou publie, retire, réactive), l'autre doit se rafraîchir sans attendre le
 * battement d'une minute.
 */

const EVENT = 'netpharma:notifications-changed'

export function emitNotificationsChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT))
}

export function onNotificationsChanged(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}
