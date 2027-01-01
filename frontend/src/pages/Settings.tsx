import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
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
  Select,
  Skeleton,
  Table,
  Toggle,
  cx,
  icons,
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { ApiError, apiBase, checkServerIdentity, defaultApiBase, setApiBase, sidecarMessage, sync, MAX_ATTEMPTS } from '../api/client'
import { isDesktop, readAutostart, writeAutostart } from '../desktop/bridge'
import { outbox } from '../api/offline'
import { auth, audit, branches, companies, maintenance, platform, taxTemplates } from '../api/resources'
import type { NewMemberBody, PosRules, RemoteAccessState, RevokedPasswords, UpdateState } from '../api/resources'
import { useAsync, useMutation, type AsyncState } from '../api/useAsync'
import { session } from '../api/session'
import { mediaUrl } from '../lib/media'
import { dateTimeLabel, num, parseDecimalInput, plural, roleHint, roleLabel } from '../lib/format'
import { formatRate } from '../lib/currencyDisplay'
import type { AuditEntry, Branch, Company, EcommerceState, PermissionOption, Role, TaxTemplate, TaxTemplateInput, TaxTemplateKind } from '../api/types'

type Tab = 'general' | 'modules' | 'users' | 'currencies' | 'taxes' | 'sync' | 'system' | 'audit' | 'security'
type View<T> = AsyncState<T>
type PlatformUser = Awaited<ReturnType<typeof platform.users>>[number]

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'general', label: 'Général & branches', icon: icons.settings },
  { key: 'modules', label: 'Modules', icon: icons.settings },
  { key: 'users', label: 'Utilisateurs & rôles', icon: icons.users },
  { key: 'currencies', label: 'Devises', icon: icons.cash },
  { key: 'taxes', label: 'TVA', icon: icons.receipt },
  { key: 'sync', label: 'Réseau & sauvegardes', icon: icons.wifi },
  { key: 'system', label: 'Système', icon: icons.box },
  { key: 'audit', label: 'Journal d’audit', icon: icons.clock },
  { key: 'security', label: 'Sécurité & apparence', icon: icons.alert },
]

export default function Settings() {
  const { branch, can, theme, toggleTheme, server, user } = useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab')
  const tab: Tab = TABS.some((item) => item.key === requestedTab) ? (requestedTab as Tab) : 'general'
  const selectTab = (next: Tab) => {
    setSearchParams(
      (prev) => {
        const nextParams = new URLSearchParams(prev)
        nextParams.set('tab', next)
        return nextParams
      },
      { replace: true },
    )
  }
  const canManage = can('settings.manage')
  const canUsers = can('user.manage')
  const canRoles = can('role.manage')
  const canAudit = can('audit.view')

  const companiesView = useAsync(() => companies.list(), [tab], tab === 'general' || (tab === 'users' && Boolean(user?.is_super_admin)))
  const branchesView = useAsync(() => branches.list(), [tab], tab === 'general' || tab === 'modules')
  const modulesView = useAsync(() => platform.modules(), [tab, branch?.id], tab === 'modules')
  const usersView = useAsync(() => platform.users({ ordering: 'full_name' }), [tab], tab === 'users')
  const rolesView = useAsync(() => platform.roles(), [tab], tab === 'users')
  const permissionsView = useAsync(() => platform.permissions(), [tab], tab === 'users')
  const memberBranchesView = useAsync(() => branches.list(), [tab], tab === 'users')
  const currenciesView = useAsync(() => platform.currencies(), [tab], tab === 'currencies')
  const ratesView = useAsync(() => platform.exchangeRates(), [tab], tab === 'currencies')
  const taxesView = useAsync(() => taxTemplates.list(), [tab], tab === 'taxes')
  const settingsView = useAsync(() => platform.settings(), [tab], tab === 'system')
  const rulesView = useAsync(() => platform.posRules(), [tab, branch?.id], tab === 'system' && Boolean(branch))
  const healthView = useAsync(() => platform.health(), [tab], tab === 'security')
  const actionsView = useAsync(() => audit.actions(), [tab], tab === 'audit' && canAudit)
  // Journal d'audit : visible uniquement pour l'admin et le gérant (permission audit.view).
  // TVA : les modèles se consultent et se modifient avec settings.manage.
  const tabs = TABS.filter(
    (t) => (t.key !== 'audit' || canAudit) && (t.key !== 'taxes' || canManage),
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 pb-1">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => selectTab(t.key)}
            aria-pressed={tab === t.key}
            className={cx(
              'flex shrink-0 items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs font-bold transition sm:px-4',
              tab === t.key
                ? 'bg-brand-700 text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-white/5 dark:text-slate-300 dark:ring-white/10',
            )}
          >
            <Icon path={t.icon} className="h-4 w-4" />
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <GeneralTab
          canManage={canManage}
          branchId={branch?.id ?? null}
          companiesView={companiesView}
          branchesView={branchesView}
        />
      )}

      {tab === 'modules' && (
        <ModulesTab
          branch={branch}
          branchRows={branchesView.data ?? []}
          loadBranches={branchesView}
          view={modulesView}
        />
      )}

      {tab === 'users' && (
        <UsersTab
          canUsers={canUsers}
          canRoles={canRoles}
          usersView={usersView}
          rolesView={rolesView}
          permissionsView={permissionsView}
          companies={user?.is_super_admin ? (companiesView.data ?? []) : []}
          branchesView={memberBranchesView}
          currentBranchId={branch?.id ?? null}
          currentCompanyId={branch?.company ?? null}
        />
      )}

      {tab === 'currencies' && (
        <CurrenciesTab
          canManage={canManage}
          currenciesView={currenciesView}
          ratesView={ratesView}
        />
      )}

      {tab === 'taxes' && (
        <TaxesTab
          canManage={canManage}
          companyId={branch?.company ?? null}
          companyNames={Object.fromEntries((user?.available_companies ?? []).map((c) => [c.id, c.name]))}
          view={taxesView}
        />
      )}

      {tab === 'sync' && <SyncTab />}

      {tab === 'system' && (
        <>
          <Card
            title="Mise à jour de l’application"
            subtitle={server?.version ? `Version ${server.version} installée sur ce poste` : 'Mise à jour sans perte de données'}
          >
            <div className="space-y-2 px-5 py-4 text-sm text-slate-600 dark:text-slate-300">
              <p>
                La caisse se met à jour elle-même : le bouton <span className="font-semibold">MAJ</span> de Pilotage
                vérifie le fichier de mise à jour réglé dans Réseau &amp; sauvegardes, télécharge l’installeur en silence
                et contrôle l’empreinte du fichier, puis redémarre pour l’installer.
              </p>
              <p>
                Sans source de mise à jour ou hors-ligne, le fichier
                <span className="font-semibold"> NetPharmaPlus-Setup-x.y.z.exe</span> fourni par votre prestataire reste
                utilisable : fermez la caisse puis lancez-le, il s’installe{' '}
                <span className="font-semibold">par-dessus la version existante</span>, sans désinstallation.
              </p>
              <p className="text-xs text-slate-500">
                Vos ventes, produits, images et sauvegardes restent dans <span className="font-mono">C:\ProgramData\NetPharmaPlus</span>.
                L’application locale crée une sauvegarde avant d’installer la nouvelle version.
              </p>
              <p className="text-xs text-slate-500">
                Aucun accès Internet n’est nécessaire pendant l’installation elle-même. Conservez le fichier d’installation
                et son empreinte pour vérifier qu’il n’a pas été modifié pendant le transport.
              </p>
            </div>
          </Card>

          <Card title="À propos" subtitle="Gestion de la pharmacie au quotidien">
            <div className="grid gap-2 px-5 py-4 sm:grid-cols-2">
              <InfoRow label="Version" value={server?.version || '—'} />
              <InfoRow
                label="Édition"
                value={
                  server?.edition === 'local'
                    ? 'Poste local'
                    : server?.edition
                      ? 'Poste principal partagé'
                      : '—'
                }
              />
              <InfoRow label="Assistance" value="+243 999 071 754" />
              <InfoRow label="Éditeur" value="fabricefb" />
            </div>
            <p className="px-5 pb-4 text-xs leading-relaxed text-slate-500">
              NetPharma+ réunit la caisse, le stock, les lots et péremptions, les achats, les retours
              et les rapports dans une seule application, avec un contrôle total et transparent.
            </p>
          </Card>

          <PosRulesCard view={rulesView} canManage={canManage} branchName={branch?.name ?? null} />

          <Card
            title="Paramètres système"
            subtitle="Réglages techniques — les seuils de caisse s’ajustent ci-dessus, le reste est en lecture seule"
          >
            {settingsView.loading ? (
              <Skeleton rows={6} />
            ) : settingsView.error && !settingsView.data ? (
              <ErrorState message={settingsView.error} onRetry={settingsView.refetch} />
            ) : (settingsView.data ?? []).length ? (
              <div className="overflow-auto border border-slate-300 bg-white dark:border-white/10 dark:bg-slate-900">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                      <th className="border-b border-l border-teal-950/40 px-2 py-1.5">Clé</th>
                      <th className="border-b border-l border-teal-950/40 px-2 py-1.5">Valeur</th>
                      <th className="border-b border-l border-teal-950/40 px-2 py-1.5">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(settingsView.data ?? []).map((s, i) => (
                      <tr
                        key={i}
                        className="border-b border-slate-200 odd:bg-white even:bg-slate-50/70 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60"
                      >
                        <td className="border-l border-slate-100 px-2 py-1 font-mono text-[11px] text-slate-700 dark:border-white/5 dark:text-slate-200">{String(s['key'] ?? '')}</td>
                        <td className="border-l border-slate-100 px-2 py-1 text-slate-600 dark:border-white/5 dark:text-slate-300">
                          {typeof s['value'] === 'object' ? JSON.stringify(s['value']) : String(s['value'] ?? '')}
                        </td>
                        <td className="border-l border-slate-100 px-2 py-1 text-[11px] text-slate-500 dark:border-white/5">{String(s['description'] ?? '')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="Aucun paramètre système" />
            )}
          </Card>
        </>
      )}

      {tab === 'audit' &&
        (!canAudit ? (
          <Card title="Journal d’audit">
            <Empty title="Accès refusé" hint="La permission « Consulter le journal d’audit » (audit.view) est requise." />
          </Card>
        ) : (
          <AuditTab actions={actionsView.data?.results ?? []} />
        ))}

      {tab === 'security' && (
        <SecurityTab view={healthView} theme={theme} toggleTheme={toggleTheme} />
      )}
    </div>
  )
}

function PosRulesCard({
  view,
  canManage,
  branchName,
}: {
  view: View<PosRules>
  canManage: boolean
  branchName: string | null
}) {
  const [draft, setDraft] = useState('')
  const rules = view.data
  const ceiling = num(rules?.discount_max_percent_without_approval ?? '10')

  const save = useMutation(async (value: string) => {
    await platform.setDiscountCeiling({ discount_max_percent_without_approval: value })
    setDraft('')
    view.refetch()
  })

  const parsedDraft = draft.trim() === '' ? null : parseDecimalInput(draft.trim(), 2)
  const pending = draft.trim() === '' ? ceiling : parsedDraft === null ? Number.NaN : Number(parsedDraft)
  const invalid = draft.trim() !== '' && (parsedDraft === null || !(pending >= 0 && pending <= 100))

  return (
    <Card title="Règles de caisse" subtitle={branchName ? `Branche « ${branchName} » — appliqué par le moteur de la caisse` : 'Aucune branche sélectionnée'}>
      {view.loading && !rules ? (
        <Skeleton rows={3} />
      ) : !rules ? (
        <Empty title="Règles de caisse indisponibles" hint={view.error ?? "Sélectionnez une branche pour charger ses seuils."} />
      ) : (
        <div className="space-y-3 p-5">
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Remise sans accord du gérant</p>
              <p className="text-[11px] text-slate-500">
                Au-delà de ce pourcentage — sur une ligne ou sur le ticket — la caisse exige le code d’un gérant titulaire de la
                permission « sale.discount.approve ».
              </p>
            </div>
            <span className="shrink-0 text-xl font-extrabold tabular-nums text-slate-900 dark:text-white">
              {ceiling.toFixed(2)} %
            </span>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <Field label="Nouveau seuil (0 à 100 %) — 0 % impose l’accord du gérant pour la moindre remise">
              <div className="w-40">
                <Input
                  type="text"
                  inputMode="decimal"
                  value={draft}
                  disabled={!canManage}
                  onChange={(e) => setDraft(e.target.value)}
                  className="text-right"
                  placeholder={ceiling.toFixed(2)}
                />
              </div>
            </Field>
            <Button
              disabled={!canManage || save.pending || draft.trim() === '' || invalid || parsedDraft === null}
              onClick={() => void save.run(parsedDraft ?? '0')}
            >
              {save.pending ? 'Enregistrement…' : 'Enregistrer le seuil'}
            </Button>
          </div>

          {!canManage && (
            <p className="text-[11px] text-slate-500">
              Seule la permission « settings.manage » permet de modifier ce seuil ; la caisse ne fait que l’afficher.
            </p>
          )}
          {invalid && draft.trim() !== '' && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              Le seuil doit être un pourcentage entre 0 et 100 (format Excel, point décimal, ex. 12.5).
            </p>
          )}
          {save.error && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {save.error}
            </p>
          )}

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-white/5">
              <p className="font-semibold text-slate-600 dark:text-slate-300">Durée d’un accord</p>
              <p className="text-slate-500">{num(rules.approval_valid_minutes)} minutes, un seul ticket, pour cette branche et ce caissier.</p>
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-white/5">
              <p className="font-semibold text-slate-600 dark:text-slate-300">Votre rôle en caisse</p>
              <p className="text-slate-500">
                {rules.can_approve_discount
                  ? 'Vous pouvez approuver une remise : saisissez votre code PIN à la caisse.'
                  : 'Vous ne pouvez pas approuver une remise : seul un gérant titulaire de « sale.discount.approve » le peut.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </Card>
  )
}

function CurrenciesTab({
  canManage,
  currenciesView,
  ratesView,
}: {
  canManage: boolean
  currenciesView: View<
    { id: number; code: string; name: string; symbol: string; decimal_places: number; is_active: boolean }[]
  >
  ratesView: View<
    {
      id: number
      from_currency: number
      from_code: string
      to_currency: number
      to_code: string
      rate: string
      effective_at: string
      is_active: boolean
    }[]
  >
}) {
  const currencies = currenciesView.data ?? []
  const rates = ratesView.data ?? []

  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [rateError, setRateError] = useState('')
  const updateM = useMutation((v: { id: number; rate: string }) => platform.updateExchangeRate(v.id, { rate: v.rate }))

  const [creating, setCreating] = useState(false)
  const [newFrom, setNewFrom] = useState('')
  const [newTo, setNewTo] = useState('')
  const [newRate, setNewRate] = useState('')
  const [newDate, setNewDate] = useState(() => new Date().toISOString().slice(0, 10))
  const createM = useMutation((v: { from_currency: number; to_currency: number; rate: string; effective_at: string }) =>
    platform.createExchangeRate(v),
  )

  const codeOf = (id: number) => currencies.find((c) => c.id === id)?.code ?? String(id)
  const symbolOf = (id: number) => currencies.find((c) => c.id === id)?.symbol ?? ''

  async function save(id: number) {
    const raw = (drafts[id] ?? '').trim()
    if (!raw) return
    const rate = parseDecimalInput(raw, 8)
    if (rate === null || !(Number(rate) > 0)) {
      setRateError('Taux invalide : saisissez un nombre positif (format Excel : 2300 ou 2,300.50, 8 décimales max).')
      return
    }
    setRateError('')
    const ok = await updateM.run({ id, rate })
    if (ok) {
      setDrafts((d) => {
        const next = { ...d }
        delete next[id]
        return next
      })
      ratesView.refetch()
    }
  }

  async function create() {
    if (!newFrom || !newTo || !newRate) return
    if (newFrom === newTo) return
    const rate = parseDecimalInput(newRate.trim(), 8)
    if (rate === null || !(Number(rate) > 0)) {
      setRateError('Taux invalide : saisissez un nombre positif (format Excel : 2300 ou 2,300.50, 8 décimales max).')
      return
    }
    setRateError('')
    const ok = await createM.run({
      from_currency: Number(newFrom),
      to_currency: Number(newTo),
      rate,
      effective_at: newDate,
    })
    if (ok) {
      setCreating(false)
      setNewRate('')
      createM.reset()
      ratesView.refetch()
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Devises" subtitle="Le symbole affiché sur les tickets et dans l’application">
        {currenciesView.loading ? (
          <Skeleton rows={4} />
        ) : currenciesView.error && !currenciesView.data ? (
          <ErrorState message={currenciesView.error} onRetry={currenciesView.refetch} />
        ) : currencies.length ? (
          <ul className="divide-y divide-slate-100 dark:divide-white/5">
            {currencies.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {c.code} — {c.name}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Symbole : <span className="font-mono font-semibold">{c.symbol}</span> ·{' '}
                    {plural(c.decimal_places, 'décimale')}
                  </p>
                </div>
                <Badge tone={c.is_active ? 'green' : 'slate'}>{c.is_active ? 'Active' : 'Inactive'}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Aucune devise" />
        )}
      </Card>

      <Card
        title="Taux de change"
        subtitle="Exemple : 1 dollar = 2,300 FC — le taux appliqué aux conversions"
        action={
          canManage ? (
            <Button size="sm" variant="outline" onClick={() => setCreating((v) => !v)}>
              {creating ? 'Fermer' : 'Nouveau taux'}
            </Button>
          ) : null
        }
      >
        {ratesView.loading ? (
          <Skeleton rows={4} />
        ) : ratesView.error && !ratesView.data ? (
          <ErrorState message={ratesView.error} onRetry={ratesView.refetch} />
        ) : (
          <div className="space-y-3 p-5">
            {creating && (
              <div className="rounded-xl border border-slate-200 p-4 dark:border-white/10">
                <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Nouveau taux</p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="1 unité de" required>
                    <Select value={newFrom} onChange={(e) => setNewFrom(e.target.value)}>
                      <option value="">Choisir…</option>
                      {currencies.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Vaut (dans)" required>
                    <Select value={newTo} onChange={(e) => setNewTo(e.target.value)}>
                      <option value="">Choisir…</option>
                      {currencies.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} — {c.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Taux" required>
                    <Input inputMode="decimal" placeholder="2300" value={newRate} onChange={(e) => setNewRate(e.target.value)} />
                  </Field>
                  <Field label="Date d’effet" required>
                    <Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
                  </Field>
                </div>
                {rateError && <p className="mt-2 text-xs font-medium text-rose-600">{rateError}</p>}
                {createM.error && <p className="mt-2 text-xs font-medium text-rose-600">{createM.error}</p>}
                <div className="mt-3 flex justify-end">
                  <Button
                    size="sm"
                    disabled={!newFrom || !newTo || !newRate || newFrom === newTo || createM.pending}
                    onClick={() => void create()}
                  >
                    {createM.pending ? 'Enregistrement…' : 'Enregistrer le taux'}
                  </Button>
                </div>
              </div>
            )}

            {rates.length ? (
              <ul className="divide-y divide-slate-100 dark:divide-white/5">
                {rates.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                        1 {codeOf(r.from_currency)} = {formatRate(Number(r.rate))} {codeOf(r.to_currency)}
                        <span className="ml-2 text-xs font-normal text-slate-400">({symbolOf(r.to_currency)})</span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        En vigueur au {r.effective_at}
                        {!r.is_active && ' · inactif'}
                      </p>
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-2">
                        <div className="w-28">
                          <Input
                            inputMode="decimal"
                            value={drafts[r.id] ?? formatRate(Number(r.rate))}
                            onChange={(e) => setDrafts((d) => ({ ...d, [r.id]: e.target.value }))}
                          />
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={updateM.pending || drafts[r.id] === undefined || !drafts[r.id]?.trim()}
                          onClick={() => void save(r.id)}
                        >
                          Enregistrer
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="Aucun taux de change" hint="Créez par exemple « 1 USD = 2,300 FC »." />
            )}
            {rateError && !creating && <p className="text-xs font-medium text-rose-600">{rateError}</p>}
            {updateM.error && <p className="text-xs font-medium text-rose-600">{updateM.error}</p>}
          </div>
        )}
      </Card>
    </div>
  )
}

function GeneralTab({
  canManage,
  branchId,
  companiesView,
  branchesView,
}: {
  canManage: boolean
  branchId: number | null
  companiesView: View<Company[]>
  branchesView: View<Branch[]>
}) {
  const [companyId, setCompanyId] = useState<number | null>(null)
  const [editing, setEditing] = useState<Branch | null>(null)
  const [creating, setCreating] = useState(false)
  const [toggling, setToggling] = useState<Branch | null>(null)
  const toggleM = useMutation<{ id: number; active: boolean }>((v) => branches.update(v.id, { is_active: v.active }))

  const companyList = companiesView.data ?? []
  const activeCompany = companyList.find((c) => c.id === companyId) ?? companyList[0] ?? null
  const branchList = branchesView.data ?? []

  async function confirmToggle() {
    if (!toggling) return
    const ok = await toggleM.run({ id: toggling.id, active: !toggling.is_active })
    if (ok) {
      branchesView.refetch()
      setToggling(null)
    }
  }

  const columns: Column<Branch>[] = [
    { key: 'name', label: 'Branche', cell: (b) => <span className="font-semibold">{b.name}</span> },
    { key: 'code', label: 'Code', cell: (b) => <span className="font-mono text-xs">{b.code}</span> },
    { key: 'type', label: 'Profil', cell: (b) => <Badge tone="violet">{b.business_type_label}</Badge> },
    { key: 'city', label: 'Ville', cell: (b) => b.city || '—' },
    { key: 'currency', label: 'Devise', cell: (b) => b.effective_currency },
    { key: 'manager', label: 'Gérant', cell: (b) => b.manager || '—' },
    { key: 'users', label: 'Users', align: 'right', cell: (b) => String(b.user_count) },
    {
      key: 'status',
      label: 'Statut',
      cell: (b) => (
        <div className="flex items-center gap-1">
          {b.id === branchId && <Badge tone="blue">Active</Badge>}
          <Badge tone={b.is_active ? 'green' : 'slate'}>{b.is_active ? 'En service' : 'Inactive'}</Badge>
        </div>
      ),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            label: '',
            align: 'right' as const,
            cell: (b: Branch) => (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditing(b)}>
                  Modifier
                </Button>
                <Button size="sm" variant={b.is_active ? 'outline' : 'secondary'} onClick={() => setToggling(b)}>
                  {b.is_active ? 'Désactiver' : 'Activer'}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ]

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Entreprise" subtitle="Identité sur les tickets et factures">
          {companiesView.loading ? (
            <Skeleton rows={4} />
          ) : companiesView.error && !companiesView.data ? (
            <ErrorState message={companiesView.error} onRetry={companiesView.refetch} />
          ) : activeCompany ? (
            <div className="space-y-3 p-5">
              {companyList.length > 1 && (
                <Field label="Entreprise">
                  <Select value={String(activeCompany.id)} onChange={(e) => setCompanyId(Number(e.target.value))}>
                    {companyList.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <CompanyForm company={activeCompany} canManage={canManage} onChanged={companiesView.refetch} />
            </div>
          ) : (
            <Empty title="Aucune entreprise" />
          )}
        </Card>

        <Card title="Santé & périmètre" subtitle="Contexte applicatif">
          <div className="space-y-2 p-5 text-sm">
            <InfoRow label="Branche active" value={branchId ? `#${branchId}` : 'Aucune'} />
            <InfoRow label="Entreprise" value={activeCompany?.name ?? '—'} />
            <InfoRow label="Fuseau (branche)" value={branchList.find((b) => b.id === branchId)?.timezone ?? '—'} />
            <InfoRow label="Monnaie affichée" value={branchList.find((b) => b.id === branchId)?.effective_currency ?? '—'} />
            <p className="text-[11px] leading-relaxed text-slate-500">
              La devise, le fuseau et les modules proviennent des réglages de la branche ; ils ne sont pas
              modifiables ici hors paramètres de branche.
            </p>
          </div>
        </Card>
      </div>

      <Card
        title="Branches"
        subtitle={canManage ? 'Créer, modifier, activer/désactiver' : 'Lecture seule'}
        action={
          canManage ? (
            <Button size="sm" icon={<Icon path={icons.plus} className="h-4 w-4" />} onClick={() => setCreating(true)}>
              Nouvelle branche
            </Button>
          ) : undefined
        }
      >
        {branchesView.loading ? (
          <Skeleton rows={4} />
        ) : branchesView.error && !branchesView.data ? (
          <ErrorState message={branchesView.error} onRetry={branchesView.refetch} />
        ) : (
          <Table columns={columns} rows={branchList} rowKey={(b) => b.id} empty={<Empty title="Aucune branche" />} />
        )}
      </Card>

      <Modal open={creating || editing !== null} title={editing ? `Modifier ${editing.name}` : 'Nouvelle branche'} onClose={() => { setCreating(false); setEditing(null) }}>
        <BranchForm
          branch={editing}
          companies={companyList}
          onDone={() => {
            setCreating(false)
            setEditing(null)
            branchesView.refetch()
          }}
        />
      </Modal>

      <ConfirmDialog
        open={toggling !== null}
        title={toggling?.is_active ? 'Désactiver la branche' : 'Activer la branche'}
        message={
          toggling
            ? toggling.is_main && !toggling.is_active
              ? `« ${toggling.name} » est la branche principale : la caisse refusera peut-être son activation.`
              : `Confirmer la ${toggling.is_active ? 'désactivation' : 'activation'} de « ${toggling.name} » (${toggling.code}). Cette action est journalisée.`
            : ''
        }
        confirmLabel={toggling?.is_active ? 'Désactiver' : 'Activer'}
        danger={Boolean(toggling?.is_active)}
        onConfirm={() => void confirmToggle()}
        onCancel={() => setToggling(null)}
      />
      {toggleM.error && <p className="text-xs font-medium text-rose-600">{toggleM.error}</p>}
    </div>
  )
}

function CompanyForm({ company, canManage, onChanged }: { company: Company; canManage: boolean; onChanged: () => void }) {
  const [form, setForm] = useState({
    name: company.name,
    legal_name: company.legal_name,
    email: company.email,
    phone: company.phone,
    city: company.city,
    country: company.country,
    tax_id: company.tax_id,
    logo: company.logo,
    website: company.website ?? '',
    invoice_initials: company.invoice_initials ?? '',
    tax_enabled: company.tax_enabled ?? true,
  })
  const m = useMutation<{ id: number }>((v) => companies.update(v.id, form))
  const upload = useMutation<{ file: File }>((v) =>
    companies.uploadLogo(company.id, v.file).then((updated) => {
      setForm((f) => ({ ...f, logo: updated.logo }))
      return updated
    }),
  )
  const fileRef = useRef<HTMLInputElement>(null)
  const set = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function pickLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (await upload.run({ file })) onChanged()
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Nom commercial" required>
        <Input value={form.name} onChange={set('name')} disabled={!canManage} />
      </Field>
      <Field label="Raison sociale">
        <Input value={form.legal_name} onChange={set('legal_name')} disabled={!canManage} />
      </Field>
      <Field label="E-mail">
        <Input type="email" value={form.email} onChange={set('email')} disabled={!canManage} />
      </Field>
      <Field label="Téléphone">
        <Input value={form.phone} onChange={set('phone')} disabled={!canManage} inputMode="tel" />
      </Field>
      <Field label="Ville">
        <Input value={form.city} onChange={set('city')} disabled={!canManage} />
      </Field>
      <Field label="Pays">
        <Input value={form.country} onChange={set('country')} disabled={!canManage} />
      </Field>
      <Field
        label="Site internet de la pharmacie"
        hint="Affiché sur le ticket via le QR code : en scannant, le client vérifie l’authenticité et peut ouvrir votre site."
      >
        <Input
          value={form.website}
          onChange={set('website')}
          disabled={!canManage}
          placeholder="https://www.ma-pharmacie.cd"
          inputMode="url"
        />
      </Field>
      <Field label="Identifiant fiscal (RCCM)">
        <Input value={form.tax_id} onChange={set('tax_id')} disabled={!canManage} className="font-mono" />
      </Field>
      <Field
        label="Initiales de la facture"
        hint="1 à 4 lettres en tête du numéro de facture (ex. FA1512001). Vide : déduites du nom de l’entreprise."
      >
        <Input
          value={form.invoice_initials}
          onChange={(e) => setForm((f) => ({ ...f, invoice_initials: e.target.value.toUpperCase() }))}
          disabled={!canManage}
          maxLength={4}
          className="font-mono uppercase"
          placeholder={(company.name || '').replace(/[^A-Za-z]/g, '').slice(0, 2).toUpperCase() || 'FA'}
        />
      </Field>
      <Field
        label="TVA sur les factures et tickets"
        hint="Désactivée : les ventes sont enregistrées sans TVA et les factures, tickets et PDF n’affichent plus aucune mention ou ligne TVA."
      >
        <Select
          value={form.tax_enabled ? 'yes' : 'no'}
          onChange={(e) => setForm((f) => ({ ...f, tax_enabled: e.target.value === 'yes' }))}
          disabled={!canManage}
        >
          <option value="yes">Activée — TVA calculée et affichée</option>
          <option value="no">Désactivée — masquer la TVA</option>
        </Select>
      </Field>
      <div className="sm:col-span-2">
        <Field
          label="Logo de l’entreprise"
          hint="Affiché dans la barre latérale du logiciel et en en-tête des factures imprimées. PNG ou JPEG, 2 Mo maximum."
        >
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileRef}
              type="file"
              accept=".png,.jpg,.jpeg"
              className="hidden"
              onChange={(e) => void pickLogo(e)}
            />
            <Button
              size="sm"
              variant="outline"
              icon={<Icon path={icons.upload} className="h-4 w-4" />}
              disabled={!canManage || upload.pending}
              onClick={() => fileRef.current?.click()}
            >
              {upload.pending ? 'Import en cours…' : 'Parcourir…'}
            </Button>
            <Input
              value={form.logo}
              onChange={set('logo')}
              disabled={!canManage}
              className="min-w-[200px] flex-1"
              placeholder="…ou coller l’URL de l’image"
            />
            {form.logo ? (
              <img
                src={mediaUrl(form.logo)}
                alt="Aperçu du logo"
                className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 bg-white object-cover dark:border-white/10"
              />
            ) : (
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-dashed border-slate-300 text-slate-400 dark:border-white/15">
                <Icon path={icons.box} className="h-5 w-5" />
              </span>
            )}
          </div>
          {upload.error && <p className="mt-1 text-xs font-medium text-rose-600">{upload.error}</p>}
        </Field>
      </div>
      <div className="text-[11px] text-slate-500 sm:col-span-2">
        {plural(company.branch_count, 'branche')} · profil {company.business_type_label} · statut {company.status}
      </div>
      {canManage && (
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button
            disabled={m.pending}
            icon={<Icon path={icons.check} className="h-4 w-4" />}
            onClick={() => void m.run({ id: company.id }).then((ok) => ok && onChanged())}
          >
            {m.pending ? 'Enregistrement…' : 'Enregistrer'}
          </Button>
          {m.error && <span className="text-xs font-medium text-rose-600">{m.error}</span>}
        </div>
      )}
    </div>
  )
}

function BranchForm({ branch, companies, onDone }: { branch: Branch | null; companies: Company[]; onDone: () => void }) {
  const [form, setForm] = useState({
    company: branch?.company ?? companies[0]?.id ?? 0,
    name: branch?.name ?? '',
    code: branch?.code ?? '',
    city: branch?.city ?? '',
    phone: branch?.phone ?? '',
    email: branch?.email ?? '',
    timezone: branch?.timezone ?? '',
    receipt_footer: branch?.receipt_footer ?? '',
  })
  const m = useMutation<{ branchId: number | null }>(async (v) => {
    if (!v.branchId) return branches.create(form)
    const updated = await branches.update(v.branchId, form)
    // Le nom de la branche active est affiché dans l'en-tête depuis session.user.branches :
    // sans cette mise à jour, il fallait se déconnecter/reconnecter pour voir le nouveau nom.
    if (session.user) {
      session.setUser({
        ...session.user,
        branches: session.user.branches.map((b) =>
          b.id === updated.id ? { ...b, name: updated.name, code: updated.code } : b,
        ),
      })
    }
    return updated
  })
  const set = (k: 'name' | 'code' | 'city' | 'phone' | 'email' | 'timezone' | 'receipt_footer') => (
    e: ChangeEvent<HTMLInputElement>,
  ) => setForm((f) => ({ ...f, [k]: e.target.value }))

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {companies.length > 1 && (
        <Field label="Entreprise" required>
          <Select value={String(form.company)} onChange={(e) => setForm((f) => ({ ...f, company: Number(e.target.value) }))} disabled={Boolean(branch)}>
            {companies.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Nom" required>
        <Input value={form.name} onChange={set('name')} />
      </Field>
      <Field label="Code" required error={branch ? 'Code immuable.' : undefined}>
        <Input value={form.code} onChange={set('code')} disabled={Boolean(branch)} className="font-mono" />
      </Field>
      <Field label="Ville">
        <Input value={form.city} onChange={set('city')} />
      </Field>
      <Field label="Téléphone">
        <Input value={form.phone} onChange={set('phone')} inputMode="tel" />
      </Field>
      <Field label="E-mail">
        <Input type="email" value={form.email} onChange={set('email')} />
      </Field>
      <Field label="Fuseau horaire">
        <Input value={form.timezone} onChange={set('timezone')} className="font-mono" />
      </Field>
      <div className="sm:col-span-2">
        <Field label="Pied de page du ticket">
          <Input value={form.receipt_footer} onChange={set('receipt_footer')} />
        </Field>
      </div>
      {m.error && <p className="text-xs font-medium text-rose-600 sm:col-span-2">{m.error}</p>}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button
          disabled={m.pending || !form.name || !form.code}
          onClick={() => void m.run({ branchId: branch?.id ?? null }).then((ok) => ok && onDone())}
        >
          {m.pending ? 'Enregistrement…' : 'Enregistrer la branche'}
        </Button>
      </div>
    </div>
  )
}

function ModulesTab({
  branch,
  branchRows,
  loadBranches,
  view,
}: {
  branch: { id: number; name: string; enabled_modules: string[] } | null
  branchRows: Branch[]
  loadBranches: View<Branch[]>
  view: View<{ modules: { key: string; label: string }[]; profiles: { key: string; modules: string[] }[]; enabled_modules: string[] | null }>
}) {
  const labelFor = (key: string, map: Map<string, string>) => map.get(key) ?? key
  const modulesView = view.data
  const labelMap = new Map((modulesView?.modules ?? []).map((m) => [m.key, m.label]))

  return (
    <div className="space-y-4">
      <Card
        title="Modules de la branche active"
        subtitle="Périmètre calculé par la caisse — affichage en lecture seule"
        action={<Badge tone="violet">{branch?.name ?? 'Aucune branche'}</Badge>}
      >
        {view.loading ? (
          <Skeleton rows={2} />
        ) : view.error && !view.data ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : (
          <div className="flex flex-wrap gap-2 p-5">
            {(branch?.enabled_modules ?? []).length ? (
              (branch?.enabled_modules ?? []).map((key) => (
                <Badge key={key} tone="green">
                  {labelFor(key, labelMap)}
                </Badge>
              ))
            ) : (
              <Empty title="Aucun module" hint="Sélectionnez une branche pour voir ses modules activés." />
            )}
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Catalogue de modules" subtitle="Modules actifs sur cette installation">
          {modulesView ? (
            <div className="flex flex-wrap gap-2 p-5">
              {modulesView.modules.map((m) => (
                <span key={m.key} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 dark:border-white/10 dark:text-slate-300">
                  {m.label}
                </span>
              ))}
            </div>
          ) : (
            <Empty title="Catalogue indisponible" />
          )}
        </Card>

        <Card title="Profils métiers" subtitle="Modules activés par type de commerce">
          {modulesView ? (
            <ul className="divide-y divide-slate-100 dark:divide-white/5">
              {modulesView.profiles.map((p) => (
                <li key={p.key} className="px-5 py-3">
                  <p className="text-sm font-semibold capitalize text-slate-800 dark:text-slate-100">{p.key}</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {p.modules.map((k) => (
                      <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-white/10 dark:text-slate-300">
                        {labelFor(k, labelMap)}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="Profils indisponibles" />
          )}
        </Card>
      </div>

      {branchRows.length > 0 && (
        <Card title="Modules par branche" subtitle="Répartition telle que servie par /branches/">
          {loadBranches.loading ? (
            <Skeleton rows={3} />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-white/5">
              {branchRows.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-2 px-5 py-3">
                  <span className="w-40 text-sm font-semibold text-slate-800 dark:text-slate-100">{b.name}</span>
                  {b.enabled_modules.length ? (
                    b.enabled_modules.map((k) => (
                      <Badge key={k} tone="slate">
                        {labelFor(k, labelMap)}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-xs text-slate-500">Profil par défaut</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  )
}

const MEMBER_EMAIL_RE = /^[^@\s]+@[^@\s.]+\.[^@\s]{2,}$/
const MEMBER_PHONE_RE = /^\+?[0-9 ().-]{6,20}$/

type RoleOption = { id: number; name: string; slug: string }
type IssuedPassword = { name: string; identifier: string; password: string; pin?: string }

function UsersTab({
  canUsers,
  canRoles,
  usersView,
  rolesView,
  permissionsView,
  companies,
  branchesView,
  currentBranchId,
  currentCompanyId,
}: {
  canUsers: boolean
  canRoles: boolean
  usersView: View<PlatformUser[]>
  rolesView: View<Role[]>
  permissionsView: View<{ results: PermissionOption[] }>
  companies: Company[]
  branchesView: View<Branch[]>
  currentBranchId: number | null
  currentCompanyId: number | null
}) {
  const [pinTarget, setPinTarget] = useState<{ id: number; name: string } | null>(null)
  const [editing, setEditing] = useState<{ member: PlatformUser | null } | null>(null)
  const [issued, setIssued] = useState<IssuedPassword | null>(null)
  const [deactivating, setDeactivating] = useState<PlatformUser | null>(null)
  const [reactivating, setReactivating] = useState<PlatformUser | null>(null)
  const [resetting, setResetting] = useState<PlatformUser | null>(null)
  const [revokingAll, setRevokingAll] = useState(false)
  const [revokedAll, setRevokedAll] = useState<RevokedPasswords | null>(null)
  const { user: currentUser } = useApp()
  const otherActiveCount = (usersView.data ?? []).filter((u) => u.is_active && u.id !== currentUser?.id).length
  const users = usersView.data ?? []
  const roles: RoleOption[] = (rolesView.data ?? [])
    .filter((r) => r.is_active)
    .map((r) => ({ id: r.id, name: r.is_system ? roleLabel(r.slug) : r.name, slug: r.slug }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const branchOptions = (branchesView.data ?? []).map((b) => ({ id: b.id, name: b.name }))

  const archive = useMutation(async (id: number) => {
    await platform.deactivateMember(id)
    setDeactivating(null)
    usersView.refetch()
  })
  const revive = useMutation(async (id: number) => {
    await platform.restoreMember(id)
    setReactivating(null)
    usersView.refetch()
  })
  const resetPassword = useMutation(async (member: PlatformUser) => {
    const result = await platform.resetMemberPassword(member.id)
    setResetting(null)
    setIssued({ name: member.full_name, identifier: member.login_identifier, password: result.temporary_password })
  })
  const revokeAll = useMutation(async () => {
    const result = await platform.revokeOtherPasswords()
    setRevokingAll(false)
    setRevokedAll(result)
    usersView.refetch()
  })

  const columns: Column<PlatformUser>[] = [
    {
      key: 'name',
      label: 'Utilisateur',
      cell: (u) => (
        <div>
          <p className="font-semibold">{u.full_name}</p>
          {u.job_title ? <p className="text-xs text-slate-500">{u.job_title}</p> : null}
        </div>
      ),
    },
    { key: 'identifier', label: 'Identifiants de connexion', cell: (u) => <span className="text-xs">{u.login_identifier}{u.username && u.username !== u.login_identifier ? <span className="block font-mono text-[10px] text-slate-500">Pseudo : {u.username}</span> : null}</span> },
    { key: 'roles', label: 'Rôles', cell: (u) => (u.roles.length ? u.roles.map((r) => roleLabel(r.slug)).join(', ') : '—') },
    { key: 'pin', label: 'PIN', cell: (u) => <Badge tone={u.has_pin ? 'green' : 'slate'}>{u.has_pin ? 'Défini' : 'Aucun'}</Badge> },
    { key: 'active', label: 'Statut', cell: (u) => <Badge tone={u.is_active ? 'green' : 'red'}>{u.is_active ? 'Actif' : 'Inactif'}</Badge> },
    ...(canUsers
      ? [
          {
            key: 'actions',
            label: '',
            align: 'right' as const,
            cell: (u: PlatformUser) => (
              <div className="flex flex-wrap justify-end gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setEditing({ member: u })}>
                  Modifier
                </Button>
                <Button size="sm" variant="outline" onClick={() => setPinTarget({ id: u.id, name: u.full_name })}>
                  PIN caisse
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setResetting(u)}>
                  Mot de passe
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => (u.is_active ? setDeactivating(u) : setReactivating(u))}
                >
                  {u.is_active ? 'Désactiver' : 'Réactiver'}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ]

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card
        title="Utilisateurs"
        subtitle={
          canUsers
            ? 'Un caissier peut n’avoir qu’un téléphone : ce numéro devient son identifiant de connexion'
            : 'Lecture seule — permission user.manage requise pour créer un compte ou définir un PIN'
        }
        className="xl:col-span-2"
        action={
          canUsers ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRevokingAll(true)}
                title="Donner un nouveau mot de passe temporaire à tous les autres comptes actifs"
              >
                Révoquer les autres mots de passe
              </Button>
              <Button size="sm" onClick={() => setEditing({ member: null })} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
                Nouveau membre
              </Button>
            </div>
          ) : undefined
        }
      >
        {usersView.loading ? (
          <Skeleton rows={5} />
        ) : usersView.error && !usersView.data ? (
          <ErrorState message={usersView.error} onRetry={usersView.refetch} />
        ) : (
          <Table columns={columns} rows={users} rowKey={(u) => u.id} empty={<Empty title="Aucun utilisateur" />} />
        )}
      </Card>

      <RolesCard
        canRoles={canRoles}
        rolesView={rolesView}
        permissionsView={permissionsView}
        companies={companies}
        currentCompanyId={currentCompanyId}
      />

      <PinDialog
        target={pinTarget}
        onClose={() => setPinTarget(null)}
        onDone={() => {
          setPinTarget(null)
          usersView.refetch()
        }}
      />

      {editing && (
        <MemberDialog
          member={editing.member}
          roles={roles}
          branchOptions={branchOptions}
          currentBranchId={currentBranchId}
          onClose={() => setEditing(null)}
          onSaved={(password) => {
            setEditing(null)
            usersView.refetch()
            if (password) setIssued(password)
          }}
        />
      )}

      <ConfirmDialog
        open={deactivating !== null}
        title="Désactiver ce compte"
        message={`« ${deactivating?.full_name ?? ''} » ne pourra plus ouvrir la caisse. L’historique de ses ventes reste consultable : rien n’est supprimé.`}
        confirmLabel={archive.pending ? 'Désactivation…' : 'Désactiver'}
        onConfirm={() => deactivating && void archive.run(deactivating.id)}
        onCancel={() => setDeactivating(null)}
      />

      <ConfirmDialog
        open={reactivating !== null}
        title="Réactiver ce compte"
        message={`« ${reactivating?.full_name ?? ''} » retrouvera l’accès à la caisse avec ses rôles actuels.`}
        confirmLabel={revive.pending ? 'Réactivation…' : 'Réactiver'}
        onConfirm={() => reactivating && void revive.run(reactivating.id)}
        onCancel={() => setReactivating(null)}
      />

      <ConfirmDialog
        open={resetting !== null}
        title="Réinitialiser le mot de passe"
        message={`Un nouveau mot de passe temporaire sera généré pour « ${resetting?.full_name ?? ''} ». Vous devrez le lui transmettre en main propre.`}
        confirmLabel={resetPassword.pending ? 'Génération…' : 'Générer'}
        onConfirm={() => resetting && void resetPassword.run(resetting)}
        onCancel={() => setResetting(null)}
      />

      <ConfirmDialog
        open={revokingAll}
        title="Révoquer les autres mots de passe"
        message={`Un nouveau mot de passe temporaire sera généré pour chacun des ${otherActiveCount} autre(s) compte(s) actif(s). Leurs sessions ouvertes sont fermées et chaque personne devra choisir un mot de passe personnel à sa prochaine connexion. Votre propre mot de passe n’est pas modifié.`}
        confirmLabel={revokeAll.pending ? 'Révocation…' : 'Révoquer'}
        onConfirm={() => void revokeAll.run({})}
        onCancel={() => setRevokingAll(false)}
        danger
      />

      {revokeAll.error && (
        <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-300">
          {revokeAll.error}
        </p>
      )}

      {revokedAll && (
        <Modal open title="Mots de passe révoqués" width="max-w-2xl" onClose={() => setRevokedAll(null)}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Ces mots de passe temporaires ne s’afficheront plus jamais. Notez-les et remettez-les à chaque personne en
              main propre : elle devra en choisir un personnel à sa prochaine connexion.
            </p>
            {revokedAll.results.length === 0 ? (
              <p className="border border-line px-3 py-2 text-xs text-slate-500 dark:border-white/10">
                Aucun autre compte actif à révoquer.
              </p>
            ) : (
              <div className="overflow-auto border border-line bg-white dark:border-white/10 dark:bg-slate-900">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 z-10 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50">
                    <tr>
                      <th className="bg-teal-800 px-3 py-2 dark:bg-teal-900">Personne</th>
                      <th className="bg-teal-800 px-3 py-2 dark:bg-teal-900">Identifiant de connexion</th>
                      <th className="bg-teal-800 px-3 py-2 dark:bg-teal-900">Mot de passe temporaire</th>
                    </tr>
                  </thead>
                  <tbody>
                    {revokedAll.results.map((item) => (
                      <tr key={item.id} className="border-t border-slate-100 dark:border-white/5">
                        <td className="px-3 py-1.5 font-semibold">{item.full_name || '—'}</td>
                        <td className="px-3 py-1.5">{item.login_identifier}</td>
                        <td className="px-3 py-1.5 font-mono font-semibold">{item.temporary_password}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Modal>
      )}

      {issued && (
        <Modal open title="Identifiants à transmettre" width="max-w-lg" onClose={() => setIssued(null)}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Ce mot de passe n’affichera plus jamais à l’écran. Notez-le et remettez-le à <b>{issued.name}</b>.
            </p>
            <dl className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm dark:bg-white/5">
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Identifiant de connexion</dt>
                <dd className="font-semibold">{issued.identifier}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-slate-500">Mot de passe temporaire</dt>
                <dd className="font-mono font-semibold">{issued.password}</dd>
              </div>
            </dl>
            {issued.pin ? (
              <dl className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm dark:bg-white/5">
                <div className="flex justify-between gap-3">
                  <dt className="text-slate-500">Code PIN de caisse</dt>
                  <dd className="font-mono font-semibold">{issued.pin}</dd>
                </div>
              </dl>
            ) : null}
            <p className="text-xs text-slate-500">
              {issued.pin
                ? 'À la caisse, la personne se connecte avec ce code PIN. Le mot de passe sert pour le back-office.'
                : 'À la caisse, la personne se connecte avec un code PIN : utilisez le bouton « PIN caisse » pour le lui attribuer.'}
            </p>
            <div className="flex justify-end">
              <Button onClick={() => setIssued(null)}>J’ai noté le mot de passe</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

const PERMISSION_GROUPS: Record<string, string> = {
  company: 'Entreprise',
  branch: 'Branches',
  user: 'Utilisateurs',
  role: 'Rôles et permissions',
  product: 'Produits',
  stock: 'Stock et inventaire',
  transfer: 'Transferts',
  supplier: 'Fournisseurs',
  purchase: 'Achats',
  sale: 'Ventes',
  cash: 'Caisse',
  expense: 'Dépenses',
  customer: 'Clients',
  credit: 'Crédit client',
  loyalty: 'Fidélité',
  return: 'Retours et avoirs',
  promotion: 'Promotions',
  report: 'Rapports',
  audit: 'Journal d’audit',
  settings: 'Paramètres',
  backup: 'Sauvegardes',
  print: 'Impression',
}

function roleSlug(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
}

function RolesCard({
  canRoles,
  rolesView,
  permissionsView,
  companies,
  currentCompanyId,
}: {
  canRoles: boolean
  rolesView: View<Role[]>
  permissionsView: View<{ results: PermissionOption[] }>
  companies: Company[]
  currentCompanyId: number | null
}) {
  const [editing, setEditing] = useState<{ role: Role | null } | null>(null)
  const [archiving, setArchiving] = useState<Role | null>(null)
  const archive = useMutation(async (id: number) => {
    await platform.archiveRole(id)
    setArchiving(null)
    rolesView.refetch()
  })
  const roles = (rolesView.data ?? []).filter((r) => r.is_active)
  const catalogue = permissionsView.data?.results ?? []
  const companyName = (id: number | null) =>
    id == null ? 'Toutes les entreprises' : (companies.find((c) => c.id === id)?.name ?? `Entreprise #${id}`)

  return (
    <Card
      title="Rôles et permissions"
      subtitle={
        canRoles
          ? 'Créez des rôles sur mesure ; les rôles système sont modifiables avec le mot de passe du propriétaire / gérant'
          : 'Lecture seule — permission role.manage requise pour modifier les rôles'
      }
      action={
        canRoles ? (
          <Button size="sm" onClick={() => setEditing({ role: null })} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
            Nouveau rôle
          </Button>
        ) : undefined
      }
    >
      {rolesView.loading ? (
        <Skeleton rows={4} />
      ) : rolesView.error && !rolesView.data ? (
        <ErrorState message={rolesView.error} onRetry={rolesView.refetch} />
      ) : roles.length ? (
        <ul className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto dark:divide-white/5">
          {roles.map((r) => (
            <li key={r.id} className="px-5 py-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      {r.is_system ? roleLabel(r.slug) : r.name}
                    </p>
                    {r.is_system ? <Badge tone="violet">Système</Badge> : null}
                    {!r.is_system && r.company == null ? <Badge tone="blue">Global</Badge> : null}
                    {r.slug === 'super_admin' ? <Badge tone="red">Accès complet</Badge> : null}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {r.is_system
                      ? roleHint(r.slug)
                      : r.description || `${plural(r.permissions.length, 'droit accordé')} · ${companyName(r.company)}`}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => setEditing({ role: r })}>
                    {!canRoles || r.slug === 'super_admin' ? 'Voir' : 'Modifier'}
                  </Button>
                  {canRoles && !r.is_system ? (
                    <Button size="sm" variant="ghost" onClick={() => setArchiving(r)}>
                      Archiver
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="Aucun rôle" />
      )}
      {archive.error && (
        <p className="border-t border-slate-100 px-5 py-2 text-xs font-medium text-rose-600 dark:border-white/5">
          {archive.error}
        </p>
      )}

      {editing && (
        <RoleDialog
          role={editing.role}
          catalogue={catalogue}
          companies={companies}
          currentCompanyId={currentCompanyId}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            rolesView.refetch()
          }}
        />
      )}

      <ConfirmDialog
        open={archiving !== null}
        title="Archiver ce rôle"
        message={`« ${archiving?.name ?? ''} » ne pourra plus être attribué. Les comptes qui le détiennent doivent d’abord être réaffectés : l’archivage est refusé tant qu’il reste attribué.`}
        confirmLabel={archive.pending ? 'Archivage…' : 'Archiver'}
        onConfirm={() => archiving && void archive.run(archiving.id)}
        onCancel={() => setArchiving(null)}
      />
    </Card>
  )
}

function RoleDialog({
  role,
  catalogue,
  companies,
  currentCompanyId,
  onClose,
  onSaved,
}: {
  role: Role | null
  catalogue: PermissionOption[]
  companies: Company[]
  currentCompanyId: number | null
  onClose: () => void
  onSaved: () => void
}) {
  const { user } = useApp()
  const isSuperAdmin = Boolean(user?.is_super_admin)
  const readOnly = Boolean(role?.is_system && role.slug === 'super_admin')
  const isSystemEditable = Boolean(role?.is_system && role.slug !== 'super_admin')
  const [password, setPassword] = useState('')
  const [name, setName] = useState(role ? (role.is_system ? roleLabel(role.slug) : role.name) : '')
  const [description, setDescription] = useState(role?.description ?? '')
  const [company, setCompany] = useState(
    role ? (role.company == null ? '' : String(role.company)) : isSuperAdmin ? (currentCompanyId ? String(currentCompanyId) : '') : String(currentCompanyId ?? ''),
  )
  const [selected, setSelected] = useState<Set<string>>(new Set(role?.permissions ?? []))
  const [search, setSearch] = useState('')
  const myPermissions = new Set(user?.permissions ?? [])
  const restricted = !isSuperAdmin

  const save = useMutation(
    async (body: { name: string; description: string; permissions: string[]; slug: string; company: number | null; password: string }) => {
      if (role) {
        return platform.updateRole(role.id, {
          name: body.name,
          description: body.description,
          permissions: body.permissions,
          password: body.password,
        })
      }
      return platform.createRole({
        name: body.name,
        slug: body.slug,
        description: body.description,
        company: body.company,
        permissions: body.permissions,
      })
    },
  )

  const query = search.trim().toLowerCase()
  const filtered = catalogue.filter(
    (p) => !query || p.code.toLowerCase().includes(query) || p.label.toLowerCase().includes(query),
  )
  const groups = new Map<string, PermissionOption[]>()
  for (const option of filtered) {
    const head = option.code.split('.')[0]
    const label = PERMISSION_GROUPS[head] ?? head
    groups.set(label, [...(groups.get(label) ?? []), option])
  }
  const orderedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))

  const toggle = (code: string) => {
    if (readOnly || (restricted && !myPermissions.has(code))) return
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  const restore = useMutation(async () => {
    if (!role) return
    await platform.restoreRoleDefault(role.id, password)
  })

  const submit = () => {
    if (readOnly || !name.trim() || (role !== null && !password)) return
    void save
      .run({
        name: name.trim(),
        description: description.trim(),
        permissions: [...selected].sort(),
        slug: roleSlug(name),
        company: company ? Number(company) : null,
        password,
      })
      .then((ok) => {
        if (ok) onSaved()
      })
  }

  const companyName = (id: number | null) =>
    id == null ? 'Toutes les entreprises' : (companies.find((c) => c.id === id)?.name ?? `Entreprise #${id}`)

  return (
    <Modal
      open
      title={role ? (readOnly ? `Rôle système · ${roleLabel(role.slug)}` : `Modifier le rôle · ${role.name}`) : 'Nouveau rôle'}
      width="max-w-2xl"
      onClose={onClose}
    >
      <div className="space-y-4">
        {readOnly ? (
          <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-xs text-violet-800 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-200">
            Le rôle super-administrateur garde tous les droits et ne peut pas être modifié.
          </div>
        ) : isSystemEditable ? (
          <div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-xs text-violet-800 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-200">
            Rôle livré avec la plateforme : le propriétaire ou le gérant peut ajuster ses droits après avoir saisi son mot
            de passe. Le socle minimal (vente, caisse du jour, consultation) reste toujours actif. En cas d’erreur, le bouton
            « Restaurer par défaut » remet la configuration d’origine.
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nom du rôle" required>
            <Input value={name} onChange={(e) => setName(e.target.value)} disabled={readOnly} placeholder="Ex. Assistant rayon" />
          </Field>
          {role === null && isSuperAdmin ? (
            <Field label="Périmètre" hint="Un rôle global s’applique à toutes les entreprises.">
              <Select value={company} onChange={(e) => setCompany(e.target.value)}>
                <option value="">Toutes les entreprises (global)</option>
                {companies.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Entreprise">
              <Input value={company === '' ? 'Toutes les entreprises (global)' : companyName(Number(company))} disabled />
            </Field>
          )}
          <div className="sm:col-span-2">
            <Field label="Description">
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={readOnly}
                placeholder="À quoi sert ce rôle dans la pharmacie"
              />
            </Field>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Permissions</p>
            <p className="text-[11px] text-slate-500">
              {selected.size} droit{selected.size > 1 ? 's' : ''} sélectionné{selected.size > 1 ? 's' : ''}
              {restricted ? ' · vous ne pouvez attribuer que les droits que vous détenez déjà' : ''}
            </p>
          </div>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrer les permissions…"
            className="w-full sm:w-56"
          />
        </div>

        {catalogue.length === 0 ? (
          <p className="text-xs text-slate-500">Catalogue de permissions indisponible.</p>
        ) : orderedGroups.length === 0 ? (
          <p className="text-xs text-slate-500">Aucune permission ne correspond à « {search} ».</p>
        ) : (
          <div className="max-h-[46vh] space-y-3 overflow-y-auto pr-1">
            {orderedGroups.map(([group, options]) => (
              <div key={group} className="rounded-xl border border-slate-200 p-3 dark:border-white/10">
                <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">{group}</p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {options.map((option) => {
                    const locked = readOnly || (restricted && !myPermissions.has(option.code))
                    return (
                      <label
                        key={option.code}
                        className={cx(
                          'flex items-start gap-2 rounded-lg px-2 py-1.5 text-xs',
                          locked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-white/5',
                        )}
                        title={locked && !readOnly ? 'Vous ne détenez pas ce droit.' : undefined}
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 h-4 w-4 accent-brand-700"
                          checked={selected.has(option.code)}
                          disabled={locked}
                          onChange={() => toggle(option.code)}
                        />
                        <span>
                          <span className="block font-medium text-slate-700 dark:text-slate-200">{option.label}</span>
                          <span className="block font-mono text-[10px] text-slate-400">{option.code}</span>
                        </span>
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {role !== null && !readOnly && (
          <Field
            label="Mot de passe du propriétaire / gérant"
            required
            hint="Confirme la modification du rôle avec votre mot de passe de connexion."
          >
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Votre mot de passe"
            />
          </Field>
        )}

        {save.error && <p className="text-xs font-medium text-rose-600">{save.error}</p>}
        {restore.error && <p className="text-xs font-medium text-rose-600">{restore.error}</p>}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {isSystemEditable ? (
            <Button
              variant="outline"
              className="mr-auto"
              disabled={restore.pending || save.pending || !password}
              onClick={() => void restore.run({}).then((ok) => { if (ok) onSaved() })}
            >
              {restore.pending ? 'Restauration…' : 'Restaurer par défaut'}
            </Button>
          ) : null}
          <Button variant="outline" onClick={onClose}>
            {readOnly ? 'Fermer' : 'Annuler'}
          </Button>
          {!readOnly ? (
            <Button disabled={save.pending || restore.pending || !name.trim() || (role !== null && !password)} onClick={submit}>
              {save.pending ? 'Enregistrement…' : role ? 'Enregistrer les droits' : 'Créer le rôle'}
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}

function MemberDialog({
  member,
  roles,
  branchOptions,
  currentBranchId,
  onClose,
  onSaved,
}: {
  member: PlatformUser | null
  roles: RoleOption[]
  branchOptions: { id: number; name: string }[]
  currentBranchId: number | null
  onClose: () => void
  onSaved: (issued: IssuedPassword | null) => void
}) {
  const [form, setForm] = useState({
    full_name: member?.full_name ?? '',
    job_title: member?.job_title ?? '',
    phone: member?.phone ?? '',
    email: member?.email ?? '',
    username: member?.username ?? '',
    role: String(member?.roles[0]?.id ?? ''),
    branch: String(member?.default_branch ?? currentBranchId ?? branchOptions[0]?.id ?? ''),
    pin: '',
  })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [globalError, setGlobalError] = useState<string | null>(null)

  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setForm((previous) => ({ ...previous, [key]: event.target.value }))

  function validate() {
    const next: Record<string, string> = {}
    if (form.full_name.trim().length < 2) next.full_name = 'Nom complet requis.'
    const phone = form.phone.trim()
    const email = form.email.trim()
    if (phone && !MEMBER_PHONE_RE.test(phone)) next.phone = 'Numéro invalide, ex. +243 81 234 5678.'
    if (email && !MEMBER_EMAIL_RE.test(email)) next.email = 'Format d’e-mail invalide.'
    if (!phone && !email) next.phone = 'Au moins un téléphone ou un e-mail : c’est l’identifiant de connexion.'
    const username = form.username.trim()
    if (username && !/^[A-Za-z0-9._-]{3,48}$/.test(username))
      next.username = '3 à 48 caractères : lettres, chiffres, point, tiret ou souligné, sans espace.'
    if (form.pin && !/^\d{6,8}$/.test(form.pin)) next.pin = '6 à 8 chiffres.'
    if (!form.role) next.role = 'Choisissez un rôle.'
    if (!form.branch) next.branch = 'Choisissez la branche.'
    setErrors(next)
    return Object.keys(next).length === 0
  }

  async function submit() {
    if (!validate()) return
    setPending(true)
    setGlobalError(null)
    const body: NewMemberBody = {
      full_name: form.full_name.trim(),
      job_title: form.job_title.trim(),
      phone: form.phone.trim(),
      email: form.email.trim() || null,
      username: form.username.trim() || undefined,
      roles: [Number(form.role)],
      branches: [Number(form.branch)],
      default_branch: Number(form.branch),
    }
    if (form.pin) body.pin = form.pin
    try {
      if (member) {
        await platform.updateMember(member.id, body)
        onSaved(null)
      } else {
        const created = await platform.createUser(body)
        onSaved(
          created.temporary_password
            ? {
                name: created.full_name,
                identifier: created.login_identifier,
                password: created.temporary_password,
                pin: form.pin || undefined,
              }
            : null,
        )
      }
    } catch (cause) {
      setErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      setGlobalError(cause instanceof ApiError ? cause.message : 'Enregistrement impossible.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Modal
      open
      title={member ? `Modifier ${member.full_name}` : 'Nouveau membre de l’équipe'}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={pending} onClick={() => void submit()}>
            {pending ? 'Enregistrement…' : member ? 'Enregistrer' : 'Créer le compte'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Nom complet" required error={errors.full_name}>
          <Input value={form.full_name} onChange={set('full_name')} placeholder="Chérie Kabeya" />
        </Field>
        <Field label="Poste" error={errors.job_title} hint="Affiché sur les tickets et dans l’audit.">
          <Input value={form.job_title} onChange={set('job_title')} placeholder="Caissière" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Téléphone" required={!form.email} error={errors.phone} hint="Sert d’identifiant de connexion.">
            <Input value={form.phone} onChange={set('phone')} placeholder="+243 81 234 5678" inputMode="tel" />
          </Field>
          <Field label="E-mail" required={!form.phone} error={errors.email} hint="Facultatif si un téléphone est renseigné.">
            <Input value={form.email} onChange={set('email')} placeholder="nom@entreprise.cd" />
          </Field>
        </div>
        <Field
          label="Nom d’utilisateur (facultatif)"
          error={errors.username}
          hint="Permet de se connecter avec un pseudo simple, ex. « chérie.k ». 3 à 48 caractères sans espace."
        >
          <Input value={form.username} onChange={set('username')} placeholder="pseudo" autoCapitalize="none" spellCheck={false} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Rôle" required error={errors.role} hint="Vous ne pouvez pas donner plus de droits que les vôtres.">
            <Select value={form.role} onChange={(e) => setForm((previous) => ({ ...previous, role: e.target.value }))}>
              <option value="">— Choisir —</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {roleLabel(r.slug)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Branche" required error={errors.branch}>
            <Select value={form.branch} onChange={(e) => setForm((previous) => ({ ...previous, branch: e.target.value }))}>
              <option value="">— Choisir —</option>
              {branchOptions.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field
          label="Code PIN de caisse"
          error={errors.pin}
          hint="6 à 8 chiffres, pour ouvrir la caisse sans mot de passe. Laissez vide pour ne pas en créer."
        >
          <Input
            value={form.pin}
            onChange={(e) => setForm((previous) => ({ ...previous, pin: e.target.value.replace(/\D/g, '').slice(0, 8) }))}
            inputMode="numeric"
            maxLength={8}
            className="max-w-[14rem] text-center font-mono tracking-[0.4em]"
          />
        </Field>
        {member?.roles.length && member.roles.length > 1 ? (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            Ce compte cumule {member.roles.length} rôles ({member.roles.map((r) => roleLabel(r.slug)).join(', ')}). En enregistrer un seul
            remplacera les autres.
          </p>
        ) : null}
        {!member && !form.phone && !form.email ? (
          <p className="text-xs text-slate-500">
            Sans e-mail, le téléphone devient l’identifiant : la personne se connectera avec « +243… » et le mot de passe que
            vous lui remettrez.
          </p>
        ) : null}
        {globalError && <p className="text-xs font-medium text-rose-600">{globalError}</p>}
      </div>
    </Modal>
  )
}

function PinDialog({ target, onClose, onDone }: { target: { id: number; name: string } | null; onClose: () => void; onDone: () => void }) {
  const [pin, setPin] = useState('')
  const [confirm, setConfirm] = useState('')
  const [ask, setAsk] = useState(false)
  const m = useMutation<{ id: number; pin: string }>((v) => platform.setPin(v.id, v.pin))

  const validPin = /^\d{6,8}$/.test(pin)
  const validConfirm = pin === confirm
  function reset() {
    setPin('')
    setConfirm('')
    setAsk(false)
    m.reset()
  }

  async function submit() {
    if (!target) return
    const ok = await m.run({ id: target.id, pin })
    if (ok) {
      reset()
      onDone()
    } else {
      setAsk(false)
    }
  }

  return (
    <>
      <Modal open={target !== null} title={`PIN caisse — ${target?.name ?? ''}`} onClose={() => { reset(); onClose() }}>
        <div className="space-y-3">
          <p className="text-xs text-slate-500">Le PIN doit contenir entre 6 et 8 chiffres. Il sera journalisé dans l’audit.</p>
          <Field label="Nouveau PIN" required error={!validPin && pin ? '6 à 8 chiffres requis.' : undefined}>
            <Input inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} className="text-center font-mono tracking-[0.5em]" />
          </Field>
          <Field label="Confirmer le PIN" required error={pin && !validConfirm ? 'Les PIN ne correspondent pas.' : undefined}>
            <Input inputMode="numeric" maxLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, '').slice(0, 8))} className="text-center font-mono tracking-[0.5em]" />
          </Field>
          {m.error && <p className="text-xs font-medium text-rose-600">{m.error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => { reset(); onClose() }}>
              Annuler
            </Button>
            <Button disabled={!validPin || !validConfirm || m.pending} onClick={() => setAsk(true)}>
              Définir le PIN
            </Button>
          </div>
        </div>
      </Modal>
      <ConfirmDialog
        open={ask}
        title="Confirmer le changement de PIN"
        message={`Attribuer ce PIN de caisse à « ${target?.name ?? ''} » ? Cette action est irréversible et journalisée.`}
        confirmLabel={m.pending ? 'Application…' : 'Confirmer'}
        onConfirm={() => void submit()}
        onCancel={() => setAsk(false)}
      />
    </>
  )
}

const withoutApiSuffix = (value: string) =>
  new URL(value, window.location.origin)
    .toString()
    .replace(/\/api\/v1\/?$/, '')
    .replace(/\/$/, '')

function SyncTab() {
  const { net, pendingSync, server, can } = useApp()
  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem('mc.serverUrl') ?? '')
  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const webUrl = window.location.origin
  const apiUrl = new URL(apiBase(), window.location.origin).toString().replace(/\/$/, '')

  async function test() {
    const target = (serverUrl.trim() || webUrl).replace(/\/$/, '')
    setBusy(true)
    setProbe(null)
    const identity = await checkServerIdentity(target.startsWith('/') ? target : `${target}/api/v1`)
    if (!identity.reachable) {
      setProbe({ ok: false, text: 'Rien ne répond à cette adresse depuis ce poste : vérifiez l’adresse et le réseau.' })
    } else if (!identity.ours) {
      setProbe({
        ok: false,
        text: `Quelque chose répond à cette adresse mais ce n'est pas NetPharma+${
          identity.product ? ` (produit déclaré : ${identity.product})` : ''
        }. Choisissez l'adresse de la caisse NetPharma+.`,
      })
    } else {
      setProbe({
        ok: true,
        text: `NetPharma+ ${identity.version} (${identity.edition === 'local' ? 'poste local' : 'poste principal'}) · ${
          identity.company ? `société « ${identity.company} »` : 'base non configurée'
        }.`,
      })
    }
    setBusy(false)
  }

  /** L'adresse ne servait jusqu'ici à rien : elle est maintenant appliquée à l'application. */
  async function apply() {
    const target = serverUrl.trim()
    setBusy(true)
    const identity = await checkServerIdentity(`${target.replace(/\/+$/, '')}/api/v1`)
    setBusy(false)
    if (!identity.ours) {
      setProbe({
        ok: false,
        text: identity.reachable
          ? 'Adresse non appliquée : la caisse jointe ne se déclare pas NetPharma+.'
          : 'Adresse non appliquée : aucune caisse ne répond à cette adresse.',
      })
      return
    }
    setApiBase(target)
    localStorage.setItem('mc.serverUrl', target)
    setSaved(true)
    window.setTimeout(() => window.location.reload(), 600)
  }

  return (
    <div className="space-y-4">
      <Card title="Ce poste" subtitle="Adresses utilisées par l’application sur cet appareil.">
        <div className="grid gap-3 px-5 py-4 sm:grid-cols-2">
          {server?.edition !== 'local' && (
            <>
              <div className="rounded-2xl bg-slate-50 p-3 dark:bg-white/5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Écran de la caisse</p>
                <p className="mt-1 break-all font-mono text-xs text-slate-800 dark:text-slate-100">{webUrl}</p>
              </div>
              <div className="rounded-2xl bg-slate-50 p-3 dark:bg-white/5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Adresse de l’application</p>
                <p className="mt-1 break-all font-mono text-xs text-slate-800 dark:text-slate-100">{withoutApiSuffix(apiUrl)}</p>
              </div>
            </>
          )}
          {isDesktop() && <AutostartToggle />}
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <Badge tone={net === 'online' ? 'green' : 'amber'}>
              {net === 'online'
                ? server?.edition === 'local'
                  ? 'Moteur local prêt'
                  : 'En ligne'
                : 'Hors-ligne'}
            </Badge>
            <Badge tone={isDesktop() ? 'blue' : 'slate'}>
              {isDesktop() ? 'Application Windows de la caisse' : 'Interface dans le navigateur'}
            </Badge>
            {isDesktop() && (
              <span className="text-xs text-slate-500">
                {sidecarMessage() || 'C’est cette caisse qui démarre et arrête son moteur local.'}
              </span>
            )}
            <span className="text-xs text-slate-500">
              {pendingSync.length > 0
                ? `${plural(pendingSync.length, 'opération en attente d’enregistrement', 'opérations en attente d’enregistrement')}.`
                : 'Aucune opération en attente d’enregistrement.'}
            </span>
          </div>
        </div>
      </Card>

      <Card
        title="Brancher un nouveau poste"
        subtitle="Caisse, navigateur ou application desktop : vérifiez la joignabilité de la caisse puis transmettez son adresse."
      >
        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[260px] flex-1">
              <Field label="Adresse de la caisse" hint="Ex. http://192.168.1.10:8000 — laissez vide pour tester ce poste.">
                <Input
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="http://192.168.1.10:8000"
                  className="font-mono"
                />
              </Field>
            </div>
            <Button onClick={() => void test()} disabled={busy} icon={<Icon path={icons.wifi} className="h-4 w-4" />}>
              {busy ? 'Test…' : 'Tester la connexion'}
            </Button>
            <Button
              variant="secondary"
              icon={<Icon path={icons.check} className="h-4 w-4" />}
              onClick={() => void apply()}
              disabled={!serverUrl.trim() || busy}
            >
              {saved ? 'Adresse appliquée' : 'Utiliser cette adresse'}
            </Button>
            {apiUrl !== defaultApiBase && (
              <Button
                variant="ghost"
                title={`Revenir à l'adresse compilée dans l'application : ${withoutApiSuffix(defaultApiBase)}`}
                onClick={() => {
                  setApiBase(null)
                  localStorage.removeItem('mc.serverUrl')
                  window.location.reload()
                }}
              >
                Revenir à l'adresse d'origine
              </Button>
            )}
          </div>
          {probe && (
            <p
              className={cx(
                'rounded-xl px-3 py-2 text-xs font-semibold',
                probe.ok
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                  : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
              )}
            >
              {probe.text}
            </p>
          )}
          <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-slate-500">
            <li>
              Un seul poste : tout est déjà relié, rien à saisir.
            </li>
            <li>
              Plusieurs caisses : allumez d’abord la caisse principale, puis saisissez son adresse réseau
              (ex. <span className="font-mono">192.168.1.10</span>) sur chaque autre poste.
            </li>
            <li>
              Avant d’appliquer une adresse, la caisse vérifie qu’elle parle bien à NetPharma+ — une vente ne part
              jamais vers un autre logiciel.
            </li>
          </ol>
          {server?.edition === 'local' && <RemoteAccessCard />}
        </div>
      </Card>

      {can('settings.manage') && <UpdateSourceCard />}

      {can('settings.manage') && <EcommerceCard />}

      <BackupPanel />

      <QueuePanel />
    </div>
  )
}

/**
 * Verrou de réglage : les champs restent visibles mais figés jusqu'à confirmation du mot de
 * passe du compte. Le mot de passe ne vit qu'en mémoire (état React), jamais sur disque.
 */
function useSettingsGate() {
  const [password, setPassword] = useState('')
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function openPrompt() {
    setInput('')
    setError('')
    setOpen(true)
  }

  function closePrompt() {
    if (busy) return
    setOpen(false)
    setInput('')
    setError('')
  }

  function lock() {
    setPassword('')
  }

  async function submit() {
    if (!input) {
      setError('Saisissez le mot de passe de votre compte.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await auth.confirmPassword(input)
      setPassword(input)
      setInput('')
      setOpen(false)
    } catch (err) {
      setError((err as ApiError).message || 'Mot de passe incorrect.')
    } finally {
      setBusy(false)
    }
  }

  const prompt = (
    <Modal
      open={open}
      title="Confirmer votre mot de passe"
      subtitle="La modification de ce réglage est protégée."
      onClose={closePrompt}
      footer={
        <>
          <Button variant="secondary" onClick={closePrompt} disabled={busy}>
            Annuler
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={busy || !input}
            icon={<Icon path={icons.check} className="h-4 w-4" />}
          >
            {busy ? 'Vérification…' : 'Déverrouiller'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Field label="Mot de passe de votre compte" error={error || undefined}>
          <Input
            type="password"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="••••••••"
            autoComplete="current-password"
            autoFocus
          />
        </Field>
      </form>
    </Modal>
  )

  return { unlocked: password !== '', password, openPrompt, lock, prompt }
}

function GateButton({
  gate,
  onLock,
}: {
  gate: ReturnType<typeof useSettingsGate>
  onLock: () => void
}) {
  if (gate.unlocked) {
    return (
      <Button variant="ghost" size="sm" onClick={onLock} icon={<Icon path={icons.lock} className="h-4 w-4" />}>
        Verrouiller
      </Button>
    )
  }
  return (
    <Button variant="secondary" size="sm" onClick={gate.openPrompt} icon={<Icon path={icons.lock} className="h-4 w-4" />}>
      Modifier
    </Button>
  )
}

/**
 * Adresse du fichier de mise à jour : préréglée sur la dernière version publiée par l'éditeur,
 * la caisse la lit ensuite et l'installe silencieusement depuis le bouton MAJ de Pilotage.
 * Toute modification exige le mot de passe du compte.
 */
function UpdateSourceCard() {
  const [state, setState] = useState<UpdateState | null>(null)
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const gate = useSettingsGate()

  useEffect(() => {
    void maintenance
      .updateState()
      .then((next) => {
        setState(next)
        setSource(next.source)
      })
      .catch((error) => setFailure((error as ApiError).message || 'État de la mise à jour indisponible.'))
  }, [])

  function relock() {
    gate.lock()
    if (state) setSource(state.source)
    setNotice('')
    setFailure('')
  }

  async function save(value: string) {
    if (!gate.unlocked) {
      gate.openPrompt()
      return
    }
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const next = await maintenance.updateAction({ action: 'source', source: value, password: gate.password })
      setState(next)
      setSource(next.source)
      gate.lock()
      setNotice(
        next.source_configured
          ? 'Adresse enregistrée : la caisse détectera automatiquement la prochaine version publiée.'
          : 'Adresse retirée : la vérification des mises à jour est désactivée.',
      )
    } catch (error) {
      setFailure((error as ApiError).message || 'Enregistrement impossible.')
      if ((error as ApiError).status === 403) {
        gate.lock()
        setSource(state?.source ?? '')
      }
    } finally {
      setBusy(false)
    }
  }

  const locked = !gate.unlocked

  return (
    <>
      <Card
        title="Mise à jour de l’application"
        subtitle="La caisse lit la dernière version publiée et détecte automatiquement la suivante."
        action={state ? <GateButton gate={gate} onLock={relock} /> : undefined}
      >
        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[260px] flex-1">
              <Field
                label="Adresse du fichier de mise à jour"
                hint="Préréglée automatiquement à l’installation. Toute modification demande le mot de passe de votre compte."
              >
                <Input
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="https://…/manifest.json"
                  className="font-mono"
                  disabled={locked || busy}
                />
              </Field>
            </div>
            {!locked && (
              <>
                <Button
                  onClick={() => void save(source.trim())}
                  disabled={busy || !state}
                  icon={<Icon path={icons.check} className="h-4 w-4" />}
                >
                  {busy ? 'Enregistrement…' : 'Enregistrer'}
                </Button>
                {state?.source_configured && (
                  <Button variant="ghost" onClick={() => void save('')} disabled={busy}>
                    Retirer
                  </Button>
                )}
              </>
            )}
          </div>
          {locked && state && (
            <p className="flex items-center gap-1.5 text-xs text-slate-500">
              <Icon path={icons.lock} className="h-3.5 w-3.5" />
              Réglage verrouillé — cliquez sur « Modifier » et saisissez le mot de passe de votre compte.
            </p>
          )}
          {state && (
            <p className="text-xs text-slate-500">
              Version installée :{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-200">{state.current_version}</span>
              {' · '}
              {state.source_configured
                ? 'la version suivante sera détectée automatiquement'
                : 'aucune source réglée'}
            </p>
          )}
          {notice && (
            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
              {notice}
            </p>
          )}
          {failure && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {failure}
            </p>
          )}
          <p className="text-xs leading-relaxed text-slate-500">
            Depuis Pilotage, le bouton <span className="font-semibold">MAJ</span> vérifie le fichier de mise à jour, télécharge
            l’installeur dans le dossier de données, contrôle l’empreinte du fichier puis propose le redémarrage.
            Seul un gérant ou un administrateur peut lancer cette opération.
          </p>
        </div>
      </Card>
      {gate.prompt}
    </>
  )
}

/**
 * Synchronisation sortante vers la boutique en ligne / le livreur : événements signés
 * (ventes, annulations, retours) avec file de reprise. Le secret n'est jamais relu en clair.
 */
function EcommerceCard() {
  const [state, setState] = useState<EcommerceState | null>(null)
  const [url, setUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [showUrl, setShowUrl] = useState(true)
  const [showSecret, setShowSecret] = useState(false)
  const [enabled, setEnabled] = useState(false)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const secretInputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const gate = useSettingsGate()

  useEffect(() => {
    void maintenance
      .ecommerce()
      .then((next) => {
        setState(next)
        setUrl(next.url)
        setEnabled(next.enabled)
      })
      .catch((error) => setFailure((error as ApiError).message || 'État de la synchronisation indisponible.'))
  }, [])

  function apply(next: EcommerceState) {
    setState(next)
    setUrl(next.url)
    setEnabled(next.enabled)
    setSecret(next.secret ?? '')
    setShowSecret(Boolean(next.secret))
    if (next.secret) setShowUrl(true)
  }

  function relock() {
    gate.lock()
    if (state) {
      setUrl(state.url)
      setEnabled(state.enabled)
      setSecret('')
    }
    setShowSecret(false)
    setShowUrl(true)
    setNotice('')
    setFailure('')
  }

  function generateSecret() {
    const bytes = new Uint8Array(24)
    crypto.getRandomValues(bytes)
    setSecret(Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''))
    setShowSecret(true)
    setShowUrl(true)
    setNotice(
      'Nouveau secret généré : copiez-le maintenant, puis enregistrez-le et reportez-le sur votre boutique en ligne.',
    )
  }

  async function copyValue(value: string, label: string) {
    const clean = (value ?? '').trim()
    if (!clean) {
      setFailure(`Aucune valeur à copier pour « ${label} ».`)
      return
    }
    let copied = false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(clean)
        copied = true
      }
    } catch {
      copied = false
    }
    if (!copied) {
      // Repli pour les WebView / navigateurs où l'API presse-papiers est refusée : sélection
      // temporaire d'un champ et commande de copie native.
      try {
        const area = document.createElement('textarea')
        area.value = clean
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.left = '-9999px'
        area.style.top = '0'
        document.body.appendChild(area)
        area.focus()
        area.select()
        area.setSelectionRange(0, clean.length)
        copied = document.execCommand('copy')
        area.remove()
      } catch {
        copied = false
      }
    }
    if (copied) {
      setFailure('')
      setNotice(`${label} copié dans le presse-papiers.`)
      return
    }
    // Dernier recours : afficher le champ et le sélectionner pour un Ctrl+C immédiat.
    const isUrl = label.toLowerCase().includes('url')
    if (isUrl) setShowUrl(true)
    else setShowSecret(true)
    window.setTimeout(() => {
      const target = isUrl ? urlInputRef.current : secretInputRef.current
      target?.focus()
      target?.select()
    }, 0)
    setFailure(
      `Copie automatique refusée par le navigateur : le champ « ${label} » est affiché et sélectionné, appuyez sur Ctrl+C.`,
    )
  }

  async function revealSecret() {
    if (!gate.unlocked) {
      gate.openPrompt()
      return
    }
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const next = await maintenance.ecommerceAction({ action: 'reveal', password: gate.password })
      apply(next)
      setNotice(next.message || 'Secret partagé affiché. Copiez-le puis verrouillez à nouveau les réglages.')
    } catch (error) {
      setFailure((error as ApiError).message || 'Affichage du secret impossible.')
      if ((error as ApiError).status === 403) gate.lock()
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    if (!gate.unlocked) {
      gate.openPrompt()
      return
    }
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const next = await maintenance.ecommerceAction({
        action: 'configure',
        enabled,
        url: url.trim(),
        ...(secret.trim() ? { secret: secret.trim() } : {}),
        password: gate.password,
      })
      apply(next)
      gate.lock()
      setNotice(next.message || 'Configuration enregistrée.')
    } catch (error) {
      setFailure((error as ApiError).message || 'Enregistrement impossible.')
      if ((error as ApiError).status === 403 && state) {
        gate.lock()
        setUrl(state.url)
        setEnabled(state.enabled)
        setSecret('')
      }
    } finally {
      setBusy(false)
    }
  }

  async function runAction(
    body: Parameters<typeof maintenance.ecommerceAction>[0],
    describe: (next: EcommerceState) => string,
  ) {
    setBusy(true)
    setFailure('')
    setNotice('')
    try {
      const next = await maintenance.ecommerceAction(body)
      apply(next)
      setNotice(describe(next))
    } catch (error) {
      setFailure((error as ApiError).message || 'Opération impossible.')
    } finally {
      setBusy(false)
    }
  }

  const stats = state?.stats
  const events = state?.events ?? []
  const locked = !gate.unlocked

  return (
    <>
    <Card
      title="Synchronisation e-commerce & livraison"
      subtitle="Événements sortants signés (ventes, annulations, retours) vers votre boutique en ligne ou votre livreur."
      action={state ? <GateButton gate={gate} onLock={relock} /> : undefined}
    >
      <div className="space-y-4 px-5 py-4">
        {locked && state && (
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Icon path={icons.lock} className="h-3.5 w-3.5" />
            Réglages verrouillés — cliquez sur « Modifier » et saisissez le mot de passe de votre compte.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="URL du webhook"
            hint="HTTPS obligatoire (localhost accepté pour un test local). Aucune redirection ni proxy."
          >
            <div className="flex flex-wrap gap-2">
              <Input
                ref={urlInputRef}
                type={showUrl ? 'text' : 'password'}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://boutique.exemple.tld/webhooks/netpharma"
                className="min-w-0 flex-1 font-mono"
                autoComplete="off"
                aria-label="URL du webhook"
                disabled={locked || busy}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowUrl((value) => !value)}
                title={showUrl ? 'Masquer l’URL du webhook' : 'Afficher l’URL du webhook'}
                aria-label={showUrl ? 'Masquer l’URL du webhook' : 'Afficher l’URL du webhook'}
                aria-pressed={!showUrl}
                icon={<Icon path={showUrl ? icons.eyeOff : icons.eye} className="h-4 w-4" />}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void copyValue(url, 'URL du webhook')}
                disabled={!url.trim()}
                title="Copier l’URL du webhook"
                aria-label="Copier l’URL du webhook"
                icon={<Icon path={icons.copy} className="h-4 w-4" />}
              />
            </div>
          </Field>
          <Field
            label="Secret partagé"
            hint={
              state?.secret_configured
                ? `Secret configuré (${state.secret_hint}) — cliquez « Afficher » pour le copier, ou laissez vide pour le conserver.`
                : '16 caractères minimum. Utilisez l’œil pour l’afficher et le bouton copier pour le coller dans la boutique.'
            }
          >
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Input
                  ref={secretInputRef}
                  type={showSecret ? 'text' : 'password'}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={state?.secret_configured ? '••••••••••••' : 'Générer ou saisir un secret'}
                  autoComplete="new-password"
                  className="min-w-0 flex-1 font-mono"
                  aria-label="Secret partagé"
                  disabled={locked || busy}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowSecret((value) => !value)}
                  title={showSecret ? 'Masquer le secret partagé' : 'Afficher le secret partagé'}
                  aria-label={showSecret ? 'Masquer le secret partagé' : 'Afficher le secret partagé'}
                  aria-pressed={showSecret}
                  icon={<Icon path={showSecret ? icons.eyeOff : icons.eye} className="h-4 w-4" />}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void copyValue(secret, 'Secret partagé')}
                  disabled={!secret.trim()}
                  title="Copier le secret partagé"
                  aria-label="Copier le secret partagé"
                  icon={<Icon path={icons.copy} className="h-4 w-4" />}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={generateSecret}
                  disabled={locked || busy}
                  title="Générer un secret aléatoire"
                >
                  Générer
                </Button>
                {state?.secret_configured && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void revealSecret()}
                    disabled={locked || busy}
                    title="Afficher le secret enregistré (mot de passe du compte requis)"
                    icon={<Icon path={icons.eye} className="h-4 w-4" />}
                  >
                    Afficher le secret enregistré
                  </Button>
                )}
              </div>
            </div>
          </Field>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 p-3 dark:bg-white/5">
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Activer la synchronisation sortante
            </p>
            <p className="text-[11px] leading-relaxed text-slate-500">
              Chaque vente, annulation ou retour est mis en file puis livré avec une signature HMAC.
              Les échecs réseau sont réessayés automatiquement ; un refus 4xx (hors 408/425/429) est définitif.
            </p>
          </div>
          <Toggle checked={enabled} onChange={setEnabled} disabled={locked || busy} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() => void save()}
            disabled={busy || !state || locked}
            icon={<Icon path={icons.check} className="h-4 w-4" />}
          >
            {busy ? 'Enregistrement…' : 'Enregistrer'}
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              void runAction({ action: 'test' }, (next) => {
                const flush = next.flush
                const delivered = flush?.delivered ?? 0
                const attempted = flush?.attempted ?? 0
                return delivered > 0
                  ? `Événement de test livré (${delivered}/${attempted}).`
                  : `Événement de test mis en file (${attempted} tentative(s)) : vérifiez l’URL et le secret.`
              })
            }
            disabled={busy || !state?.enabled}
          >
            Envoyer un test
          </Button>
          <Button
            variant="secondary"
            onClick={() =>
              void runAction({ action: 'flush' }, (next) => {
                const flush = next.flush
                return `File relancée : ${flush?.delivered ?? 0} livré(s) sur ${flush?.attempted ?? 0} tentative(s).`
              })
            }
            disabled={busy || !state || (stats?.pending ?? 0) + (stats?.failed ?? 0) === 0}
          >
            Relancer la file
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              void runAction({ action: 'retry-failed' }, (next) => {
                const flush = next.flush
                return `${next.requeued ?? 0} événement(s) remis en file ; ${flush?.delivered ?? 0} livré(s).`
              })
            }
            disabled={busy || !state || (stats?.failed ?? 0) === 0}
          >
            Réessayer les échecs
          </Button>
        </div>

        {stats && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <Badge tone={stats.pending > 0 ? 'amber' : 'slate'}>En attente : {stats.pending}</Badge>
            <Badge tone="green">Livrés : {stats.delivered}</Badge>
            <Badge tone={stats.failed > 0 ? 'red' : 'slate'}>En échec : {stats.failed}</Badge>
            {state?.last_delivery_at && (
              <span className="text-slate-500">Dernière livraison : {dateTimeLabel(state.last_delivery_at)}</span>
            )}
          </div>
        )}
        {state?.last_error && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
            Dernière erreur : {state.last_error}
          </p>
        )}
        {notice && (
          <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
            {notice}
          </p>
        )}
        {failure && (
          <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {failure}
          </p>
        )}

        {events.length > 0 && (
          <div className="rounded-2xl border border-slate-100 dark:border-white/10">
            <p className="border-b border-slate-100 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:border-white/10">
              Derniers événements
            </p>
            <ul className="divide-y divide-slate-100 dark:divide-white/10">
              {events.map((event) => (
                <li key={event.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">{event.event_label}</span>{' '}
                    <Badge tone={event.status === 'delivered' ? 'green' : event.status === 'failed' ? 'red' : 'amber'}>
                      {event.status_label}
                    </Badge>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {event.object_id} · {event.attempts} tentative(s) · {dateTimeLabel(event.created_at)}
                      {event.last_status_code ? ` · HTTP ${event.last_status_code}` : ''}
                    </p>
                    {event.last_error && (
                      <p className="mt-0.5 break-words text-[11px] text-rose-600 dark:text-rose-300">
                        {event.last_error}
                      </p>
                    )}
                  </div>
                  {event.status === 'failed' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction({ action: 'retry', event_id: event.id }, (next) =>
                          next.flush && next.flush.delivered > 0
                            ? 'Événement relancé et livré.'
                            : 'Événement relancé : vérifiez le résultat ci-dessus.',
                        )
                      }
                    >
                      Réessayer
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs leading-relaxed text-slate-500">
          En-tête d’authentification :{' '}
          <span className="font-mono">{state?.signature_header ?? 'X-NetPharma-Signature'}</span> ={' '}
          <span className="font-mono">
            {state?.signature_format ??
              "sha256=HMAC_SHA256(secret, timestamp + '.' + delivery_id + '.' + body)"}
          </span>
          . Chaque livraison porte aussi <span className="font-mono">X-NetPharma-Event</span>,{' '}
          <span className="font-mono">X-NetPharma-Delivery</span> et <span className="font-mono">X-NetPharma-Timestamp</span>.
        </p>
      </div>
    </Card>
    {gate.prompt}
    </>
  )
}

/** Écritures que ce poste n'a pas pu transmettre : le gérant voit laquelle bloque et pourquoi. */
/**
 * La caisse .exe porte le serveur congelé : ouvrir sa session suffit donc à remettre toute la
 * boutique en marche, et les autres postes retrouvent le serveur sans intervention.
 */
function AutostartToggle() {
  const [enabled, setEnabled] = useState(false)
  const [refused, setRefused] = useState('')

  useEffect(() => {
    void readAutostart().then(setEnabled)
  }, [])

  async function toggle() {
    try {
      setEnabled(await writeAutostart(!enabled))
      setRefused('')
    } catch (error) {
      setRefused(error instanceof Error ? error.message : 'Windows a refusé ce réglage.')
    }
  }

  return (
    <div className="rounded-2xl bg-slate-50 p-3 dark:bg-white/5 sm:col-span-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Démarrer avec Windows</p>
          <p className="text-[11px] leading-relaxed text-slate-500">
            À l’ouverture de cette session, la caisse se lance toute seule.
          </p>
        </div>
        <Toggle checked={enabled} onChange={() => void toggle()} />
      </div>
      {refused && <p className="mt-2 text-xs font-semibold text-rose-600">{refused}</p>}
    </div>
  )
}

/**
 * Accès au serveur local depuis un téléphone : même Wi-Fi (partage réseau) ou réseau privé
 * Tailscale Serve, sans jamais ouvrir de port sur la box. Chaque adresse utile est doublée d'un
 * QR code généré par le serveur (SVG en data URI, jamais de HTML injecté).
 */
function RemoteAccessCard() {
  const [state, setState] = useState<RemoteAccessState | null>(null)
  const [busy, setBusy] = useState<'lan' | 'enable' | 'disable' | 'refresh' | null>(null)
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState('')
  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null)

  async function fetchState() {
    const next = await maintenance.remoteAccess()
    setState(next)
    return next
  }

  useEffect(() => {
    void maintenance
      .remoteAccess()
      .then((next) => setState(next))
      .catch((error) => {
        setFailure((error as ApiError).message || 'État de l’accès distant indisponible.')
      })
  }, [])

  async function toggleLan() {
    if (!state) return
    setBusy('lan')
    setFailure('')
    setNotice('')
    try {
      await maintenance.shareNetwork(!state.lan)
      const next = await fetchState()
      setNotice(next.lan ? 'Partage Wi-Fi activé.' : 'Partage Wi-Fi désactivé.')
    } catch (error) {
      setFailure((error as ApiError).message)
    } finally {
      setBusy(null)
    }
  }

  async function action(kind: 'enable' | 'disable' | 'refresh') {
    setBusy(kind)
    setFailure('')
    setNotice('')
    setProbe(null)
    try {
      const next = await maintenance.setRemoteAccess(kind)
      setState(next)
      if (next.message) setNotice(next.message)
      else if (kind === 'refresh') setNotice('État actualisé.')
    } catch (error) {
      setFailure((error as ApiError).message)
      if (kind !== 'refresh') {
        try {
          await fetchState()
        } catch {
          /* l'état précédent reste affiché */
        }
      }
    } finally {
      setBusy(null)
    }
  }

  async function copy(key: string, text: string) {
    const ok = await copyToClipboard(text)
    if (!ok) {
      setFailure('Copie impossible : sélectionnez l’adresse et copiez-la à la main.')
      return
    }
    setCopied(key)
    window.setTimeout(() => setCopied((current) => (current === key ? '' : current)), 1800)
  }

  async function test(url: string) {
    setProbe(null)
    const identity = await checkServerIdentity(`${url.replace(/\/+$/, '')}/api/v1`)
    if (!identity.reachable) {
      setProbe({
        ok: false,
        text: 'Injoignable depuis ce poste. Depuis le téléphone, vérifiez que Tailscale est ouvert avec le même compte.',
      })
    } else if (!identity.ours) {
      setProbe({ ok: false, text: 'Cette adresse répond, mais pas avec NetPharma+.' })
    } else {
      setProbe({ ok: true, text: `NetPharma+ ${identity.version} répond (${identity.edition === 'local' ? 'poste local' : 'poste principal'}).` })
    }
  }

  if (!state) return null
  const ts = state.tailscale
  const lanReady = Boolean(state.lan && state.lan_url)
  const remoteReady = Boolean(state.remote_ready && state.remote_url)

  return (
    <div className="mt-1 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <Icon path={icons.phone} className="h-4 w-4" />
            Accès depuis un téléphone
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
            Gérez la pharmacie depuis le réseau Wi-Fi de la boutique ou à distance avec Tailscale. Aucune ouverture réseau
            n’est nécessaire sur la box.
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void action('refresh')}>
          {busy === 'refresh' ? 'Vérification…' : 'Actualiser'}
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Badge tone={state.lan ? 'green' : 'slate'}>{state.lan ? 'Wi-Fi partagé' : 'Wi-Fi non partagé'}</Badge>
        <Badge tone={ts.installed ? (ts.running ? 'green' : 'amber') : 'slate'}>
          {!ts.installed
            ? 'Tailscale absent'
            : ts.running
              ? 'Tailscale connecté'
              : ts.needs_login
                ? 'Tailscale : connexion requise'
                : 'Tailscale arrêté'}
        </Badge>
        {state.remote_ready && <Badge tone="green">Accès distant actif</Badge>}
      </div>

      {!state.web_available && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          L’interface navigateur n’est pas embarquée dans cette installation : seul le poste Windows reste utilisable.
        </p>
      )}
      {failure && (
        <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-200">
          {failure}
        </p>
      )}
      {notice && (
        <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200">
          {notice}
        </p>
      )}
      {probe && (
        <p
          className={cx(
            'rounded-xl px-3 py-2 text-xs font-semibold',
            probe.ok
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
              : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
          )}
        >
          {probe.text}
        </p>
      )}

      <div className="rounded-xl bg-white p-3 dark:bg-slate-950/40">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-slate-800 dark:text-slate-100">1. Même Wi-Fi (boutique)</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
              Le téléphone et ce PC sont sur la même box. Activez le partage : les autres caisses et téléphones
              joignent le poste par son adresse locale.
            </p>
          </div>
          <Toggle checked={state.lan} onChange={() => void toggleLan()} disabled={busy !== null} />
        </div>
        {lanReady && state.lan_url && (
          <AddressBox
            label="Adresse sur le Wi-Fi de la boutique"
            url={state.lan_url}
            qr={state.qr.lan}
            copied={copied === 'lan'}
            onCopy={() => void copy('lan', state.lan_url as string)}
            onTest={() => void test(state.lan_url as string)}
          />
        )}
        {state.lan && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            Le partage Wi-Fi circule en clair sur le réseau de la boutique : réservez-le à un réseau de confiance que
            vous maîtrisez. Pour un accès à distance chiffré, utilisez l’option Tailscale ci-dessous (HTTPS).
          </p>
        )}
        {state.lan && !state.lan_url && (
          <p className="mt-2 text-xs text-slate-500">
            Ce poste n’a pas d’adresse réseau détectée : branchez-le à la box, puis redémarrez la caisse.
          </p>
        )}
        {state.lan && state.lan_url && (
          <p className="mt-2 break-all text-[11px] text-slate-500">
            Autres postes de caisse : <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">{state.lan_url}</span>
          </p>
        )}
        {state.restart_required && (
          <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
            Fermez et rouvrez la caisse pour appliquer ce réglage — le changement prend effet au redémarrage, pour ne
            pas couper les caisses déjà branchées. Windows pourra demander d’autoriser NetPharma+ dans le Pare-feu :
            c’est normal seulement si vous partagez.
          </p>
        )}
      </div>

      <div className="rounded-xl bg-white p-3 dark:bg-slate-950/40">
        <p className="text-xs font-bold text-slate-800 dark:text-slate-100">2. À distance (Tailscale)</p>
        {!ts.installed && (
          <>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              Tailscale crée un réseau privé chiffré entre ce PC et vos appareils, sans exposition directe sur Internet ni
              achat de domaine. Installez-le sur ce PC, puis installez l’application Tailscale sur le téléphone
              (Play Store / App Store) et connectez les deux au même compte.
            </p>
            <CommandLine
              command={state.commands.install}
              copied={copied === 'install'}
              onCopy={() => void copy('install', state.commands.install)}
            />
            <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
              Vous pouvez aussi le télécharger sur <span className="font-semibold">tailscale.com/download</span>.
              Revenez ensuite sur cet écran puis cliquez sur « Actualiser ».
            </p>
          </>
        )}
        {ts.installed && !ts.running && (
          <>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              Tailscale est installé mais n’est pas connecté sur ce poste. Ouvrez l’application Tailscale (ou exécutez
              la commande ci-dessous dans un terminal), connectez-vous avec le même compte que sur le téléphone, puis
              cliquez sur « Actualiser ».
            </p>
            <CommandLine
              command={state.commands.login}
              copied={copied === 'login'}
              onCopy={() => void copy('login', state.commands.login)}
            />
            {ts.error && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{ts.error}</p>}
          </>
        )}
        {ts.installed && ts.running && (
          <>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              Ce poste est connecté au réseau privé Tailscale{ts.tailnet ? ` « ${ts.tailnet} »` : ''}. Activez
              Tailscale Serve : le téléphone ouvrira l’application en HTTPS sur le nom privé du poste, sans l’exposer
              directement sur Internet.
            </p>
            {ts.dns_name ? (
              <p className="mt-2 break-all text-[11px] text-slate-600 dark:text-slate-300">
                Nom privé du poste :{' '}
                <span className="font-mono font-semibold text-slate-900 dark:text-white">{ts.dns_name}</span>
              </p>
            ) : (
              <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
                Aucun nom MagicDNS détecté : activez MagicDNS dans la console Tailscale, puis actualisez.
              </p>
            )}
            {!remoteReady && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => void action('enable')}
                  disabled={busy !== null || !state.port || !ts.dns_name}
                  icon={<Icon path={icons.wifi} className="h-4 w-4" />}
                >
                  {busy === 'enable' ? 'Activation…' : 'Activer l’accès distant'}
                </Button>
                <span className="text-[11px] text-slate-500">Windows peut demander les droits administrateur.</span>
              </div>
            )}
            {remoteReady && state.remote_url && (
              <>
                <AddressBox
                  label="Adresse HTTPS du téléphone"
                  url={state.remote_url}
                  qr={state.qr.remote}
                  copied={copied === 'remote'}
                  onCopy={() => void copy('remote', state.remote_url as string)}
                  onTest={() => void test(state.remote_url as string)}
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void action('disable')}
                    disabled={busy !== null}
                  >
                    {busy === 'disable' ? 'Désactivation…' : 'Désactiver l’accès distant'}
                  </Button>
                  <span className="text-[11px] text-slate-500">
                    Coupe uniquement la publication HTTPS 443 de ce poste.
                  </span>
                </div>
              </>
            )}
            {state.port && (
              <details className="mt-3 text-[11px] text-slate-500">
                <summary className="cursor-pointer font-semibold">
                  Commande à exécuter dans un terminal administrateur si le bouton échoue
                </summary>
                <CommandLine
                  command={state.commands.serve}
                  copied={copied === 'serve'}
                  onCopy={() => void copy('serve', state.commands.serve)}
                />
                <p className="mt-1 break-all">
                  Pour couper : <span className="font-mono">{state.commands.disable}</span>
                </p>
              </details>
            )}
            {state.serve.error && (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{state.serve.error}</p>
            )}
          </>
        )}
      </div>

      <div className="rounded-xl bg-white p-3 dark:bg-slate-950/40">
        <p className="text-xs font-bold text-slate-800 dark:text-slate-100">3. Installer sur le téléphone</p>
        <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-slate-500">
          <li>
            Scannez le QR code avec l’appareil photo du téléphone, ou recopiez l’adresse dans son navigateur.
          </li>
          <li>Connectez-vous avec votre compte NetPharma+ habituel : les rôles et permissions restent ceux du compte.</li>
          <li>
            Android : menu <span className="font-semibold">⋮</span> → « Ajouter à l’écran d’accueil ». iPhone :
            Partager → « Sur l’écran d’accueil ».
          </li>
          <li>
            L’adresse HTTPS Tailscale installe une vraie application (PWA) ; l’adresse Wi-Fi reste utilisable dans le
            navigateur.
          </li>
        </ol>
        <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
          À distance, n’exposez jamais l’application ni la base de données directement sur Internet : Tailscale crée un
          réseau privé chiffré entre vos appareils. Désactivez l’accès distant quand vous ne l’utilisez pas.
        </p>
      </div>
    </div>
  )
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* origine non sécurisée ou permission refusée : repli ci-dessous */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function CommandLine({ command, copied, onCopy }: { command: string; copied: boolean; onCopy: () => void }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded-lg bg-slate-100 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">
        {command}
      </code>
      <Button size="sm" variant="secondary" onClick={onCopy}>
        {copied ? 'Copié' : 'Copier'}
      </Button>
    </div>
  )
}

function AddressBox({
  label,
  url,
  qr,
  copied,
  onCopy,
  onTest,
}: {
  label: string
  url: string
  qr: string | null
  copied: boolean
  onCopy: () => void
  onTest: () => void
}) {
  return (
    <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start">
      {qr && (
        <img
          src={qr}
          alt={`QR code pour ${url}`}
          className="h-36 w-36 shrink-0 self-center border border-slate-200 bg-white p-2 sm:self-start"
        />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
        <p className="break-all font-mono text-xs font-semibold text-slate-900 dark:text-white">{url}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={onCopy}>
            {copied ? 'Adresse copiée' : 'Copier l’adresse'}
          </Button>
          <Button size="sm" variant="secondary" onClick={onTest}>
            Tester
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Sauvegardes du poste. La base SQLite et les images vivent dans le dossier de données du serveur
 * local : une archive par jour est créée au démarrage, le gérant peut en forcer une, la télécharger
 * sur clé USB, ou revenir en arrière en un clic.
 */
function BackupPanel() {
  const { user, net } = useApp()
  const state = useAsync(() => maintenance.backups(), [])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [target, setTarget] = useState<string | null>(null)

  async function save() {
    setBusy(true)
    try {
      const created = await maintenance.createBackup()
      setNotice({ ok: true, text: `Sauvegarde créée : ${created.name} (${created.size_kb} Ko).` })
      state.refetch()
    } catch (error) {
      setNotice({ ok: false, text: (error as ApiError).message })
    } finally {
      setBusy(false)
    }
  }

  async function download(name: string) {
    setBusy(true)
    try {
      await maintenance.downloadBackup(name)
      setNotice({ ok: true, text: `Archive téléchargée : ${name}. Gardez-la hors du poste de caisse.` })
    } catch (error) {
      setNotice({ ok: false, text: (error as ApiError).message })
    } finally {
      setBusy(false)
    }
  }

  async function restore() {
    if (!target) return
    setBusy(true)
    try {
      const result = await maintenance.restoreBackup(target)
      setNotice({
        ok: true,
        text: `Base restaurée depuis ${result.restored.name}. L'état d'avant est gardé sous ${result.previous.name}.`,
      })
      setTarget(null)
      state.refetch()
    } catch (error) {
      setNotice({ ok: false, text: (error as ApiError).message })
    } finally {
      setBusy(false)
    }
  }

  const rows = state.data?.backups ?? []
  return (
    <Card
      title="Sauvegardes de l’établissement"
      subtitle={
        state.data
          ? `La caisse en crée une par jour au démarrage. Dossier : ${state.data.folder}`
          : 'Archives de la base et des images du poste.'
      }
    >
      <div className="space-y-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void save()} disabled={busy || net !== 'online'} icon={<Icon path={icons.download} className="h-4 w-4" />}>
            Sauvegarder maintenant
          </Button>
          {state.loading && <span className="text-xs text-slate-500">Lecture du dossier…</span>}
          {!state.loading && rows.length === 0 && (
            <span className="text-xs text-slate-500">Aucune archive pour l’instant.</span>
          )}
        </div>

        {state.error && <ErrorState message={state.error} onRetry={state.refetch} />}

        {notice && (
          <p
            className={cx(
              'rounded-xl px-3 py-2 text-xs font-semibold',
              notice.ok
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
            )}
          >
            {notice.text}
          </p>
        )}

        {rows.length > 0 && (
          <ul className="divide-y divide-slate-100 dark:divide-white/5">
            {rows.map((row) => (
              <li key={row.name} className="flex flex-wrap items-center gap-2 py-2">
                <div className="mr-auto">
                  <p className="font-mono text-xs text-slate-700 dark:text-slate-200">{row.name}</p>
                  <p className="text-[11px] text-slate-500">
                    {new Date(row.created_at).toLocaleString('fr-FR')} · {row.size_kb} Ko
                  </p>
                </div>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void download(row.name)}>
                  Télécharger
                </Button>
                {user?.is_super_admin && (
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => setTarget(row.name)}>
                    Restaurer
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <p className="text-[11px] leading-relaxed text-slate-500">
          Une restauration remplace les écritures postérieures à l’archive choisie ; le poste garde néanmoins
          l’instant d’avant sous « …-avant-restauration.zip ». Après une restauration, redémarrez la caisse.
        </p>
      </div>

      <ConfirmDialog
        open={target !== null}
        danger
        title="Restaurer cette sauvegarde ?"
        message={`La base du poste sera remplacée par ${target ?? ''}. Les ventes enregistrées après cette archive seront retirées de la caisse (elles restent dans l’archive de sécurité).`}
        confirmLabel="Restaurer"
        onConfirm={() => void restore()}
        onCancel={() => setTarget(null)}
      />
    </Card>
  )
}

function QueuePanel() {
  const { pendingSync, can } = useApp()
  const [busy, setBusy] = useState(false)
  if (pendingSync.length === 0) return null
  const quarantined = pendingSync.filter((row) => row.attempts >= MAX_ATTEMPTS)

  async function replay() {
    setBusy(true)
    for (const row of quarantined) await outbox.resetAttempts(row)
    try {
      await sync()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card
      title={`File de synchronisation — ${plural(pendingSync.length, 'écriture')}`}
      subtitle="Ventes et règlements pris sur ce poste et non encore confirmés par la caisse."
    >
      <div className="space-y-2 px-5 py-4">
        {pendingSync.map((row) => {
          const stuck = row.attempts >= MAX_ATTEMPTS
          return (
            <div
              key={row.id}
              className={cx(
                'flex flex-wrap items-center gap-3 rounded-2xl border px-3 py-2',
                stuck
                  ? 'border-rose-200 bg-rose-50 dark:border-rose-500/30 dark:bg-rose-500/10'
                  : 'border-slate-200 bg-white dark:border-white/10 dark:bg-white/5',
              )}
            >
              <Badge tone={stuck ? 'red' : 'amber'}>{stuck ? 'En quarantaine' : plural(row.attempts, 'essai')}</Badge>
              <span className="flex-1 text-xs font-semibold text-slate-700 dark:text-slate-200">{row.label}</span>
              <span className="font-mono text-[11px] text-slate-500">{new Date(row.createdAt).toLocaleString('fr-FR')}</span>
              {row.lastError && (
                <span className="w-full text-[11px] font-medium text-rose-700 dark:text-rose-300">{row.lastError}</span>
              )}
              {stuck && can('settings.manage') && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      void outbox.resetAttempts(row).then(() => sync())
                    }}
                  >
                    Rejouer
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Retirer de la file : l'écriture ne sera jamais enregistrée par la caisse."
                    onClick={() => void outbox.drop(row.id)}
                  >
                    Abandonner
                  </Button>
                </div>
              )}
            </div>
          )
        })}
        {quarantined.length > 0 && can('settings.manage') && (
          <p className="text-xs text-slate-500">
            Ces écritures ont été refusées {MAX_ATTEMPTS} fois. Corrigez la cause (stock, caisse ouverte) puis rejouez,
            sinon la caisse reste comptablement fausse.
          </p>
        )}
        <div className="flex justify-end">
          <Button disabled={busy} onClick={() => void replay()}>
            {busy ? 'Synchronisation…' : 'Synchroniser maintenant'}
          </Button>
        </div>
      </div>
    </Card>
  )
}

function AuditTab({ actions }: { actions: { code: string; label: string }[] }) {
  const [action, setAction] = useState('all')
  const [ordering, setOrdering] = useState('-created_at')
  const view = useAsync(
    () => audit.list({ action: action === 'all' ? undefined : action, ordering }),
    [action, ordering],
  )
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState('')
  const rows = view.data ?? []

  async function exportJournal() {
    if (exportBusy) return
    setExportBusy(true)
    setExportError('')
    try {
      await audit.exportCsv({ action: action === 'all' ? undefined : action, ordering })
    } catch {
      setExportError('Export du journal impossible.')
    } finally {
      setExportBusy(false)
    }
  }

  const columns: Column<AuditEntry>[] = [
    { key: 'created_at', label: 'Date', cell: (e) => <span className="text-xs text-slate-500">{new Date(e.created_at).toLocaleString('fr-FR')}</span> },
    { key: 'action_label', label: 'Action', cell: (e) => <Badge tone="blue">{e.action_label}</Badge> },
    { key: 'user_label', label: 'Utilisateur', cell: (e) => e.user_label || '—' },
    { key: 'model', label: 'Modèle', cell: (e) => <span className="font-mono text-xs">{e.model_name}</span> },
    { key: 'object', label: 'Objet', cell: (e) => <span className="font-mono text-xs">{e.object_id || '—'}</span> },
    { key: 'branch', label: 'Branche', cell: (e) => e.branch_name || '—' },
    { key: 'reason', label: 'Motif', cell: (e) => <span className="text-xs text-slate-500">{e.reason || '—'}</span> },
  ]

  return (
    <Card
      title="Journal d’audit"
      subtitle="Registre append-only, filtré sur votre périmètre"
      action={
        <div className="flex items-center gap-2">
          <div className="w-52">
            <Select value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="all">Toutes les actions</option>
              {actions.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-40">
            <Select value={ordering} onChange={(e) => setOrdering(e.target.value)}>
              <option value="-created_at">Plus récent</option>
              <option value="created_at">Plus ancien</option>
            </Select>
          </div>
          <Button size="sm" variant="outline" disabled={exportBusy} onClick={() => void exportJournal()}>
            {exportBusy ? '…' : 'Exporter'}
          </Button>
        </div>
      }
    >
      {exportError && (
        <p className="border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
          {exportError}
        </p>
      )}
      {view.loading ? (
        <Skeleton rows={6} />
      ) : view.error && !view.data ? (
        <ErrorState message={view.error} onRetry={view.refetch} />
      ) : (
        <Table columns={columns} rows={rows} rowKey={(e) => e.id} empty={<Empty title="Journal vide" hint="Aucune action pour ce filtre." />} />
      )}
    </Card>
  )
}

function SecurityTab({
  view,
  theme,
  toggleTheme,
}: {
  view: View<{ status: string; database: string }>
  theme: 'light' | 'dark'
  toggleTheme: () => void
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Card title="Santé du système" subtitle="Vérification en direct du moteur local et de la base de données">
          <div className="space-y-3 p-5">
            {view.loading ? (
              <Skeleton rows={2} />
            ) : view.error && !view.data ? (
              <ErrorState message={view.error} onRetry={view.refetch} />
            ) : view.data ? (
              <>
                <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 dark:bg-white/5">
                  <span className="text-sm text-slate-600 dark:text-slate-300">Moteur local</span>
                  <Badge tone={view.data.status === 'ok' ? 'green' : 'red'}>
                    {view.data.status === 'ok' ? 'Opérationnel' : view.data.status}
                  </Badge>
                </div>
                <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 dark:bg-white/5">
                  <span className="text-sm text-slate-600 dark:text-slate-300">Base de données</span>
                  <Badge tone={view.data.database === 'ok' ? 'green' : 'red'}>
                    {view.data.database === 'ok' ? 'Base de données OK' : 'Base de données en erreur'}
                  </Badge>
                </div>
              </>
            ) : (
              <Empty title="Aucune donnée de santé" />
            )}
          </div>
        </Card>

        <Card title="Apparence" subtitle="Préférence locale">
          <div className="flex items-center justify-between p-5">
            <div>
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Thème sombre</p>
              <p className="text-[11px] text-slate-500">{theme === 'dark' ? 'Sombre actif' : 'Clair actif'}</p>
            </div>
            <Toggle checked={theme === 'dark'} onChange={toggleTheme} />
          </div>
        </Card>
      </div>

      <div className="space-y-4">
        <PasswordCard />
      </div>
    </div>
  )
}

function PasswordCard() {
  const { user } = useApp()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [done, setDone] = useState(false)
  const m = useMutation((v: { current: string; next: string }) => auth.changePassword(v.current, v.next))

  const validNext = next.length >= 10
  const validConfirm = next === confirm

  function submit() {
    setDone(false)
    if (!validNext || !validConfirm) return
    void m.run({ current, next }).then((ok) => {
      if (ok) {
        setDone(true)
        setCurrent('')
        setNext('')
        setConfirm('')
      }
    })
  }

  return (
    <Card title="Changer mon mot de passe" subtitle="Minimum 10 caractères">
      <div className="space-y-3 p-5">
        <Field label="Mot de passe actuel" required>
          <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="Nouveau mot de passe" required error={next && !validNext ? '10 caractères minimum.' : undefined}>
          <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Confirmation" required error={confirm && !validConfirm ? 'Les mots de passe diffèrent.' : undefined}>
          <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {m.error && <p className="text-xs font-medium text-rose-600">{m.error}</p>}
        {done && (
          <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600">
            <Icon path={icons.check} className="h-4 w-4" /> Mot de passe mis à jour.
          </p>
        )}
        <Button disabled={!current || !validNext || !validConfirm || m.pending} className="w-full" onClick={submit}>
          {m.pending ? 'Mise à jour…' : 'Mettre à jour'}
        </Button>
        {user?.is_super_admin && (
          <p className="border-t border-slate-100 pt-3 text-[11px] leading-relaxed text-slate-500 dark:border-white/10 dark:text-slate-400">
            Mot de passe actuel oublié ? Ouvrez « Mon compte » en haut à droite (ou l’écran de connexion) et
            réinitialisez-le avec votre code PIN de caisse.
          </p>
        )}
      </div>
    </Card>
  )
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-2.5 dark:bg-white/5">
      <span className="text-xs text-slate-500">{label}</span>
      <span className="text-right font-semibold text-slate-800 dark:text-slate-100">{value}</span>
    </div>
  )
}

const TAX_KINDS: { value: TaxTemplateKind; label: string }[] = [
  { value: 'standard', label: 'Taux standard' },
  { value: 'reduced', label: 'Taux réduit' },
  { value: 'zero', label: 'Taux nul' },
  { value: 'exempt', label: 'Exonéré' },
]

function TaxesTab({
  canManage,
  companyId,
  companyNames,
  view,
}: {
  canManage: boolean
  companyId: number | null
  companyNames: Record<number, string>
  view: View<TaxTemplate[]>
}) {
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<TaxTemplate | null>(null)
  const [deleting, setDeleting] = useState<TaxTemplate | null>(null)
  const [notice, setNotice] = useState('')

  const deleteM = useMutation(async (row: TaxTemplate) => {
    await taxTemplates.remove(row.id)
  })

  const rows = view.data ?? []

  function openCreate() {
    setEditing(null)
    setNotice('')
    setFormOpen(true)
  }

  function openEdit(row: TaxTemplate) {
    setEditing(row)
    setNotice('')
    setFormOpen(true)
  }

  async function confirmDelete() {
    if (!deleting) return
    setNotice('')
    const ok = await deleteM.run(deleting)
    if (!ok) return
    setNotice(`Taux « ${deleting.name} » supprimé.`)
    setDeleting(null)
    view.refetch()
  }

  const multiCompany = new Set(rows.map((t) => t.company ?? 0)).size > 1
  const columns: Column<TaxTemplate>[] = [
    {
      key: 'name',
      label: 'Taux de TVA',
      cell: (t) => (
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">{t.name}</p>
          <p className="font-mono text-[11px] text-slate-500">{t.code}</p>
        </div>
      ),
    },
    ...(multiCompany
      ? [
          {
            key: 'company',
            label: 'Entreprise',
            cell: (t: TaxTemplate) => (
              <span className="text-xs text-slate-600 dark:text-slate-300">
                {t.company === null ? 'Toutes' : companyNames[t.company] ?? `Entreprise #${t.company}`}
              </span>
            ),
          } satisfies Column<TaxTemplate>,
        ]
      : []),
    {
      key: 'kind',
      label: 'Type',
      cell: (t) => <span className="text-xs">{TAX_KINDS.find((k) => k.value === t.kind)?.label ?? t.kind}</span>,
    },
    {
      key: 'rate',
      label: 'Taux',
      align: 'right',
      cell: (t) => <span className="font-mono font-semibold">{num(Number(t.rate))} %</span>,
    },
    {
      key: 'status',
      label: 'Statut',
      cell: (t) => (
        <div className="flex flex-wrap gap-1.5">
          {t.is_default && <Badge tone="blue">Par défaut</Badge>}
          <Badge tone={t.is_active ? 'green' : 'slate'}>{t.is_active ? 'Actif' : 'Inactif'}</Badge>
        </div>
      ),
    },
  ]

  if (canManage) {
    columns.push({
      key: 'actions',
      label: '',
      align: 'right',
      cell: (t) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button size="sm" variant="outline" onClick={() => openEdit(t)}>
            Modifier
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDeleting(t)}>
            <span className="text-rose-600 dark:text-rose-300">Supprimer</span>
          </Button>
        </div>
      ),
    })
  }

  return (
    <div className="space-y-4">
      {notice && (
        <p className="rounded-xl bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">
          {notice}
        </p>
      )}
      {deleteM.error && (
        <p className="rounded-xl bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
          {deleteM.error}
        </p>
      )}
      <Card
        title="Taux de TVA"
        subtitle="Les taux proposés au catalogue produits et appliqués sur les tickets et rapports"
        action={
          canManage ? (
            <Button size="sm" onClick={openCreate}>
              Nouveau taux
            </Button>
          ) : null
        }
      >
        {view.loading && !view.data ? (
          <Skeleton rows={4} />
        ) : view.error && !view.data ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : rows.length ? (
          <Table columns={columns} rows={rows} rowKey={(t) => t.id} />
        ) : (
          <Empty title="Aucun taux de TVA" hint="Créez par exemple « TVA 16 % » ou « Exonéré »." />
        )}
      </Card>

      {formOpen && (
        <TaxFormModal
          key={editing?.id ?? 'new'}
          template={editing}
          companyId={companyId}
          onClose={() => setFormOpen(false)}
          onSaved={(message) => {
            setFormOpen(false)
            setNotice(message)
            view.refetch()
          }}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        title="Supprimer le taux de TVA"
        message={`Supprimer « ${deleting?.name ?? ''} » ? Les produits qui l’utilisent devront recevoir un autre taux.`}
        confirmLabel="Supprimer"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  )
}

function TaxFormModal({
  template,
  companyId,
  onClose,
  onSaved,
}: {
  template: TaxTemplate | null
  companyId: number | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const editing = template !== null
  const [name, setName] = useState(template?.name ?? '')
  const [code, setCode] = useState(template?.code ?? '')
  const [kind, setKind] = useState<TaxTemplateKind>(template?.kind ?? 'standard')
  const [rate, setRate] = useState(template?.rate ?? '16')
  const [isDefault, setIsDefault] = useState(template?.is_default ?? false)
  const [isActive, setIsActive] = useState(template?.is_active ?? true)

  const rateCanonical = rate.trim() === '' ? null : parseDecimalInput(rate.trim(), 3)
  const rateValue = rateCanonical === null ? Number.NaN : Number(rateCanonical)
  const rateOk = rateCanonical !== null && Number.isFinite(rateValue) && rateValue >= 0 && rateValue <= 100
  const canSubmit = name.trim().length > 0 && code.trim().length > 0 && rateOk

  const saveM = useMutation<void>(async () => {
    const payload: TaxTemplateInput = {
      company: template?.company ?? companyId,
      name: name.trim(),
      code: code.trim().toUpperCase(),
      kind,
      rate: rateCanonical ?? '0',
      is_default: isDefault,
      is_active: isActive,
    }
    if (template) await taxTemplates.update(template.id, payload)
    else await taxTemplates.create(payload)
    if (isDefault && isActive) {
      const siblings = (await taxTemplates.list()).filter(
        (t) => t.id !== template?.id && t.is_default && (t.company ?? null) === (payload.company ?? null),
      )
      await Promise.all(siblings.map((t) => taxTemplates.update(t.id, { is_default: false })))
    }
  })

  async function submit() {
    if (!canSubmit) return
    const ok = await saveM.run()
    if (ok) onSaved(editing ? `Taux « ${name.trim()} » modifié.` : `Taux « ${name.trim()} » créé.`)
  }

  return (
    <Modal
      open
      title={editing ? 'Modifier le taux de TVA' : 'Nouveau taux de TVA'}
      subtitle="Le taux s’applique aux produits qui le choisissent dans leur fiche."
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={!canSubmit || saveM.pending} onClick={() => void submit()}>
            {saveM.pending ? 'Enregistrement…' : editing ? 'Enregistrer' : 'Créer'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {saveM.error && (
          <p className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
            {saveM.error}
          </p>
        )}
        <Field label="Libellé" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} placeholder="Ex. TVA 16 %" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Code" required hint="Sigle court affiché sur les documents.">
            <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={16} placeholder="TVA16" />
          </Field>
          <Field
            label="Taux (%)"
            required
            error={
              rate.trim() !== ''
                ? !rateOk
                  ? 'Taux invalide : entre 0 et 100, format Excel (ex. 16 ou 16.5).'
                  : undefined
                : 'Saisissez un taux entre 0 et 100.'
            }
          >
            <Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="16" />
          </Field>
        </div>
        <Field label="Type">
          <Select value={kind} onChange={(e) => setKind(e.target.value as TaxTemplateKind)}>
            {TAX_KINDS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Taux par défaut</p>
            <p className="text-[11px] text-slate-500">Proposé d’abord lors de la création d’un produit.</p>
          </div>
          <Toggle checked={isDefault} onChange={setIsDefault} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Actif</p>
            <p className="text-[11px] text-slate-500">Désactivez pour retirer ce taux des choix sans le supprimer.</p>
          </div>
          <Toggle checked={isActive} onChange={setIsActive} />
        </div>
      </div>
    </Modal>
  )
}
