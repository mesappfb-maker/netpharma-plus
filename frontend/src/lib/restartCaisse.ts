/**
 * Relancer le serveur qui tourne sur CE poste.
 *
 * Le gérant qui entend « serveur injoignable » ne va pas ouvrir un terminal : tout ce qu'il attend,
 * c'est un bouton. Ici, on redemande au shell Windows de réveiller le moteur de la caisse (il réutilise
 * un serveur déjà debout au lieu d'en ouvrir un deuxième), puis on revérifie que la réponse vient bien
 * de NetPharma+ — un port repris par un autre logiciel ne doit jamais être pris pour le bon serveur.
 */

import { discoverLocalServer, ensureServer, serverPort, sidecarMessage } from '../api/client'
import { isDesktop, startLocalServer } from '../desktop/bridge'

export type RestartOutcome = {
  ok: boolean
  /** Phrase courte, en français de comptoir, à montrer sous le bouton. */
  message: string
}

/** Pourquoi un serveur local peut disparaître sans que la boutique ait fait quoi que ce soit. */
export const SERVER_DOWN_HINTS = [
  'le poste vient d’être redémarré et la caisse n’a pas encore été ouverte',
  'l’antivirus a arrêté le moteur de la caisse',
  'un autre logiciel a pris la place de la caisse sur ce poste',
]

export async function restartCaisseServer(): Promise<RestartOutcome> {
  if (isDesktop()) {
    try {
      await startLocalServer()
    } catch {
      /* pas grave : on retente la jointure, c'est elle qui donne la réponse finale */
    }
  } else {
    // En PWA, rien ne réveille le moteur : on retrouve au moins le port qu'il a publié ce matin.
    await discoverLocalServer()
  }

  const identity = await ensureServer()
  if (identity.ours) {
    const port = serverPort()
    return { ok: true, message: port ? `Caisse prête — port ${port}.` : 'Caisse prête.' }
  }
  if (identity.reachable) {
    return {
      ok: false,
      message: `Ce poste répond, mais ce n’est pas la caisse (${identity.product || 'réponse inconnue'}). Corrigez l’adresse dans Paramètres.`,
    }
  }
  return {
    ok: false,
    message:
      sidecarMessage() ||
      'Le moteur de la caisse ne démarre pas sur ce poste. Fermez la caisse et rouvrez-la avec l’icône du bureau.',
  }
}
