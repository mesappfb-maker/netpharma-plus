import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Card, Empty, ErrorState, Icon, Skeleton, cx, icons } from '../components/ui'
import { useApp } from '../components/AppShell'
import { UpdatePanel } from '../components/UpdatePanel'
import { InstallApp } from '../components/InstallApp'
import { platform } from '../api/resources'
import { useAsync } from '../api/useAsync'
import type { DashboardSummary } from '../api/types'
import type { ReactNode } from 'react'
import { dateTimeLabel, monthYearLabel, num, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'
import { useDisplayCurrency } from '../lib/displayCurrency'
import { cdfToUsd, validRate } from '../lib/currencyDisplay'

/**
 * Écran d'accueil du téléphone : les chiffres qui décident la journée, les alertes qui demandent
 * une action et les raccourcis vers les écrans de gestion. Il lit le même flux `/dashboard/summary/`
 * que le tableau de bord du poste — aucune donnée n'est recalculée ni stockée à part.
 */
export default function Pilotage() {
  const { branch, net, server, can } = useApp()
  const navigate = useNavigate()
  const view = useAsync(() => platform.dashboard(), [branch?.id])
  const refetchDashboard = view.refetch
  const [updateOpen, setUpdateOpen] = useState(false)
  const canUpdate = can('update.manage')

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
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-slate-500">
            {branch ? `${branch.name} · ${branch.code}` : 'Périmètre groupe'}
          </p>
          <h2 className="mt-0.5 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Pilotage de la pharmacie
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={net === 'online' ? 'green' : net === 'error' ? 'red' : 'amber'}>
            {net === 'online' ? (server?.edition === 'local' ? 'Moteur local prêt' : 'En ligne') : net === 'error' ? 'Moteur injoignable' : 'Hors-ligne'}
          </Badge>
          {canUpdate && (
            <Button
              size="sm"
              variant={updateOpen ? 'secondary' : 'outline'}
              icon={<Icon path={icons.upload} className="h-4 w-4" />}
              aria-expanded={updateOpen}
              onClick={() => setUpdateOpen((open) => !open)}
            >
              MAJ
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            icon={<Icon path={icons.clock} className="h-4 w-4" />}
            onClick={view.refetch}
            disabled={view.loading}
          >
            {view.loading ? 'Actualisation…' : 'Actualiser'}
          </Button>
        </div>
      </div>

      {canUpdate && updateOpen && (
        <UpdatePanel
          canSettings={can('settings.manage')}
          onOpenSettings={() => navigate('/app/parametres?tab=sync')}
          onClose={() => setUpdateOpen(false)}
        />
      )}

      {view.error && !view.data ? (
        <Card>
          <ErrorState message={view.error} onRetry={view.refetch} />
        </Card>
      ) : !view.data ? (
        <Card title="Pilotage" subtitle="Chargement des chiffres du jour…">
          <Skeleton rows={6} />
        </Card>
      ) : (
        <Body data={view.data} can={can} onOpen={(to) => navigate(to)} stale={Boolean(view.error)} onRetry={view.refetch} />
      )}

      <InstallApp canSettings={can('settings.manage')} onOpenSettings={() => navigate('/app/parametres?tab=sync')} />
    </div>
  )
}

function Body({
  data,
  can,
  onOpen,
  stale,
  onRetry,
}: {
  data: DashboardSummary
  can: (...codes: string[]) => boolean
  onOpen: (to: string) => void
  stale: boolean
  onRetry: () => void
}) {
  const { displayCurrency, rate, mainText } = useDisplayCurrency()
  const k = data.kpis
  const series = data.sales.series
  const maxSeries = Math.max(...series.map((d) => num(d.total)), 1)
  const expiring = data.alerts.expiring_lots ?? []
  const canFinancial = can('report.financial')
  const canOwnSales = !canFinancial && can('sale.view', 'sale.view.all')
  const canStockQty = can('stock.quantity')
  const byCashier = data.sales.by_cashier ?? []
  const todayProducts = data.sales.today_products ?? []
  // Sans `stock.quantity`, le serveur renvoie des quantités nulles : on masque ces alertes.
  const low = canStockQty ? data.alerts.low_stock : []
  const out = canStockQty ? data.alerts.out_of_stock : []
  const alertCount = expiring.length + low.length + out.length

  /** Étiquette compacte d'une barre, dans la devise d'affichage choisie. */
  const compact = (value: number) => {
    if (value <= 0) return ''
    if (displayCurrency === 'USD' && validRate(rate)) {
      const usd = cdfToUsd(value, rate)
      if (usd !== null) return usd >= 10 ? `${Math.round(usd)} $` : `${usd.toFixed(2)} $`
    }
    return `${Math.round(value / 1000)}k`
  }

  const actions: {
    label: string
    to: string
    icon: string
    codes: string[]
    allCodes?: string[]
    tone: string
  }[] = [
    { label: 'Nouvelle vente', to: '/app/pos', icon: icons.pos, codes: ['sale.create'], tone: 'bg-brand-700 text-white' },
    { label: 'Stocks', to: '/app/stocks', icon: icons.stock, codes: ['stock.view'], tone: 'bg-white text-slate-800 dark:bg-white/5 dark:text-slate-100' },
    { label: 'Produits', to: '/app/produits', icon: icons.box, codes: ['product.view'], tone: 'bg-white text-slate-800 dark:bg-white/5 dark:text-slate-100' },
    { label: 'Achats', to: '/app/achats', icon: icons.truck, codes: ['supplier.manage', 'purchase.manage'], tone: 'bg-white text-slate-800 dark:bg-white/5 dark:text-slate-100' },
    { label: 'Rapports', to: '/app/rapports', icon: icons.report, codes: ['report.view'], tone: 'bg-white text-slate-800 dark:bg-white/5 dark:text-slate-100' },
    {
      label: 'Rapport journalier',
      to: '/app/rapport-journalier',
      icon: icons.list,
      codes: ['report.financial'],
      allCodes: ['product.cost'],
      tone: 'bg-white text-slate-800 dark:bg-white/5 dark:text-slate-100',
    },
    { label: 'Paramètres', to: '/app/parametres?tab=sync', icon: icons.settings, codes: ['settings.manage'], tone: 'bg-white text-slate-800 dark:bg-white/5 dark:text-slate-100' },
  ].filter((action) => can(...action.codes) && (action.allCodes ?? []).every((code) => can(code)))

  return (
    <>
      {stale && (
        <div className="flex items-center gap-2 border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <Icon path={icons.alert} className="h-4 w-4 shrink-0" />
          Dernière actualisation échouée : chiffres peut-être anciens.
          <Button size="sm" variant="secondary" className="ml-auto" onClick={onRetry}>
            Réessayer
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {canFinancial ? (
          <>
            <PilotKpi
              label="CA du jour"
              value={<Money value={k.sales_today} />}
              caption={plural(k.sales_count_today, 'ticket')}
              tone="text-brand-700 dark:text-brand-300"
            />
            <PilotKpi
              label="Espèces"
              value={<Money value={k.cash_today} />}
              caption={
                <>
                  Dépenses <Money value={k.expenses_today} layout="inline" />
                </>
              }
              tone="text-emerald-700 dark:text-emerald-300"
            />
          </>
        ) : canOwnSales ? (
          <>
            <PilotKpi
              label="Mes ventes du jour"
              value={<Money value={k.sales_today} />}
              caption={plural(k.sales_count_today, 'ticket')}
              tone="text-brand-700 dark:text-brand-300"
            />
            <PilotKpi
              label="Articles vendus"
              value={qtyOf(k.units_sold_today ?? '0')}
              caption="Aujourd’hui, par moi"
              tone="text-emerald-700 dark:text-emerald-300"
            />
          </>
        ) : (
          <PilotKpi
            label="Produits actifs"
            value={`${k.products}`}
            caption={plural(k.variants, 'variante')}
            tone="text-brand-700 dark:text-brand-300"
          />
        )}
        {canStockQty ? (
          <PilotKpi
            label="Stock faible"
            value={`${k.low_stock} réf.`}
            caption={plural(k.out_of_stock, 'rupture')}
            tone="text-amber-700 dark:text-amber-300"
          />
        ) : (
          <PilotKpi
            label="Branches"
            value={`${k.branches}`}
            caption={plural(k.active_users, 'utilisateur actif', 'utilisateurs actifs')}
            tone="text-amber-700 dark:text-amber-300"
          />
        )}
        {canFinancial ? (
          <PilotKpi
            label="Crédits clients"
            value={plural(k.debtors, 'client')}
            caption={plural(k.open_sessions, 'caisse ouverte', 'caisses ouvertes')}
            tone="text-slate-700 dark:text-slate-200"
          />
        ) : (
          <PilotKpi
            label="Caisses ouvertes"
            value={`${k.open_sessions}`}
            caption="Séances en cours"
            tone="text-slate-700 dark:text-slate-200"
          />
        )}
      </div>

      {actions.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {actions.map((action) => (
            <button
              key={action.to}
              type="button"
              onClick={() => onOpen(action.to)}
              className={cx(
                'flex min-h-16 items-center gap-3 border border-line px-3.5 py-3 text-left text-sm font-semibold transition active:scale-[0.98] dark:border-white/10',
                action.tone,
              )}
            >
              <Icon path={action.icon} className="h-5 w-5 shrink-0" />
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      )}

      {canFinancial && (
        <Card title="Ventes des 7 derniers jours" subtitle="Montants encaissés par jour, toutes caisses confondues.">
          <div className="px-4 py-4">
            <div className="flex h-32 items-end gap-1.5">
              {series.map((day) => {
                const height = Math.max((num(day.total) / maxSeries) * 100, 2)
                return (
                  <div key={day.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
                    <span className="text-[9px] font-semibold tabular-nums text-slate-400">{compact(num(day.total))}</span>
                    <div
                      className={cx('w-full rounded-t-sm', num(day.total) > 0 ? 'bg-brand-600' : 'bg-slate-200 dark:bg-white/10')}
                      style={{ height: `${height}%` }}
                      title={`${day.label} : ${mainText(day.total)} · ${plural(day.count, 'ticket')}`}
                    />
                    <span className="text-[10px] font-medium text-slate-500">{day.label}</span>
                  </div>
                )
              })}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Total sur la période :{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                <Money value={series.reduce((sum, day) => sum + num(day.total), 0)} layout="inline" />
              </span>
            </p>
          </div>
        </Card>
      )}

      {canFinancial && byCashier.length > 0 && (
        <Card title="Ventes par caissier" subtitle={`Aujourd’hui — ${plural(byCashier.reduce((s, row) => s + row.tickets, 0), 'ticket')}`}>
          <ul className="divide-y divide-slate-100 dark:divide-white/5">
            {byCashier.map((row) => (
              <li key={`${row.cashier ?? 'none'}-${row.name}`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                <span className="font-semibold text-slate-800 dark:text-slate-100">{row.name}</span>
                <span className="text-xs text-slate-500">{plural(row.tickets, 'ticket')}</span>
                <span className="ml-auto font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                  <Money value={row.total} layout="inline" />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {canOwnSales && (
        <Card title="Ce que j’ai vendu aujourd’hui" subtitle={`${plural(k.sales_count_today, 'ticket')} — ${qtyOf(k.units_sold_today ?? '0')} article(s)`}>
          {todayProducts.length > 0 ? (
            <ul className="divide-y divide-slate-100 dark:divide-white/5">
              {todayProducts.slice(0, 8).map((p) => (
                <li key={p.sku} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate font-semibold text-slate-800 dark:text-slate-100">{p.name}</span>
                  <span className="text-xs text-slate-500">{qtyOf(p.units)} u.</span>
                  <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                    <Money value={p.revenue} layout="inline" />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="p-4">
              <Empty title="Aucune vente encore aujourd’hui" hint="Encaissez un ticket pour voir votre activité ici." />
            </div>
          )}
        </Card>
      )}

      <Card
        title="Alertes"
        subtitle={alertCount === 0 ? 'Aucune alerte de stock ou de péremption.' : `${alertCount} point${alertCount > 1 ? 's' : ''} à surveiller.`}
        action={
          can('stock.view') ? (
            <Button size="sm" variant="outline" onClick={() => onOpen('/app/stocks')}>
              Ouvrir les stocks
            </Button>
          ) : undefined
        }
      >
        <div className="divide-y divide-slate-100 dark:divide-white/5">
          {expiring.length === 0 && low.length === 0 && out.length === 0 && (
            <Empty title="Rien à signaler" hint="Les seuils de stock et les péremptions à 30 jours sont calmes." />
          )}
          {expiring.slice(0, 6).map((lot) => (
            <div key={`lot-${lot.lot}`} className="flex items-start gap-3 px-4 py-3">
              <span className={cx('mt-0.5 shrink-0 px-1.5 py-0.5 text-[10px] font-bold uppercase', lot.days_left < 0 ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-200' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200')}>
                {lot.days_left < 0 ? 'Périmé' : `${lot.days_left} j`}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{lot.product}</p>
                <p className="text-[11px] text-slate-500">
                  Lot {lot.code} · {monthYearLabel(lot.expiry_date)}
                  {lot.quantity !== null ? ` · ${qtyOf(lot.quantity)} en stock` : ' · quantité masquée'}
                </p>
              </div>
            </div>
          ))}
          {out.slice(0, 5).map((row) => (
            <div key={`out-${row.branch}-${row.variant}`} className="flex items-start gap-3 px-4 py-3">
              <span className="mt-0.5 shrink-0 bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-700 dark:bg-rose-500/20 dark:text-rose-200">
                Rupture
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{row.product}</p>
                <p className="text-[11px] text-slate-500">{row.sku} · {row.branch_name}</p>
              </div>
            </div>
          ))}
          {low.slice(0, 5).map((row) => (
            <div key={`low-${row.branch}-${row.variant}`} className="flex items-start gap-3 px-4 py-3">
              <span className="mt-0.5 shrink-0 bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800 dark:bg-amber-500/20 dark:text-amber-200">
                Stock bas
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{row.product}</p>
                <p className="text-[11px] text-slate-500">
                  {row.sku} · {qtyOf(row.quantity)} / seuil {qtyOf(row.threshold)} · {row.branch_name}
                </p>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {canFinancial && data.sales.top_products.length > 0 && (
        <Card title="Meilleures ventes de la période" subtitle="Classement par chiffre d'affaires sur 7 jours.">
          <ol className="divide-y divide-slate-100 dark:divide-white/5">
            {data.sales.top_products.slice(0, 5).map((item, index) => (
              <li key={item.sku} className="flex items-center gap-3 px-4 py-2.5">
                <span className="grid h-6 w-6 shrink-0 place-items-center bg-slate-100 text-[11px] font-bold text-slate-600 dark:bg-white/10 dark:text-slate-200">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{item.name}</p>
                  <p className="text-[11px] text-slate-500">{item.sku} · {qtyOf(item.units)} vendus</p>
                </div>
                <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                  <Money value={item.revenue} layout="inline" />
                </span>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {data.recent_activity.length > 0 && (
        <Card title="Dernières opérations" subtitle="Journal d'audit du périmètre actif.">
          <ul className="divide-y divide-slate-100 dark:divide-white/5">
            {data.recent_activity.slice(0, 6).map((entry) => (
              <li key={entry.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">{entry.label}{entry.model ? ` · ${entry.model}` : ''}</p>
                  <p className="text-[11px] text-slate-500">{entry.user || 'Système'}</p>
                </div>
                <span className="shrink-0 text-[11px] tabular-nums text-slate-400">{dateTimeLabel(entry.created_at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}

function PilotKpi({ label, value, caption, tone }: { label: string; value: ReactNode; caption: ReactNode; tone: string }) {
  return (
    <div className="border border-line bg-white px-3.5 py-3 dark:border-white/10 dark:bg-slate-900">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-500">{label}</p>
      <p className={cx('mt-1 break-words text-[22px] font-semibold leading-tight tabular-nums', tone)}>{value}</p>
      <p className="mt-1 text-[11px] leading-snug text-slate-500">{caption}</p>
    </div>
  )
}
