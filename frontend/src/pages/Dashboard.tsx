import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Card, Empty, ErrorState, Icon, Skeleton, Stat, cx, icons } from '../components/ui'
import type { BranchBrief, DashboardSummary } from '../api/types'
import { AreaChart, BarChart, Donut, ProgressRow } from '../components/Charts'
import { useApp } from '../components/AppShell'
import { platform } from '../api/resources'
import { useAsync } from '../api/useAsync'
import { dateTimeLabel, num, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'
import { useDisplayCurrency } from '../lib/displayCurrency'

const PIE = ['#0f5f57', '#2a8f83', '#7fb8ae', '#c9a15d', '#8a5a44', '#6b7a76']

export default function Dashboard() {
  const { branch, can } = useApp()
  const navigate = useNavigate()
  const view = useAsync(() => platform.dashboard(), [branch?.id])
  const refetchDashboard = view.refetch

  // Les ventes du jour doivent suivre la caisse sans recharger la page : retour sur la fenêtre
  // ou rafraîchissement discret toutes les 30 secondes.
  useEffect(() => {
    const onFocus = () => refetchDashboard()
    window.addEventListener('focus', onFocus)
    const timer = window.setInterval(() => {
      if (!document.hidden) refetchDashboard()
    }, 30_000)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.clearInterval(timer)
    }
  }, [refetchDashboard])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-slate-500">
            {branch ? `${branch.name} · ${branch.code}` : 'Périmètre groupe'}
          </p>
          <h2 className="mt-0.5 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Activité du jour
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={view.loading ? 'blue' : view.error ? 'red' : 'green'}>
            {view.loading ? 'Actualisation…' : view.error ? 'Chiffres non à jour' : 'À jour'}
          </Badge>
          {can('report.view') && (
            <Button
              variant="outline"
              size="sm"
              icon={<Icon path={icons.report} className="h-4 w-4" />}
              onClick={() => navigate('/app/rapports')}
            >
              Rapports
            </Button>
          )}
        </div>
      </div>

      {view.error && !view.data ? (
        <Card>
          <ErrorState message={view.error} onRetry={view.refetch} />
        </Card>
      ) : !view.data ? (
        <Card title="Tableau de bord" subtitle="Chargement des chiffres du jour…">
          <Skeleton rows={6} />
        </Card>
      ) : (
        <Body data={view.data} branch={branch} stale={Boolean(view.error)} onRetry={view.refetch} />
      )}
    </div>
  )
}

function Body({
  data,
  branch,
  stale,
  onRetry,
}: {
  data: DashboardSummary
  branch: BranchBrief | null
  stale: boolean
  onRetry: () => void
}) {
  const navigate = useNavigate()
  const { can } = useApp()
  const { mainText } = useDisplayCurrency()
  // Le serveur masque déjà les chiffres sans permission ; l'écran masque aussi les cartes
  // pour ne pas afficher de zéros trompeurs (ni de blocs financiers à un profil non financier).
  const canFinancial = can('report.financial')
  const canOwnSales = !canFinancial && can('sale.view', 'sale.view.all')
  const canStockQty = can('stock.quantity')
  const k = data.kpis
  const sales = data.sales
  const byCashier = sales.by_cashier ?? []
  const todayProducts = sales.today_products ?? []
  const byCashierTickets = byCashier.reduce((sum, row) => sum + row.tickets, 0)
  const byCashierTotal = byCashier.reduce((sum, row) => sum + num(row.total), 0)
  const series = sales.series.map((d) => ({ label: d.label, value: num(d.total) }))
  const weekTotal = series.reduce((sum, d) => sum + d.value, 0)
  const tickets = sales.series.reduce((sum, d) => sum + d.count, 0)
  const best = sales.series.reduce(
    (top, d) => (num(d.total) > num(top.total) ? d : top),
    sales.series[0] ?? { total: '0', label: '—', date: '', count: 0 },
  )
  const mixTotal = sales.payment_mix.reduce((sum, p) => sum + num(p.amount), 0)
  const perfMax = Math.max(...sales.branch_performance.map((b) => num(b.total)), 1)
  const low = canStockQty ? data.alerts.low_stock : []
  const out = canStockQty ? data.alerts.out_of_stock : []
  const alertsCount = low.length + out.length

  return (
    <>
      {stale && (
        <div className="flex items-center gap-2 border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <Icon path={icons.alert} className="h-4 w-4" />
          La dernière mise à jour a échoué — les chiffres affichés peuvent être périmés.
          <Button size="sm" variant="secondary" className="ml-auto" onClick={onRetry}>
            Réessayer
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {canFinancial ? (
          <>
            <Stat
              label="CA du jour"
              value={<Money value={k.sales_today} />}
              tone="blue"
              icon={<Icon path={icons.cash} className="h-5 w-5" />}
            />
            <Stat
              label="Ventes du jour"
              value={`${k.sales_count_today} ticket${k.sales_count_today > 1 ? 's' : ''}`}
              tone="violet"
              icon={<Icon path={icons.pos} className="h-5 w-5" />}
            />
            <Stat
              label="Encaissé espèces"
              value={<Money value={k.cash_today} />}
              tone="green"
              icon={<Icon path={icons.check} className="h-5 w-5" />}
            />
            <Stat
              label="Dépenses du jour"
              value={<Money value={k.expenses_today} />}
              tone="amber"
              icon={<Icon path={icons.minus} className="h-5 w-5" />}
            />
          </>
        ) : canOwnSales ? (
          <>
            <Stat
              label="Mes ventes du jour"
              value={<Money value={k.sales_today} />}
              tone="blue"
              icon={<Icon path={icons.cash} className="h-5 w-5" />}
              caption="Ventes que j’ai encaissées"
            />
            <Stat
              label="Mes tickets du jour"
              value={`${k.sales_count_today} ticket${k.sales_count_today > 1 ? 's' : ''}`}
              tone="violet"
              icon={<Icon path={icons.pos} className="h-5 w-5" />}
            />
            <Stat
              label="Articles vendus"
              value={qtyOf(k.units_sold_today ?? '0')}
              tone="green"
              icon={<Icon path={icons.box} className="h-5 w-5" />}
              caption="Quantités que j’ai vendues"
            />
            <Stat
              label="Caisses ouvertes"
              value={`${k.open_sessions}`}
              tone="amber"
              icon={<Icon path={icons.clock} className="h-5 w-5" />}
              caption="Séances en cours"
            />
          </>
        ) : (
          <>
            <Stat
              label="Produits actifs"
              value={`${k.products}`}
              tone="blue"
              icon={<Icon path={icons.box} className="h-5 w-5" />}
            />
            <Stat
              label="Variantes"
              value={`${k.variants}`}
              tone="violet"
              icon={<Icon path={icons.list} className="h-5 w-5" />}
            />
            <Stat
              label="Branches actives"
              value={`${k.branches}`}
              tone="green"
              icon={<Icon path={icons.stock} className="h-5 w-5" />}
            />
            <Stat
              label="Utilisateurs actifs"
              value={`${k.active_users}`}
              tone="amber"
              icon={<Icon path={icons.users} className="h-5 w-5" />}
            />
          </>
        )}
        {canStockQty && (
          <Stat
            label="Stock faible"
            value={`${k.low_stock} réf.`}
            tone="rose"
            icon={<Icon path={icons.alert} className="h-5 w-5" />}
            caption={plural(k.out_of_stock, 'rupture constatée', 'ruptures constatées')}
          />
        )}
        {canFinancial ? (
          <Stat
            label="Créances clients"
            value={plural(k.debtors, 'client')}
            tone="blue"
            icon={<Icon path={icons.users} className="h-5 w-5" />}
            caption={plural(k.open_sessions, 'caisse ouverte', 'caisses ouvertes')}
          />
        ) : !canOwnSales ? (
          <Stat
            label="Caisses ouvertes"
            value={`${k.open_sessions}`}
            tone="blue"
            icon={<Icon path={icons.clock} className="h-5 w-5" />}
            caption="Séances en cours"
          />
        ) : null}
      </div>

      {canFinancial && (
        <Card
          title="Ventes par caissier"
          subtitle={`Aujourd’hui — ${plural(byCashierTickets, 'ticket')} au total`}
        >
          {byCashier.length > 0 ? (
            <>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500 dark:border-white/10">
                    <th className="px-5 py-2 text-left font-semibold">Caissier</th>
                    <th className="px-3 py-2 text-right font-semibold">Tickets</th>
                    <th className="px-5 py-2 text-right font-semibold">Montant</th>
                  </tr>
                </thead>
                <tbody>
                  {byCashier.map((row) => (
                    <tr key={`${row.cashier ?? 'none'}-${row.name}`} className="border-b border-slate-100 last:border-0 dark:border-white/5">
                      <td className="px-5 py-2.5 font-semibold text-slate-800 dark:text-slate-100">{row.name}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-200">{row.tickets}</td>
                      <td className="px-5 py-2.5 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-100">
                        <Money value={row.total} layout="inline" />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 bg-slate-50 text-sm font-bold dark:border-white/10 dark:bg-white/5">
                    <td className="px-5 py-2.5 text-slate-900 dark:text-white">Total</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-900 dark:text-white">{byCashierTickets}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums text-slate-900 dark:text-white">
                      <Money value={byCashierTotal} layout="inline" />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </>
          ) : (
            <div className="p-5">
              <Empty title="Aucune vente aujourd’hui" hint="Les tickets encaissés par chaque caissier apparaîtront ici." />
            </div>
          )}
        </Card>
      )}

      {canOwnSales && (
        <Card
          title="Ce que j’ai vendu aujourd’hui"
          subtitle={`${plural(k.sales_count_today, 'ticket')} — ${qtyOf(k.units_sold_today ?? '0')} article(s)`}
        >
          {todayProducts.length > 0 ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500 dark:border-white/10">
                  <th className="px-5 py-2 text-left font-semibold">Produit</th>
                  <th className="px-3 py-2 text-right font-semibold">Quantité</th>
                  <th className="px-5 py-2 text-right font-semibold">Montant</th>
                </tr>
              </thead>
              <tbody>
                {todayProducts.map((p) => (
                  <tr key={p.sku} className="border-b border-slate-100 last:border-0 dark:border-white/5">
                    <td className="px-5 py-2.5">
                      <span className="block font-semibold text-slate-800 dark:text-slate-100">{p.name}</span>
                      <span className="font-mono text-[11px] text-slate-500">{p.sku}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700 dark:text-slate-200">{qtyOf(p.units)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-100">
                      <Money value={p.revenue} layout="inline" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="p-5">
              <Empty
                title="Aucune vente encore aujourd’hui"
                hint="Ce tableau se remplit dès que vous encaissez un ticket."
                action={
                  can('sale.create') ? (
                    <Button size="sm" onClick={() => navigate('/app/pos')}>
                      Ouvrir la caisse
                    </Button>
                  ) : undefined
                }
              />
            </div>
          )}
        </Card>
      )}

      {canFinancial && (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card
            title="Ventes par jour"
            subtitle={
              tickets ? (
                <>
                  <Money value={best.total} layout="inline" /> — meilleur jour ({best.label}) ·{' '}
                  <Money value={Math.round(weekTotal / (tickets || 1))} layout="inline" /> de panier moyen
                </>
              ) : (
                'Aucune vente sur les 7 derniers jours'
              )
            }
            className="xl:col-span-2"
            action={<Badge tone="blue">7 derniers jours</Badge>}
          >
            <div className="px-4 pb-4 pt-2">
              {weekTotal > 0 ? (
                <BarChart data={series} height={190} formatter={(v) => mainText(v)} />
              ) : (
                <Empty title="Pas encore d’encaissement" hint="Les ventes enregistrées en caisse apparaissent ici." />
              )}
            </div>
            {weekTotal > 0 && (
              <div className="border-t border-slate-100 px-5 py-3 dark:border-white/5">
                <div className="h-16">
                  <AreaChart
                    points={series.map((d) => d.value)}
                    height={64}
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Cumul 7 derniers jours · <Money value={weekTotal} layout="inline" /> · annulations exclues.
                </p>
              </div>
            )}
          </Card>

          <Card title="Moyens de paiement" subtitle="Répartition des encaissements sur 7 jours">
            <div className="p-5">
              {mixTotal > 0 ? (
                <>
                  <Donut
                    data={sales.payment_mix.map((p, i) => ({
                      label: p.label,
                      value: Math.round((num(p.amount) / mixTotal) * 100),
                      color: PIE[i % PIE.length],
                    }))}
                    center="Encaissements"
                  />
                  <div className="mt-4 border border-line bg-slate-50 p-3 text-xs dark:border-white/10 dark:bg-white/5">
                    <p className="font-semibold text-slate-700 dark:text-slate-200">
                      <Money value={mixTotal} layout="inline" /> encaissés · {plural(sales.payment_mix.length, 'moyen de paiement')}
                    </p>
                    <p className="mt-0.5 text-slate-500">
                      Répartition des paiements saisis en caisse.
                    </p>
                  </div>
                </>
              ) : (
                <Empty title="Aucun paiement enregistré" hint="Le mix de paiement se remplit dès la première vente." />
              )}
            </div>
          </Card>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        {canFinancial && (
          <Card
            title="Performance par branche"
            subtitle="30 derniers jours"
          >
            <div className="px-5 py-3">
              {sales.branch_performance.length ? (
                sales.branch_performance.map((b) => (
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
                <Empty title="Aucune vente sur 30 jours" hint="Les branches apparaissent dès qu’elles encaissent." />
              )}
            </div>
          </Card>
        )}

        <Card
          title="Alertes"
          subtitle="Ruptures et stock sous le seuil"
          action={<Badge tone={alertsCount ? 'red' : 'green'}>{alertsCount}</Badge>}
        >
          <div className="max-h-[260px] space-y-2 overflow-y-auto p-3">
            {out.map((a) => (
              <AlertRow
                key={`out-${a.branch}-${a.variant}`}
                tone="red"
                title={`${a.product} — rupture`}
                sub={`${a.sku} · ${a.branch_name} · commander ou transférer`}
              />
            ))}
            {low.map((a) => (
              <AlertRow
                key={`low-${a.branch}-${a.variant}`}
                tone="amber"
                title={`${a.product} — stock faible`}
                sub={
                  a.quantity !== null && a.threshold !== null
                    ? `${qtyOf(a.quantity)} en stock · seuil ${qtyOf(a.threshold)} · ${a.branch_name}`
                    : a.branch_name
                }
              />
            ))}
            {k.open_sessions > 0 && (
              <AlertRow
                tone="blue"
                title={plural(k.open_sessions, 'caisse ouverte', 'caisses ouvertes')}
                sub="À clôturer pour valider l’écart de fonds."
                onClick={can('cash.view') ? () => navigate('/app/caisse') : undefined}
              />
            )}
            {!alertsCount && k.open_sessions === 0 && (
              <Empty title="Aucune alerte" hint="Stocks sains et caisses fermées sur ce périmètre." />
            )}
          </div>
        </Card>

        {canFinancial && (
          <Card title="Meilleures ventes" subtitle="7 derniers jours, par chiffre d’affaires">
            {sales.top_products.length ? (
              <table className="w-full text-sm">
                <tbody>
                  {sales.top_products.map((p, i) => (
                    <tr key={p.sku} className="border-b border-slate-100 last:border-0 dark:border-white/5">
                      <td className="py-3 pl-5 pr-2 text-xs font-bold text-slate-400">#{i + 1}</td>
                      <td className="py-3 text-slate-700 dark:text-slate-200">{p.name}</td>
                      <td className="py-3 text-right text-xs text-slate-500">{qtyOf(p.units)} u.</td>
                      <td className="py-3 pr-5 text-right text-sm font-semibold text-slate-800 dark:text-slate-100">
                        <Money value={p.revenue} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <Empty title="Pas de vente sur la période" hint="Ouvrez la caisse pour créer le premier ticket." />
            )}
          </Card>
        )}
      </div>

      {can('audit.view') && (
        <Card
          title="Journal d’audit"
          subtitle="Actions sensibles journalisées — admin et gérant uniquement"
          action={
            <Button size="sm" variant="ghost" onClick={() => navigate('/app/parametres')}>
              Voir tout
            </Button>
          }
        >
          {data.recent_activity.length ? (
            <ul className="divide-y divide-slate-100 dark:divide-white/5">
              {data.recent_activity.map((a) => (
                <li key={a.id} className="flex items-start gap-3 px-5 py-3">
                  <span
                    className={cx(
                      'mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl',
                      a.action === 'void' || a.action === 'delete' || a.action === 'adjust'
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300',
                    )}
                  >
                    <Icon
                      path={a.action === 'void' || a.action === 'delete' ? icons.alert : icons.check}
                      className="h-4 w-4"
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{a.label}</p>
                    <p className="truncate text-xs text-slate-500">{a.model}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-300">{a.user}</p>
                    <p className="text-[11px] text-slate-400">{dateTimeLabel(a.created_at)}</p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Journal vide" hint="Aucune action sensible enregistrée pour l’instant." />
          )}
        </Card>
      )}
    </>
  )
}

function AlertRow({
  tone,
  title,
  sub,
  onClick,
}: {
  tone: 'red' | 'amber' | 'blue'
  title: string
  sub: string
  onClick?: () => void
}) {
  const dot = { red: 'bg-rose-500', amber: 'bg-amber-500', blue: 'bg-brand-500' }[tone]
  return (
    <li
      onClick={onClick}
      className={cx(
        'flex items-start gap-3 rounded-xl border border-slate-100 p-3 transition hover:border-brand-300 dark:border-white/5',
        onClick && 'cursor-pointer',
      )}
    >
      <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', dot)} />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</p>
        <p className="truncate text-xs text-slate-500">{sub}</p>
      </div>
    </li>
  )
}
