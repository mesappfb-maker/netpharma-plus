import { useState } from 'react'
import type { ReactNode } from 'react'
import { Badge, Button, Card, Empty, ErrorState, Icon, Input, Modal, Select, Skeleton, Stat, cx, icons } from '../components/ui'
import { BarChart, Donut, ProgressRow } from '../components/Charts'
import { useApp } from '../components/AppShell'
import { ApiError } from '../api/client'
import { platform, sales, stock } from '../api/resources'
import { useAsync } from '../api/useAsync'
import type { Sale, SaleStatus } from '../api/types'
import { dateTimeLabel, num, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'
import { useDisplayCurrency } from '../lib/displayCurrency'

const PIE = ['#0f5f57', '#2a8f83', '#7fb8ae', '#c9a15d', '#8a5a44', '#6b7a76']

const STATUSES: { value: SaleStatus; label: string }[] = [
  { value: 'completed', label: 'Terminée' },
  { value: 'partially_returned', label: 'Retour partiel' },
  { value: 'returned', label: 'Retournée' },
  { value: 'voided', label: 'Annulée' },
]

function statusTone(status: SaleStatus): 'green' | 'red' | 'amber' {
  return status === 'completed' ? 'green' : status === 'voided' ? 'red' : 'amber'
}

/** Fenêtre glissante en dates ISO (YYYY-MM-DD) ; le serveur filtre sur la date de création. */
function isoDay(offsetDays: number) {
  const d = new Date()
  d.setDate(d.getDate() - offsetDays)
  return d.toISOString().slice(0, 10)
}

export default function Reports() {
  const { branch, user, can } = useApp()
  const { mainText } = useDisplayCurrency()
  const allowed = can('report.view')
  // `report.view` ouvre l'écran ; chaque bloc reste soumis à sa propre permission :
  // - `report.financial` pour les KPIs, graphiques, performance et meilleures ventes ;
  // - `product.cost` pour la colonne coût et la valorisation ;
  // - `stock.quantity` + `stock.view` pour interroger /inventory/stocks/valuation/ ;
  // - `sale.view` pour la liste des ventes (le serveur la refuse sans).
  const canFinancial = can('report.financial')
  const canCost = can('product.cost')
  const canQuantity = can('stock.quantity')
  const canStockView = can('stock.view')
  const canSaleView = can('sale.view')
  const showValuation = allowed && canCost && canQuantity && canStockView
  const [period, setPeriod] = useState('7')
  const [dateFrom, setDateFrom] = useState(isoDay(6))
  const [dateTo, setDateTo] = useState(isoDay(0))
  const [branchFilter, setBranchFilter] = useState('all')
  const [status, setStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')

  const from = period === '7' ? isoDay(6) : period === '30' ? isoDay(29) : dateFrom
  const to = period === 'custom' ? dateTo : isoDay(0)

  const summary = useAsync(() => platform.dashboard(), [branch?.id], allowed)
  const rows = useAsync(
    () =>
      sales.list({
        search: search || undefined,
        ordering: '-created_at',
        branch: branchFilter === 'all' ? undefined : Number(branchFilter),
        status: status === 'all' ? undefined : status,
        date_from: from || undefined,
        date_to: to || undefined,
      }),
    [from, to, branchFilter, status, search, allowed, canSaleView],
    allowed && canSaleView,
  )
  const valuation = useAsync(() => stock.valuation(branch?.id), [branch?.id], showValuation)
  const detail = useAsync(() => sales.get(selected ?? 0), [selected], selected !== null && canSaleView)

  const k = summary.data?.kpis
  const analytics = summary.data?.sales
  const series = (analytics?.series ?? []).map((d) => ({ label: d.label, value: num(d.total) }))
  const seriesTotal = series.reduce((s, d) => s + d.value, 0)
  const seriesTickets = (analytics?.series ?? []).reduce((s, d) => s + d.count, 0)
  const mixTotal = (analytics?.payment_mix ?? []).reduce((s, p) => s + num(p.amount), 0)
  const perfMax = Math.max(...(analytics?.branch_performance ?? []).map((b) => num(b.total)), 1)
  const saleRows = rows.data ?? []

  // Export CSV serveur : mêmes filtres que la liste, périmètre et neutralisation des formules
  // appliqués côté Django (CSVExportMixin) sans dépendre des lignes déjà chargées à l'écran.
  async function exportCsv() {
    if (exporting) return
    setExporting(true)
    setExportError('')
    try {
      await sales.exportCsv({
        search: search || undefined,
        ordering: '-created_at',
        branch: branchFilter === 'all' ? undefined : Number(branchFilter),
        status: status === 'all' ? undefined : status,
        date_from: from || undefined,
        date_to: to || undefined,
      })
    } catch (cause) {
      setExportError(cause instanceof ApiError ? cause.message : 'Export CSV impossible.')
    } finally {
      setExporting(false)
    }
  }

  if (!allowed) {
    return (
      <Card title="Rapports & analyses" subtitle="Accès restreint">
        <Empty title="Accès refusé" hint="La permission « Consulter les rapports » est requise pour afficher ces données." />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <Card
        title="Rapports & analyses"
        subtitle={
          user?.is_super_admin
            ? branch
              ? `Agrégé groupe · vue branche ${branch.name} (${branch.code})`
              : 'Agrégé sur toutes les branches du groupe'
            : 'Restreint aux branches de votre périmètre'
        }
        action={
          summary.loading ? (
            <Badge tone="blue">Chargement…</Badge>
          ) : summary.error && !summary.data ? (
            <Badge tone="red">Chiffres non à jour</Badge>
          ) : (
            <Badge tone="green">Chiffres à jour</Badge>
          )
        }
      >
        <div className="flex flex-wrap items-end gap-3 px-5 py-4">
          <label className="w-40">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Période</span>
            <Select value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="7">7 derniers jours</option>
              <option value="30">30 derniers jours</option>
              <option value="custom">Dates personnalisées</option>
            </Select>
          </label>
          {period === 'custom' && (
            <>
              <label className="w-40">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Du</span>
                <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
              </label>
              <label className="w-40">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Au</span>
                <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
              </label>
            </>
          )}
          <label className="w-44">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Branche</span>
            <Select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)}>
              <option value="all">Toutes</option>
              {(user?.branches ?? []).map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="w-40">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Statut</span>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">Tous</option>
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="min-w-[200px] flex-1">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600 dark:text-slate-300">Recherche</span>
            <Input placeholder="N° ticket, client, note…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
        </div>
      </Card>

      {/* KPIs du jour servis par /dashboard/summary/ */}
      {!canFinancial ? (
        <Card title="Synthèse du jour">
          <Empty
            title="Indicateurs financiers masqués"
            hint="La permission « Voir le chiffre d'affaires global, les marges et les rapports financiers » est requise pour afficher le chiffre d'affaires, les encaissements, les dépenses et les créances."
          />
        </Card>
      ) : summary.error && !summary.data ? (
        <Card>
          <ErrorState message={summary.error} onRetry={summary.refetch} />
        </Card>
      ) : !summary.data ? (
        <Card title="Synthèse du jour">
          <Skeleton rows={2} />
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          <Stat label="CA du jour" value={<Money value={k!.sales_today} />} tone="blue" icon={<Icon path={icons.cash} className="h-5 w-5" />} />
          <Stat
            label="Tickets du jour"
            value={`${k!.sales_count_today}`}
            tone="violet"
            icon={<Icon path={icons.pos} className="h-5 w-5" />}
          />
          <Stat label="Espèces encaissées" value={<Money value={k!.cash_today} />} tone="green" icon={<Icon path={icons.check} className="h-5 w-5" />} />
          <Stat label="Dépenses du jour" value={<Money value={k!.expenses_today} />} tone="amber" icon={<Icon path={icons.minus} className="h-5 w-5" />} />
          <Stat label="Créances clients" value={plural(k!.debtors, 'client')} tone="rose" icon={<Icon path={icons.users} className="h-5 w-5" />} />
          <Stat label="Caisses ouvertes" value={`${k!.open_sessions}`} tone="blue" icon={<Icon path={icons.clock} className="h-5 w-5" />} />
        </div>
      )}

      {canFinancial && (
        <>
          <div className="grid gap-4 xl:grid-cols-3">
            <Card title="Ventes par jour" subtitle="7 derniers jours" className="xl:col-span-2" action={<Badge tone="blue">7 j</Badge>}>
              <div className="px-4 pb-2 pt-4">
                {seriesTotal > 0 ? (
                  <BarChart data={series} height={180} formatter={(v) => mainText(v)} />
                ) : (
                  <Empty title="Aucune vente sur 7 jours" hint="Les encaissements apparaissent dès la première vente." />
                )}
              </div>
              <div className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-white/5">
                Cumul 7 jours : <span className="font-semibold text-slate-700 dark:text-slate-200"><Money value={seriesTotal} layout="inline" /></span> · panier moyen{' '}
                <span className="font-semibold text-slate-700 dark:text-slate-200"><Money value={Math.round(seriesTotal / (seriesTickets || 1))} layout="inline" /></span>
              </div>
            </Card>

            <Card title="Répartition des paiements" subtitle="Encaissements des 7 derniers jours">
              <div className="p-5">
                {mixTotal > 0 ? (
                  <Donut
                    data={(analytics?.payment_mix ?? []).map((p, i) => ({
                      label: p.label,
                      value: Math.round((num(p.amount) / mixTotal) * 100),
                      color: PIE[i % PIE.length],
                    }))}
                    center="Encaissements"
                  />
                ) : (
                  <Empty title="Aucun paiement" hint="Ce graphique se remplit dès la première vente." />
                )}
              </div>
            </Card>
          </div>

          <Card title="Performance par branche" subtitle="30 derniers jours, toutes branches">
            <div className="px-5 py-3">
              {(analytics?.branch_performance ?? []).length ? (
                analytics!.branch_performance.map((b) => (
                  <ProgressRow
                    key={b.branch}
                    label={b.name}
                    sub={<><Money value={b.total} layout="inline" /> · {plural(b.count, 'vente')}</>}
                    value={num(b.total)}
                    max={perfMax}
                    tone={b.branch === branch?.id ? 'brand' : 'emerald'}
                  />
                ))
              ) : (
                <Empty title="Aucune vente sur 30 jours" hint="Les branches apparaissent dès qu'elles encaissent." />
              )}
            </div>
          </Card>
        </>
      )}

      {canSaleView && (
      <Card
        title="Ventes détaillées"
        subtitle={`${saleRows.length} ticket${saleRows.length > 1 ? 's' : ''} sur la période filtrée · clic sur une ligne pour le détail`}
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { value: '7', label: '7 jours' },
              { value: '30', label: '30 jours' },
              { value: 'custom', label: 'Personnalisé' },
            ].map((chip) => (
              <button
                key={chip.value}
                type="button"
                onClick={() => setPeriod(chip.value)}
                className={cx(
                  'border px-2 py-1 text-[11px] font-bold transition',
                  period === chip.value
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : 'border-slate-300 bg-white text-slate-600 hover:border-teal-700 hover:text-teal-800 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300',
                )}
              >
                {chip.label}
              </button>
            ))}
            {period === 'custom' && (
              <>
                <Input
                  type="date"
                  value={dateFrom}
                  max={dateTo || undefined}
                  onChange={(e) => setDateFrom(e.target.value)}
                  aria-label="Date de début"
                  className="h-7 w-32 px-1.5 py-0.5 text-[11px]"
                />
                <span className="text-[11px] text-slate-400">au</span>
                <Input
                  type="date"
                  value={dateTo}
                  min={dateFrom || undefined}
                  onChange={(e) => setDateTo(e.target.value)}
                  aria-label="Date de fin"
                  className="h-7 w-32 px-1.5 py-0.5 text-[11px]"
                />
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={exporting}
              icon={<Icon path={icons.download} className="h-4 w-4" />}
              onClick={() => void exportCsv()}
            >
              {exporting ? 'Export…' : 'Exporter CSV'}
            </Button>
            {exportError && <span className="text-[11px] font-semibold text-rose-600">{exportError}</span>}
          </div>
        }
      >
        <div className="border-t border-slate-200 dark:border-white/10">
          {rows.error && !rows.data ? (
            <ErrorState message={rows.error} onRetry={rows.refetch} />
          ) : rows.loading && saleRows.length === 0 ? (
            <div className="p-4">
              <Skeleton rows={6} />
            </div>
          ) : saleRows.length === 0 ? (
            <div className="p-4">
              <Empty title="Aucune vente" hint="Ajustez les filtres de période ou de branche." />
            </div>
          ) : (
            <div className="max-h-[calc(100vh-17rem)] min-h-[200px] overflow-auto">
              <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                    {['Ticket', 'Date', 'Branche', 'Caissier', 'Total', 'Payé', 'Statut'].map((label, index) => (
                      <th
                        key={label}
                        className={cx(
                          'border-b border-l border-teal-950/40 px-2 py-1.5',
                          (index === 4 || index === 5) && 'text-right',
                        )}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {saleRows.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => setSelected(r.id)}
                      className="cursor-pointer border-b border-slate-200 odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60 dark:hover:bg-teal-950/40"
                    >
                      <td className="whitespace-nowrap px-2 py-1 font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                        {r.number}
                      </td>
                      <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-[11px] text-slate-500 dark:border-white/5">
                        {dateTimeLabel(r.created_at)}
                      </td>
                      <td className="border-l border-slate-100 px-2 py-1 dark:border-white/5">{r.branch_name}</td>
                      <td className="border-l border-slate-100 px-2 py-1 dark:border-white/5">{r.cashier_name || '—'}</td>
                      <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-right font-mono font-semibold text-slate-900 dark:border-white/5 dark:text-slate-50">
                        <Money value={r.grand_total} />
                      </td>
                      <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-right font-mono text-slate-600 dark:border-white/5 dark:text-slate-300">
                        <Money value={r.paid_total} />
                      </td>
                      <td className="border-l border-slate-100 px-2 py-1 dark:border-white/5">
                        <Badge tone={statusTone(r.status)}>{r.status_label}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
      )}

      <div className={cx('grid gap-4', showValuation && 'lg:grid-cols-2')}>
        {showValuation && (
          <Card
            title="Stock valorisé"
            subtitle={`${branch ? `${branch.name} (${branch.code})` : 'Branche active'} — au coût : quantité × dernier coût d’achat de la fiche ; au détail : quantité × prix de vente catalogue`}
          >
            {valuation.error && !valuation.data ? (
              <ErrorState message={valuation.error} onRetry={valuation.refetch} />
            ) : valuation.loading ? (
              <Skeleton rows={3} />
            ) : valuation.data ? (
              <div className="space-y-3 p-5">
                {([
                  { label: 'Valeur au coût', value: <Money value={valuation.data.cost_value} decimals={2} />, tone: 'text-amber-600' },
                  { label: 'Valeur au détail', value: <Money value={valuation.data.retail_value} decimals={2} />, tone: 'text-emerald-600' },
                  { label: 'Marge potentielle', value: <Money value={num(valuation.data.retail_value) - num(valuation.data.cost_value)} decimals={2} />, tone: 'text-brand-700 dark:text-brand-300' },
                  { label: 'Unités en stock', value: qtyOf(valuation.data.total_units), tone: 'text-violet-600' },
                ]).map(({ label, value, tone }) => (
                  <div key={label} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 dark:bg-white/5">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
                    <span className={cx('text-lg font-extrabold tabular-nums whitespace-nowrap', tone)}>{value}</span>
                  </div>
                ))}
              </div>
            ) : (
              <Empty title="Valorisation indisponible" />
            )}
          </Card>
        )}

        <Card
          title="Alertes de stock"
          subtitle="Ruptures et seuils bas par article"
          action={<Badge tone={summary.data ? 'red' : 'slate'}>{summary.data ? summary.data.alerts.low_stock.length + summary.data.alerts.out_of_stock.length : 0}</Badge>}
        >
          <div className="max-h-[280px] space-y-2 overflow-y-auto p-3">
            {(summary.data?.alerts.out_of_stock ?? []).map((a) => (
              <div key={`out-${a.branch}-${a.variant}`} className="rounded-xl border border-rose-200 px-3 py-2 dark:border-rose-500/20">
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{a.product}</p>
                <p className="text-[11px] text-slate-500">{a.sku} · {a.branch_name} · rupture</p>
              </div>
            ))}
            {(summary.data?.alerts.low_stock ?? []).map((a) => (
              <div key={`low-${a.branch}-${a.variant}`} className="rounded-xl border border-amber-200 px-3 py-2 dark:border-amber-500/20">
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{a.product}</p>
                <p className="text-[11px] text-slate-500">
                  {a.quantity !== null && a.threshold !== null
                    ? `${qtyOf(a.quantity)} en stock · seuil ${qtyOf(a.threshold)} · ${a.branch_name}`
                    : `${a.sku} · ${a.branch_name} · seuil bas`}
                </p>
              </div>
            ))}
            {summary.data && summary.data.alerts.low_stock.length + summary.data.alerts.out_of_stock.length === 0 && (
              <Empty title="Aucune alerte" hint="Tous les stocks sont au-dessus du seuil sur ce périmètre." />
            )}
          </div>
        </Card>
      </div>

      <Modal open={selected !== null} title={detail.data ? `Ticket ${detail.data.number}` : 'Détail de la vente'} onClose={() => setSelected(null)} width="max-w-2xl">
        {detail.error && !detail.data ? (
          <ErrorState message={detail.error} onRetry={detail.refetch} />
        ) : detail.loading ? (
          <Skeleton rows={5} />
        ) : detail.data ? (
          <SaleDetail sale={detail.data} showCost={canCost} />
        ) : null}
      </Modal>
    </div>
  )
}

function SaleDetail({ sale, showCost }: { sale: Sale; showCost: boolean }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <Badge tone={statusTone(sale.status)}>{sale.status_label}</Badge>
        <span>{sale.branch_name}</span>
        <span>·</span>
        <span>{sale.cashier_name || 'caissier inconnu'}</span>
        <span>·</span>
        <span>{dateTimeLabel(sale.created_at)}</span>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-white/10">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500 dark:border-white/10">
            <tr>
              <th className="px-3 py-2 text-left">Article</th>
              <th className="px-3 py-2 text-right">Qté</th>
              <th className="px-3 py-2 text-right">P.U.</th>
              {showCost && <th className="px-3 py-2 text-right">Coût</th>}
              <th className="px-3 py-2 text-right">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-white/5">
            {sale.lines.map((l) => (
              <tr key={l.id}>
                <td className="px-3 py-2">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">{l.product_name}</p>
                  <p className="font-mono text-[11px] text-slate-500">{l.sku}</p>
                </td>
                <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">{qtyOf(l.quantity)}</td>
                <td className="px-3 py-2 text-right"><Money value={l.unit_price} /></td>
                {showCost && (
                  <td className="px-3 py-2 text-right text-slate-500">
                    {l.unit_cost ? <Money value={l.unit_cost} /> : '—'}
                  </td>
                )}
                <td className="px-3 py-2 text-right font-semibold"><Money value={l.line_total} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1 rounded-xl bg-slate-50 p-3 text-xs dark:bg-white/5">
          <Row label="Sous-total" value={<Money value={sale.subtotal} className="text-right" />} />
          <Row label="Remise" value={<Money value={sale.discount_total} className="text-right" />} />
          <Row label="TVA" value={<Money value={sale.tax_total} className="text-right" />} />
          <Row label="Total" value={<Money value={sale.grand_total} className="text-right" />} strong />
        </div>
        <div className="space-y-1 rounded-xl bg-slate-50 p-3 text-xs dark:bg-white/5">
          <Row label="Payé" value={<Money value={sale.paid_total} className="text-right" />} />
          <Row label="Monnaie rendue" value={<Money value={sale.change_total} className="text-right" />} />
          <Row label="Crédit" value={<Money value={sale.credit_amount} className="text-right" />} />
          <Row label="Reste dû" value={<Money value={sale.balance_due} className="text-right" />} strong />
        </div>
      </div>

      <div>
        <p className="mb-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">Paiements</p>
        {sale.payments.length ? (
          <ul className="space-y-1">
            {sale.payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-1.5 text-xs dark:border-white/10">
                <span className="text-slate-600 dark:text-slate-300">
                  {p.method_label}
                  {p.operator ? ` · ${p.operator}` : ''}
                  {p.card_last4 ? ` · •••• ${p.card_last4}` : ''}
                </span>
                <span className="font-semibold"><Money value={p.amount} /></span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">Aucun paiement enregistré.</p>
        )}
      </div>
    </div>
  )
}

function Row({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-slate-500">{label}</span>
      <span className={strong ? 'font-bold text-slate-800 dark:text-slate-100' : 'text-slate-700 dark:text-slate-200'}>{value}</span>
    </div>
  )
}
