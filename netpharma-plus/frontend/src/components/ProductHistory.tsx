import { useState } from 'react'
import { Badge, Button, Empty, ErrorState, Input, Select, Skeleton, Stat, Table, cx } from './ui'
import type { Column } from './ui'
import { products } from '../api/resources'
import { useAsync } from '../api/useAsync'
import type { ProductHistoryLot, ProductHistoryMovement } from '../api/types'
import { dateTimeLabel, monthYearLabel, qtyOf } from '../lib/format'
import { useDisplayCurrency } from '../lib/displayCurrency'

const PAGE_SIZE = 25

const NATURES = [
  { value: 'sale', label: 'Ventes' },
  { value: 'sale_reversal', label: 'Annulations de vente' },
  { value: 'return_in', label: 'Retours client' },
  { value: 'purchase_in', label: 'Réceptions achat' },
  { value: 'initial', label: 'Stocks initiaux' },
  { value: 'transfer_in', label: 'Transferts reçus' },
  { value: 'transfer_out', label: 'Transferts expédiés' },
  { value: 'inventory_gain', label: 'Gains d’inventaire' },
  { value: 'inventory_loss', label: 'Pertes d’inventaire' },
  { value: 'adjustment', label: 'Ajustements' },
  { value: 'return_out', label: 'Retours fournisseur' },
  { value: 'internal_consumption', label: 'Consommation interne' },
]

function lotTone(state: ProductHistoryLot['state']): 'red' | 'amber' | 'green' | 'slate' {
  if (state === 'expired') return 'red'
  if (state === 'soon') return 'amber'
  if (state === 'empty') return 'slate'
  return 'green'
}

function lotStateLabel(lot: ProductHistoryLot): string {
  if (lot.state === 'empty') return 'Épuisé'
  if (lot.state === 'expired') return lot.days_to_expiry === null ? 'Expiré' : `Expiré depuis ${Math.abs(lot.days_to_expiry)} j`
  if (lot.state === 'soon') return lot.days_to_expiry === null ? 'Bientôt' : `Dans ${lot.days_to_expiry} j`
  return 'Valide'
}

function expiryLabel(value: string | null): string {
  return value ? monthYearLabel(value) : 'sans date'
}

function natureTone(movement: ProductHistoryMovement): 'blue' | 'amber' | 'violet' | 'green' | 'slate' {
  if (movement.kind === 'sale') return 'blue'
  if (movement.kind === 'return') return 'amber'
  if (movement.kind === 'transfer') return 'violet'
  if (movement.kind === 'purchase' || movement.kind === 'arrival') return 'green'
  return 'slate'
}

export function ProductHistoryView({ productId }: { productId: number }) {
  const { mainText } = useDisplayCurrency()
  const [variant, setVariant] = useState('')
  const [nature, setNature] = useState('')
  const [lot, setLot] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)

  const view = useAsync(
    () =>
      products.history(productId, {
        variant: variant ? Number(variant) : undefined,
        nature: nature || undefined,
        lot: lot || undefined,
        date_from: from || undefined,
        date_to: to || undefined,
        page,
        page_size: PAGE_SIZE,
      }),
    [productId, variant, nature, lot, from, to, page],
    productId > 0,
  )

  const data = view.data
  const filtered = Boolean(variant || nature || lot || from || to)
  const pages = data ? Math.max(1, Math.ceil(data.movements.total / data.movements.page_size)) : 1

  function reset() {
    setVariant('')
    setNature('')
    setLot('')
    setFrom('')
    setTo('')
    setPage(1)
  }

  const lotColumns: Column<ProductHistoryLot>[] = [
    {
      key: 'code',
      label: 'Lot',
      cell: (l) => (
        <div>
          <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{l.code || '—'}</p>
          <p className="font-mono text-[10px] text-slate-500">{l.sku}</p>
        </div>
      ),
    },
    { key: 'variant', label: 'Variante', cell: (l) => <span className="text-xs">{l.variant_name}</span> },
    {
      key: 'expiry',
      label: 'Péremption',
      cell: (l) => (
        <div>
          <p className="font-mono text-xs">{expiryLabel(l.expiry_date)}</p>
          {l.days_to_expiry !== null && <p className="text-[10px] text-slate-500">{lotStateLabel(l)}</p>}
        </div>
      ),
    },
    { key: 'state', label: 'État', cell: (l) => <Badge tone={lotTone(l.state)}>{l.state === 'ok' ? 'Valide' : lotStateLabel(l)}</Badge> },
    { key: 'qty', label: 'Quantité', align: 'right', cell: (l) => (l.quantity === null ? '—' : <span className="font-semibold">{qtyOf(l.quantity)}</span>) },
    { key: 'supplier', label: 'Réf. fournisseur', cell: (l) => <span className="text-xs text-slate-500">{l.supplier_reference || '—'}</span> },
  ]

  const journalColumns: Column<ProductHistoryMovement>[] = [
    {
      key: 'date',
      label: 'Date',
      cell: (m) => <span className="whitespace-nowrap text-xs text-slate-500">{dateTimeLabel(m.created_at)}</span>,
    },
    {
      key: 'nature',
      label: 'Nature',
      cell: (m) => (
        <div>
          <Badge tone={natureTone(m)}>{m.movement_type_label}</Badge>
          {m.reason && <p className="mt-1 max-w-[160px] text-[10px] text-slate-500">{m.reason}</p>}
        </div>
      ),
    },
    {
      key: 'document',
      label: 'Document',
      cell: (m) => (
        <div className="min-w-[130px]">
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
            {m.label}
            {m.sale_status === 'voided' && <span className="ml-1 text-rose-600">(annulée)</span>}
          </p>
          {m.customer_name && <p className="text-[11px] text-slate-500">{m.customer_name}</p>}
          {m.supplier_name && <p className="text-[11px] text-slate-500">{m.supplier_name}</p>}
          {m.number && m.number !== m.label && <p className="font-mono text-[10px] text-slate-500">{m.number}</p>}
          {m.variant_name && <p className="text-[10px] text-slate-400">{m.variant_name}</p>}
        </div>
      ),
    },
    {
      key: 'lot',
      label: 'Lot · Péremption',
      cell: (m) => (
        <div>
          <p className="font-mono text-xs">{m.lot_code || '—'}</p>
          {m.lot_expiry_date && <p className="font-mono text-[10px] text-slate-500">{monthYearLabel(m.lot_expiry_date)}</p>}
        </div>
      ),
    },
    {
      key: 'qty',
      label: 'Quantité',
      align: 'right',
      cell: (m) =>
        m.quantity === null ? (
          '—'
        ) : (
          <span className={cx('whitespace-nowrap font-bold', Number(m.quantity) < 0 ? 'text-rose-600' : 'text-emerald-600')}>
            {Number(m.quantity) > 0 ? '+' : ''}
            {qtyOf(m.quantity)}
          </span>
        ),
    },
    { key: 'balance', label: 'Solde après', align: 'right', cell: (m) => (m.balance_after === null ? '—' : qtyOf(m.balance_after)) },
    { key: 'author', label: 'Auteur', cell: (m) => <span className="text-xs text-slate-500">{m.created_by_name || '—'}</span> },
  ]

  if (view.loading && !data) return <Skeleton rows={6} />
  if (view.error && !data) return <ErrorState message={view.error} onRetry={view.refetch} />
  if (!data) return <Empty title="Historique indisponible" hint="Aucun mouvement n’a pu être chargé." />

  const { summary } = data

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Badge tone="slate">{data.perimetre.branch_name} · {data.perimetre.branch_code}</Badge>
        <span>{data.product.name}</span>
        <span>· {data.today}</span>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Stock actuel"
          value={summary.stock_quantity === null ? '—' : qtyOf(summary.stock_quantity)}
          caption={summary.stock_value === null ? 'Valeur masquée' : `Valeur au coût : ${mainText(summary.stock_value)}`}
        />
        <Stat
          label="Total vendu"
          value={summary.total_sold === null ? '—' : qtyOf(summary.total_sold)}
          caption={`${summary.sale_count} vente${summary.sale_count > 1 ? 's' : ''} sur ce point de vente`}
        />
        <Stat
          label="Dernier arrivé"
          value={summary.last_arrival ? (summary.last_arrival.quantity === null ? '—' : `+${qtyOf(summary.last_arrival.quantity)}`) : 'Aucun'}
          caption={
            summary.last_arrival
              ? `${summary.last_arrival.movement_type_label} · ${dateTimeLabel(summary.last_arrival.created_at)}${
                  summary.last_arrival.lot_code ? ` · Lot ${summary.last_arrival.lot_code}` : ''
                }${summary.last_arrival.lot_expiry_date ? ` · ${monthYearLabel(summary.last_arrival.lot_expiry_date)}` : ''}${
                  summary.last_arrival.supplier_name ? ` · ${summary.last_arrival.supplier_name}` : ''
                }`
              : 'Aucune entrée enregistrée'
          }
        />
        <Stat
          label="Dernière vente"
          value={summary.last_sale ? `${summary.last_sale.number}` : 'Aucune'}
          caption={
            summary.last_sale
              ? `${dateTimeLabel(summary.last_sale.occurred_at)} · ${summary.last_sale.quantity === null ? '—' : qtyOf(summary.last_sale.quantity)} unité(s)${
                  summary.last_sale.customer_name ? ` · ${summary.last_sale.customer_name}` : ''
                }`
              : 'Aucune vente enregistrée'
          }
        />
      </div>

      {(summary.lots_expired > 0 || summary.lots_soon > 0 || summary.next_expiry) && (
        <div className="flex flex-wrap items-center gap-2 border border-line px-3 py-2 text-xs dark:border-white/10">
          <span className="font-bold uppercase tracking-wide text-slate-500">Péremptions</span>
          {summary.lots_expired > 0 && <Badge tone="red">{summary.lots_expired} lot(s) expiré(s)</Badge>}
          {summary.lots_soon > 0 && <Badge tone="amber">{summary.lots_soon} lot(s) bientôt périmé(s)</Badge>}
          {summary.next_expiry && (
            <span className="text-slate-600 dark:text-slate-300">
              Prochaine : Lot {summary.next_expiry.code} · {expiryLabel(summary.next_expiry.expiry_date)}
              {summary.next_expiry.quantity !== null ? ` · ${qtyOf(summary.next_expiry.quantity)} restant(s)` : ''}
            </span>
          )}
          {summary.lots_count === 0 && <span className="text-slate-500">Aucun lot actif pour ce produit.</span>}
        </div>
      )}

      {data.lots.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Lots ({data.lots.length})</p>
          <div className="border border-line dark:border-white/10">
            <Table columns={lotColumns} rows={data.lots} rowKey={(l) => l.id} />
          </div>
        </div>
      )}

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-400">
            Journal des mouvements ({data.movements.total})
          </p>
          {filtered && (
            <Button size="sm" variant="ghost" onClick={reset}>
              Réinitialiser les filtres
            </Button>
          )}
        </div>
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {data.variants.length > 1 && (
            <Select
              value={variant}
              onChange={(e) => {
                setVariant(e.target.value)
                setPage(1)
              }}
              className="text-xs"
              aria-label="Variante"
            >
              <option value="">Toutes les variantes</option>
              {data.variants.map((v) => (
                <option key={v.id} value={String(v.id)}>
                  {v.name} ({v.sku})
                </option>
              ))}
            </Select>
          )}
          <Select
            value={nature}
            onChange={(e) => {
              setNature(e.target.value)
              setPage(1)
            }}
            className="text-xs"
            aria-label="Nature du mouvement"
          >
            <option value="">Toutes natures</option>
            {NATURES.map((n) => (
              <option key={n.value} value={n.value}>
                {n.label}
              </option>
            ))}
          </Select>
          <Select
            value={lot}
            onChange={(e) => {
              setLot(e.target.value)
              setPage(1)
            }}
            className="text-xs"
            aria-label="Lot"
          >
            <option value="">Tous les lots</option>
            {data.lots.map((l) => (
              <option key={l.id} value={l.code}>
                {l.code} · {expiryLabel(l.expiry_date)}
              </option>
            ))}
          </Select>
          <Input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              setPage(1)
            }}
            className="text-xs"
            aria-label="Du"
            title="Du"
          />
          <Input
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value)
              setPage(1)
            }}
            className="text-xs"
            aria-label="Au"
            title="Au"
          />
        </div>

        {view.error && <p className="mb-2 text-xs font-semibold text-rose-600">{view.error}</p>}

        <div className="border border-line dark:border-white/10">
          <Table
            columns={journalColumns}
            rows={data.movements.results}
            rowKey={(m) => m.id}
            empty={
              <Empty
                title={filtered ? 'Aucun mouvement pour ces filtres' : 'Aucun mouvement de stock'}
                hint={filtered ? 'Élargissez la période ou retirez un filtre.' : 'Les ventes, arrivées et retours apparaîtront ici.'}
              />
            }
          />
        </div>

        {data.movements.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 py-2 text-xs text-slate-500">
            <span>
              Page {data.movements.page} sur {pages} · {data.movements.total} mouvement(s)
            </span>
            <div className="flex gap-1">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                ← Précédent
              </Button>
              <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Suivant →
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
