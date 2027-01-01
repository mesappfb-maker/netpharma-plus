/**
 * Ce que la cloche de la caisse a réellement à signaler.
 *
 * Une notification qui ne correspond à rien n'est pas une fonctionnalité : le gérant l'ignore au
 * bout de deux jours. Chaque alerte ici part d'un état vérifié (séance ouverte sur le serveur,
 * lignes de la file hors-ligne, seuils de stock, date de licence, identité du serveur joint) et
 * mène à l'écran qui répare le problème — ou au bouton qui relance le moteur local.
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { cash, notifications, stock } from '../api/resources'
import { icons } from '../components/ui'
import { moneyOf, plural } from '../lib/format'
import type { Net, ServerIdentity } from '../api/client'
import { session } from '../api/session'
import { licenseStore, isDesktop } from '../desktop/licensing'
import { useAsync } from '../api/useAsync'
import { restartCaisseServer } from '../lib/restartCaisse'
import { emitNotificationsChanged, onNotificationsChanged } from './notificationsBus'
import { useOnlineOrdersStore } from './onlineOrdersStore'

export type Alert = {
  id: string
  /** `bad` = cela gêne la vente maintenant ; `warn` = à régler aujourd'hui ; `info` = bonne nouvelle à confirmer. */
  tone: 'bad' | 'warn' | 'info'
  icon: string
  title: string
  detail: string
  /** Libellé du bouton de droite. */
  action: string
  /** Écran qui répare le problème. */
  to?: string
  /** Action sans navigation : relancer le serveur de la caisse. */
  fix?: 'restart'
  /** Notification interne à marquer lue avant d'ouvrir l'écran des notifications. */
  notificationId?: number
}

export type AlertRights = { shift: boolean; till: boolean; close: boolean; stock: boolean }

export type AlertInputs = {
  branchId: number | null
  userId: number | null
  net: Net
  server: ServerIdentity | null
  queued: number
  refused: number
  may: AlertRights
}

const DAY = 86_400_000

/** Le jour calendrier de `opened_at`, pour savoir si une séance a passé la nuit. */
function isSameDay(iso: string, nowMs: number): boolean {
  const at = new Date(iso)
  const now = new Date(nowMs)
  return at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate()
}

const shortList = (names: string[]) =>
  names.slice(0, 3).join(', ') + (names.length > 3 ? ` + ${names.length - 3} autre${names.length > 3 ? 's' : ''}` : '')

const subscribeSession = (onChange: () => void) => session.subscribe(onChange)
const getAuthenticatedSnapshot = () => session.isAuthenticated

export function useAlerts({ branchId, userId, net, server, queued, refused, may }: AlertInputs) {
  const authenticated = useSyncExternalStore(subscribeSession, getAuthenticatedSnapshot)
  const { orders: onlineOrders } = useOnlineOrdersStore()
  const scoped = Boolean(branchId)
  // Permissions réelles du backend : cash.current accepte `cash.view` OU `cash.shift` ;
  // stock.alerts exige `stock.view` (vue) ET `stock.quantity` (contrôle interne) — jamais appelé par un caissier.
  const mayReadTill = scoped && authenticated && (may.till || may.shift) && session.can('cash.view', 'cash.shift')
  const mayReadStock = scoped && authenticated && may.stock && session.can('stock.view') && session.can('stock.quantity')
  const mayReadNotes = scoped && authenticated

  /**
   * Une cloche qui ne se rafraîchit jamais est une décoration. Un battement demande l'état de la
   * caisse et les seuils de stock chaque minute — et quand le comptoir clique sur la cloche.
   * L'horloge fait partie du battement : les règles lisent une date déjà rendue, jamais
   * `Date.now()` pendant le calcul, sinon deux postes affichent deux états différents.
   */
  const [tick, setTick] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (navigator.onLine && session.isAuthenticated) {
        setNow(Date.now())
        setTick((value) => value + 1)
      }
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

  // Une lecture ou une publication depuis un autre écran (cloche, page Notifications) doit se voir
  // immédiatement ici, sans attendre le prochain battement.
  useEffect(
    () =>
      onNotificationsChanged(() => {
        if (!session.isAuthenticated) return
        setNow(Date.now())
        setTick((value) => value + 1)
      }),
    [],
  )

  const till = useAsync(() => cash.current(), [branchId, tick], mayReadTill)
  const levels = useAsync(
    async () =>
      (await stock.alerts()) as {
        low_stock: { product_name: string; variant_name: string; quantity: string }[]
        out_of_stock: { product_name: string; variant_name: string; quantity: string }[]
      },
    [branchId, tick],
    mayReadStock,
  )
  const refresh = () => {
    setNow(Date.now())
    setTick((value) => value + 1)
  }

  const notes = useAsync(() => notifications.list(), [branchId, tick], mayReadNotes)

  /** Acquitte une notification avant que la cloche n'ouvre l'écran dédié. */
  async function markNotificationRead(id: number) {
    if (!session.isAuthenticated) return
    await notifications.read(id)
    emitNotificationsChanged()
  }

  const [restarting, setRestarting] = useState(false)
  const [restartMessage, setRestartMessage] = useState('')

  async function restart() {
    setRestarting(true)
    setRestartMessage('Relance de la caisse…')
    const outcome = await restartCaisseServer()
    setRestartMessage(outcome.message)
    setRestarting(false)
    setNow(Date.now())
    setTick((value) => value + 1)
  }

  // Demandes en ligne du site Bella non traitées : ouvre directement la demande.
  const onlineOrderAlerts = useMemo<Alert[]>(() => {
    const rows: Alert[] = []
    for (const order of onlineOrders) {
      if (order.status !== 'nouvelle') continue
      const count = order.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
      rows.push({
        id: `online-order-${order.id}`,
        tone: 'warn',
        icon: icons.phone,
        title: `Nouvelle demande en ligne · ${order.pickup_no}`,
        detail: `${order.name} · ${plural(count, 'article')}`,
        action: 'Voir la demande',
        to: `/app/commandes-en-ligne?order=${encodeURIComponent(order.pickup_no)}`,
      })
    }
    return rows
  }, [onlineOrders])

  const baseAlerts = useMemo<Alert[]>(() => {
    const rows: Alert[] = []

    // 1. Le poste ne parle pas à sa caisse : c'est le seul cas où la vente est réellement menacée.
    if (server && server.reachable && !server.ours) {
      rows.push({
        id: 'foreign-server',
        tone: 'bad',
        icon: icons.wifi,
        title: 'La caisse parle à un autre logiciel',
        detail: `Un autre programme du poste occupe l’adresse de la caisse (${server.product || 'réponse inconnue'}). Aucune vente ne doit partir là.`,
        action: 'Ouvrir les paramètres',
        to: '/app/parametres',
      })
    } else if (net === 'error' || (server && !server.reachable && !server.ours)) {
      rows.push({
        id: 'down-server',
        tone: 'bad',
        icon: icons.wifi,
        title: 'Le moteur de la caisse ne répond pas',
        detail:
          'Le moteur tourne sur ce même poste : il a pu être arrêté par un redémarrage du PC ou l’antivirus.' +
          ' Vos ventes sont gardées sur ce poste et repartiront seules dès que la caisse répondra.',
        action: 'Relancer la caisse',
        fix: 'restart',
      })
    }

    // 2. Caisse du jour non ouverte : le caissier ne peut pas encaisser sans fond enregistré.
    const session = till.data?.session ?? null
    if (mayReadTill && !till.loading && !session) {
      rows.push({
        id: 'till-closed',
        tone: 'warn',
        icon: icons.cash,
        title: 'La caisse du jour n’est pas ouverte',
        detail: may.till
          ? 'Ouvrez-la depuis l’écran de vente, ou demandez à votre caissier de le faire : il retrouve le fond que vous avez réglé sur son tiroir.'
          : 'Ouvrez-la en un clic depuis l’écran de vente. Le fond est celui que le gérant a écrit sur votre tiroir.',
        action: 'Ouvrir la caisse',
        to: '/app/pos',
      })
    }

    // 3. Une séance qui a passé la nuit : le comptage du soir n'a pas été fait.
    if (mayReadTill && session && !isSameDay(session.opened_at, now)) {
      const mine = userId !== null && session.opened_by === userId
      if (may.till || may.close || (mine && may.shift)) {
        rows.push({
          id: 'stale-session',
          tone: 'warn',
          icon: icons.clock,
          title: 'Une caisse est restée ouverte depuis hier',
          detail: `${session.register_name} · ${session.opened_by_name} · attendu ${moneyOf(session.expected_fund)} dans le tiroir.`,
          action: 'Compter et clôturer',
          to: '/app/caisse',
        })
      }
    }

    // 4. File hors-ligne : rassurer — ce n'est pas une perte, c'est une attente.
    if (queued > 0) {
      rows.push({
        id: 'queued',
        tone: refused > 0 ? 'warn' : 'info',
        icon: icons.upload,
        title: `${queued} écriture${queued > 1 ? 's' : ''} en attente d’enregistrement`,
        detail: 'Elles sont écrites sur ce poste. La caisse continue de vendre ; leur enregistrement repartira seul dès que la caisse répond.',
        action: 'Voir la file',
        to: '/app/parametres',
      })
    }
    if (refused > 0) {
      rows.push({
        id: 'refused',
        tone: 'bad',
        icon: icons.alert,
        title: `${refused} écriture${refused > 1 ? 's' : ''} refusée${refused > 1 ? 's' : ''} par la caisse`,
        detail: 'La caisse a répondu « non » : elles ne repartiront pas toutes seules. Ouvrez la file pour voir la cause et renvoyer.',
        action: 'Ouvrir la file',
        to: '/app/parametres',
      })
    }

    // 4 bis. Notifications internes non lues : messages du gérant à l'équipe.
    for (const item of (mayReadNotes ? (notes.data ?? []) : [])) {
      if (item.is_read) continue
      if (item.title.startsWith('Nouvelle commande en ligne · ')) continue
      rows.push({
        id: `notification-${item.id}`,
        tone: item.level === 'warning' ? 'warn' : 'info',
        icon: item.level === 'warning' ? icons.alert : item.level === 'success' ? icons.check : icons.bell,
        title: item.title,
        detail: item.message || 'Message de l’équipe.',
        action: 'Lire la notification',
        to: '/app/notifications',
        notificationId: item.id,
      })
    }

    // 5. Stock : rupture avant le client, puis seuil bas.
    if (mayReadStock && levels.data) {
      const out = levels.data.out_of_stock ?? []
      const low = levels.data.low_stock ?? []
      if (out.length > 0) {
        rows.push({
          id: 'out-of-stock',
          tone: 'warn',
          icon: icons.box,
          title: `${out.length} article${out.length > 1 ? 's' : ''} en rupture`,
          detail: shortList(out.map((row) => row.product_name || row.variant_name)),
          action: 'Réapprovisionner',
          to: '/app/stocks',
        })
      }
      if (low.length > 0) {
        rows.push({
          id: 'low-stock',
          tone: 'info',
          icon: icons.stock,
          title: `${low.length} article${low.length > 1 ? 's' : ''} sous le seuil`,
          detail: shortList(low.map((row) => row.product_name || row.variant_name)),
          action: 'Voir les stocks',
          to: '/app/stocks',
        })
      }
    }

    // 6. Licence du poste (caisse .exe) : expirée, ou fenêtre hors-ligne qui se referme.
    if (isDesktop()) {
      const meta = licenseStore.meta
      if (meta) {
        const left = Math.round((Date.parse(meta.expires_at) - now) / DAY)
        if (left < 0) {
          rows.push({
            id: 'license-expired',
            tone: 'bad',
            icon: icons.alert,
            title: `Licence arrivée à terme depuis ${plural(Math.abs(left), 'jour')}`,
            detail: 'Renouvelez la clé auprès de votre fournisseur pour que la caisse continue de s’activer.',
            action: 'Voir la licence',
            to: '/app/parametres',
          })
        } else if (left <= 30) {
          rows.push({
            id: 'license-soon',
            tone: 'warn',
            icon: icons.clock,
            title: `Licence : encore ${plural(left, 'jour')}`,
            detail: `Clé ${meta.key} · ${meta.company}. Prévoyez le renouvellement avant la fin.`,
            action: 'Voir la licence',
            to: '/app/parametres',
          })
        }
        const grace = Math.round((Date.parse(meta.offline_until) - now) / DAY)
        if (grace <= 7) {
          rows.push({
            id: 'license-grace',
            tone: grace < 0 ? 'bad' : 'warn',
            icon: icons.wifi,
            title:
              grace < 0
                ? 'La caisse doit se reconnecter au service d’activation'
                : `Reconnexion à faire dans ${plural(grace, 'jour')}`,
            detail: 'Ouvrez la caisse sur un poste qui atteint le service d’activation, ou entrez une nouvelle clé.',
            action: 'Vérifier la licence',
            to: '/app/parametres',
          })
        }
      }
    }

    return rows
  }, [server, net, now, mayReadTill, mayReadStock, mayReadNotes, may.till, may.close, may.shift, userId, till.data, till.loading, levels.data, notes.data, queued, refused])

  const alerts = [...onlineOrderAlerts, ...baseAlerts]
  /** Le total sert au badge et à la couleur : rouge seulement si cela gêne la vente maintenant. */
  const blocking = baseAlerts.filter((row) => row.tone === 'bad').length
  return {
    alerts,
    blocking,
    loading: till.loading || levels.loading || notes.loading,
    refresh,
    restarting,
    restartMessage,
    restart,
    markNotificationRead,
  }
}
