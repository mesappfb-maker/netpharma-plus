import { useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { Badge, Button, Field, Icon, Input, Modal, Select, icons, cx } from '../components/ui'
import { useApp } from '../components/AppShell'
import { apiFailure } from '../api/client'
import { auth, branches } from '../api/resources'
import { session, type BranchBrief, type SessionUser } from '../api/session'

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
  const { user, setBranch, can, logout } = useApp()
  const [creating, setCreating] = useState(false)
  const list = user?.branches ?? []

  if (!user) return <Navigate to="/login" replace />

  const companies = user.available_companies ?? []
  const canCreate = can('branch.manage') && companies.length > 0 && (user.is_super_admin || list.length > 0)

  const pick = (branch: BranchBrief) => {
    setBranch(branch)
    navigate(window.matchMedia('(max-width: 1023px)').matches ? '/app/pilotage' : '/app/dashboard')
  }

  const changeUser = () => {
    logout()
    navigate('/login', { replace: true })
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
            onClick={changeUser}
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
              {user.is_super_admin && canCreate
                ? 'Créez votre première branche ci-dessous pour ouvrir votre espace.'
                : 'Demandez à un administrateur de vous affecter une branche, puis reconnectez-vous.'}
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

          {canCreate && (
            <button
              type="button"
              onClick={() => setCreating(true)}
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

      {creating && canCreate && (
        <NewBranchModal
          user={user}
          onClose={() => setCreating(false)}
          onCreated={(branch) => {
            setCreating(false)
            pick(branch)
          }}
        />
      )}
    </div>
  )
}

function NewBranchModal({
  user,
  onClose,
  onCreated,
}: {
  user: SessionUser
  onClose: () => void
  onCreated: (branch: BranchBrief) => void
}) {
  const companies = user.available_companies
  const [companyId, setCompanyId] = useState(() => companies[0]?.id ?? 0)
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [city, setCity] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    const cleanName = name.trim()
    const cleanCode = code.trim().toUpperCase()
    if (!companyId || !cleanName || !cleanCode) {
      setError('Indiquez l’entreprise, le nom et le code de la branche.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const created = await branches.create({
        company: companyId,
        name: cleanName,
        code: cleanCode,
        city: city.trim(),
        manager: String(user.id),
      })
      const fresh = await auth.me()
      session.setUser(fresh)
      const brief = fresh.branches.find((item) => item.id === created.id)
      if (brief) {
        onCreated(brief)
        return
      }
      setError('La branche a été créée. Reconnectez-vous pour la retrouver dans votre liste.')
      setBusy(false)
    } catch (cause) {
      setError(apiFailure(cause))
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title="Nouvelle branche"
      subtitle="Ouverture d’un point de vente rattaché à votre compte."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button type="submit" form="new-branch-form" disabled={busy}>
            {busy ? 'Création…' : 'Créer la branche'}
          </Button>
        </>
      }
    >
      <form id="new-branch-form" onSubmit={(event) => void submit(event)} className="space-y-4">
        <Field label="Entreprise" required>
          {companies.length > 1 ? (
            <Select value={companyId} onChange={(event) => setCompanyId(Number(event.target.value))} disabled={busy}>
              {companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </Select>
          ) : (
            <Input value={companies[0]?.name ?? ''} readOnly />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nom de la branche" required>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ex. Boutique centre-ville"
              maxLength={128}
              disabled={busy}
              autoFocus
            />
          </Field>
          <Field label="Code" required hint="Unique dans l’entreprise (ex. BLV01).">
            <Input
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="Ex. BLV01"
              maxLength={32}
              disabled={busy}
            />
          </Field>
        </div>
        <Field label="Ville (facultatif)">
          <Input value={city} onChange={(event) => setCity(event.target.value)} placeholder="Ex. Kinshasa" maxLength={64} disabled={busy} />
        </Field>
        {error && (
          <p className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            {error}
          </p>
        )}
      </form>
    </Modal>
  )
}
