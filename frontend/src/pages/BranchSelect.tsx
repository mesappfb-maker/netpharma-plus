import { Navigate, useNavigate } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { Badge, Icon, icons, cx } from '../components/ui'
import { useApp } from '../components/AppShell'
import type { BranchBrief } from '../api/session'

const TYPE_LABEL: Record<string, string> = {
  supermarket: 'Supermarché',
  fashion: 'Prêt-à-porter',
  pharmacy: 'Pharmacie',
  general: 'Boutique générale',
  hardware: 'Quincaillerie',
  restaurant: 'Restaurant / bar',
}

export default function BranchSelect() {
  const navigate = useNavigate()
  const { user, setBranch, can } = useApp()
  const list = user?.branches ?? []

  if (!user) return <Navigate to="/login" replace />

  const pick = (branch: BranchBrief) => {
    setBranch(branch)
    navigate(window.matchMedia('(max-width: 1023px)').matches ? '/app/pilotage' : '/app/dashboard')
  }

  return (
    <div className="min-h-full bg-slate-100 px-5 py-10 dark:bg-slate-950">
      <div className="mx-auto max-w-5xl">
        <Brand size="sm" className="mb-7" />
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-brand-700 dark:text-brand-300">{user.available_companies[0]?.name ?? user.login_identifier}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              Choisir une branche
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Stock, caisses, utilisateurs et rapports sont cloisonnés par branche.
            </p>
          </div>
          <button
            onClick={() => navigate('/login')}
            className="text-xs font-semibold text-slate-500 hover:text-brand-700 dark:text-slate-400"
          >
            ← Changer d’utilisateur
          </button>
        </div>

        {list.length === 0 && (
          <div className="mt-8 border border-slate-200 bg-white p-8 text-center dark:border-white/10 dark:bg-slate-900">
            <Icon path={icons.alert} className="mx-auto h-7 w-7 text-amber-500" />
            <p className="mt-3 text-sm font-semibold text-slate-700 dark:text-slate-200">
              Aucune branche n’est rattachée à votre compte.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Demandez à un administrateur de vous affecter une branche, puis reconnectez-vous.
            </p>
          </div>
        )}

        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((b) => (
            <button
              key={b.id}
              onClick={() => pick(b)}
              className={cx(
                'group relative overflow-hidden border bg-white p-5 text-left transition',
                'hover:border-brand-500',
                'border-slate-200 dark:border-white/10 dark:bg-slate-900',
              )}
            >
              <div className="flex items-start justify-between">
                <span className="grid h-11 w-11 place-items-center bg-brand-700 text-lg font-semibold text-white">
                  {b.name.slice(0, 1)}
                </span>
                <div className="flex flex-col items-end gap-1">
                  {b.is_main && <Badge tone="blue">Principale</Badge>}
                  <Badge tone="green">Active</Badge>
                </div>
              </div>

              <h2 className="mt-4 text-base font-semibold text-slate-900 dark:text-white">{b.name}</h2>
              <p className="text-xs text-slate-500">
                {b.code} · {b.company_name}
              </p>

              <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                <Icon path={icons.box} className="h-4 w-4" />
                {TYPE_LABEL[b.business_type] ?? b.business_type}
              </div>
              <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-500">
                <Icon path={icons.settings} className="h-4 w-4" />
                {b.enabled_modules.length} module{b.enabled_modules.length > 1 ? 's' : ''} activé{b.enabled_modules.length > 1 ? 's' : ''}
              </div>

              <span className="mt-4 flex items-center gap-1 text-xs font-bold text-brand-700 opacity-0 transition group-hover:opacity-100 dark:text-brand-300">
                Ouvrir l’espace <Icon path={icons.check} className="h-3.5 w-3.5" />
              </span>
            </button>
          ))}

          {can('branch.manage') && (
            <button
              onClick={() => navigate('/app/parametres')}
              className="grid place-items-center border-2 border-dashed border-slate-300 p-5 text-center transition hover:border-brand-500 dark:border-white/15"
            >
              <div>
                <Icon path={icons.plus} className="mx-auto h-7 w-7 text-slate-400" />
                <p className="mt-2 text-sm font-semibold text-slate-600 dark:text-slate-300">Ajouter une branche</p>
                <p className="mt-1 text-xs text-slate-500">Ouverture, transfert de stock et caisse autonome.</p>
              </div>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
