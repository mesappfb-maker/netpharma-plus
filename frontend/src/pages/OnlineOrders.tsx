import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { siteRequests } from '../api/resources'
import type {
  SiteLiaisonConfig,
  SiteLiaisonSettingsInput,
  SiteRequest,
  SiteRequestStatus,
} from '../api/types'
import {
  Badge,
  Button,
  Card,
  Empty,
  Field,
  Icon,
  Input,
  Modal,
  Stat,
  Toggle,
  cx,
  icons,
} from '../components/ui'
import { useApp } from '../components/AppShell'
import { plural } from '../lib/format'
import {
  playOrderChime,
  setOnlineOrdersSoundEnabled,
  setSiteLiaisonConfig,
  syncOnlineOrders,
  upsertSiteRequest,
  useOnlineOrdersStore,
  useOnlineOrdersSync,
} from '../lib/onlineOrdersStore'

type FilterKey = 'nouvelle' | 'repondue' | 'traitee' | 'all'
type BadgeTone = 'amber' | 'blue' | 'violet' | 'green' | 'red' | 'slate'

const FILTER_LABELS: { key: FilterKey; label: string }[] = [
  { key: 'nouvelle', label: 'Nouvelles' },
  { key: 'repondue', label: 'Répondues' },
  { key: 'traitee', label: 'Traitées' },
  { key: 'all', label: 'Toutes' },
]

const STATUS_BADGE_TONE: Record<SiteRequestStatus, BadgeTone> = {
  nouvelle: 'amber',
  repondue: 'blue',
  traitee: 'green',
}

const CLOCK_TICK_MS = 30_000

function matchesFilter(request: SiteRequest, filter: FilterKey): boolean {
  if (filter === 'all') return true
  return request.status === filter
}

function filterForStatus(status: string): FilterKey {
  if (status === 'nouvelle' || status === 'repondue' || status === 'traitee') return status
  return 'all'
}

function itemsCount(request: SiteRequest): number {
  return request.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
}

function dateTimeLabel(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function useNowMs(): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS)
    return () => window.clearInterval(timer)
  }, [])
  return nowMs
}

function timeAgo(iso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 60_000))
  if (minutes < 1) return "à l'instant"
  if (minutes < 60) return `il y a ${minutes} min`
  const hours = Math.floor(minutes / 60)
  return `il y a ${hours} h ${String(minutes % 60).padStart(2, '0')}`
}

function errorText(cause: unknown): string {
  if (cause instanceof Error && cause.message) return cause.message
  return 'Action impossible sur cette demande.'
}

export default function OnlineOrders() {
  const [searchParams] = useSearchParams()
  const pickupNo = searchParams.get('order') ?? ''
  return <OnlineOrdersScreen key={pickupNo} initialPickupNo={pickupNo} />
}

function OnlineOrdersScreen({ initialPickupNo }: { initialPickupNo: string }) {
  const { branch, can } = useApp()
  const branchId = branch?.id ?? null
  const canHandle = can('sale.create')
  const canManage = can('settings.manage')
  useOnlineOrdersSync(branchId, can('sale.view'))

  const { orders, liaison, configured, loading, refreshing, error, lastSyncAt, soundEnabled } =
    useOnlineOrdersStore()
  const nowMs = useNowMs()

  const [filter, setFilter] = useState<FilterKey>('all')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [zoomImage, setZoomImage] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [actionPending, setActionPending] = useState(false)
  const handledInitial = useRef('')

  useEffect(() => {
    if (!initialPickupNo || handledInitial.current === initialPickupNo) return
    const match = orders.find((request) => request.pickup_no === initialPickupNo)
    if (!match) return
    handledInitial.current = initialPickupNo
    setSelectedId(match.id)
    setFilter(filterForStatus(match.status))
  }, [initialPickupNo, orders])

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return orders.filter((request) => {
      if (!matchesFilter(request, filter)) return false
      if (!needle) return true
      const haystack = [
        request.pickup_no,
        request.name,
        request.phone,
        request.note,
        ...request.items.map((item) => item.product_name),
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [orders, filter, search])

  const activeRequest = useMemo(() => {
    const selected = selectedId !== null ? orders.find((request) => request.id === selectedId) : null
    if (selected) return selected
    if (initialPickupNo) {
      const initial = orders.find((request) => request.pickup_no === initialPickupNo)
      if (initial) return initial
    }
    return filtered[0] ?? orders[0] ?? null
  }, [orders, selectedId, initialPickupNo, filtered])

  const counts = useMemo(() => {
    const by = (key: FilterKey) => orders.filter((request) => matchesFilter(request, key)).length
    const totalItems = orders.reduce((sum, request) => sum + itemsCount(request), 0)
    return {
      nouvelle: by('nouvelle'),
      repondue: by('repondue'),
      traitee: by('traitee'),
      all: orders.length,
      totalItems,
    }
  }, [orders])

  function selectRow(request: SiteRequest) {
    setSelectedId(request.id)
    setActionError('')
  }

  function changeFilter(next: FilterKey) {
    setFilter(next)
    const first = orders.find((request) => matchesFilter(request, next))
    setSelectedId(first?.id ?? null)
    setActionError('')
  }

  async function runAction(
    action: () => Promise<SiteRequest>,
  ): Promise<SiteRequest | null> {
    setActionError('')
    setActionPending(true)
    try {
      const updated = await action()
      upsertSiteRequest(updated)
      return updated
    } catch (cause) {
      setActionError(errorText(cause))
      return null
    } finally {
      setActionPending(false)
    }
  }

  const siteUrl = liaison?.site_url || ''
  const connected = configured && lastSyncAt !== null && !error
  const statusLabel = connected
    ? 'Site Bella connecté'
    : error
      ? 'Liaison interrompue'
      : !configured
        ? 'Liaison à configurer'
        : 'Connexion au site...'
  const statusTone: BadgeTone = connected ? 'green' : error ? 'red' : 'amber'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">Commandes en ligne</h1>
            <Badge tone={statusTone}>{statusLabel}</Badge>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Les demandes passées sur le site Bella arrivent ici, sur tous les postes connectés, avec la cloche et la
            sonnerie.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            icon={<Icon path={icons.clock} className="h-4 w-4" />}
            onClick={() => void syncOnlineOrders()}
            disabled={refreshing || !configured}
          >
            {refreshing ? 'Actualisation.' : 'Actualiser'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Icon path={icons.phone} className="h-4 w-4" />}
            onClick={() => window.open(siteUrl, '_blank', 'noopener,noreferrer')}
            disabled={!siteUrl}
          >
            Ouvrir le site Bella
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon={<Icon path={icons.settings} className="h-4 w-4" />}
            onClick={() => setSettingsOpen(true)}
          >
            Réglages de la liaison
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center gap-3 border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          <Icon path={icons.alert} className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">{error}</span>
          <Button size="sm" variant="secondary" onClick={() => void syncOnlineOrders()}>
            Réessayer
          </Button>
        </div>
      )}

      {configured && liaison ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-100">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <Icon path={icons.phone} className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0">
              <p className="font-bold">Site Bella connecté{branch?.name ? ` · ${branch.name}` : ''}</p>
              <p className="mt-0.5 break-all font-mono text-[11px] opacity-90">{liaison.site_url}</p>
              <p className="mt-0.5 text-[11px] opacity-80">
                {lastSyncAt
                  ? `Dernière synchronisation à ${timeLabel(new Date(lastSyncAt).toISOString())} · ${plural(orders.length, 'demande')} reçue${orders.length > 1 ? 's' : ''}`
                  : 'Synchronisation en cours...'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => window.open(liaison.site_url, '_blank', 'noopener,noreferrer')}
            >
              Ouvrir
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0">
              <p className="font-bold">Liaison au site Bella non configurée</p>
              <p className="mt-0.5">
                Renseignez l'adresse HTTPS du site et la clé de liaison pour recevoir les demandes des clients.
              </p>
            </div>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setSettingsOpen(true)}>
            Configurer la liaison
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat
          label="Nouvelles demandes"
          value={counts.nouvelle}
          tone="amber"
          icon={<Icon path={icons.bell} className="h-4 w-4" />}
          caption="À traiter"
        />
        <Stat
          label="Répondues"
          value={counts.repondue}
          tone="blue"
          icon={<Icon path={icons.clock} className="h-4 w-4" />}
          caption="En attente du client"
        />
        <Stat
          label="Traitées"
          value={counts.traitee}
          tone="green"
          icon={<Icon path={icons.check} className="h-4 w-4" />}
          caption="Clôturées"
        />
        <Stat
          label="Articles demandés"
          value={counts.totalItems}
          tone="violet"
          icon={<Icon path={icons.receipt} className="h-4 w-4" />}
          caption={plural(counts.all, 'demande')}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="min-w-0 space-y-4 xl:col-span-5">
          <Card>
            <div className="space-y-3 px-4 py-3">
              <div className="flex flex-wrap gap-1.5">
                {FILTER_LABELS.map((item) => {
                  const count = counts[item.key]
                  const active = filter === item.key
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => changeFilter(item.key)}
                      className={cx(
                        'inline-flex items-center gap-1.5 border px-2.5 py-1.5 text-[11px] font-semibold transition',
                        active
                          ? 'border-brand-700 bg-brand-700 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-brand-400 dark:border-white/10 dark:bg-transparent dark:text-slate-300',
                      )}
                    >
                      <span>{item.label}</span>
                      <span
                        className={cx(
                          'px-1 text-[10px] font-bold',
                          active
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300',
                        )}
                      >
                        {count}
                      </span>
                    </button>
                  )
                })}
              </div>
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Client, téléphone, n° de retrait ou produit."
                className="py-2 text-xs"
                aria-label="Rechercher une demande"
              />
            </div>
          </Card>

          <Card
            title="Demandes reçues"
            subtitle={`${plural(filtered.length, 'demande')} affichée${filtered.length > 1 ? 's' : ''}`}
          >
            <div className="max-h-[34rem] overflow-y-auto">
              {loading && orders.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-slate-500">Chargement des demandes.</div>
              ) : filtered.length === 0 ? (
                <Empty
                  title={
                    !configured
                      ? 'Liaison au site Bella à configurer'
                      : orders.length === 0
                        ? 'Aucune demande en ligne pour le moment'
                        : 'Aucune demande dans ce filtre'
                  }
                  hint={
                    !configured
                      ? 'Saisissez l’adresse du site et sa clé dans « Réglages de la liaison » pour commencer.'
                      : orders.length === 0
                        ? 'Passez une demande sur le site Bella : elle apparaîtra ici automatiquement.'
                        : 'Changez d’onglet ou effacez la recherche.'
                  }
                  action={
                    !configured ? (
                      <Button size="sm" onClick={() => setSettingsOpen(true)}>
                        Configurer la liaison
                      </Button>
                    ) : orders.length === 0 ? (
                      <Button
                        size="sm"
                        onClick={() => window.open(siteUrl, '_blank', 'noopener,noreferrer')}
                        disabled={!siteUrl}
                      >
                        Ouvrir le site Bella
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-white/5">
                  {filtered.map((request) => {
                    const selected = activeRequest?.id === request.id
                    const count = itemsCount(request)
                    return (
                      <li key={request.id}>
                        <button
                          type="button"
                          onClick={() => selectRow(request)}
                          className={cx(
                            'flex w-full items-center gap-3 px-4 py-3 text-left transition',
                            selected ? 'bg-brand-50 dark:bg-brand-500/10' : 'hover:bg-slate-50 dark:hover:bg-white/5',
                          )}
                        >
                          <span
                            className={cx(
                              'h-10 w-1 shrink-0',
                              request.status === 'nouvelle'
                                ? 'bg-amber-500'
                                : selected
                                  ? 'bg-brand-600'
                                  : 'bg-transparent',
                            )}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-slate-900 dark:text-white">
                                {request.pickup_no}
                              </span>
                              <Badge tone={STATUS_BADGE_TONE[request.status] ?? 'slate'}>
                                {request.status_label}
                              </Badge>
                              {request.has_prescription_photo && <Badge tone="violet">Ordonnance</Badge>}
                              {!request.has_prescription_photo && request.requires_prescription && (
                                <Badge tone="violet">Ordonnance requise</Badge>
                              )}
                            </div>
                            <p className="mt-1 truncate text-xs font-medium text-slate-700 dark:text-slate-200">
                              {request.name} · <span className="text-slate-500">{request.phone}</span>
                            </p>
                            <p className="mt-1 text-[11px] text-slate-500">{timeAgo(request.created_at, nowMs)}</p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="text-xs font-bold tabular-nums text-slate-700 dark:text-slate-200">
                              {plural(count, 'article')}
                            </p>
                            {request.reply && (
                              <p className="mt-1 text-[11px] text-slate-400" title="Réponse envoyée">
                                Réponse envoyée
                              </p>
                            )}
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </Card>
        </div>

        <div className="min-w-0 xl:col-span-7">
          {!activeRequest ? (
            <Card>
              <Empty
                title="Sélectionnez une demande"
                hint="Le détail des articles, l'ordonnance et la réponse au client apparaîtront ici."
              />
            </Card>
          ) : (
            <RequestDetail
              key={activeRequest.id}
              request={activeRequest}
              canHandle={canHandle}
              pending={actionPending}
              actionError={actionError}
              onReply={(body) => runAction(() => siteRequests.reply(activeRequest.id, body).then((res) => res.demande))}
              onZoomImage={(src) => setZoomImage(src)}
            />
          )}
        </div>
      </div>

      <Modal
        open={Boolean(zoomImage)}
        title="Ordonnance du client"
        subtitle="Vérifiez la prescription avant de répondre au client."
        width="max-w-3xl"
        onClose={() => setZoomImage(null)}
      >
        {zoomImage && (
          <img
            src={zoomImage}
            alt="Ordonnance du client en grand"
            className="mx-auto max-h-[65vh] w-auto border border-slate-200"
          />
        )}
      </Modal>

      <LiaisonSettingsModal
        open={settingsOpen}
        liaison={liaison}
        canManage={canManage}
        soundEnabled={soundEnabled}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  )
}

function RequestDetail({
  request,
  canHandle,
  pending,
  actionError,
  onReply,
  onZoomImage,
}: {
  request: SiteRequest
  canHandle: boolean
  pending: boolean
  actionError: string
  onReply: (body: { reply?: string; status?: SiteRequestStatus }) => Promise<SiteRequest | null>
  onZoomImage: (src: string) => void
}) {
  const nowMs = useNowMs()
  const [replyDraft, setReplyDraft] = useState(request.reply)
  const [draftError, setDraftError] = useState('')
  const [prescriptionSrc, setPrescriptionSrc] = useState('')
  const [prescriptionError, setPrescriptionError] = useState('')

  useEffect(() => {
    setReplyDraft(request.reply)
  }, [request.id, request.reply])

  useEffect(() => {
    if (!request.has_prescription_photo) {
      setPrescriptionSrc('')
      return
    }
    let active = true
    let objectUrl = ''
    setPrescriptionError('')
    siteRequests
      .prescriptionBlob(request.id)
      .then((blob) => {
        if (!active) return
        if (typeof URL.createObjectURL !== 'function') return
        objectUrl = URL.createObjectURL(blob)
        setPrescriptionSrc(objectUrl)
      })
      .catch(() => {
        if (active) setPrescriptionError('Ordonnance indisponible pour le moment.')
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [request.id, request.has_prescription_photo])

  function validateReply(raw: string): string | null {
    const clean = raw.trim()
    if (clean.length < 2) {
      setDraftError('Écrivez une réponse (2 caractères minimum).')
      return null
    }
    if (clean.length > 2000) {
      setDraftError('Réponse trop longue (2 000 caractères maximum).')
      return null
    }
    if (/[<>]/.test(clean)) {
      setDraftError('Les caractères < et > ne sont pas autorisés dans une réponse.')
      return null
    }
    return clean
  }

  async function sendReply() {
    const clean = validateReply(replyDraft)
    if (clean === null) return
    setDraftError('')
    const updated = await onReply({ reply: clean })
    if (updated) setReplyDraft(updated.reply)
  }

  async function markTreated() {
    const clean = replyDraft.trim()
    setDraftError('')
    if (clean && clean !== request.reply) {
      const validated = validateReply(clean)
      if (validated === null) return
      await onReply({ reply: validated, status: 'traitee' })
      return
    }
    await onReply({ status: 'traitee' })
  }

  async function reopen() {
    setDraftError('')
    await onReply({ status: request.reply ? 'repondue' : 'nouvelle' })
  }

  const editable = canHandle && request.status !== 'traitee'

  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>{request.pickup_no}</span>
          <Badge tone={STATUS_BADGE_TONE[request.status] ?? 'slate'}>{request.status_label}</Badge>
          {request.requires_prescription && <Badge tone="violet">Ordonnance</Badge>}
        </span>
      }
      subtitle={`Reçue à ${timeLabel(request.created_at)} (${timeAgo(request.created_at, nowMs)})`}
    >
      <div className="space-y-4 p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="border border-line bg-paper p-3 dark:border-white/10 dark:bg-white/5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Client</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">{request.name}</p>
            <p className="mt-0.5 text-sm font-medium text-slate-700 dark:text-slate-300">{request.phone}</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {request.requires_prescription && <Badge tone="violet">Ordonnance requise</Badge>}
              {request.has_prescription_photo && <Badge tone="violet">Photo jointe</Badge>}
              <Badge tone="slate">Site Bella</Badge>
            </div>
          </div>

          <div className="border border-line bg-paper p-3 dark:border-white/10 dark:bg-white/5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Demande</p>
            <p className="mt-1 text-sm font-semibold text-slate-800 dark:text-slate-100">
              {plural(itemsCount(request), 'article demandé', 'articles demandés')}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              Reçue le {dateTimeLabel(request.created_at)}
              {request.updated_at && request.updated_at !== request.created_at
                ? ` · mise à jour le ${dateTimeLabel(request.updated_at)}`
                : ''}
            </p>
            <p className="mt-2 font-mono text-[10px] text-slate-400">{request.id}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border border-line px-3 py-2.5 dark:border-white/10">
          <div className="flex items-center gap-3">
            {request.has_prescription_photo ? (
              prescriptionSrc ? (
                <>
                  <button
                    type="button"
                    onClick={() => onZoomImage(prescriptionSrc)}
                    className="border border-slate-200 bg-white p-0.5"
                  >
                    <img src={prescriptionSrc} alt="Ordonnance" className="h-14 w-12 object-cover" />
                  </button>
                  <div>
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      Ordonnance jointe par le client
                    </p>
                    <p className="text-[11px] text-slate-500">Cliquez pour lire les lignes et la signature.</p>
                  </div>
                </>
              ) : (
                <>
                  <Icon path={icons.image} className="h-5 w-5 text-slate-400" />
                  <p className="text-xs text-slate-500">
                    {prescriptionError || "Chargement de l'ordonnance."}
                  </p>
                </>
              )
            ) : (
              <>
                <Icon path={icons.image} className="h-5 w-5 text-slate-400" />
                <p className="text-xs text-slate-500">
                  {request.requires_prescription
                    ? 'Ordonnance requise mais aucune photo jointe : demandez-la au client.'
                    : 'Aucune ordonnance jointe à cette demande.'}
                </p>
              </>
            )}
          </div>
          {prescriptionSrc && (
            <Button size="sm" variant="outline" onClick={() => onZoomImage(prescriptionSrc)}>
              Voir en grand
            </Button>
          )}
        </div>

        <div className="overflow-x-auto border border-line dark:border-white/10">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 dark:bg-white/5 dark:text-slate-400">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Produit</th>
                <th className="px-3 py-2.5 text-center font-semibold">Quantité</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {request.items.map((item, index) => (
                <tr key={`${item.product_slug}-${index}`} className="align-middle">
                  <td className="px-3 py-2.5">
                    <p className="font-semibold text-slate-800 dark:text-slate-100">{item.product_name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {item.free && <Badge tone="slate">Article libre</Badge>}
                      {item.requires_prescription && <Badge tone="violet">Ordonnance</Badge>}
                      <span className="font-mono text-[10px] text-slate-400">{item.product_slug}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-center text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                    {item.quantity}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {request.note && (
          <div className="border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-200">
            <span className="font-semibold">Note du client : </span>
            {request.note}
          </div>
        )}

        {request.reply && (
          <div className="border border-sky-200 bg-sky-50 px-3.5 py-3 text-xs leading-relaxed text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-100">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold">Réponse envoyée au client</p>
              {request.replied_at && (
                <span className="text-[11px] opacity-75">{dateTimeLabel(request.replied_at)}</span>
              )}
            </div>
            <p className="mt-1 whitespace-pre-wrap">{request.reply}</p>
          </div>
        )}

        {editable && (
          <div className="space-y-2 border border-line p-3.5 dark:border-white/10">
            <Field
              label="Réponse au client"
              hint="Elle s'affiche immédiatement sur le suivi de la demande du client et lui est notifiée."
              error={draftError || undefined}
            >
              <textarea
                value={replyDraft}
                onChange={(event) => {
                  setReplyDraft(event.target.value)
                  setDraftError('')
                }}
                rows={3}
                maxLength={2000}
                placeholder="Ex. : Votre commande est prête, présentez-vous au comptoir avec votre numéro de retrait."
                className="w-full border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-brand-600 disabled:bg-slate-50 dark:border-white/15 dark:bg-white/5 dark:text-white"
                disabled={pending}
              />
            </Field>
          </div>
        )}

        {request.status === 'traitee' && (
          <div className="border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
            <p className="font-bold">Demande traitée</p>
            <p className="mt-0.5">Cette demande est clôturée côté site Bella.</p>
          </div>
        )}

        {(draftError || actionError) && (
          <p className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
            {draftError || actionError}
          </p>
        )}

        {!canHandle && (
          <p className="text-xs text-slate-500">
            Consultation seule : la permission « sale.create » est nécessaire pour répondre ou traiter une demande.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-white/5">
          {editable && (
            <>
              <Button
                variant="secondary"
                icon={<Icon path={icons.check} className="h-4 w-4" />}
                onClick={() => void markTreated()}
                disabled={pending}
              >
                {pending ? 'Enregistrement.' : 'Marquer comme traitée'}
              </Button>
              <Button
                variant="primary"
                icon={<Icon path={icons.phone} className="h-4 w-4" />}
                onClick={() => void sendReply()}
                disabled={pending || replyDraft.trim().length < 2}
              >
                {pending ? 'Envoi.' : 'Envoyer la réponse'}
              </Button>
            </>
          )}
          {request.status === 'traitee' && canHandle && (
            <Button size="sm" variant="outline" onClick={() => void reopen()} disabled={pending}>
              {pending ? 'Réouverture.' : 'Rouvrir la demande'}
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}

function LiaisonSettingsModal({
  open,
  liaison,
  canManage,
  soundEnabled,
  onClose,
}: {
  open: boolean
  liaison: SiteLiaisonConfig | null
  canManage: boolean
  soundEnabled: boolean
  onClose: () => void
}) {
  const [siteUrl, setSiteUrl] = useState('')
  const [keyInput, setKeyInput] = useState('')
  const [sound, setSound] = useState(soundEnabled)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setSiteUrl(liaison?.site_url || '')
    setKeyInput('')
    setSound(soundEnabled)
    setError('')
    setSaving(false)
    // On initialise le formulaire uniquement à l'ouverture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function save() {
    if (!canManage) return
    setError('')
    const cleanUrl = siteUrl.trim().replace(/\/+$/, '')
    if (!cleanUrl) {
      setError("Renseignez l'adresse HTTPS du site Bella.")
      return
    }
    if (!keyInput.trim() && !liaison?.key_hint) {
      setError('Renseignez la clé de liaison du site Bella (16 caractères minimum).')
      return
    }
    const body: SiteLiaisonSettingsInput = { site_url: cleanUrl }
    if (keyInput.trim()) body.liaison_key = keyInput.trim()
    setSaving(true)
    try {
      const updated = await siteRequests.updateSettings(body)
      const config: SiteLiaisonConfig = {
        configured: updated.configured,
        enabled: updated.enabled,
        site_url: updated.site_url,
        key_hint: updated.key_hint,
        last_revision: updated.last_revision,
        last_sync_at: updated.last_sync_at,
        last_error: updated.last_error,
      }
      setSiteLiaisonConfig(config)
      setOnlineOrdersSoundEnabled(sound)
      onClose()
      void syncOnlineOrders({ full: true })
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title="Réglages de la liaison au site Bella"
      subtitle="Adresse du site, clé de liaison et sonnerie des nouvelles demandes."
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Annuler
          </Button>
          {canManage && (
            <Button variant="primary" onClick={() => void save()} disabled={saving}>
              {saving ? 'Enregistrement.' : 'Enregistrer'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {!canManage && (
          <p className="border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
            Consultation seule : la permission « settings.manage » est nécessaire pour modifier la liaison.
          </p>
        )}

        <Field
          label="Adresse du site Bella"
          hint="HTTPS obligatoire (http://localhost accepté pour un test local), sans redirection ni proxy."
        >
          <Input
            value={siteUrl}
            disabled={!canManage || saving}
            onChange={(event) => setSiteUrl(event.target.value)}
            placeholder="https://bellalandpharma.mesappfb.workers.dev"
            autoComplete="off"
          />
        </Field>

        <Field
          label={liaison?.key_hint ? 'Nouvelle clé de liaison (facultatif)' : 'Clé de liaison'}
          hint={
            liaison?.key_hint
              ? `Clé enregistrée sur le serveur : ${liaison.key_hint}. Laissez vide pour la conserver ; elle n'est jamais réaffichée en clair.`
              : "Stockée côté NetPharma+ et jamais réaffichée en clair. 16 caractères minimum."
          }
        >
          <Input
            type="password"
            value={keyInput}
            disabled={!canManage || saving}
            onChange={(event) => setKeyInput(event.target.value)}
            placeholder={liaison?.key_hint ? 'Laisser vide pour conserver la clé actuelle' : 'Clé de liaison du site'}
            autoComplete="new-password"
          />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="border border-line p-3 dark:border-white/10">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">État de la liaison</p>
            <p className="mt-1 text-xs text-slate-500">
              {liaison?.configured ? 'Configurée' : 'Non configurée'}
              {liaison?.last_sync_at ? ` · dernière synchro ${dateTimeLabel(liaison.last_sync_at)}` : ''}
            </p>
          </div>
          <div className="flex items-center justify-between gap-3 border border-line p-3 dark:border-white/10">
            <div>
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Sonnerie des demandes</p>
              <p className="mt-0.5 text-[11px] text-slate-500">Carillon à chaque nouvelle demande.</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button size="sm" variant="ghost" onClick={playOrderChime}>
                Écouter
              </Button>
              <Toggle checked={sound} onChange={setSound} disabled={saving} />
            </div>
          </div>
        </div>

        {error && (
          <p className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{error}</p>
        )}

        <p className="text-xs leading-relaxed text-slate-500">
          NetPharma+ interroge le site Bella via son API de liaison privée (<span className="font-mono">/api/liaison/demandes</span>).
          La clé reste sur le serveur NetPharma+ ; le site n'en stocke que l'empreinte SHA-256. Les réponses et
          ordonnances passent par la même liaison sécurisée.
        </p>
      </div>
    </Modal>
  )
}
