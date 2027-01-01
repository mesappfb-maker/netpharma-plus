import { useEffect, useState, type ReactNode } from 'react'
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
  ServerRemedy,
  Skeleton,
  Stat,
  Table,
  cx,
  icons,
} from '../components/ui'
import type { Column, PeriodValue } from '../components/ui'
import { useApp } from '../components/AppShell'
import { InvoiceDocument, InvoicePrintOverlay } from '../components/Invoice'
import { ApiError } from '../api/client'
import { sales } from '../api/resources'
import type { Payment, PrintableDocument, ReturnOrder, Sale, SaleLine, SaleStatus, SaleTicket } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { dateTimeLabel, num, parseDecimalInput, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'
import { useDisplayCurrency } from '../lib/displayCurrency'
import { escPosSupported, printEscPos } from '../lib/printer'

type Tab = 'ventes' | 'retours'
type StatusFilter = 'all' | SaleStatus

// « status » est bien un filtre serveur (SaleFilter.Meta.fields dans backend/sales/filters.py) :
// les chips sont donc envoyées dans la query, jamais appliquées localement sur data.
const STATUS_CHIPS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'Toutes' },
  { value: 'completed', label: 'Terminées' },
  { value: 'partially_returned', label: 'Partiellement retournées' },
  { value: 'returned', label: 'Entièrement retournées' },
  { value: 'voided', label: 'Annulées' },
]

// Le serveur accepte aussi « credit » (PaymentMethod), jamais proposé ici : rembourser en crédit
// recréerait une dette client au lieu de solder le retour.
const REFUND_METHODS: { value: string; label: string }[] = [
  { value: 'cash', label: 'Espèces' },
  { value: 'mobile_money', label: 'Mobile Money' },
  { value: 'card', label: 'Carte bancaire' },
  { value: 'bank', label: 'Virement / chèque' },
]

const statusTone = (status: SaleStatus): 'green' | 'red' | 'amber' | 'violet' => {
  if (status === 'completed') return 'green'
  if (status === 'voided') return 'red'
  if (status === 'returned') return 'violet'
  return 'amber'
}

const customerLabel = (sale: Sale) => sale.customer?.name || sale.customer?.phone || 'Passage'

/** Quantité encore retournable : même formule que SaleLine.returnable_quantity côté serveur. */
const returnable = (line: SaleLine) => num(line.quantity) - num(line.returned_quantity)

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export default function Sales() {
  const { branch, can, net, pendingSync } = useApp()
  const mayView = can('sale.view')
  const mayVoid = can('sale.void')
  const mayReturn = can('return.manage')

  const [tab, setTab] = useState<Tab>('ventes')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [scope, setScope] = useState<'branch' | 'all'>('branch')
  const [period, setPeriod] = useState<PeriodValue>({ from: '', to: '' })
  const [method, setMethod] = useState('all')

  const [detailId, setDetailId] = useState<number | null>(null)
  const [ticketSale, setTicketSale] = useState<Sale | null>(null)
  const [deliverySale, setDeliverySale] = useState<Sale | null>(null)
  const [voidSale, setVoidSale] = useState<Sale | null>(null)
  const [returnSale, setReturnSale] = useState<Sale | null>(null)
  const [returnReceipt, setReturnReceipt] = useState<ReturnOrder | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 350)
    return () => clearTimeout(timer)
  }, [query])

  const branchId = branch?.id ?? 0
  const live = mayView && branch !== null

  const salesView = useAsync(
    () =>
      sales.list({
        // search serveur : number, notes, customer__name, customer__phone (views.py).
        search: search || undefined,
        status: status === 'all' ? undefined : status,
        branch: scope === 'branch' ? branchId : undefined,
        date_from: period.from || undefined,
        date_to: period.to || undefined,
        payment_method: method === 'all' ? undefined : method,
        ordering: '-occurred_at',
      }),
    [branchId, search, status, scope, period, method],
    live,
  )

  const returnsView = useAsync(
    () => sales.returns({ search: search || undefined, ordering: '-created_at' }),
    [search],
    live && tab === 'retours',
  )

  const detailView = useAsync(() => sales.get(detailId ?? 0), [detailId], detailId !== null)

  const rows = salesView.data ?? []
  const returnRows = returnsView.data ?? []

  // Agrégats de la page : addition locale de NOMBRE (via num()), jamais de chaînes Decimal.
  const revenue = rows.reduce((sum, r) => (r.status === 'voided' ? sum : sum + num(r.grand_total)), 0)
  const collected = rows.reduce((sum, r) => sum + num(r.paid_total), 0)
  const outstanding = rows.reduce((sum, r) => sum + num(r.balance_due), 0)
  const voidCount = rows.filter((r) => r.status === 'voided').length
  const returnCount = rows.filter((r) => r.status === 'partially_returned' || r.status === 'returned').length

  if (!mayView) {
    return (
      <Card title="Ventes">
        <Empty title="Accès refusé" hint="La consultation des ventes demande la permission « sale.view »." />
      </Card>
    )
  }

  if (branch === null) {
    return (
      <Card title="Ventes">
        <Empty title="Aucune branche active" hint="Sélectionnez une branche dans l’en-tête pour charger les ventes." />
      </Card>
    )
  }

  const saleColumns: Column<Sale>[] = [
    {
      key: 'number',
      label: 'Ticket',
      cell: (sale) => (
        <div>
          <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{sale.number}</p>
          <p className="text-[11px] text-slate-500">
            {dateTimeLabel(sale.occurred_at || sale.created_at)}
            {sale.source === 'offline' && <span className="ml-1 text-slate-400">· reçue hors-ligne</span>}
          </p>
        </div>
      ),
    },
    { key: 'branch', label: 'Branche', cell: (sale) => <span className="text-xs">{sale.branch_name}</span> },
    {
      key: 'customer',
      label: 'Client / caissier',
      cell: (sale) => (
        <div>
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">{customerLabel(sale)}</p>
          <p className="text-[11px] text-slate-500">{sale.cashier_name || 'caissier non précisé'}</p>
        </div>
      ),
    },
    {
      key: 'status',
      label: 'Statut',
      align: 'center',
      cell: (sale) => <Badge tone={statusTone(sale.status)}>{sale.status_label}</Badge>,
    },
    { key: 'total', label: 'Total', align: 'right', cell: (sale) => <span className="font-semibold"><Money value={sale.grand_total} layout="inline" /></span> },
    { key: 'paid', label: 'Payé', align: 'right', cell: (sale) => <Money value={sale.paid_total} layout="inline" /> },
    {
      key: 'balance',
      label: 'Reste',
      align: 'right',
      cell: (sale) => (
        <span className={cx('font-semibold', num(sale.balance_due) > 0 ? 'text-rose-600' : 'text-slate-500')}>
          <Money value={sale.balance_due} layout="inline" />
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      cell: (sale) => (
        <div className="flex flex-wrap justify-end gap-1">
          <Button size="sm" variant="secondary" onClick={() => setDetailId(sale.id)}>
            Détail
          </Button>
          <Button size="sm" variant="ghost" title="Voir le ticket" onClick={() => setTicketSale(sale)}>
            Ticket
          </Button>
        </div>
      ),
    },
  ]

  const returnColumns: Column<ReturnOrder>[] = [
    {
      key: 'number',
      label: 'Avoir',
      cell: (row) => (
        <div>
          <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{row.number}</p>
          <p className="text-[11px] text-slate-500">{dateTimeLabel(row.created_at)}</p>
        </div>
      ),
    },
    {
      key: 'sale',
      label: 'Vente d’origine',
      cell: (row) => (
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-slate-700 dark:text-slate-200">{row.sale_number}</span>
          <Button size="sm" variant="ghost" onClick={() => setDetailId(row.sale)}>
            Ouvrir
          </Button>
        </div>
      ),
    },
    { key: 'reason', label: 'Motif', cell: (row) => <span className="text-xs text-slate-600 dark:text-slate-300">{row.reason || '—'}</span> },
    {
      key: 'refund',
      label: 'Remboursé',
      align: 'right',
      cell: (row) => (
        <span className={cx('font-semibold', num(row.refund_amount) > 0 ? 'text-rose-600' : 'text-slate-500')}>
          <Money value={row.refund_amount} layout="inline" />
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Reçu',
      align: 'right',
      cell: (row) => (
        <Button size="sm" variant="secondary" onClick={() => setReturnReceipt(row)}>
          Avoir
        </Button>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      {net !== 'online' && (
        <Card>
          <div className="flex flex-wrap items-start gap-2 px-5 py-3 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">
              {net === 'syncing'
                ? 'Enregistrement en cours. '
                : net === 'error'
                  ? 'La caisse ne répond pas. '
                  : 'Poste hors-ligne. '}
              Vos ventes et vos retours sont enregistrés sur ce poste et repartiront seuls dès son retour : vous
              pouvez continuer à encaisser. Seuls les gestes en direct échouent — annuler une vente déjà comptée,
              rappeler un ticket. {pendingSync.length} écriture{pendingSync.length > 1 ? 's' : ''} en file.
            </span>
            {net === 'error' && <ServerRemedy />}
          </div>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Stat
          label="CA de la liste (hors annulées)"
          tone="blue"
          icon={<Icon path={icons.cash} className="h-5 w-5" />}
          value={salesView.loading ? '…' : <Money value={revenue} />}
        />
        <Stat
          label="Tickets chargés"
          tone="violet"
          icon={<Icon path={icons.pos} className="h-5 w-5" />}
          value={salesView.loading ? '…' : rows.length}
        />
        <Stat
          label="Encaissé"
          tone="green"
          icon={<Icon path={icons.check} className="h-5 w-5" />}
          value={salesView.loading ? '…' : <Money value={collected} />}
        />
        <Stat
          label="Reste à encaisser"
          tone="amber"
          icon={<Icon path={icons.clock} className="h-5 w-5" />}
          value={salesView.loading ? '…' : <Money value={outstanding} />}
        />
        <Stat
          label="Annulées / retournées"
          tone="rose"
          icon={<Icon path={icons.alert} className="h-5 w-5" />}
          value={
            salesView.loading ? (
              '…'
            ) : (
              <span className="flex flex-wrap gap-1.5">
                <Badge tone="red">{voidCount}</Badge>
                <Badge tone="amber">{returnCount}</Badge>
              </span>
            )
          }
        />
      </div>

      <p className="text-[11px] text-slate-500">
        Les cartes portent sur les {plural(rows.length, 'vente chargée', 'ventes chargées')} pour ces filtres ; le
        chiffre d’affaires consolidé se lit dans les Rapports.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['ventes', 'Ventes & factures'],
            ['retours', 'Retours (avoirs)'],
          ] as const
        ).map(([key, label]) => (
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
            {key === 'retours' && returnRows.length > 0 && (
              <span className="ml-2 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-600">{returnRows.length}</span>
            )}
          </button>
        ))}
        <Button
          className="ml-auto"
          size="sm"
          variant="outline"
          icon={<Icon path={icons.clock} className="h-4 w-4" />}
          onClick={() => {
            salesView.refetch()
            if (tab === 'retours') returnsView.refetch()
          }}
        >
          Recharger
        </Button>
      </div>

      {tab === 'ventes' && (
        <Card>
          <div className="flex flex-wrap items-center gap-2 px-5 py-4">
            <div className="w-44">
              <Select
                value={scope}
                onChange={(e) => setScope(e.target.value === 'all' ? 'all' : 'branch')}
                aria-label="Branche"
              >
                <option value="branch">{branch.name}</option>
                <option value="all">Tout le périmètre</option>
              </Select>
            </div>
            <PeriodFilter value={period} onChange={setPeriod} />
            <div className="w-52">
              <Select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Mode de paiement">
                <option value="all">Tous les modes de paiement</option>
                {REFUND_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
                <option value="credit">Crédit client</option>
              </Select>
            </div>
            <div className="relative ml-auto w-56">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="N°, client, téléphone…"
                className="pl-10"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2 px-5 pb-3">
            {STATUS_CHIPS.map((chip) => (
              <button
                key={chip.value}
                onClick={() => setStatus(chip.value)}
                className={cx(
                  'rounded-full px-3 py-1.5 text-[11px] font-bold transition',
                  status === chip.value
                    ? 'bg-slate-800 text-white dark:bg-white dark:text-slate-900'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>

          {salesView.loading ? (
            <Skeleton rows={7} />
          ) : salesView.error && rows.length === 0 ? (
            <ErrorState message={salesView.error} onRetry={salesView.refetch} />
          ) : rows.length === 0 ? (
            <Empty
              title="Aucune vente"
              hint={
                salesView.error ??
                'Aucune vente ne correspond à ce statut et à cette recherche. Les ventes du POS apparaissent dès l’encaissement.'
              }
            />
          ) : (
            <>
              <Table columns={saleColumns} rows={rows} rowKey={(sale) => sale.id} />
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {plural(rows.length, 'vente')} · {salesView.error ?? 'à jour'}
              </p>
            </>
          )}
        </Card>
      )}

      {tab === 'retours' && (
        <Card
          title="Retours clients"
          subtitle="Avoirs numérotés automatiquement (préfixe AV-) — montants de remboursement recalculés par la caisse."
        >
          {returnsView.loading ? (
            <Skeleton rows={5} />
          ) : returnsView.error && returnRows.length === 0 ? (
            <ErrorState message={returnsView.error} onRetry={returnsView.refetch} />
          ) : returnRows.length === 0 ? (
            <Empty
              title="Aucun retour"
              hint={
                returnsView.error ??
                'Ouvrez une vente terminée pour créer un retour ; la liste se remplit ici.'
              }
            />
          ) : (
            <>
              <Table columns={returnColumns} rows={returnRows} rowKey={(row) => row.id} />
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {plural(returnRows.length, 'avoir')} · {<Money value={returnRows.reduce((sum, row) => sum + num(row.refund_amount), 0)} layout="inline" />} remboursés
              </p>
            </>
          )}
        </Card>
      )}

      {detailId !== null && (
        <SaleDetailModal
          sale={detailView.data}
          loading={detailView.loading}
          error={detailView.error}
          onRetry={detailView.refetch}
          onClose={() => setDetailId(null)}
          mayVoid={mayVoid}
          mayReturn={mayReturn}
          activeBranchId={branch.id}
          activeBranchName={branch.name}
          onTicket={(sale) => setTicketSale(sale)}
          onDeliveryNote={(sale) => setDeliverySale(sale)}
          onVoid={(sale) => setVoidSale(sale)}
          onReturn={(sale) => setReturnSale(sale)}
        />
      )}

      {ticketSale !== null && <TicketModal sale={ticketSale} onClose={() => setTicketSale(null)} />}

      {deliverySale !== null && (
        <DocumentModal
          key={`bl-${deliverySale.id}`}
          title={`Bon de livraison ${deliverySale.number}`}
          filename={`BL-${deliverySale.number}.txt`}
          load={() => sales.deliveryNote(deliverySale.id)}
          onClose={() => setDeliverySale(null)}
        />
      )}

      {returnReceipt !== null && (
        <DocumentModal
          key={`av-${returnReceipt.id}`}
          title={`Reçu d’avoir ${returnReceipt.number}`}
          filename={`${returnReceipt.number}.txt`}
          load={() => sales.returnTicket(returnReceipt.id)}
          onClose={() => setReturnReceipt(null)}
        />
      )}

      {voidSale !== null && (
        <VoidModal
          sale={voidSale}
          onClose={() => setVoidSale(null)}
          onVoided={() => {
            setVoidSale(null)
            setDetailId(null)
            salesView.refetch()
          }}
        />
      )}

      {returnSale !== null && (
        <ReturnModal
          sale={returnSale}
          activeBranchId={branch.id}
          onClose={() => setReturnSale(null)}
          onDone={() => {
            setReturnSale(null)
            setDetailId(null)
            salesView.refetch()
            returnsView.refetch()
          }}
        />
      )}
    </div>
  )
}

function SaleDetailModal({
  sale,
  loading,
  error,
  onRetry,
  onClose,
  mayVoid,
  mayReturn,
  activeBranchId,
  activeBranchName,
  onTicket,
  onDeliveryNote,
  onVoid,
  onReturn,
}: {
  sale: Sale | null
  loading: boolean
  error: string | null
  onRetry: () => void
  onClose: () => void
  mayVoid: boolean
  mayReturn: boolean
  activeBranchId: number
  activeBranchName: string
  onTicket: (sale: Sale) => void
  onDeliveryNote: (sale: Sale) => void
  onVoid: (sale: Sale) => void
  onReturn: (sale: Sale) => void
}) {
  const otherBranch = sale !== null && sale.branch !== activeBranchId
  const canVoid = sale !== null && mayVoid && sale.status === 'completed' && !otherBranch
  const canReturn = sale !== null && mayReturn && sale.status !== 'voided' && !otherBranch

  const voidTitle =
    sale === null
      ? 'Vente non chargée'
      : !mayVoid
        ? 'Permission « sale.void » requise'
        : otherBranch
          ? `Annulation impossible : la branche active doit être ${sale.branch_name}`
          : sale.status !== 'completed'
            ? `Seule une vente finalisée est annulable (statut : ${sale.status_label})`
            : 'Annuler la vente, réintégrer le stock et rembourser la caisse'

  const returnTitle =
    sale === null
      ? 'Vente non chargée'
      : !mayReturn
        ? 'Permission « return.manage » requise'
        : otherBranch
          ? `Retour impossible : la branche active doit être ${sale.branch_name}`
          : sale.status === 'voided'
            ? 'Une vente annulée ne peut pas être retournée (règle de la caisse)'
            : 'Créer un avoir pour tout ou partie des lignes'

  const lineColumns: Column<SaleLine>[] = [
    {
      key: 'item',
      label: 'Article',
      cell: (line) => (
        <div>
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{line.product_name}</p>
          <p className="font-mono text-[11px] text-slate-500">
            {line.sku} · {line.variant_name}
          </p>
        </div>
      ),
    },
    { key: 'quantity', label: 'Qté', align: 'right', cell: (line) => qtyOf(line.quantity) },
    { key: 'price', label: 'P.U.', align: 'right', cell: (line) => <Money value={line.unit_price} layout="inline" /> },
    {
      key: 'discount',
      label: 'Remise',
      align: 'right',
      cell: (line) => <span className={num(line.discount_total) > 0 ? 'text-amber-600' : 'text-slate-400'}><Money value={line.discount_total} layout="inline" /></span>,
    },
    {
      key: 'tax',
      label: 'TVA',
      align: 'right',
      cell: (line) => (
        <span className="text-xs text-slate-500">
          {qtyOf(line.tax_rate)} % · <Money value={line.tax_amount} layout="inline" />
        </span>
      ),
    },
    { key: 'total', label: 'Total ligne', align: 'right', cell: (line) => <span className="font-semibold"><Money value={line.line_total} layout="inline" /></span> },
    {
      key: 'returned',
      label: 'Retourné',
      align: 'right',
      cell: (line) =>
        num(line.returned_quantity) > 0 ? (
          <Badge tone="amber">
            {qtyOf(line.returned_quantity)} / {qtyOf(line.quantity)}
          </Badge>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        ),
    },
  ]

  const paymentColumns: Column<Payment>[] = [
    { key: 'method', label: 'Mode', cell: (p) => <Badge tone={p.method === 'credit' ? 'amber' : 'blue'}>{p.method_label}</Badge> },
    { key: 'amount', label: 'Montant', align: 'right', cell: (p) => <span className="font-semibold"><Money value={p.amount} layout="inline" /></span> },
    { key: 'tendered', label: 'Remis', align: 'right', cell: (p) => (p.tendered === null ? '—' : <Money value={p.tendered} layout="inline" />) },
    { key: 'change', label: 'Monnaie', align: 'right', cell: (p) => (p.change === null ? '—' : <Money value={p.change} layout="inline" />) },
    { key: 'reference', label: 'Référence', cell: (p) => <span className="text-xs text-slate-500">{p.reference || '—'}</span> },
    { key: 'card', label: 'Carte', align: 'center', cell: (p) => (p.card_last4 ? <span className="font-mono text-xs">•••• {p.card_last4}</span> : '—') },
  ]

  const totals: [string, ReactNode][] = sale
    ? [
        ['Sous-total', <Money value={sale.subtotal} layout="inline" />],
        ['Remises ligne', <Money value={sale.discount_total} layout="inline" />],
        ...(sale.discount_approval
          ? [['Remise approuvée par', `${sale.discount_approval.approver} (${num(sale.discount_approval.percent)} %)`] as [string, ReactNode]]
          : []),
        ['Remise fidélité', <Money value={sale.loyalty_discount} layout="inline" />],
        ['Total HT', <Money value={sale.total_without_tax} layout="inline" />],
        ['TVA', <Money value={sale.tax_total} layout="inline" />],
        ['Reste dû', <Money value={sale.balance_due} layout="inline" />],
      ]
    : []

  return (
    <Modal
      open
      title={sale ? `Vente ${sale.number}` : 'Détail de la vente'}
      width="max-w-3xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Fermer
          </Button>
          <Button variant="secondary" disabled={sale === null} onClick={() => sale !== null && onTicket(sale)} icon={<Icon path={icons.print} className="h-4 w-4" />}>
            Ticket
          </Button>
          <Button
            variant="secondary"
            disabled={sale === null}
            title="Quantités, SKU et lots à contrôler à la remise"
            onClick={() => sale !== null && onDeliveryNote(sale)}
            icon={<Icon path={icons.download} className="h-4 w-4" />}
          >
            Bon de livraison
          </Button>
          <Button variant="secondary" disabled={!canReturn} title={returnTitle} onClick={() => sale !== null && onReturn(sale)}>
            Retour
          </Button>
          <Button variant="danger" disabled={!canVoid} title={voidTitle} onClick={() => sale !== null && onVoid(sale)}>
            Annuler la vente
          </Button>
        </>
      }
    >
      {loading && <Skeleton rows={7} />}
      {!loading && sale === null && <ErrorState message={error ?? 'Vente indisponible.'} onRetry={onRetry} />}

      {sale !== null && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(sale.status)}>{sale.status_label}</Badge>
            <Badge tone="blue">{sale.branch_name}</Badge>
            <Badge tone="slate">{sale.cashier_name || 'caissier non précisé'}</Badge>
            <Badge tone="violet">{customerLabel(sale)}</Badge>
            <span className="ml-auto text-xs text-slate-500">{dateTimeLabel(sale.occurred_at || sale.created_at)} · {sale.currency}</span>
          </div>

          {sale.voided_at !== null && (
            <div className="rounded-2xl border border-rose-500/30 bg-rose-50 px-4 py-3 text-xs dark:bg-rose-500/10">
              <p className="font-bold text-rose-700 dark:text-rose-300">Vente annulée le {dateTimeLabel(sale.voided_at)}</p>
              <p className="mt-1 text-rose-600 dark:text-rose-200">Motif : {sale.void_reason || 'aucun motif consigné'}</p>
            </div>
          )}

          {otherBranch && (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
              Cette vente appartient à {sale.branch_name}, alors que la branche active est {activeBranchName}. Changez de
              branche dans l’en-tête pour l’annuler ou la retourner.
            </p>
          )}

          {sale.client_reference || sale.notes ? (
            <p className="text-xs text-slate-500">
              {sale.client_reference ? `Référence client : ${sale.client_reference} · ` : ''}
              {sale.notes || 'aucune note'}
            </p>
          ) : null}

          <section>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">
              Lignes ({sale.lines.length})
            </p>
            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
              <Table columns={lineColumns} rows={sale.lines} rowKey={(line) => line.id} empty={<Empty title="Aucune ligne" hint="Vente sans article consignée." />} />
            </div>
          </section>

          <section className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Totaux</p>
              {totals.map(([label, value]) => (
                <div key={label} className="flex justify-between py-0.5 text-xs">
                  <span className="text-slate-500">{label}</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-100">{value}</span>
                </div>
              ))}
              <hr className="my-2 border-dashed border-slate-300 dark:border-white/10" />
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-bold uppercase tracking-wide text-slate-500">Total TTC</span>
                <span className="text-xl font-extrabold text-slate-900 dark:text-white"><Money value={sale.grand_total} layout="inline" /></span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
                <Badge tone="slate">Réglé <Money value={sale.paid_total} layout="inline" /></Badge>
                <Badge tone={num(sale.credit_amount) > 0 ? 'amber' : 'slate'}>Crédit <Money value={sale.credit_amount} layout="inline" /></Badge>
                <Badge tone="violet">{plural(sale.points_earned, 'point gagné', 'points gagnés')}</Badge>
                {sale.points_redeemed > 0 && <Badge tone="blue">{plural(sale.points_redeemed, 'point utilisé', 'points utilisés')}</Badge>}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Paiements ({sale.payments.length})</p>
              {sale.payments.length === 0 ? (
                <p className="text-xs text-slate-500">Aucun paiement enregistré sur cette vente.</p>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-white/5">
                  {sale.payments.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 py-1.5 text-xs">
                      <span className="text-slate-600 dark:text-slate-300">
                        {p.method_label}
                        {p.operator ? ` · ${p.operator}` : ''}
                        {p.card_last4 ? ` · •••• ${p.card_last4}` : ''}
                      </span>
                      <span className="font-semibold text-slate-800 dark:text-slate-100"><Money value={p.amount} layout="inline" /></span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                Remis, monnaie rendue, référence et 4 derniers chiffres de carte figurent dans le détail des règlements.
              </p>
            </div>
          </section>

          <section>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Détail des règlements</p>
            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
              <Table columns={paymentColumns} rows={sale.payments} rowKey={(p) => p.id} empty={<Empty title="Aucun règlement" hint="La vente n’a reçu aucun paiement." />} />
            </div>
          </section>
        </div>
      )}
    </Modal>
  )
}

function TicketModal({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const view = useAsync(() => sales.ticket(sale.id), [sale.id])
  const ticket: SaleTicket | null = view.data
  const [printing, setPrinting] = useState(false)
  const [thermalBusy, setThermalBusy] = useState(false)
  const [thermalNotice, setThermalNotice] = useState('')

  async function printThermal() {
    if (!ticket) return
    setThermalBusy(true)
    setThermalNotice('')
    const outcome = await printEscPos(ticket.escpos_base64, sale.number)
    setThermalBusy(false)
    if (outcome.kind === 'printed') setThermalNotice('Ticket envoyé à l’imprimante thermique.')
    else if (outcome.kind === 'downloaded')
      setThermalNotice(`Imprimante non accessible : fichier ESC/POS enregistré (${outcome.fileName}).`)
  }

  return (
    <>
      <Modal
        open
        title={`Facture ${sale.number}`}
        width="max-w-2xl"
        onClose={onClose}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Fermer
            </Button>
            <Button
              variant="secondary"
              icon={<Icon path={icons.download} className="h-4 w-4" />}
              disabled={ticket === null}
              title={ticket === null ? 'Facture non chargée' : `Télécharger ${sale.number}.txt`}
              onClick={() => ticket !== null && downloadText(`${sale.number}.txt`, ticket.text)}
            >
              Ticket .txt
            </Button>
            {escPosSupported() && (
              <Button variant="secondary" disabled={ticket === null || thermalBusy} onClick={() => void printThermal()}>
                {thermalBusy ? 'Impression…' : 'Imprimante thermique'}
              </Button>
            )}
            <Button
              icon={<Icon path={icons.print} className="h-4 w-4" />}
              disabled={ticket === null}
              onClick={() => setPrinting(true)}
            >
              Imprimer la facture
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-[11px]">
            <Badge tone={statusTone(sale.status)}>{sale.status_label}</Badge>
            <Badge tone="blue">{sale.branch_name}</Badge>
            <Badge tone="slate">{sale.cashier_name || 'caissier'}</Badge>
          </div>
          {thermalNotice && (
            <p className="rounded-xl bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">
              {thermalNotice}
            </p>
          )}

          {view.loading && <Skeleton rows={9} />}
          {!view.loading && view.error && ticket === null && <ErrorState message={view.error} onRetry={view.refetch} />}

          {ticket !== null && (
            <div className="max-h-[65vh] overflow-auto rounded-xl border border-slate-200 bg-white dark:border-white/10">
              <InvoiceDocument payload={ticket.payload} />
            </div>
          )}
        </div>
      </Modal>

      {printing && ticket !== null && (
        <InvoicePrintOverlay
          payload={ticket.payload}
          allowTicket
          defaultFormat="ticket80"
          intro="Facture ou ticket — choisissez le format d’impression."
          onClose={() => setPrinting(false)}
        >
          <InvoiceDocument payload={ticket.payload} />
        </InvoicePrintOverlay>
      )}
    </>
  )
}

/** Aperçu texte d'un document client (bon de livraison, reçu d'avoir) avec téléchargement. */
function DocumentModal({
  title,
  filename,
  load,
  onClose,
}: {
  title: string
  filename: string
  load: () => Promise<PrintableDocument>
  onClose: () => void
}) {
  const view = useAsync(() => load(), [])
  const document = view.data
  const [thermalBusy, setThermalBusy] = useState(false)
  const [thermalNotice, setThermalNotice] = useState('')

  async function printThermal() {
    if (document === null) return
    setThermalBusy(true)
    setThermalNotice('')
    const outcome = await printEscPos(document.escpos_base64, filename.replace(/\.txt$/i, ''))
    setThermalBusy(false)
    if (outcome.kind === 'printed') setThermalNotice('Document envoyé à l’imprimante thermique.')
    else if (outcome.kind === 'downloaded')
      setThermalNotice(`Imprimante non accessible : fichier ESC/POS enregistré (${outcome.fileName}).`)
  }

  return (
    <Modal
      open
      title={title}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Fermer
          </Button>
          <Button
            variant="secondary"
            icon={<Icon path={icons.download} className="h-4 w-4" />}
            disabled={document === null}
            title={document === null ? 'Document non chargé' : `Télécharger ${filename}`}
            onClick={() => document !== null && downloadText(filename, document.text)}
          >
            Télécharger .txt
          </Button>
          {escPosSupported() && (
            <Button variant="secondary" disabled={document === null || thermalBusy} onClick={() => void printThermal()}>
              {thermalBusy ? 'Impression…' : 'Imprimante thermique'}
            </Button>
          )}
        </>
      }
    >
      {thermalNotice && (
        <p className="mb-3 rounded-xl bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">
          {thermalNotice}
        </p>
      )}
      {view.loading && <Skeleton rows={8} />}
      {!view.loading && view.error && document === null && <ErrorState message={view.error} onRetry={view.refetch} />}
      {document !== null && (
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-white/10 dark:bg-slate-950 dark:text-slate-100">
          {document.text}
        </pre>
      )}
    </Modal>
  )
}

function VoidModal({ sale, onClose, onVoided }: { sale: Sale; onClose: () => void; onVoided: () => void }) {
  const { mainText } = useDisplayCurrency()
  const [reason, setReason] = useState('')
  const [localError, setLocalError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const mut = useMutation(async (input: { reason: string }) => {
    try {
      return await sales.void(sale.id, input.reason)
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })

  function prepare() {
    if (sale.status !== 'completed') {
      setLocalError(`Statut « ${sale.status_label} » : la caisse n’annule que les ventes finalisées.`)
      return
    }
    if (reason.trim() === '') {
      setLocalError('La caisse refuse une annulation sans motif.')
      return
    }
    if (reason.trim().length > 255) {
      setLocalError('Le motif est limité à 255 caractères (VoidInputSerializer).')
      return
    }
    setLocalError('')
    setConfirmOpen(true)
  }

  return (
    <>
      <Modal
        open
        title={`Annuler la vente ${sale.number}`}
        width="max-w-lg"
        onClose={onClose}
        footer={
          <div className="flex w-full flex-col gap-3">
            <Field
              label="Motif d’annulation"
              required
              error={fieldErrors.reason ?? (localError || undefined)}
              hint="Obligatoire, inscrit au journal d’audit (255 caractères max)."
            >
              <Input
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value)
                  setLocalError('')
                }}
                placeholder="Ex. erreur de caisse — vente non réalisée"
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose}>
                Renoncer
              </Button>
              <Button variant="danger" disabled={mut.pending || reason.trim() === ''} onClick={prepare} icon={<Icon path={icons.alert} className="h-4 w-4" />}>
                Vérifier puis annuler
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="rounded-2xl border border-slate-200 px-4 py-3 dark:border-white/10">
            <p className="font-mono text-sm font-bold text-slate-800 dark:text-slate-100">{sale.number}</p>
            <p className="mt-1 text-slate-500">
              {sale.branch_name} · {customerLabel(sale)} · {dateTimeLabel(sale.occurred_at || sale.created_at)}
            </p>
            <p className="mt-1 font-semibold text-slate-700 dark:text-slate-200">
              {plural(sale.lines.length, 'ligne')} · <Money value={sale.grand_total} layout="inline" /> TTC · <Money value={sale.paid_total} layout="inline" /> réglés
            </p>
          </div>
          <div className="rounded-2xl bg-amber-500/10 px-4 py-3 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
            Cette annulation réintègre chaque ligne au stock, retire le montant des espèces de la séance de caisse et
            marque la vente « Annulée ». Rien n’est supprimé. Ici <Money value={sale.cash_total} layout="inline" /> ont été encaissés en
            espèces : si la séance d’origine est déjà clôturée, ouvrez une caisse avant d’annuler.
          </div>
          {sale.status !== 'completed' && (
            <p className="rounded-xl bg-rose-500/10 px-3 py-2 font-semibold text-rose-700 dark:text-rose-300">
              Vente « {sale.status_label} » : l’annulation est réservée aux ventes finalisées, et une vente comportant un
              retour ne peut pas être annulée.
            </p>
          )}
          {mut.error && <p className="shake text-xs font-semibold text-rose-600 dark:text-rose-400">{mut.error}</p>}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        danger
        title="Confirmer l’annulation"
        confirmLabel={mut.pending ? 'Envoi…' : 'Annuler la vente'}
        message={`Annuler ${sale.number} (${mainText(sale.grand_total)}) avec le motif « ${reason.trim()} » ? Stock réintégré, caisse débitée et écriture d’audit : opération irréversible et non rejouable hors-ligne.`}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          if (mut.pending) return
          void mut.run({ reason: reason.trim() }).then((ok) => {
            if (!ok) {
              setConfirmOpen(false)
              return
            }
            setConfirmOpen(false)
            onVoided()
          })
        }}
      />
    </>
  )
}

function ReturnModal({
  sale,
  activeBranchId,
  onClose,
  onDone,
}: {
  sale: Sale
  activeBranchId: number
  onClose: () => void
  onDone: () => void
}) {
  const { net } = useApp()
  const { mainText } = useDisplayCurrency()
  // Lecture fraîche : returned_quantity évolue à chaque avoir, on repart du serveur.
  const view = useAsync(() => sales.get(sale.id), [sale.id])
  const current = view.data ?? sale
  const lines = current.lines
  const refundMethods = [
    { value: 'credit', label: 'Crédit client (réduit la dette sans sortir d’espèces)' },
    ...REFUND_METHODS,
  ]

  const [selected, setSelected] = useState<Record<number, boolean>>({})
  const [quantities, setQuantities] = useState<Record<number, string>>({})
  const [reason, setReason] = useState('')
  const [restock, setRestock] = useState(true)
  const [refund, setRefund] = useState(false)
  const [method, setMethod] = useState(() =>
    Number(current.credit_amount || 0) > 0 && current.customer ? 'credit' : 'cash',
  )
  const [localError, setLocalError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [result, setResult] = useState<{ number: string; refund: string | null; queued: boolean } | null>(null)

  const selectedIds = lines.filter((line) => selected[line.id] === true)
  const invalidBranch = current.branch !== activeBranchId

  const create = useMutation(async (input: { reason: string }) => {
    try {
      const created = await sales.createReturn({
        sale: current.id,
        lines: selectedIds.map((line) => ({
          sale_line: line.id,
          quantity: parseDecimalInput((quantities[line.id] ?? '0').trim(), 3) ?? '0',
        })),
        reason: input.reason,
        restock,
        refund,
        refund_method: refund ? method : 'cash',
        idempotency_key: crypto.randomUUID(),
      })
      // Écart API : createReturn est typé « { id, number } » alors que le serveur renvoie un Return complet
      // (refund_amount, refund_method, lines…) et que la couche API peut répondre « { queued: true } » hors-ligne :
      // le montant remboursé est donc relu sur /sales-returns/ plutôt que deviné ici.
      const ack = created as { id?: number; number?: string; queued?: boolean }
      if (ack.queued === true) {
        setResult({ number: '', refund: null, queued: true })
        return
      }
      const rows = await sales.returns({ sale: current.id, ordering: '-created_at' })
      const row = rows.find((item) => item.id === ack.id)
      setResult({ number: ack.number ?? row?.number ?? '', refund: row?.refund_amount ?? null, queued: false })
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })

  function toggle(line: SaleLine) {
    setLocalError('')
    const next = selected[line.id] !== true
    setSelected((prev) => ({ ...prev, [line.id]: next }))
    if (next && quantities[line.id] === undefined) {
      setQuantities((prev) => ({ ...prev, [line.id]: String(returnable(line)) }))
    }
  }

  function validate() {
    if (reason.trim() === '') return 'Un retour client exige un motif (règle de la caisse).'
    if (reason.trim().length > 255) return 'Motif limité à 255 caractères.'
    if (selectedIds.length === 0) return 'Sélectionnez au moins une ligne à retourner.'
    const bad = selectedIds.find((line) => {
      const parsed = parseDecimalInput((quantities[line.id] ?? '').trim(), 3)
      if (parsed === null || !(Number(parsed) > 0) || Number(parsed) > returnable(line)) return true
      return false
    })
    if (bad) {
      const parsed = parseDecimalInput((quantities[bad.id] ?? '').trim(), 3)
      return parsed === null
        ? `${bad.sku} : quantité invalide (format Excel, 3 décimales max, ex. 1 ou 0.500).`
        : `${bad.sku} : quantité entre 0 et ${qtyOf(returnable(bad))} (retournable).`
    }
    return ''
  }

  function submit() {
    const message = validate()
    setLocalError(message)
    if (message !== '') return
    setConfirmOpen(true)
  }

  // Seules des UNITÉS sont agrégées ici (lecture seule) : le montant du avoir est produit par le serveur.
  const selectedUnits = selectedIds.reduce((sum, line) => {
    const parsed = parseDecimalInput((quantities[line.id] ?? '0').trim(), 3)
    return sum + (parsed === null ? 0 : Number(parsed))
  }, 0)

  return (
    <>
    <Modal
      open
      title={`Retour sur ${current.number}`}
      width="max-w-2xl"
      onClose={onClose}
      footer={
        result !== null ? (
          <Button variant="secondary" onClick={onDone}>
            Fermer et recharger la liste
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={create.pending}>
              Renoncer
            </Button>
            <Button
              variant="danger"
              onClick={submit}
              disabled={create.pending || view.loading || invalidBranch || selectedIds.length === 0}
              title={invalidBranch ? `Retour impossible : la branche active doit être ${current.branch_name}` : undefined}
              icon={<Icon path={icons.transfer} className="h-4 w-4" />}
            >
              {create.pending ? 'Envoi…' : 'Créer l’avoir'}
            </Button>
          </>
        )
      }
    >
      {result !== null ? (
        <div className="space-y-3 text-xs">
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-50 px-4 py-3 dark:bg-emerald-500/10">
            <p className="font-bold text-emerald-700 dark:text-emerald-300">
              {result.queued ? 'Retour mis en file hors-ligne' : `Avoir ${result.number} enregistré`}
            </p>
            <p className="mt-1 text-emerald-700 dark:text-emerald-300">
              {result.queued
                ? 'Gardé sur ce poste : le numéro d’avoir et le montant remboursé s’afficheront dès que la caisse répondra.'
                : `Remboursement : ${result.refund === null ? 'montant pas encore relu' : mainText(result.refund)}${refund ? ` par ${refundMethods.find((m) => m.value === method)?.label ?? method}` : ' (aucun remboursement demandé)'}.`}
            </p>
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            La caisse a recalculé {restock ? 'le retour en stock, ' : ''}les quantités rapportées et le statut de la vente
            (« partiellement retournée » ou « entièrement retournée »).
          </p>
        </div>
      ) : view.loading ? (
        <Skeleton rows={6} />
      ) : (
        <div className="space-y-4">
          {view.error && <ErrorState message={view.error} onRetry={view.refetch} />}

          <Field label="Motif du retour" required error={fieldErrors.reason} hint="Obligatoire, 255 caractères maximum, journalisé.">
            <Input
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                setLocalError('')
              }}
              placeholder="Ex. article défectueux rendu au guichet"
            />
          </Field>

          <section className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
            <p className="mb-3 text-[11px] font-bold uppercase tracking-wide text-slate-400">
              Lignes retournables ({lines.length})
            </p>
            {lines.length === 0 ? (
              <p className="text-xs text-slate-500">Cette vente ne contient aucune ligne.</p>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-white/5">
                {lines.map((line) => {
                  const max = returnable(line)
                  const checked = selected[line.id] === true
                  const value = quantities[line.id] ?? String(max)
                  return (
                    <li key={line.id} className="flex flex-wrap items-center gap-3 py-2 text-xs">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={max <= 0}
                        onChange={() => toggle(line)}
                        className="h-4 w-4 accent-brand-600"
                        title={max <= 0 ? 'Toutes les unités sont déjà retournées' : 'Inclure cette ligne'}
                      />
                      <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">
                        {line.product_name} · {line.variant_name}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{line.sku}</span>
                      <Badge tone={max <= 0 ? 'red' : 'slate'}>{plural(num(max), 'retournable')}</Badge>
                      <div className="w-20">
                        <Input
                          value={value}
                          inputMode="decimal"
                          disabled={!checked}
                          onChange={(e) => setQuantities((prev) => ({ ...prev, [line.id]: e.target.value }))}
                        />
                      </div>
                      <span className="w-24 text-right text-[11px] text-slate-500"><Money value={line.unit_price} layout="inline" /> / u</span>
                    </li>
                  )
                })}
              </ul>
            )}
            {selectedIds.length > 0 && (
              <p className="mt-3 text-[11px] text-slate-500">
                {plural(selectedUnits, 'unité')} sur {plural(selectedIds.length, 'ligne sélectionnée', 'lignes sélectionnées')}. Le montant de l’avoir et
                l’éventuel remboursement sont recalculés au prorata des lignes retenues.
              </p>
            )}
          </section>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-start gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-white/10">
              <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
              <span>
                <span className="block font-semibold text-slate-700 dark:text-slate-200">Réintégrer en stock</span>
                <span className="text-[11px] text-slate-500">Les articles suivis en stock reviennent en inventaire ; les services sont ignorés.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-white/10">
              <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
              <span>
                <span className="block font-semibold text-slate-700 dark:text-slate-200">Rembourser le client</span>
                <span className="text-[11px] text-slate-500">Sans caisse ouverte, un remboursement espèces est refusé par la caisse.</span>
              </span>
            </label>
          </div>

          {refund && (
            <Field label="Mode de remboursement" required error={fieldErrors.refund_method} hint="« Crédit client » réduit la dette du client sans toucher au tiroir ; les autres modes font sortir des fonds.">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {refundMethods.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          {net !== 'online' && (
            <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
              Ce retour est gardé sur ce poste et sera enregistré dès que la connexion revient. Le remboursement espèces ne
              sera donc validé qu’à ce moment-là.
            </p>
          )}

          {localError !== '' && (
            <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">{localError}</p>
          )}
          {create.error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{create.error}</p>}
        </div>
      )}
    </Modal>

      <ConfirmDialog
        open={confirmOpen}
        danger
        title="Confirmer le retour client"
        confirmLabel={create.pending ? 'Envoi…' : 'Créer l’avoir'}
        message={`Enregistrer un avoir de ${plural(selectedUnits, 'unité')} sur ${plural(selectedIds.length, 'ligne')} pour ${current.number} (${current.branch_name}) ? Motif : « ${reason.trim()} ».${restock ? ' Les produits réintégreront le stock.' : ' Aucune réintégration de stock.'}${refund ? ` Remboursement demandé par ${refundMethods.find((m) => m.value === method)?.label ?? method}.` : ' Aucun remboursement demandé.'} Montant de l’avoir et statut final recalculés par la caisse.`}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          if (create.pending) return
          // En cas d’échec la confirmation se ferme et l’erreur serveur reste lisible dans le modal de retour.
          void create.run({ reason: reason.trim() }).then(() => setConfirmOpen(false))
        }}
      />
    </>
  )
}
