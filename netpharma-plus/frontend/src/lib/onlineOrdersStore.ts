import { useEffect, useSyncExternalStore } from 'react'
import { siteRequests } from '../api/resources'
import type { SiteLiaisonConfig, SiteRequest } from '../api/types'

/**
 * Demandes en ligne du vrai site Bella, synchronisées via NetPharma+.
 *
 * Un seul magasin partagé alimente l'écran Commandes en ligne, le badge du menu et la cloche.
 * Le site renvoie la liste complète à chaque battement : on remplace le magasin par cette liste
 * (triée par date), et on déclenche la sonnerie quand une demande inconnue arrive avec le statut
 * « nouvelle » — jamais au premier chargement.
 */

export const ONLINE_ORDERS_POLL_MS = 8_000
const SOUND_KEY = 'np.onlineOrders.sound.v1'

export type OnlineOrdersState = {
  branchId: number | null
  orders: SiteRequest[]
  liaison: SiteLiaisonConfig | null
  configured: boolean
  revision: string | null
  loading: boolean
  refreshing: boolean
  error: string | null
  lastSyncAt: number | null
  soundEnabled: boolean
}

export type SyncOptions = {
  full?: boolean
  silent?: boolean
}

function readSoundEnabled(): boolean {
  if (typeof localStorage === 'undefined') return true
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off'
  } catch {
    return true
  }
}

function persistSoundEnabled(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(SOUND_KEY, enabled ? 'on' : 'off')
  } catch {
    // Stockage indisponible : le choix reste actif pour la session.
  }
}

let state: OnlineOrdersState = {
  branchId: null,
  orders: [],
  liaison: null,
  configured: false,
  revision: null,
  loading: false,
  refreshing: false,
  error: null,
  lastSyncAt: null,
  soundEnabled: readSoundEnabled(),
}

const listeners = new Set<() => void>()
const syncTokens = new Set<symbol>()
let generation = 0
let initialized = false
let inFlight: Promise<void> | null = null
let timer: number | null = null

function emit(): void {
  for (const listener of listeners) listener()
}

function update(patch: Partial<OnlineOrdersState>): void {
  state = { ...state, ...patch }
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): OnlineOrdersState {
  return state
}

export function useOnlineOrdersStore(): OnlineOrdersState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message) return cause.message
  return 'Synchronisation des commandes en ligne impossible.'
}

function sortRequests(rows: SiteRequest[]): SiteRequest[] {
  return [...rows].sort((a, b) => {
    const delta = new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    if (delta !== 0) return delta
    return b.id.localeCompare(a.id)
  })
}

export function playOrderChime(): void {
  if (typeof window === 'undefined') return
  try {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    const now = ctx.currentTime
    const notes = [
      { freq: 880, start: 0, length: 0.24 },
      { freq: 1174.66, start: 0.2, length: 0.34 },
      { freq: 1318.51, start: 0.42, length: 0.5 },
    ]
    for (const note of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(note.freq, now + note.start)
      gain.gain.setValueAtTime(0.0001, now + note.start)
      gain.gain.exponentialRampToValueAtTime(0.22, now + note.start + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.length)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + note.start)
      osc.stop(now + note.start + note.length + 0.02)
    }
    window.setTimeout(() => void ctx.close().catch(() => undefined), 1400)
  } catch {
    // Pas de carte son ou contexte audio refusé : la cloche visuelle suffit.
  }
}

export function setOnlineOrdersSoundEnabled(enabled: boolean): void {
  persistSoundEnabled(enabled)
  update({ soundEnabled: enabled })
}

export function setSiteLiaisonConfig(liaison: SiteLiaisonConfig): void {
  update({ liaison, configured: liaison.configured })
}

export function upsertSiteRequest(request: SiteRequest): void {
  const exists = state.orders.some((item) => item.id === request.id)
  const orders = exists
    ? state.orders.map((item) => (item.id === request.id ? request : item))
    : [request, ...state.orders]
  update({ orders: sortRequests(orders) })
}

export async function syncOnlineOrders(options: SyncOptions = {}): Promise<void> {
  const branchId = state.branchId
  if (!branchId) return
  if (inFlight) return inFlight
  const gen = generation
  if (!options.silent) update({ refreshing: !state.loading, error: null })
  let flight: Promise<void> | null = null
  flight = (async () => {
    try {
      const response = await siteRequests.list()
      if (gen !== generation || state.branchId !== branchId) return
      const previousIds = new Set(state.orders.map((request) => request.id))
      const wasConfigured = state.configured
      const arrived = response.demandes.filter(
        (request) => !previousIds.has(request.id) && request.status === 'nouvelle',
      )
      const hadLoaded = initialized
      update({
        orders: sortRequests(response.demandes),
        liaison: response.config,
        configured: response.configured,
        revision: response.revision || null,
        loading: false,
        refreshing: false,
        error: null,
        lastSyncAt: Date.now(),
      })
      initialized = true
      if (hadLoaded && wasConfigured && response.configured && arrived.length > 0 && state.soundEnabled) {
        playOrderChime()
      }
    } catch (cause) {
      if (gen !== generation || state.branchId !== branchId) return
      update({ loading: false, refreshing: false, error: errorMessage(cause) })
    } finally {
      if (inFlight === flight) inFlight = null
    }
  })()
  inFlight = flight
  return flight
}

function ensureTimer(): void {
  if (typeof window === 'undefined' || timer !== null) return
  timer = window.setInterval(() => {
    if (document.visibilityState === 'hidden') return
    void syncOnlineOrders({ silent: true })
  }, ONLINE_ORDERS_POLL_MS)
}

function stopTimer(): void {
  if (timer === null) return
  window.clearInterval(timer)
  timer = null
}

function acquire(token: symbol, branchId: number): void {
  syncTokens.add(token)
  if (state.branchId !== branchId) {
    generation += 1
    initialized = false
    inFlight = null
    update({
      branchId,
      orders: [],
      liaison: null,
      configured: false,
      revision: null,
      loading: true,
      refreshing: false,
      error: null,
      lastSyncAt: null,
    })
    void syncOnlineOrders({ full: true, silent: true })
  } else if (!initialized && !inFlight) {
    update({ loading: true, error: null })
    void syncOnlineOrders({ full: true, silent: true })
  }
  ensureTimer()
}

function release(token: symbol): void {
  syncTokens.delete(token)
  if (syncTokens.size === 0) stopTimer()
}

/**
 * Un ou plusieurs écrans peuvent demander la synchronisation : un seul intervalle tourne,
 * et changer de branche repart d'une liste propre sans mélanger les demandes.
 */
export function useOnlineOrdersSync(branchId: number | null, enabled = true): void {
  useEffect(() => {
    if (!branchId || !enabled) return
    const token = Symbol('online-orders-sync')
    acquire(token, branchId)
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void syncOnlineOrders({ silent: true })
    }
    window.addEventListener('focus', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.removeEventListener('focus', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
      release(token)
    }
  }, [branchId, enabled])
}

/** Réinitialise le magasin entre deux tests (aucun minuteur ni jeton ne survit). */
export function resetOnlineOrdersStoreForTests(): void {
  for (const token of syncTokens) syncTokens.delete(token)
  stopTimer()
  generation += 1
  initialized = false
  inFlight = null
  state = {
    branchId: null,
    orders: [],
    liaison: null,
    configured: false,
    revision: null,
    loading: false,
    refreshing: false,
    error: null,
    lastSyncAt: null,
    soundEnabled: true,
  }
  try {
    localStorage.removeItem(SOUND_KEY)
  } catch {
    // rien à nettoyer
  }
  emit()
}
