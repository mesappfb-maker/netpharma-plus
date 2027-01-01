import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  ErrorState,
  Field,
  Icon,
  Input,
  Modal,
  PeriodFilter,
  Select,
  Skeleton,
  Stat,
  Table,
  icons,
  cx,
} from '../components/ui'
import type { Column, PeriodValue } from '../components/ui'
import { useApp } from '../components/AppShell'
import { ApiError, apiFailure } from '../api/client'
import { branches, products, stock, transfers } from '../api/resources'
import { session } from '../api/session'
import { useAsync, useMutation } from '../api/useAsync'
import type { BranchBrief, Lot, Stock as StockRow, StockMovement, StockSnapshot, StockTransfer, TransferLine } from '../api/types'
import { dateLabel, dateTimeLabel, monthYearLabel, num, parseDecimalInput, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'

type Tab = 'etats' | 'ajustements' | 'inventaire' | 'archives' | 'mouvements' | 'lots' | 'transferts'
type Level = 'all' | 'low' | 'out'
type LotStatus = 'all' | 'expired' | 'expiring' | 'ok' | 'no_expiry'
type AdjustInput = { variant: number; mode: 'delta' | 'set'; quantity: string; reason: string; stocked: boolean }

type AlertsPayload = {
  low_stock: StockRow[]
  out_of_stock: StockRow[]
  expired_lots?: Lot[]
  expiring_lots?: Lot[]
}
type AdjustPayload = {
  applied?: { variant: string; movement_id: number | null; quantity: string; balance_after: string }[]
  errors?: { variant: string; message: string }[]
}

const REASONS = [
  'Casse / détérioration',
  'Vol constaté',
  'Erreur de comptage',
  'Péremption',
  'Régularisation inventaire',
  'Transfert égaré',
]

const MOVEMENT_TYPES: { value: string; label: string }[] = [
  { value: 'initial', label: 'Stock initial' },
  { value: 'sale', label: 'Vente' },
  { value: 'sale_reversal', label: 'Annulation de vente' },
  { value: 'return_in', label: 'Retour client' },
  { value: 'return_out', label: 'Retour fournisseur' },
  { value: 'purchase_in', label: 'Réception achat' },
  { value: 'transfer_out', label: 'Transfert expédié' },
  { value: 'transfer_in', label: 'Transfert reçu' },
  { value: 'adjustment', label: 'Ajustement' },
  { value: 'inventory_gain', label: 'Gain d’inventaire' },
  { value: 'inventory_loss', label: 'Perte d’inventaire' },
  { value: 'internal_consumption', label: 'Consommation interne' },
]

const ADJUSTMENT_TYPES = ['adjustment', 'inventory_gain', 'inventory_loss', 'internal_consumption', 'initial']

const STOCK_ORDERING: { value: string; label: string }[] = [
  { value: '', label: 'Tri par défaut (branche, SKU)' },
  { value: 'quantity', label: 'Quantité croissante' },
  { value: '-quantity', label: 'Quantité décroissante' },
  { value: 'variant__sku', label: 'SKU A → Z' },
  { value: '-updated_at', label: 'Mis à jour récemment' },
]

const gapsOf = (transfer: StockTransfer) => transfer.lines.filter((l) => num(l.received_quantity) < num(l.quantity))

const LOT_STATUS: Record<Lot['status'], { label: string; tone: 'red' | 'amber' | 'green' | 'slate' }> = {
  expired: { label: 'Périmé', tone: 'red' },
  expiring: { label: 'Sous 30 jours', tone: 'amber' },
  ok: { label: 'OK', tone: 'green' },
  no_expiry: { label: 'Sans péremption', tone: 'slate' },
}

export default function Stock() {
  const { user, branch, can } = useApp()
  const canView = can('stock.view')
  const canQuantity = can('stock.quantity')
  const canCost = can('product.cost')
  const canAdjust = can('stock.adjust')
  const canSeeTransfers = can('transfer.view')
  const canManageTransfers = can('transfer.manage')

  const [tab, setTab] = useState<Tab>('etats')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [level, setLevel] = useState<Level>('all')
  const [ordering, setOrdering] = useState('')
  const [scope, setScope] = useState<'branch' | 'all'>('branch')
  const [presetVariant, setPresetVariant] = useState<number | null>(null)

  const [moveQuery, setMoveQuery] = useState('')
  const [moveSearch, setMoveSearch] = useState('')
  const [movementType, setMovementType] = useState('')
  const [movePeriod, setMovePeriod] = useState<PeriodValue>({ from: '', to: '' })

  const [lotQuery, setLotQuery] = useState('')
  const [lotSearch, setLotSearch] = useState('')
  const [lotStatus, setLotStatus] = useState<LotStatus>('all')

  const [transferOpen, setTransferOpen] = useState(false)
  const [dispatchTarget, setDispatchTarget] = useState<StockTransfer | null>(null)
  const [receiveTarget, setReceiveTarget] = useState<StockTransfer | null>(null)
  const [cancelTarget, setCancelTarget] = useState<StockTransfer | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 350)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    const timer = setTimeout(() => setMoveSearch(moveQuery.trim()), 350)
    return () => clearTimeout(timer)
  }, [moveQuery])

  useEffect(() => {
    const timer = setTimeout(() => setLotSearch(lotQuery.trim()), 350)
    return () => clearTimeout(timer)
  }, [lotQuery])

  const branchId = branch?.id
  const scoped = Boolean(branch) && session.isAuthenticated && canView
  const canAlerts = scoped && canQuantity

  const stockView = useAsync(
    () =>
      stock.list({
        branch: scope === 'branch' ? branchId : undefined,
        search: search || undefined,
        ordering: ordering || undefined,
        low_stock: level === 'low' ? true : undefined,
        out_of_stock: level === 'out' ? true : undefined,
      }),
    [branchId, scope, search, ordering, level],
    scoped,
  )

  const valuationBranchId = scope === 'branch' ? branchId : undefined
  const valuation = useAsync(
    () => stock.valuation(valuationBranchId),
    [valuationBranchId, scope],
    scoped && canQuantity && canCost,
  )
  const alerts = useAsync(async () => (await stock.alerts()) as AlertsPayload, [], canAlerts)

  const movements = useAsync(
    () =>
      stock.movements({
        branch: branchId,
        search: moveSearch || undefined,
        movement_type: movementType || undefined,
        date_from: movePeriod.from || undefined,
        date_to: movePeriod.to || undefined,
        ordering: '-created_at',
      }),
    [branchId, moveSearch, movementType, movePeriod],
    scoped && (tab === 'mouvements' || tab === 'ajustements'),
  )

  const transferView = useAsync(() => transfers.list({ branch: branchId }), [branchId], Boolean(branch) && canSeeTransfers)

  const lotsView = useAsync(
    () =>
      stock.lots({
        branch: branchId,
        status: lotStatus === 'all' ? undefined : lotStatus,
        search: lotSearch || undefined,
        positive: true,
        ordering: 'expiry_date',
      }),
    [branchId, lotStatus, lotSearch],
    scoped && tab === 'lots',
  )

  const rows = stockView.data ?? []
  const lotRows = lotsView.data ?? []
  const movementRows = movements.data ?? []
  const adjustmentRows = movementRows.filter((m) => ADJUSTMENT_TYPES.includes(m.movement_type))
  const transferRows = transferView.data ?? []
  const openTransfers = transferRows.filter((t) => t.status === 'pending' || t.status === 'prepared')
  const gapTransfers = transferRows.filter((t) => t.status === 'received' && gapsOf(t).length > 0)

  const adjust = useMutation(async (input: AdjustInput) => {
    if (!branch) throw new Error('Aucune branche active.')
    if (!input.stocked) {
      await stock.initial({ branch: branch.id, variant: input.variant, quantity: input.quantity, reason: input.reason })
      return
    }
    const response = (await stock.adjust({
      branch: branch.id,
      variant: input.variant,
      mode: input.mode,
      quantity: input.quantity,
      reason: input.reason,
      idempotency_key: crypto.randomUUID(),
    })) as unknown as AdjustPayload
    const failure = response.errors?.[0]
    if (failure) throw new Error(`${failure.variant} : ${failure.message}`)
  })

  const doDispatch = useMutation((id: number) => transfers.dispatch(id))
  const doReceive = useMutation(
    (input: { id: number; lines: { line: number; quantity: string; variance_reason?: string }[] }) =>
      transfers.receive(input.id, { lines: input.lines }),
  )
  const doCancel = useMutation((input: { id: number; reason: string }) => transfers.cancel(input.id, input.reason))

  async function confirmDispatch() {
    if (!dispatchTarget) return
    if (await doDispatch.run(dispatchTarget.id)) {
      setDispatchTarget(null)
      transferView.refetch()
      stockView.refetch()
    }
  }

  async function confirmReceive(lines: { line: number; quantity: string; variance_reason?: string }[]) {
    if (!receiveTarget) return
    if (await doReceive.run({ id: receiveTarget.id, lines })) {
      setReceiveTarget(null)
      transferView.refetch()
      stockView.refetch()
      alerts.refetch()
      movements.refetch()
    }
  }

  async function confirmCancel(reason: string) {
    if (!cancelTarget) return
    if (await doCancel.run({ id: cancelTarget.id, reason })) {
      setCancelTarget(null)
      transferView.refetch()
      stockView.refetch()
    }
  }

  if (!branch) {
    return (
      <Card title="Stock" subtitle="Le stock est toujours rattaché à une branche.">
        <Empty title="Aucune branche active" hint="Sélectionnez une branche dans l’entête pour charger les stocks." />
      </Card>
    )
  }

  if (!canView) {
    return (
      <Card title="Stock">
        <Empty title="Accès au stock refusé" hint="Votre rôle ne donne pas accès au stock." />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {canQuantity && canCost && (
          <Stat
            label="Valorisation au coût"
            tone="blue"
            icon={<Icon path={icons.stock} className="h-5 w-5" />}
            value={valuation.loading ? '…' : valuation.data ? <Money value={valuation.data.cost_value} decimals={2} /> : '—'}
            valueClassName="text-[19px] 2xl:text-[22px]"
          />
        )}
        {canQuantity && canCost && (
          <Stat
            label="Valeur de détail"
            tone="violet"
            icon={<Icon path={icons.cash} className="h-5 w-5" />}
            value={valuation.loading ? '…' : valuation.data ? <Money value={valuation.data.retail_value} decimals={2} /> : '—'}
            valueClassName="text-[19px] 2xl:text-[22px]"
          />
        )}
        {canQuantity && canCost && (
          <Stat
            label="Unités en stock"
            tone="green"
            icon={<Icon path={icons.box} className="h-5 w-5" />}
            value={valuation.loading ? '…' : valuation.data ? qtyOf(valuation.data.total_units) : '—'}
          />
        )}
        {canQuantity && (
          <Stat
            label="Alertes de stock"
            tone="amber"
            icon={<Icon path={icons.alert} className="h-5 w-5" />}
            value={
              alerts.data ? (
                <span className="flex flex-wrap gap-1.5">
                  <Badge tone="amber">{plural(alerts.data.low_stock.length, 'stock faible', 'stocks faibles')}</Badge>
                  <Badge tone="red">{plural(alerts.data.out_of_stock.length, 'rupture')}</Badge>
                  {(alerts.data.expired_lots?.length ?? 0) > 0 && (
                    <Badge tone="red">{plural(alerts.data.expired_lots?.length ?? 0, 'lot périmé', 'lots périmés')}</Badge>
                  )}
                  {(alerts.data.expiring_lots?.length ?? 0) > 0 && (
                    <Badge tone="amber">
                      {plural(alerts.data.expiring_lots?.length ?? 0, 'lot à surveiller', 'lots à surveiller')}
                    </Badge>
                  )}
                </span>
              ) : (
                canAlerts ? '…' : '—'
              )
            }
          />
        )}
        <Stat
          label="Transferts en cours"
          tone="rose"
          icon={<Icon path={icons.transfer} className="h-5 w-5" />}
          value={transferView.loading ? '…' : openTransfers.length}
        />
      </div>

      {canQuantity && canCost && (
        <p className="text-[11px] text-slate-500">
          Valorisation affichée pour {scope === 'branch' ? `${branch.name} (branche active)` : 'tout votre périmètre'} :
          quantité × dernier coût d’achat de la fiche (au coût) et quantité × prix de vente catalogue (au détail). Les alertes
          concernent toutes les branches que vous voyez.
        </p>
      )}
      {(valuation.error || alerts.error) && (
        <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {[valuation.error, alerts.error].filter(Boolean).join(' · ')}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['etats', 'États des stocks', true],
            ['ajustements', 'Ajustements', canAdjust],
            ['inventaire', 'Inventaire physique', can('stock.count', 'stock.quantity')],
            ['archives', 'Archives mensuelles', canQuantity],
            ['mouvements', 'Mouvements', canView],
            ['lots', 'Lots & péremption', canCost],
            ['transferts', 'Transferts entre branches', canSeeTransfers],
          ] as const
        )
          .filter(([, , allowed]) => allowed)
          .map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={cx(
                'rounded-xl px-4 py-2 text-xs font-bold transition',
                tab === key
                  ? 'bg-brand-700 text-white'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-white/5 dark:text-slate-300 dark:ring-white/10',
              )}
            >
              {label}
            </button>
          ))}
        <div className="ml-auto flex gap-2">
          {canSeeTransfers && (
            <Button variant="outline" size="sm" onClick={() => transferView.refetch()} icon={<Icon path={icons.clock} className="h-4 w-4" />}>
              Recharger les transferts
            </Button>
          )}
          {canManageTransfers && (
            <Button size="sm" onClick={() => setTransferOpen(true)} icon={<Icon path={icons.transfer} className="h-4 w-4" />}>
              Nouveau transfert
            </Button>
          )}
        </div>
      </div>

      {tab === 'etats' && (
        <Card
          title={`Stock par variante — ${scope === 'branch' ? branch.name : 'tout périmètre'}`}
          subtitle="Le stock est suivi par branche et par variante ; quantités, seuils et valeurs viennent de la caisse."
        >
          <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
            <div className="relative min-w-[240px] flex-1">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="SKU, code-barres, désignation ou branche…"
                className="pl-10"
              />
            </div>
            <div className="w-40">
              <Select value={scope} onChange={(e) => setScope(e.target.value as 'branch' | 'all')}>
                <option value="branch">Branche active</option>
                <option value="all">Tout périmètre</option>
              </Select>
            </div>
            <div className="w-32">
              <Select value={level} onChange={(e) => setLevel(e.target.value as Level)}>
                <option value="all">Tous</option>
                <option value="low">Faible</option>
                <option value="out">Rupture</option>
              </Select>
            </div>
            <div className="w-52">
              <Select value={ordering} onChange={(e) => setOrdering(e.target.value)}>
                {STOCK_ORDERING.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </div>
          </div>
          {stockView.loading ? (
            <Skeleton rows={6} />
          ) : stockView.error && rows.length === 0 ? (
            <ErrorState message={stockView.error} onRetry={stockView.refetch} />
          ) : rows.length === 0 ? (
            <Empty
              title="Aucune ligne de stock"
              hint={stockView.error ?? 'Aucune ligne de stock ne correspond à ces filtres.'}
              action={canAdjust ? <Button size="sm" onClick={() => setTab('ajustements')}>Écrire un stock initial</Button> : undefined}
            />
          ) : (
            <>
              <Table
                columns={stockColumns(
                  canAdjust
                    ? (row) => {
                        setPresetVariant(row.variant)
                        setTab('ajustements')
                      }
                    : null,
                  canCost,
                )}
                rows={rows}
                rowKey={(r) => r.id}
              />
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {plural(rows.length, 'ligne de stock', 'lignes de stock')} · {stockView.error ?? 'à jour'}
              </p>
            </>
          )}
        </Card>
      )}

      {tab === 'ajustements' && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Nouvel ajustement" subtitle="Le grand livre de stock est immuable : chaque écriture est définitive." className="lg:col-span-2">
            {canAdjust ? (
              <AdjustForm
                key={presetVariant ?? 'blank'}
                branchName={branch.name}
                branchId={branch.id}
                company={branch.company}
                initialVariant={presetVariant}
                listVariants={can('product.view')}
                allowNegative={can('stock.allow_negative')}
                busy={adjust.pending}
                error={adjust.error}
                onSubmit={(input) => {
                  void adjust.run(input).then((ok) => {
                    if (!ok) return
                    stockView.refetch()
                    valuation.refetch()
                    movements.refetch()
                    alerts.refetch()
                  })
                }}
              />
            ) : (
              <Empty title="Ajustement non autorisé" hint="Cette opération est réservée aux gérants et à l’administrateur." />
            )}
          </Card>

          <Card title="Derniers ajustements" subtitle="Journal de la branche, 8 dernières écritures.">
            {movements.loading ? (
              <Skeleton rows={4} />
            ) : movements.error ? (
              <ErrorState message={movements.error} onRetry={movements.refetch} />
            ) : adjustmentRows.length === 0 ? (
              <Empty title="Aucun ajustement" hint="Aucune écriture d’ajustement ou d’inventaire pour l’instant." />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-white/5">
                {adjustmentRows.slice(0, 8).map((m) => (
                  <li key={m.id} className="px-5 py-3 text-xs">
                    <p className="font-semibold text-slate-800 dark:text-slate-100">{m.product_name}</p>
                    <p className="text-slate-500">
                      {m.sku} · {m.movement_type_label} · {m.reason || 'sans motif'}
                    </p>
                    <p className="mt-1 flex items-center justify-between">
                      <span className={cx('font-bold', num(m.quantity) < 0 ? 'text-rose-600' : 'text-emerald-600')}>
                        {num(m.quantity) > 0 ? '+' : ''}
                        {m.quantity === null ? '—' : `${num(m.quantity) > 0 ? '+' : ''}${qtyOf(m.quantity)}`}
                      </span>
                      <span className="text-slate-400">solde {m.balance_after === null ? '—' : qtyOf(m.balance_after)}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      {tab === 'inventaire' && (
        <StocktakeCard
          branch={branch}
          canAdjust={canAdjust}
          canQuantity={canQuantity}
          canCost={canCost}
          onDone={() => {
            stockView.refetch()
            valuation.refetch()
            movements.refetch()
            alerts.refetch()
          }}
        />
      )}

      {tab === 'archives' && (
        <ArchivesCard branch={branch} canAdjust={canAdjust} canQuantity={canQuantity} canCost={canCost} />
      )}

      {tab === 'mouvements' && (
        <Card
          title="Historique des mouvements"
          subtitle="Grand livre immuable — aucun mouvement ne peut être modifié ni supprimé."
        >
          <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
            <PeriodFilter value={movePeriod} onChange={setMovePeriod} />
            <div className="w-48">
              <Select value={movementType} onChange={(e) => setMovementType(e.target.value)}>
                <option value="">Toutes natures</option>
                {MOVEMENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </Select>
            </div>
            <div className="relative min-w-64 flex-1">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={moveQuery}
                onChange={(e) => setMoveQuery(e.target.value)}
                placeholder="SKU, désignation, motif ou référence…"
                className="pl-10"
              />
            </div>
          </div>
          {movements.loading ? (
            <Skeleton rows={6} />
          ) : movements.error && movementRows.length === 0 ? (
            <ErrorState message={movements.error} onRetry={movements.refetch} />
          ) : movementRows.length === 0 ? (
            <Empty title="Aucun mouvement" hint={movements.error ?? 'Le grand livre est vide pour ces filtres.'} />
          ) : (
            <>
              <Table columns={movementColumns} rows={movementRows} rowKey={(m) => m.id} />
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {plural(movementRows.length, 'mouvement')} · {movements.error ?? 'à jour'}
              </p>
            </>
          )}
        </Card>
      )}

      {tab === 'lots' && (
        <Card
          title={`Lots & péremption — ${branch.name}`}
          subtitle="Suivi FEFO des lots : date de péremption, quantité restante et alerte à 30 jours avant expiration."
        >
          <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
            <div className="relative min-w-[240px] flex-1">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={lotQuery}
                onChange={(e) => setLotQuery(e.target.value)}
                placeholder="Code de lot, SKU ou désignation…"
                className="pl-10"
              />
            </div>
            <div className="w-56">
              <Select value={lotStatus} onChange={(e) => setLotStatus(e.target.value as LotStatus)}>
                <option value="all">Tous les lots</option>
                <option value="expired">Périmés</option>
                <option value="expiring">Péremption sous 30 jours</option>
                <option value="ok">Péremption lointaine</option>
                <option value="no_expiry">Sans date de péremption</option>
              </Select>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => lotsView.refetch()}
              icon={<Icon path={icons.clock} className="h-4 w-4" />}
            >
              Recharger
            </Button>
          </div>
          {lotsView.loading ? (
            <Skeleton rows={6} />
          ) : lotsView.error && lotRows.length === 0 ? (
            <ErrorState message={lotsView.error} onRetry={lotsView.refetch} />
          ) : lotRows.length === 0 ? (
            <Empty
              title="Aucun lot"
              hint={
                lotsView.error ??
                'Les lots sont créés à la réception des achats (date de péremption et numéro de lot).'
              }
            />
          ) : (
            <>
              <Table columns={lotColumns(canCost)} rows={lotRows} rowKey={(l) => l.id} />
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {plural(lotRows.length, 'lot')} · {lotsView.error ?? 'à jour'}
              </p>
            </>
          )}
          {((alerts.data?.expired_lots?.length ?? 0) > 0 || (alerts.data?.expiring_lots?.length ?? 0) > 0) && (
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3 text-xs dark:border-white/5">
              <span className="font-semibold text-slate-600 dark:text-slate-300">Alertes de péremption :</span>
              <Badge tone="red">{plural(alerts.data?.expired_lots?.length ?? 0, 'lot périmé', 'lots périmés')}</Badge>
              <Badge tone="amber">
                {plural(alerts.data?.expiring_lots?.length ?? 0, 'lot sous 30 jours', 'lots sous 30 jours')}
              </Badge>
            </div>
          )}
        </Card>
      )}

      {tab === 'transferts' && !canSeeTransfers && (
        <Card title="Transferts entre branches">
          <Empty title="Accès aux transferts refusé" hint="La consultation des transferts est réservée aux gérants et à l’administrateur." />
        </Card>
      )}

      {tab === 'transferts' && canSeeTransfers && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card
            title="Transferts de la branche"
            subtitle="Déduction à l’expédition, ajout seulement après réception validée."
            className="lg:col-span-2"
          >
            {transferView.loading ? (
              <Skeleton rows={5} />
            ) : transferView.error && transferRows.length === 0 ? (
              <ErrorState message={transferView.error} onRetry={transferView.refetch} />
            ) : transferRows.length === 0 ? (
              <Empty
                title="Aucun transfert"
                hint="Un transfert déplace du stock entre deux branches actives de la même entreprise."
                action={canManageTransfers ? <Button size="sm" onClick={() => setTransferOpen(true)}>Créer un transfert</Button> : undefined}
              />
            ) : (
              <Table
                columns={transferColumns({
                  canManage: canManageTransfers,
                  showValue: canCost,
                  onDispatch: setDispatchTarget,
                  onReceive: setReceiveTarget,
                  onCancel: setCancelTarget,
                })}
                rows={transferRows}
                rowKey={(t) => t.id}
              />
            )}
            {transferView.error && transferRows.length > 0 && (
              <p className="shake px-5 py-2 text-xs font-semibold text-rose-600">{transferView.error}</p>
            )}
          </Card>

          <div className="space-y-4">
            <Card title="Écarts à justifier" subtitle="Réceptions partielles constatées par la caisse.">
              <div className="space-y-3 px-5 py-4">
                {gapTransfers.length === 0 ? (
                  <p className="text-xs text-slate-500">Aucun écart : toutes les réceptions sont conformes aux quantités expédiées.</p>
                ) : (
                  gapTransfers.map((t) => (
                    <div key={t.id} className="rounded-xl border border-slate-200 px-3 py-2 dark:border-white/10">
                      <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{t.reference}</p>
                      {gapsOf(t).map((l) => (
                        <div key={l.id} className="mt-1 text-[11px] text-slate-500">
                          <p>
                            {l.variant_sku} · reçu {qtyOf(l.received_quantity)} sur {qtyOf(l.quantity)}
                          </p>
                          <p className="text-slate-600 dark:text-slate-300">
                            Motif : <span className="font-semibold">{l.variance_reason || 'non renseigné'}</span>
                          </p>
                        </div>
                      ))}
                    </div>
                  ))
                )}
                <p className="text-[11px] leading-relaxed text-slate-500">
                  Chaque écart demande un motif et laisse une trace dans le journal. La réception se fait ligne par ligne du
                  bon, avec la quantité réellement entrée au magasin.
                </p>
              </div>
            </Card>

            <Card title="Alertes de la branche" subtitle="Stock sous le seuil et ruptures signalées par la caisse.">
              <div className="space-y-3 px-5 py-4">
                {!canAlerts && (
                  <p className="text-xs text-slate-500">
                    Les alertes détaillées demandent la permission de consulter les quantités de stock.
                  </p>
                )}
                {alerts.loading && <Skeleton rows={3} />}
                {alerts.error && <ErrorState message={alerts.error} onRetry={alerts.refetch} />}
                {alerts.data && (
                  <>
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Sous le seuil</p>
                    <ul className="space-y-2">
                      {alerts.data.low_stock.slice(0, 5).map((s) => (
                        <li key={s.id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">{s.sku} · {s.branch_name}</span>
                          <Badge tone="amber">{qtyOf(s.quantity)} / {qtyOf(s.min_qty ?? '0')}</Badge>
                        </li>
                      ))}
                      {alerts.data.low_stock.length === 0 && <li className="text-xs text-slate-500">Aucune alerte faible.</li>}
                    </ul>
                    <p className="pt-2 text-xs font-bold uppercase tracking-wide text-slate-400">En rupture</p>
                    <ul className="space-y-2">
                      {alerts.data.out_of_stock.slice(0, 5).map((s) => (
                        <li key={s.id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">{s.sku} · {s.branch_name}</span>
                          <Badge tone="red">{qtyOf(s.quantity)}</Badge>
                        </li>
                      ))}
                      {alerts.data.out_of_stock.length === 0 && <li className="text-xs text-slate-500">Aucune rupture.</li>}
                    </ul>
                    <p className="pt-2 text-xs font-bold uppercase tracking-wide text-slate-400">Lots périmés</p>
                    <ul className="space-y-2">
                      {(alerts.data.expired_lots ?? []).slice(0, 5).map((l) => (
                        <li key={l.id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">
                            {l.product_name} · {l.code} · {l.branch_name}
                          </span>
                          <Badge tone="red">
                            {l.expiry_date ? dateLabel(l.expiry_date) : '—'}
                          </Badge>
                        </li>
                      ))}
                      {(alerts.data.expired_lots ?? []).length === 0 && (
                        <li className="text-xs text-slate-500">Aucun lot périmé.</li>
                      )}
                    </ul>
                    <p className="pt-2 text-xs font-bold uppercase tracking-wide text-slate-400">Péremption sous 30 jours</p>
                    <ul className="space-y-2">
                      {(alerts.data.expiring_lots ?? []).slice(0, 5).map((l) => (
                        <li key={l.id} className="flex items-center justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">
                            {l.product_name} · {l.code} · {l.branch_name}
                          </span>
                          <Badge tone="amber">
                            {l.expiry_date ? dateLabel(l.expiry_date) : '—'}
                          </Badge>
                        </li>
                      ))}
                      {(alerts.data.expiring_lots ?? []).length === 0 && (
                        <li className="text-xs text-slate-500">Aucun lot proche de la péremption.</li>
                      )}
                    </ul>
                  </>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}

      {transferOpen && (
        <TransferCreateModal
          sources={user?.branches ?? []}
          activeBranch={branch}
          onClose={() => setTransferOpen(false)}
          onCreated={() => {
            setTransferOpen(false)
            transferView.refetch()
            stockView.refetch()
          }}
        />
      )}

      <ConfirmDialog
        open={dispatchTarget !== null}
        title="Expédier ce transfert ?"
        message={`« ${dispatchTarget?.reference ?? ''} » : le stock de ${dispatchTarget?.source_branch_name ?? ''} est décrédité immédiatement ; ${dispatchTarget?.target_branch_name ?? ''} ne recevra rien avant la réception.${doDispatch.error ? ` — ${doDispatch.error}` : ''}`}
        confirmLabel="Expédier"
        onCancel={() => setDispatchTarget(null)}
        onConfirm={() => void confirmDispatch()}
      />

      {receiveTarget && (
        <ReceiveTransferModal
          key={receiveTarget.id}
          transfer={receiveTarget}
          busy={doReceive.pending}
          error={doReceive.error}
          onClose={() => setReceiveTarget(null)}
          onConfirm={(lines) => void confirmReceive(lines)}
        />
      )}

      {cancelTarget && (
        <CancelTransferModal
          transfer={cancelTarget}
          busy={doCancel.pending}
          error={doCancel.error}
          onClose={() => setCancelTarget(null)}
          onConfirm={(reason) => void confirmCancel(reason)}
        />
      )}
    </div>
  )
}

function stockColumns(onAdjust: ((row: StockRow) => void) | null, showCost: boolean): Column<StockRow>[] {
  return [
    {
      key: 'ref',
      label: 'Référence',
      cell: (r) => (
        <div>
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{r.product_name}</p>
          <p className="font-mono text-[11px] text-slate-500">{r.sku} · {r.variant_name}</p>
        </div>
      ),
    },
    { key: 'branch', label: 'Branche', cell: (r) => <span className="text-xs">{r.branch_name}</span> },
    {
      key: 'quantity',
      label: 'Quantité',
      align: 'right',
      cell: (r) =>
        r.quantity === null ? (
          <span className="text-slate-400">—</span>
        ) : (
          <Badge tone={num(r.quantity) <= 0 ? 'red' : r.is_low ? 'amber' : 'green'}>{qtyOf(r.quantity)}</Badge>
        ),
    },
    { key: 'reserved', label: 'Réservé', align: 'right', cell: (r) => (r.reserved === null ? '—' : qtyOf(r.reserved)) },
    { key: 'available', label: 'Disponible', align: 'right', cell: (r) => <span className="font-semibold">{r.available === null ? '—' : qtyOf(r.available)}</span> },
    { key: 'min', label: 'Min.', align: 'right', cell: (r) => <span className="text-xs text-slate-500">{r.min_qty ? qtyOf(r.min_qty) : '—'}</span> },
    ...(showCost
      ? [{ key: 'value', label: 'Valeur (coût)', align: 'right' as const, cell: (r: StockRow) => <Money value={r.value} /> }]
      : []),
    {
      key: 'last',
      label: 'Dernier mouvement',
      cell: (r) => <span className="text-xs text-slate-500">{r.last_movement_at ? dateTimeLabel(r.last_movement_at) : '—'}</span>,
    },
    {
      key: 'actions',
      label: 'Action',
      align: 'right',
      cell: (r) =>
        onAdjust ? (
          <Button size="sm" variant="secondary" onClick={() => onAdjust(r)}>
            Ajuster
          </Button>
        ) : null,
    },
  ]
}

const movementColumns: Column<StockMovement>[] = [
  { key: 'date', label: 'Date', cell: (m) => <span className="text-xs text-slate-500">{dateTimeLabel(m.created_at)}</span> },
  {
    key: 'item',
    label: 'Article',
    cell: (m) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{m.product_name}</p>
        <p className="font-mono text-[11px] text-slate-500">{m.sku}</p>
      </div>
    ),
  },
  {
    key: 'lot',
    label: 'Lot',
    cell: (m) =>
      m.lot_code ? (
        <div>
          <p className="font-mono text-xs text-slate-700 dark:text-slate-200">{m.lot_code}</p>
          {m.lot_expiry_date && <p className="font-mono text-[10px] text-slate-500">{monthYearLabel(m.lot_expiry_date)}</p>}
        </div>
      ) : (
        <span className="text-xs text-slate-400">—</span>
      ),
  },
  {
    key: 'kind',
    label: 'Nature',
    cell: (m) => (
      <Badge
        tone={
          m.movement_type === 'sale'
            ? 'blue'
            : m.movement_type.startsWith('transfer')
              ? 'violet'
              : ADJUSTMENT_TYPES.includes(m.movement_type)
                ? 'amber'
                : 'green'
        }
      >
        {m.movement_type_label}
      </Badge>
    ),
  },
  {
    key: 'qty',
    label: 'Quantit?',
    align: 'right',
    cell: (m) =>
      m.quantity === null ? (
        <span className="text-slate-400">?</span>
      ) : (
        <span className={cx('font-bold', num(m.quantity) < 0 ? 'text-rose-600' : 'text-emerald-600')}>
          {num(m.quantity) > 0 ? '+' : ''}
          {qtyOf(m.quantity)}
        </span>
      ),
  },
  { key: 'balance', label: 'Solde après', align: 'right', cell: (m) => (m.balance_after === null ? '—' : qtyOf(m.balance_after)) },
  { key: 'branch', label: 'Branche', cell: (m) => <span className="text-xs text-slate-500">{m.branch_name}</span> },
  { key: 'author', label: 'Auteur', cell: (m) => <span className="text-xs text-slate-500">{m.created_by_name || '—'}</span> },
  { key: 'reason', label: 'Motif', cell: (m) => <span className="text-xs text-slate-500">{m.reason || '—'}</span> },
]

function lotColumns(showCost: boolean): Column<Lot>[] {
  return [
  {
    key: 'code',
    label: 'Lot',
    cell: (l) => (
      <div>
        <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{l.code}</p>
        {l.supplier_reference && <p className="text-[11px] text-slate-500">Réf. {l.supplier_reference}</p>}
      </div>
    ),
  },
  {
    key: 'product',
    label: 'Article',
    cell: (l) => (
      <div>
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{l.product_name}</p>
        <p className="font-mono text-[11px] text-slate-500">
          {l.variant_sku}
          {l.variant_name ? ` · ${l.variant_name}` : ''}
        </p>
      </div>
    ),
  },
  { key: 'branch', label: 'Branche', cell: (l) => <span className="text-xs">{l.branch_name}</span> },
  {
    key: 'expiry',
    label: 'Péremption',
    cell: (l) => (
      <div>
        <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
          {l.expiry_date ? dateLabel(l.expiry_date) : '—'}
        </p>
        {l.days_to_expiry !== null && (
          <p className="text-[11px] text-slate-500">
            {l.days_to_expiry < 0
              ? `expiré depuis ${Math.abs(l.days_to_expiry)} j`
              : l.days_to_expiry === 0
                ? "expire aujourd'hui"
                : `dans ${l.days_to_expiry} j`}
          </p>
        )}
      </div>
    ),
  },
  {
    key: 'status',
    label: 'Statut',
    cell: (l) => <Badge tone={LOT_STATUS[l.status]?.tone ?? 'slate'}>{LOT_STATUS[l.status]?.label ?? l.status}</Badge>,
  },
  {
    key: 'quantity',
    label: 'Quantité',
    align: 'right',
    cell: (l) => <span className="font-semibold tabular-nums">{l.quantity === null ? '—' : qtyOf(l.quantity)}</span>,
  },
    ...(showCost
      ? [{ key: 'cost', label: 'Coût unitaire', align: 'right' as const, cell: (l: Lot) => <Money value={l.unit_cost} /> }]
      : []),
  ]
}

function transferColumns({
  canManage,
  showValue,
  onDispatch,
  onReceive,
  onCancel,
}: {
  canManage: boolean
  showValue: boolean
  onDispatch: (t: StockTransfer) => void
  onReceive: (t: StockTransfer) => void
  onCancel: (t: StockTransfer) => void
}): Column<StockTransfer>[] {
  return [
    {
      key: 'reference',
      label: 'Référence',
      cell: (t) => (
        <div>
          <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{t.reference}</p>
          <p className="text-[11px] text-slate-500">{dateTimeLabel(t.created_at)}</p>
        </div>
      ),
    },
    {
      key: 'route',
      label: 'Sens',
      cell: (t) => (
        <span className="text-xs">
          {t.source_branch_name} → {t.target_branch_name}
        </span>
      ),
    },
    {
      key: 'status',
      label: 'Statut',
      cell: (t) => (
        <Badge
          tone={
            t.status === 'prepared'
              ? 'blue'
              : t.status === 'received'
                ? 'green'
                : t.status === 'cancelled'
                  ? 'red'
                  : 'amber'
          }
        >
          {t.status_label}
        </Badge>
      ),
    },
    { key: 'lines', label: 'Lignes', align: 'right', cell: (t) => <Badge tone="slate">{t.total_items}</Badge> },
    ...(showValue
      ? [{ key: 'value', label: 'Valeur estimée', align: 'right' as const, cell: (t: StockTransfer) => <Money value={t.estimated_value} /> }]
      : []),
    { key: 'requested', label: 'Demandé par', cell: (t) => <span className="text-xs text-slate-500">{t.requested_by_name || '—'}</span> },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      cell: (t) =>
        canManage ? (
          <div className="flex justify-end gap-1">
            {t.status === 'pending' && (
              <Button size="sm" variant="secondary" onClick={() => onDispatch(t)}>
                Expédier
              </Button>
            )}
            {t.status === 'prepared' && (
              <Button size="sm" variant="success" onClick={() => onReceive(t)}>
                Réceptionner
              </Button>
            )}
            {(t.status === 'pending' || t.status === 'prepared') && (
              <Button size="sm" variant="ghost" onClick={() => onCancel(t)} title="Annuler avec motif">
                Annuler
              </Button>
            )}
          </div>
        ) : null,
    },
  ]
}

function AdjustForm({
  branchName,
  branchId,
  company,
  initialVariant,
  listVariants,
  allowNegative,
  busy,
  error,
  onSubmit,
}: {
  branchName: string
  branchId: number
  company: number
  initialVariant: number | null
  listVariants: boolean
  allowNegative: boolean
  busy: boolean
  error: string | null
  onSubmit: (input: AdjustInput) => void
}) {
  const catalog = useAsync(() => products.variants({ company, status: 'active', ordering: 'sku' }), [company], listVariants)
  const branchStock = useAsync(() => stock.list({ branch: branchId, ordering: 'variant__sku' }), [branchId], true)
  const [variantId, setVariantId] = useState(initialVariant === null ? '' : String(initialVariant))
  const [mode, setMode] = useState<'delta' | 'set'>('delta')
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const [detail, setDetail] = useState('')
  const [localError, setLocalError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)

  const variantNumber = variantId ? Number(variantId) : null
  const current = useAsync(
    () => stock.list({ branch: branchId, variant: variantNumber }),
    [branchId, variantNumber],
    variantNumber !== null,
  )
  const row = (current.data ?? []).find((r) => r.variant === variantNumber)
  const variant = (catalog.data ?? []).find((v) => v.id === variantNumber)
  const canonicalQuantity = parseDecimalInput(value.trim(), 3, true)
  const count = canonicalQuantity === null ? Number.NaN : Number(canonicalQuantity)
  const reasonText = detail.trim() ? `${reason} — ${detail.trim()}` : reason
  const choices = listVariants
    ? (catalog.data ?? []).map((v) => ({ id: v.id, label: `${v.sku} · ${v.product_name} · ${v.name}` }))
    : (branchStock.data ?? []).map((r) => ({ id: r.variant, label: `${r.sku} · ${r.product_name} · ${r.variant_name}` }))
  const pickerLoading = listVariants ? catalog.loading : branchStock.loading

  function validate() {
    if (branchStock.loading) return 'Stock de la branche en cours de lecture : patientez ou réessayez.'
    if (branchStock.error) return branchStock.error
    if (listVariants && catalog.error) return catalog.error
    if (!variantNumber) return 'Sélectionnez une variante.'
    if (current.loading) return 'Lecture de la ligne de stock de cette variante…'
    if (current.error) return current.error
    if (canonicalQuantity === null) {
      return 'Quantité invalide (format Excel, 3 décimales max, ex. 12 ou 0.500).'
    }
    if (!row && mode !== 'set') return 'Variante jamais référencée ici : passez en « comptage physique » pour écrire un stock initial.'
    if (mode === 'delta' && count === 0) return 'Un écart de zéro ne crée aucun mouvement.'
    if (mode === 'set' && count < 0) return 'Un comptage négatif est refusé : saisissez une quantité physique.'
    if (!reason) return 'Le motif est obligatoire pour tout ajustement.'
    if (reasonText.length > 255) return 'Motif et commentaire confondus dépassent 255 caractères.'
    if (mode === 'delta' && count < 0 && !allowNegative) {
      return 'Un écart négatif n’est autorisé que si le solde reste suffisant : sinon, la caisse refusera le mouvement.'
    }
    return ''
  }

  function submit() {
    const message = validate()
    setLocalError(message)
    if (message) return
    setConfirmOpen(true)
  }

  return (
    <div className="space-y-4 px-5 py-4">
      <p className="text-xs text-slate-500">
        Branche <span className="font-semibold text-slate-700 dark:text-slate-200">{branchName}</span>
        {current.loading
          ? ' · lecture de la ligne de stock de cette variante…'
          : row
            ? ` · stock enregistré ${qtyOf(row.quantity)} (disponible ${qtyOf(row.available)})`
            : variantNumber
              ? mode === 'delta'
                ? ' · aucune ligne de stock pour cette variante : le comptage physique écrit le stock initial'
                : ' · aucune ligne de stock pour cette variante : ce comptage écrira le stock initial'
              : ''}
      </p>

      <Field
        label="Variante"
        required
        hint={listVariants ? 'Catalogue de l’entreprise, trié par SKU.' : 'Variantes déjà présentes dans la branche.'}
      >
        <Select
          value={variantId}
          onChange={(e) => {
            setVariantId(e.target.value)
            setLocalError('')
          }}
          disabled={pickerLoading}
        >
          <option value="">{pickerLoading ? 'Chargement des variantes…' : '— Choisir une variante —'}</option>
          {choices.map((v) => (
            <option key={v.id} value={String(v.id)}>
              {v.label}
            </option>
          ))}
        </Select>
      </Field>
      {catalog.error && <p className="text-xs font-semibold text-rose-600">{catalog.error}</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Méthode" required>
          <Select value={mode} onChange={(e) => { setMode(e.target.value as 'delta' | 'set'); setLocalError('') }}>
            <option value="delta">Écart (+/-)</option>
            <option value="set">Comptage physique (fixer)</option>
          </Select>
        </Field>
        <Field label="Quantité" required hint={mode === 'delta' ? 'Signée : -3 pour une sortie.' : 'Quantité physique comptée.'}>
          <Input value={value} onChange={(e) => { setValue(e.target.value); setLocalError('') }} inputMode="decimal" />
        </Field>
      </div>

      <Field label="Motif" required>
        <Select value={reason} onChange={(e) => { setReason(e.target.value); setLocalError('') }}>
          <option value="">— Choisir un motif —</option>
          {REASONS.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </Select>
      </Field>
      <Field label="Commentaire" hint="Ajouté au motif, conservé dans le journal d’audit.">
        <Input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Ex. cassette cassée lors du transport" />
      </Field>

      {variant && (
        <div className="rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-600 dark:bg-white/5 dark:text-slate-300">
          {variant.sku} · prix catalogue <Money value={variant.price} layout="inline" /> · seuil d’alerte {qtyOf(variant.min_stock)}
        </div>
      )}

      <Button onClick={submit} disabled={busy} icon={<Icon path={icons.check} className="h-4 w-4" />}>
        {busy ? 'Enregistrement…' : 'Enregistrer le mouvement'}
      </Button>

      {localError && (
        <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {localError}
        </p>
      )}
      {error && (
        <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={confirmOpen}
        danger={count < 0 && mode === 'delta'}
        title="Écrire ce mouvement ?"
        message={`Variante ${variant?.sku ?? variantId} · ${mode === 'delta' ? 'écart' : 'comptage physique'} ${qtyOf(count)} · motif « ${reasonText} ». Cette écriture est définitive dans le grand livre de stock.`}
        confirmLabel="Écrire le mouvement"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false)
          if (variantNumber && canonicalQuantity !== null) {
            onSubmit({ variant: variantNumber, mode, quantity: canonicalQuantity, reason: reasonText, stocked: Boolean(row) })
          }
        }}
      />
    </div>
  )
}

/** Réception ligne par ligne d'un transfert : une quantité inférieure à l'expédition exige un motif. */
function ReceiveTransferModal({
  transfer,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  transfer: StockTransfer
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: (lines: { line: number; quantity: string; variance_reason?: string }[]) => void
}) {
  const [quantities, setQuantities] = useState<Record<number, string>>(() =>
    Object.fromEntries(transfer.lines.map((line) => [line.id, line.quantity])),
  )
  const [reasons, setReasons] = useState<Record<number, string>>({})
  const [localError, setLocalError] = useState('')

  const parseQty = (raw: string | undefined) => {
    const canonical = parseDecimalInput(String(raw ?? '').trim(), 3)
    return canonical === null ? null : Number(canonical)
  }

  function lineError(line: TransferLine): string | undefined {
    const raw = (quantities[line.id] ?? '').trim()
    if (raw === '') return 'Quantité requise.'
    const canonical = parseDecimalInput(raw, 3)
    if (canonical === null || Number(canonical) < 0) {
      return 'Quantité invalide (format Excel, 3 décimales max, ex. 1 ou 0.500).'
    }
    if (Number(canonical) > num(line.quantity) + 1e-9) {
      return `Au maximum ${qtyOf(line.quantity)} (quantité expédiée).`
    }
    return undefined
  }

  function lineGap(line: TransferLine): number {
    const value = parseQty(quantities[line.id])
    if (value === null) return 0
    return Math.max(0, num(line.quantity) - value)
  }

  function submit() {
    const rows: { line: number; quantity: string; variance_reason?: string }[] = []
    for (const line of transfer.lines) {
      const failure = lineError(line)
      if (failure) {
        setLocalError(`${line.variant_sku} : ${failure}`)
        return
      }
      const canonical = parseDecimalInput((quantities[line.id] ?? '').trim(), 3)
      if (canonical === null) {
        setLocalError(`${line.variant_sku} : quantité invalide (format Excel, 3 décimales max).`)
        return
      }
      const gap = lineGap(line)
      const reason = (reasons[line.id] ?? '').trim()
      if (gap > 0 && !reason) {
        setLocalError(`Motif obligatoire pour l'écart de ${qtyOf(gap)} sur ${line.variant_sku}.`)
        return
      }
      rows.push({ line: line.id, quantity: canonical, ...(gap > 0 ? { variance_reason: reason } : {}) })
    }
    setLocalError('')
    onConfirm(rows)
  }

  const gaps = transfer.lines.filter((line) => lineGap(line) > 0).length

  return (
    <Modal
      open
      title={`Réceptionner ${transfer.reference}`}
      subtitle={`${transfer.source_branch_name} → ${transfer.target_branch_name} · saisissez la quantité réellement entrée au magasin.`}
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button
            variant="success"
            disabled={busy}
            onClick={submit}
            icon={<Icon path={icons.check} className="h-4 w-4" />}
          >
            {busy ? 'Réception…' : gaps > 0 ? `Valider la réception (${gaps} écart${gaps > 1 ? 's' : ''})` : 'Valider la réception'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
          {transfer.lines.map((line) => {
            const gap = lineGap(line)
            const failure = lineError(line)
            return (
              <div key={line.id} className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100">{line.product_name}</p>
                    <p className="font-mono text-[11px] text-slate-500">
                      {line.variant_sku}
                      {line.variant_name ? ` · ${line.variant_name}` : ''}
                    </p>
                  </div>
                  <Badge tone="slate">Expédié : {qtyOf(line.quantity)}</Badge>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="Quantité reçue" required error={failure}>
                    <Input
                      value={quantities[line.id] ?? ''}
                      onChange={(e) => {
                        setQuantities((prev) => ({ ...prev, [line.id]: e.target.value }))
                        setLocalError('')
                      }}
                      inputMode="decimal"
                    />
                  </Field>
                  {gap > 0 && (
                    <Field label="Motif de l'écart" required hint="Conservé sur la ligne et dans le journal d'audit.">
                      <Input
                        value={reasons[line.id] ?? ''}
                        onChange={(e) => {
                          setReasons((prev) => ({ ...prev, [line.id]: e.target.value }))
                          setLocalError('')
                        }}
                        placeholder="Ex. 2 flacons cassés pendant le transport"
                      />
                    </Field>
                  )}
                </div>
                {gap > 0 && (
                  <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                    Écart de {qtyOf(gap)} : un motif écrit est obligatoire pour valider cette ligne.
                  </p>
                )}
              </div>
            )
          })}
        </div>
        <p className="text-[11px] leading-relaxed text-slate-500">
          Les lignes laissées à leur quantité expédiée sont réputées reçues intégralement. La réception crédite le stock de{' '}
          {transfer.target_branch_name} et ne modifie jamais celui de {transfer.source_branch_name}.
        </p>
        {(localError || error) && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {localError || error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function CancelTransferModal({
  transfer,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  transfer: StockTransfer
  busy: boolean
  error: string | null
  onClose: () => void
  onConfirm: (reason: string) => void
}) {
  const [reason, setReason] = useState('')
  return (
    <Modal
      open
      title={`Annuler ${transfer.reference}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Retour</Button>
          <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => onConfirm(reason.trim())}>
            {busy ? 'Annulation…' : 'Confirmer l’annulation'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-xs text-slate-500">
          {transfer.source_branch_name} → {transfer.target_branch_name} · {plural(transfer.lines.length, 'ligne')}.
          {transfer.status === 'prepared' && ' La marchandise déjà décréditée revient à la source.'}
        </p>
        <Field label="Motif d’annulation" required hint="3 caractères minimum ; l’action est journalisée côté audit.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. erreur de branche destination" />
        </Field>
        {error && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {error}
          </p>
        )}
        <p className="text-[11px] text-slate-500">
          L’application n’enregistre pas ce motif sur le transfert : il figure dans la confirmation et l’audit d’annulation.
        </p>
      </div>
    </Modal>
  )
}

type TransferLineDraft = { variant: number; sku: string; name: string; quantity: string }

function TransferCreateModal({
  sources,
  activeBranch,
  onClose,
  onCreated,
}: {
  sources: BranchBrief[]
  activeBranch: BranchBrief
  onClose: () => void
  onCreated: () => void
}) {
  const [sourceId, setSourceId] = useState(activeBranch.id)
  const [targetId, setTargetId] = useState(0)
  const [note, setNote] = useState('')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [dispatchNow, setDispatchNow] = useState(false)
  const [lines, setLines] = useState<TransferLineDraft[]>([])
  const [localError, setLocalError] = useState('')
  const [summary, setSummary] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const createdTransferIdRef = useRef<number | null>(null)
  const [createdId, setCreatedId] = useState<number | null>(null)

  const allBranches = useAsync(() => branches.list(), [], session.isAuthenticated)
  const sourceVariants = useAsync(() => products.variants({ branch: sourceId, ordering: 'sku' }), [sourceId], session.isAuthenticated && sourceId > 0)

  const source = sources.find((b) => b.id === sourceId) ?? null
  const targets = (allBranches.data ?? []).filter((b) => b.is_active && b.company === source?.company && b.id !== sourceId)

  const variantKey = lines.map((l) => l.variant).join(',')
  const availability = useAsync(
    async () => (await transfers.availability(sourceId, variantKey.split(',').map(Number))).availability,
    [sourceId, variantKey],
    session.isAuthenticated && variantKey !== '',
  )

  const create = useMutation((body: Parameters<typeof transfers.create>[0]) => transfers.create(body))
  const dispatchCreated = useMutation((id: number) => transfers.dispatch(id))
  const busy = create.pending || dispatchCreated.pending

  function closeModal() {
    if (busy) return
    createdTransferIdRef.current = null
    setCreatedId(null)
    onClose()
  }

  function clearFieldError(key: string) {
    setFieldErrors((prev) => ({ ...prev, [key]: '' }))
    setLocalError('')
    setSummary('')
  }

  function addLine() {
    if (createdTransferIdRef.current !== null) return
    const chosen = (sourceVariants.data ?? []).find((v) => v.id === Number(variantId))
    const quantityCanonical = parseDecimalInput(quantity.trim(), 3)
    if (!chosen) {
      setLocalError('Sélectionnez une variante disponible dans la branche source.')
      return
    }
    if (quantityCanonical === null || !(Number(quantityCanonical) > 0)) {
      setLocalError('Quantité strictement positive requise (format Excel, 3 décimales max, ex. 1 ou 0.500).')
      return
    }
    if (lines.some((l) => l.variant === chosen.id)) {
      setLocalError(`${chosen.sku} figure déjà : modifiez sa quantité, la caisse refuse les variantes dupliquées.`)
      return
    }
    setLocalError('')
    setSummary('')
    setLines((prev) => [...prev, { variant: chosen.id, sku: chosen.sku, name: `${chosen.product_name} · ${chosen.name}`, quantity: quantityCanonical }])
    setVariantId('')
    setQuantity('')
  }

  const availableOf = (variant: number) => availability.data?.find((a) => a.variant === variant)?.available

  async function submit() {
    if (busy) return
    if (!source) {
      setLocalError('La branche source doit appartenir à votre compte.')
      return
    }
    if (!targetId) {
      setLocalError('Choisissez une branche destination.')
      return
    }
    if (lines.length === 0) {
      setLocalError('Au moins une ligne est requise.')
      return
    }
    const preparedLines = lines.map((line) => ({
      line,
      quantity: parseDecimalInput(line.quantity.trim(), 3),
    }))
    const invalidLine = preparedLines.find(
      ({ quantity }) => quantity === null || !(Number(quantity) > 0),
    )
    if (invalidLine) {
      setLocalError(`${invalidLine.line.sku} : quantité invalide (format Excel, 3 décimales max, ex. 1 ou 0.500).`)
      return
    }
    const shortage = preparedLines.find(({ line, quantity }) => {
      const available = availableOf(line.variant)
      return available !== undefined && Number(quantity) > num(available)
    })
    if (shortage) {
      setLocalError(`${shortage.line.sku} : quantité au-dessus du disponible (${qtyOf(availableOf(shortage.line.variant) ?? '0')}).`)
      return
    }
    setLocalError('')
    setSummary('')
    setFieldErrors({})
    try {
      let id = createdTransferIdRef.current
      if (id === null) {
        const body: Parameters<typeof transfers.create>[0] = {
          from_branch: source.id,
          to_branch: targetId,
          note: note.trim() || undefined,
          lines: preparedLines.map(({ line, quantity }) => ({ variant: line.variant, quantity: quantity ?? '0' })),
        }
        const created = await create.runOrThrow(body)
        id = created.id
        createdTransferIdRef.current = id
        setCreatedId(id)
      }
      if (dispatchNow) {
        await dispatchCreated.runOrThrow(id)
      }
      createdTransferIdRef.current = null
      setCreatedId(null)
      onCreated()
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      setSummary(apiFailure(cause))
    }
  }

  return (
    <Modal
      open
      title="Créer un transfert"
      width="max-w-2xl"
      onClose={closeModal}
      footer={
        <>
          <Button variant="ghost" onClick={closeModal} disabled={busy}>Annuler</Button>
          <Button onClick={() => void submit()} disabled={busy} icon={<Icon path={icons.transfer} className="h-4 w-4" />}>
            {busy
              ? 'Envoi…'
              : createdId !== null
                ? 'Expédier le transfert créé'
                : dispatchNow
                  ? 'Créer et expédier'
                  : 'Créer le transfert'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {createdId !== null && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            Le transfert a été créé (en attente), mais son expédition n’a pas abouti. Corrigez la cause indiquée puis
            relancez : le même transfert sera expédié, sans en créer un second. Les branches et les lignes sont verrouillées
            ; vous pouvez aussi fermer cette fenêtre et expédier ce transfert depuis la liste.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Branche source" required error={fieldErrors.from_branch} hint="Limitée aux branches de votre compte.">
            <Select
              value={String(sourceId)}
              disabled={createdId !== null}
              onChange={(e) => {
                setSourceId(Number(e.target.value))
                setTargetId(0)
                setLines([])
                clearFieldError('from_branch')
              }}
            >
              {sources.map((b) => (
                <option key={b.id} value={String(b.id)}>{b.name} ({b.code})</option>
              ))}
            </Select>
          </Field>
          <Field label="Branche destination" required error={fieldErrors.to_branch} hint="Branches actives de la même entreprise.">
            <Select
              value={targetId === 0 ? '' : String(targetId)}
              disabled={createdId !== null}
              onChange={(e) => {
                setTargetId(Number(e.target.value))
                clearFieldError('to_branch')
              }}
            >
              <option value="">— Choisir —</option>
              {allBranches.loading && <option value="">Chargement des branches…</option>}
              {targets.map((b) => (
                <option key={b.id} value={String(b.id)}>{b.name} ({b.code})</option>
              ))}
            </Select>
          </Field>
        </div>
        {allBranches.error && (
          <p className="text-xs font-semibold text-rose-600">Liste des destinations indisponible : {allBranches.error}</p>
        )}

        <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
          <p className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-400">Lignes</p>
          <div className="flex flex-wrap gap-2">
            <Select
              value={variantId}
              onChange={(e) => {
                setVariantId(e.target.value)
                setLocalError('')
                setSummary('')
              }}
              className="min-w-[220px] flex-1"
              disabled={sourceVariants.loading || createdId !== null}
            >
              <option value="">{sourceVariants.loading ? 'Chargement des variantes…' : '— Variante de la source —'}</option>
              {(sourceVariants.data ?? []).map((v) => (
                <option key={v.id} value={String(v.id)}>
                  {v.sku} · {v.product_name} · {v.name}
                </option>
              ))}
            </Select>
            <div className="w-28">
              <Input value={quantity} disabled={createdId !== null} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" placeholder="Qté" />
            </div>
            <Button variant="secondary" onClick={addLine} disabled={createdId !== null} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
              Ajouter
            </Button>
          </div>
          {sourceVariants.error && <p className="mt-2 text-xs font-semibold text-rose-600">{sourceVariants.error}</p>}

          {lines.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-white/5">
              {lines.map((l) => {
                const available = availableOf(l.variant)
                const editedQty = parseDecimalInput(l.quantity.trim(), 3)
                const short =
                  available !== undefined &&
                  (editedQty === null || Number(editedQty) > num(available))
                return (
                  <li key={l.variant} className="flex flex-wrap items-center gap-3 py-2 text-xs">
                    <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">{l.name}</span>
                    <span className="font-mono text-slate-500">{l.sku}</span>
                    <div className="w-24">
                      <Input
                        value={l.quantity}
                        disabled={createdId !== null}
                        onChange={(e) => setLines((prev) => prev.map((row) => (row.variant === l.variant ? { ...row, quantity: e.target.value } : row)))}
                        inputMode="decimal"
                      />
                    </div>
                    <Badge tone={available === undefined ? 'slate' : short ? 'red' : 'green'}>
                      {available === undefined ? 'dispo…' : `dispo ${qtyOf(available)}`}
                    </Badge>
                    {createdId === null && (
                      <button type="button" onClick={() => setLines((prev) => prev.filter((row) => row.variant !== l.variant))} className="text-slate-400 hover:text-rose-600" title="Retirer la ligne">
                        <Icon path={icons.trash} className="h-4 w-4" />
                      </button>
                    )}
                  </li>
                )
              })}
              {availability.error && <li className="py-2 text-xs font-semibold text-rose-600">{availability.error}</li>}
            </ul>
          )}
        </div>
        {(fieldErrors.lines || fieldErrors.variants) && (
          <p className="whitespace-pre-line text-xs font-semibold text-rose-600 dark:text-rose-400">{fieldErrors.lines ?? fieldErrors.variants}</p>
        )}

        <Field label="Note interne" error={fieldErrors.note} hint="Reprise sur le bon de transfert.">
          <Input value={note} disabled={createdId !== null} onChange={(e) => { setNote(e.target.value); clearFieldError('note') }} placeholder="Ex. réapprovisionnement saison" />
        </Field>

        <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={dispatchNow} disabled={createdId !== null} onChange={(e) => setDispatchNow(e.target.checked)} />
          Expédier immédiatement (décrémente le stock source dès la création)
        </label>

        <div className="rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-white/10">
          À l’expédition, le stock source est décrédité immédiatement. La destination ne reçoit la quantité qu’après
          réception validée ; tout écart devra être justifié par un ajustement.
        </div>

        {(localError || summary) && (
          <p className="shake whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {localError || summary}
          </p>
        )}
      </div>
    </Modal>
  )
}

const currentPeriod = () => new Date().toISOString().slice(0, 7)

function StocktakeCard({
  branch,
  canAdjust,
  canQuantity,
  canCost,
  onDone,
}: {
  branch: BranchBrief
  canAdjust: boolean
  canQuantity: boolean
  canCost: boolean
  onDone: () => void
}) {
  const rowsView = useAsync(
    () => stock.list({ branch: branch.id, ordering: 'variant__sku' }),
    [branch.id],
    canAdjust && canQuantity,
  )
  const [filter, setFilter] = useState('')
  const [counts, setCounts] = useState<Record<number, string>>({})
  const [reason, setReason] = useState('')
  const [detail, setDetail] = useState('')
  const [localError, setLocalError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [result, setResult] = useState<{ applied: number; errors: { variant: string; message: string }[] } | null>(null)

  const bulk = useMutation(async (body: Parameters<typeof stock.adjustBulk>[0]) => {
    const response = await stock.adjustBulk(body)
    setResult({ applied: response.applied.length, errors: response.errors ?? [] })
    return response
  })

  const rows = rowsView.data ?? []
  const needle = filter.trim().toLowerCase()
  const visible = needle
    ? rows.filter((r) => `${r.sku} ${r.product_name} ${r.variant_name}`.toLowerCase().includes(needle))
    : rows
  const counted = rows.filter((r) => (counts[r.variant] ?? '').trim() !== '')
  const parsedCountOf = (r: StockRow) => parseDecimalInput((counts[r.variant] ?? '').trim(), 3)
  const changed = counted.filter((r) => {
    const parsed = parsedCountOf(r)
    return parsed === null || Number(parsed) !== num(r.quantity)
  })
  const reasonText = detail.trim() ? `${reason} — ${detail.trim()}` : reason

  if (!canAdjust || !canQuantity) {
    return (
      <Card
        title="Inventaire physique"
        subtitle="Comptage global de la branche : chaque écart devient un gain ou une perte d’inventaire."
      >
        <Empty
          title={!canAdjust ? "Inventaire réservé à l’administrateur" : "Inventaire indisponible"}
          hint={
            !canAdjust
              ? "Le comptage physique écrit dans le journal de stock : permission « stock.adjust » requise."
              : "Le comptage physique demande aussi la permission « stock.quantity » pour lire les quantités."
          }
        />
      </Card>
    )
  }

  function submit() {
    if (counted.length === 0) {
      setLocalError('Saisissez au moins une quantité comptée.')
      return
    }
    const invalid = counted.find((r) => {
      const parsed = parsedCountOf(r)
      return parsed === null || Number(parsed) < 0
    })
    if (invalid) {
      setLocalError(
        `Comptage invalide pour ${invalid.sku} : quantité ≥ 0 requise (format Excel, 3 décimales max, ex. 12 ou 0.500).`,
      )
      return
    }
    if (!reason) {
      setLocalError('Le motif est obligatoire pour tout inventaire.')
      return
    }
    if (reasonText.length > 255) {
      setLocalError('Motif et commentaire confondus dépassent 255 caractères.')
      return
    }
    setLocalError('')
    setConfirmOpen(true)
  }

  const columns: Column<StockRow>[] = [
    {
      key: 'ref',
      label: 'Article',
      cell: (r) => (
        <div>
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{r.product_name}</p>
          <p className="font-mono text-[11px] text-slate-500">{r.sku} · {r.variant_name}</p>
        </div>
      ),
    },
    {
      key: 'server',
      label: 'Stock théorique',
      align: 'right',
      cell: (r) =>
        r.quantity === null ? (
          <span className="text-slate-400">—</span>
        ) : (
          <Badge tone={num(r.quantity) <= 0 ? 'red' : 'slate'}>{qtyOf(r.quantity)}</Badge>
        ),
    },
    {
      key: 'counted',
      label: 'Compté',
      align: 'right',
      cell: (r) => (
        <Input
          value={counts[r.variant] ?? ''}
          onChange={(e) => {
            const value = e.target.value
            setCounts((prev) => ({ ...prev, [r.variant]: value }))
            setLocalError('')
          }}
          inputMode="decimal"
          placeholder="—"
          className="w-24 text-right"
        />
      ),
    },
    {
      key: 'gap',
      label: 'Écart',
      align: 'right',
      cell: (r) => {
        const raw = (counts[r.variant] ?? '').trim()
        if (!raw) return <span className="text-slate-300 dark:text-slate-600">—</span>
        const parsed = parseDecimalInput(raw, 3)
        if (parsed === null || Number(parsed) < 0) {
          return <span className="text-rose-500">invalide</span>
        }
        const gap = Number(parsed) - num(r.quantity ?? '0')
        if (gap === 0) return <Badge tone="green">conforme</Badge>
        return (
          <span className={cx('font-bold', gap < 0 ? 'text-rose-600' : 'text-emerald-600')}>
            {gap > 0 ? '+' : ''}
            {qtyOf(gap)}
          </span>
        )
      },
    },
    ...(canCost
      ? [{ key: 'value', label: 'Valeur (coût)', align: 'right' as const, cell: (r: StockRow) => <Money value={r.value} /> }]
      : []),
  ]

  return (
    <Card
      title="Inventaire physique (comptage global)"
      subtitle="Le comptage fixe la quantité réellement constatée ; seuls les écarts sont écrits, en gains et pertes définitifs."
    >
      <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
        <div className="relative min-w-64 flex-1">
          <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrer par SKU ou désignation…"
            className="pl-10"
          />
        </div>
        <div className="w-56">
          <Select value={reason} onChange={(e) => { setReason(e.target.value); setLocalError('') }}>
            <option value="">— Motif du comptage —</option>
            {REASONS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </Select>
        </div>
        <div className="w-60">
          <Input
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            placeholder="Commentaire (optionnel)"
          />
        </div>
      </div>

      {rowsView.loading ? (
        <Skeleton rows={6} />
      ) : rowsView.error && rows.length === 0 ? (
        <ErrorState message={rowsView.error} onRetry={rowsView.refetch} />
      ) : rows.length === 0 ? (
        <Empty title="Aucune ligne de stock" hint="Écrivez d’abord un stock initial pour pouvoir compter." />
      ) : (
        <>
          <Table columns={columns} rows={visible} rowKey={(r) => r.id} />
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 px-5 py-4 dark:border-white/5">
            <Button
              onClick={submit}
              disabled={bulk.pending || rowsView.loading}
              icon={<Icon path={icons.check} className="h-4 w-4" />}
            >
              {bulk.pending ? 'Écriture…' : `Écrire ${plural(changed.length, 'écart')}`}
            </Button>
            <p className="text-xs text-slate-500">
              {plural(visible.length, 'ligne affichée', 'lignes affichées')} · {plural(counted.length, 'comptage saisi', 'comptages saisis')} · les lignes laissées vides ne changent rien.
            </p>
          </div>
        </>
      )}

      {result && (
        <div className="mx-5 mb-4 rounded-xl bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
          {plural(result.applied, 'écriture appliquée ou conforme')}
          {result.errors.length > 0 && ` · ${result.errors.length} refus : ${result.errors.map((e) => `${e.variant} (${e.message})`).join(', ')}`}
        </div>
      )}
      {localError && (
        <p className="shake mx-5 mb-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {localError}
        </p>
      )}
      {bulk.error && (
        <p className="shake mx-5 mb-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {bulk.error}
        </p>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="Valider l’inventaire ?"
        message={`${plural(counted.length, 'ligne comptée', 'lignes comptées')} · ${plural(changed.length, 'écart')} · motif « ${reasonText} ». Chaque écart devient un mouvement définitif (gain ou perte d’inventaire).`}
        confirmLabel="Écrire l’inventaire"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false)
          void bulk
            .run({
              branch: branch.id,
              items: counted.map((r) => ({
                variant: r.variant,
                mode: 'set' as const,
                quantity: parseDecimalInput((counts[r.variant] ?? '').trim(), 3) ?? '0',
                reason: reasonText,
              })),
            })
            .then((ok) => {
              if (!ok) return
              setCounts({})
              setDetail('')
              rowsView.refetch()
              onDone()
            })
        }}
      />
    </Card>
  )
}

function ArchivesCard({
  branch,
  canAdjust,
  canQuantity,
  canCost,
}: {
  branch: BranchBrief
  canAdjust: boolean
  canQuantity: boolean
  canCost: boolean
}) {
  const view = useAsync(() => stock.snapshots({ branch: branch.id }), [branch.id], canQuantity)
  const [createOpen, setCreateOpen] = useState(false)
  const [detail, setDetail] = useState<StockSnapshot | null>(null)
  const rows = view.data ?? []

  if (!canQuantity) {
    return (
      <Card title="Archives mensuelles du stock">
        <Empty
          title="Accès refusé"
          hint="La consultation des archives de stock demande la permission « stock.quantity »."
        />
      </Card>
    )
  }

  return (
    <>
      <Card
        title="Archives mensuelles du stock"
        subtitle="Chaque archive fige les quantités et valeurs du mois : consultation permanente, sans recalcul."
        action={
          canAdjust ? (
            <Button size="sm" onClick={() => setCreateOpen(true)} icon={<Icon path={icons.box} className="h-4 w-4" />}>
              Archiver le mois
            </Button>
          ) : undefined
        }
      >
        {view.loading ? (
          <Skeleton rows={5} />
        ) : view.error && rows.length === 0 ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : rows.length === 0 ? (
          <Empty
            title="Aucune archive"
            hint={view.error ?? 'Archivez le stock en fin de mois pour conserver une photo définitive des quantités et valeurs.'}
            action={
              canAdjust ? <Button size="sm" onClick={() => setCreateOpen(true)}>Archiver {currentPeriod()}</Button> : undefined
            }
          />
        ) : (
          <Table columns={snapshotColumns(setDetail, canCost)} rows={rows} rowKey={(s) => s.id} />
        )}
        {view.error && rows.length > 0 && (
          <p className="shake px-5 py-2 text-xs font-semibold text-rose-600">{view.error}</p>
        )}
      </Card>

      {createOpen && (
        <SnapshotCreateModal
          branch={branch}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false)
            view.refetch()
          }}
        />
      )}

      {detail && <SnapshotDetailModal snapshot={detail} showCost={canCost} onClose={() => setDetail(null)} />}
    </>
  )
}

function snapshotColumns(onDetail: (s: StockSnapshot) => void, showCost: boolean): Column<StockSnapshot>[] {
  return [
    {
      key: 'period',
      label: 'Mois',
      cell: (s) => (
        <div>
          <p className="font-mono text-sm font-bold text-slate-800 dark:text-slate-100">{s.period}</p>
          {s.note && <p className="text-[11px] text-slate-500">{s.note}</p>}
        </div>
      ),
    },
    { key: 'branch', label: 'Branche', cell: (s) => <span className="text-xs">{s.branch_name} ({s.branch_code})</span> },
    { key: 'items', label: 'Lignes', align: 'right', cell: (s) => <Badge tone="slate">{s.total_items}</Badge> },
    { key: 'units', label: 'Unités', align: 'right', cell: (s) => qtyOf(s.total_units) },
    ...(showCost
      ? [{ key: 'cost', label: 'Valeur (coût)', align: 'right' as const, cell: (s: StockSnapshot) => <span className="font-semibold"><Money value={s.cost_value} decimals={2} /></span> }]
      : []),
    { key: 'retail', label: 'Valeur détail', align: 'right', cell: (s) => <Money value={s.retail_value} decimals={2} /> },
    {
      key: 'author',
      label: 'Archivé par',
      cell: (s) => (
        <div className="text-xs text-slate-500">
          <p>{s.created_by_name || '—'}</p>
          <p>{dateTimeLabel(s.created_at)}</p>
        </div>
      ),
    },
    {
      key: 'actions',
      label: 'Action',
      align: 'right',
      cell: (s) => (
        <Button size="sm" variant="secondary" onClick={() => onDetail(s)}>
          Détail
        </Button>
      ),
    },
  ]
}

function SnapshotCreateModal({
  branch,
  onClose,
  onCreated,
}: {
  branch: BranchBrief
  onClose: () => void
  onCreated: () => void
}) {
  const [period, setPeriod] = useState(currentPeriod())
  const [note, setNote] = useState('')
  const create = useMutation((body: { branch: number; period: string; note?: string }) => stock.createSnapshot(body))
  const valid = /^\d{4}-(0[1-9]|1[0-2])$/.test(period)

  return (
    <Modal
      open
      title="Archiver le stock du mois"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
          <Button
            disabled={create.pending || !valid}
            onClick={() =>
              void create.run({ branch: branch.id, period, note: note.trim() || undefined }).then((ok) => ok && onCreated())
            }
            icon={<Icon path={icons.box} className="h-4 w-4" />}
          >
            {create.pending ? 'Archivage…' : 'Archiver'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-xs text-slate-500">
          L’archive fige les quantités et valeurs actuelles de {branch.name} pour le mois choisi. Un mois ne peut être
          archivé qu’une fois ; l’opération est journalisée dans l’audit.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Mois" required hint="Format AAAA-MM.">
            <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
          <Field label="Note" hint="Reprise dans la liste des archives.">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. clôture septembre" />
          </Field>
        </div>
        {create.error && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {create.error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function SnapshotDetailModal({
  snapshot,
  showCost,
  onClose,
}: {
  snapshot: StockSnapshot
  showCost: boolean
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const needle = filter.trim().toLowerCase()
  const lines = snapshot.lines.filter(
    (l) => !needle || `${l.sku} ${l.product_name} ${l.variant_name}`.toLowerCase().includes(needle),
  )

  const cell = (label: string, value: ReactNode) => (
    <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
      <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="mt-0.5 text-sm font-bold text-slate-800 dark:text-slate-100">{value}</p>
    </div>
  )

  return (
    <Modal
      open
      title={`Archive ${snapshot.period} — ${snapshot.branch_name}`}
      width="max-w-3xl"
      onClose={onClose}
      footer={<Button variant="ghost" onClick={onClose}>Fermer</Button>}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {cell('Lignes', String(snapshot.total_items))}
          {cell('Unités', qtyOf(snapshot.total_units))}
          {showCost && cell('Valeur coût', <Money value={snapshot.cost_value} decimals={2} />)}
          {cell('Valeur détail', <Money value={snapshot.retail_value} decimals={2} />)}
        </div>
        {snapshot.note && <p className="text-xs text-slate-500">{snapshot.note}</p>}
        <div className="relative">
          <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrer les lignes de l’archive…"
            className="pl-10"
          />
        </div>
        <div className="max-h-80 overflow-auto rounded-xl border border-slate-200 dark:border-white/10">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-slate-50 text-left text-[10px] font-bold uppercase tracking-wide text-slate-400 dark:bg-slate-900">
              <tr>
                <th className="px-3 py-2">Article</th>
                <th className="px-3 py-2 text-right">Qté</th>
                {showCost && <th className="px-3 py-2 text-right">Coût unit.</th>}
                {showCost && <th className="px-3 py-2 text-right">Valeur coût</th>}
                <th className="px-3 py-2 text-right">Valeur détail</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.variant} className="border-t border-slate-100 dark:border-white/5">
                  <td className="px-3 py-2">
                    <p className="font-semibold text-slate-800 dark:text-slate-100">{l.product_name}</p>
                    <p className="font-mono text-[10px] text-slate-500">{l.sku} · {l.variant_name}</p>
                  </td>
                  <td className="px-3 py-2 text-right font-semibold">{qtyOf(l.quantity)}</td>
                  {showCost && <td className="px-3 py-2 text-right"><Money value={l.unit_cost} /></td>}
                  {showCost && <td className="px-3 py-2 text-right font-semibold"><Money value={l.cost_value} decimals={2} /></td>}
                  <td className="px-3 py-2 text-right"><Money value={l.retail_value} decimals={2} /></td>
                </tr>
              ))}
              {lines.length === 0 && (
                <tr>
                  <td colSpan={showCost ? 5 : 3} className="px-3 py-4 text-center text-slate-500">
                    Aucune ligne ne correspond à ce filtre.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-[11px] text-slate-500">
          Photo définitive archivée par {snapshot.created_by_name || '—'} le {dateTimeLabel(snapshot.created_at)}.
        </p>
      </div>
    </Modal>
  )
}
