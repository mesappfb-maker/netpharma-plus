import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { Button, Field, Icon, Input, Select, icons } from '../components/ui'
import { ApiError, api, apiFailure, checkServerIdentity, type ServerIdentity } from '../api/client'
import { activate, isDesktop, licenseStore, machineFingerprint } from '../desktop/licensing'
import { parseDecimalInput, plural } from '../lib/format'

type SetupResponse = {
  company: string
  branch: string
  email: string
  password: string
  license_key: string
  license_expires_at: string
  devices: number
}

const STEPS = ['L’établissement', 'Le compte du gérant', 'Les postes de caisse']

const BUSINESS_TYPES = [
  { value: 'pharmacy', label: 'Pharmacie' },
  { value: 'supermarket', label: 'Supermarché' },
  { value: 'general', label: 'Boutique générale' },
  { value: 'fashion', label: 'Prêt-à-porter' },
  { value: 'hardware', label: 'Quincaillerie' },
  { value: 'restaurant', label: 'Restaurant / bar' },
]

/**
 * Assistant « Première configuration » : un gérant qui installe le programme seul ne doit jamais
 * ouvrir de terminal ni demander à un développeur de lancer `migrate`. Tout se joue ici, en trois
 * écrans, contre le serveur local congelé avec la caisse.
 */
export default function Setup() {
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [server, setServer] = useState<ServerIdentity | null>(null)
  const [draft, setDraft] = useState({
    company: '',
    business_type: 'pharmacy',
    city: '',
    country: 'RD Congo',
    currency_code: 'CDF',
    owner_name: '',
    email: '',
    password: '',
    confirm: '',
    pin: '',
    devices: '1',
    months: '12',
  })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SetupResponse | null>(null)

  useEffect(() => {
    void checkServerIdentity().then(setServer)
  }, [])

  const set = (key: keyof typeof draft) => (value: string) => {
    setDraft((d) => ({ ...d, [key]: value }))
    setErrors((e) => ({ ...e, [key]: '' }))
  }

  function next() {
    const next: Record<string, string> = {}
    if (step === 0 && draft.company.trim().length < 2) next.company = 'Le nom de l’établissement est nécessaire.'
    if (step === 1) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email)) next.email = 'Adresse e-mail invalide.'
      if (draft.password.length < 10) next.password = '10 caractères minimum.'
      if (draft.confirm !== draft.password) next.confirm = 'Les deux mots de passe diffèrent.'
      if (!/^\d{6,8}$/.test(draft.pin)) next.pin = '6 à 8 chiffres.'
    }
    setErrors(next)
    if (Object.keys(next).length === 0) setStep((s) => Math.min(s + 1, STEPS.length - 1))
  }

  async function submit() {
    const devicesCanonical = parseDecimalInput(draft.devices.trim(), 0)
    const devices = devicesCanonical === null ? Number.NaN : Number(devicesCanonical)
    const monthsCanonical = parseDecimalInput(draft.months.trim(), 0)
    const months = monthsCanonical === null ? Number.NaN : Number(monthsCanonical)
    const invalid: Record<string, string> = {}
    if (!Number.isInteger(devices) || devices < 1 || devices > 50) {
      invalid.devices = 'Nombre entier entre 1 et 50 (sans virgule décimale).'
    }
    if (!Number.isInteger(months) || months < 1 || months > 60) {
      invalid.months = 'Nombre entier entre 1 et 60 (sans virgule décimale).'
    }
    if (Object.keys(invalid).length > 0) {
      setErrors(invalid)
      return
    }
    setBusy(true)
    setErrors({})
    try {
      const body = await api.post<SetupResponse>(
        '/setup/',
        {
          company: draft.company.trim(),
          business_type: draft.business_type,
          city: draft.city.trim(),
          country: draft.country.trim(),
          currency_code: draft.currency_code,
          owner_name: draft.owner_name.trim() || 'Propriétaire',
          email: draft.email.trim(),
          password: draft.password,
          pin: draft.pin,
          devices,
          months,
        },
        { auth: false },
      )
      // Le poste (ou le navigateur) qui crée l’établissement est déjà un client licencié : sans
      // cette activation, il retomberait sur l'écran « saisir la clé » avec une clé qu'il vient
      // de fabriquer sous les yeux du gérant.
      try {
        licenseStore.save(
          await activate(body.license_key, await machineFingerprint(), isDesktop() ? 'Poste principal' : 'Navigateur'),
        )
      } catch {
        /* la clé reste affichée à l'écran suivant : l'activation manuelle est possible */
      }
      setResult(body)
    } catch (error) {
      const byField: Record<string, string> = {}
      if (error instanceof ApiError) {
        for (const detail of error.details) if (detail.field) byField[detail.field] = detail.message
      }
      if (Object.keys(byField).length > 0) {
        // Une erreur de mot de passe (règles Django) appartient à l'étape 1 : sans ce retour,
        // le bouton semblerait ne rien faire puisque le message serait hors de l'écran courant.
        setErrors(byField)
        if (byField.password || byField.email || byField.confirm || byField.pin) setStep(1)
        else if (byField.company) setStep(0)
      } else {
        setErrors({ global: apiFailure(error) })
      }
    } finally {
      setBusy(false)
    }
  }

  if (result) return <Done result={result} onContinue={() => navigate('/login')} />

  const isPharmacy = draft.business_type === 'pharmacy'
  const companyLabel = isPharmacy ? 'Nom de la pharmacie' : 'Nom de l’établissement'
  const companyPlaceholder = isPharmacy ? 'Ex. Pharmacie du Centre' : 'Ex. Établissement Central'
  const createLabel = isPharmacy ? 'Créer ma pharmacie' : 'Créer mon établissement'

  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-5 py-10">
      <Brand size="sm" className="mb-6" />
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Première configuration</h1>
        <p className="mt-1 text-xs text-slate-500">
          {server?.configured
            ? 'Cette installation est déjà configurée : connectez-vous.'
            : server?.reachable
              ? 'Moteur local prêt sur ce poste.'
              : 'Rien ne répond sur ce poste : ouvrez l’application NetPharma+, puis rechargez cette page.'}
        </p>
      </div>

      <ol className="mb-5 flex gap-2 text-[11px] font-semibold uppercase tracking-wide">
        {STEPS.map((label, index) => (
          <li
            key={label}
            className={
              index === step
                ? 'border border-brand-700 bg-brand-700 px-3 py-1 text-white'
                : index < step
                  ? 'border border-emerald-300 px-3 py-1 text-emerald-700 dark:border-emerald-500/40 dark:text-emerald-300'
                  : 'border border-slate-300 px-3 py-1 text-slate-400 dark:border-white/10'
            }
          >
            {index + 1}. {label}
          </li>
        ))}
      </ol>

      <div className="border border-slate-300 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-900">
        {step === 0 && (
          <div className="space-y-4">
            <Field label="Type d’activité" hint="Le profil active les modules adaptés : lots et péremption pour une pharmacie.">
              <Select value={draft.business_type} onChange={(e) => set('business_type')(e.target.value)}>
                {BUSINESS_TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={companyLabel} required error={errors.company}>
              <Input
                value={draft.company}
                onChange={(e) => set('company')(e.target.value)}
                placeholder={companyPlaceholder}
                autoFocus
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Ville">
                <Input value={draft.city} onChange={(e) => set('city')(e.target.value)} placeholder="Votre ville" />
              </Field>
              <Field label="Pays">
                <Input value={draft.country} onChange={(e) => set('country')(e.target.value)} />
              </Field>
            </div>
            <Field label="Devise de caisse" hint="Le FC reste la monnaie des tickets ; l'USD se règle au taux que vous fixerez ensuite.">
              <Select value={draft.currency_code} onChange={(e) => set('currency_code')(e.target.value)}>
                <option value="CDF">Franc congolais (FC)</option>
                <option value="USD">Dollar américain ($)</option>
              </Select>
            </Field>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <Field label="Nom du gérant">
              <Input value={draft.owner_name} onChange={(e) => set('owner_name')(e.target.value)} placeholder="Votre nom" />
            </Field>
            <Field label="Adresse e-mail (identifiant de connexion)" required error={errors.email}>
              <Input
                type="email"
                value={draft.email}
                onChange={(e) => set('email')(e.target.value)}
                placeholder="Votre adresse e-mail"
                autoComplete="email"
                spellCheck={false}
                autoFocus
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Mot de passe" required error={errors.password} hint="10 caractères minimum.">
                <Input type="password" autoComplete="new-password" value={draft.password} onChange={(e) => set('password')(e.target.value)} />
              </Field>
              <Field label="Confirmation" required error={errors.confirm}>
                <Input type="password" autoComplete="new-password" value={draft.confirm} onChange={(e) => set('confirm')(e.target.value)} />
              </Field>
            </div>
            <Field label="PIN de caisse" required error={errors.pin} hint="6 à 8 chiffres : c’est ce que l’équipe tape au réveil du poste.">
              <Input inputMode="numeric" maxLength={8} value={draft.pin} onChange={(e) => set('pin')(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="6 chiffres" />
            </Field>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Caisses activables" error={errors.devices} hint="Un poste = une machine qui ouvre la caisse.">
                <Input inputMode="numeric" value={draft.devices} onChange={(e) => set('devices')(e.target.value)} />
              </Field>
              <Field label="Durée de la licence (mois)" error={errors.months}>
                <Input inputMode="numeric" value={draft.months} onChange={(e) => set('months')(e.target.value)} />
              </Field>
            </div>
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600 dark:bg-white/5 dark:text-slate-300">
              Rien ne sort de votre machine : la base, les images et les journaux restent dans le dossier de l’application
              locale. La licence générée ici active les postes de votre établissement.
            </p>
            {errors.global && (
              <p className="flex items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
                <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                {errors.global}
              </p>
            )}
          </div>
        )}

        <div className="mt-6 flex items-center gap-3">
          {step > 0 && (
            <Button variant="ghost" onClick={() => setStep((s) => s - 1)} disabled={busy}>
              Retour
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button className="ml-auto" onClick={next}>
              Continuer
            </Button>
          ) : (
            <Button className="ml-auto" onClick={() => void submit()} disabled={busy}>
              {busy ? (
                <>
                  <span className="spin h-4 w-4 rounded-full border-2 border-white/40 border-t-white" />
                  Configuration…
                </>
              ) : (
                createLabel
              )}
            </Button>
          )}
        </div>
      </div>

      <p className="mt-4 text-center text-[11px] text-slate-400">
        L’assistant ne se ferme qu’une fois l’établissement créé ; il ne réapparaîtra plus sur ce poste.
      </p>
    </div>
  )
}

function Done({ result, onContinue }: { result: SetupResponse; onContinue: () => void }) {
  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-5 py-10">
      <div className="border border-emerald-300 bg-white p-6 shadow-sm dark:border-emerald-500/30 dark:bg-slate-900">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
            <Icon path={icons.check} className="h-6 w-6" />
          </span>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">Configuration terminée</h1>
            <p className="mt-0.5 text-xs text-slate-500">
              {result.company} · {result.branch} · licence {plural(result.devices, 'poste')} jusqu’au{' '}
              {new Date(result.license_expires_at).toLocaleDateString('fr-FR')}
            </p>
          </div>
        </div>

        <dl className="mt-5 space-y-3 text-sm">
          <Line label="Identifiant" value={result.email} />
          <Line label="Mot de passe" value={result.password} secret />
          <Line label="Clé de licence" value={result.license_key} mono copy />
        </dl>

        <p className="mt-5 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100">
          Notez la clé de licence hors de ce poste : c’est elle qui activera les autres caisses de l’établissement.
        </p>

        <Button size="lg" className="mt-5 w-full" onClick={onContinue}>
          Ouvrir la connexion
        </Button>
      </div>
    </div>
  )
}

function Line({
  label,
  value,
  mono,
  secret,
  copy,
}: {
  label: string
  value: string
  mono?: boolean
  secret?: boolean
  copy?: boolean
}) {
  const [shown, setShown] = useState(!secret)
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="flex items-center gap-2">
        <span className={mono ? 'font-mono text-xs text-slate-800 dark:text-slate-100' : 'text-slate-800 dark:text-slate-100'}>
          {shown ? value : '••••••••••'}
        </span>
        {secret && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            className="text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            {shown ? 'Masquer' : 'Afficher'}
          </button>
        )}
        {copy && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(value)
              setCopied(true)
            }}
            className="text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
          >
            {copied ? 'Copiée' : 'Copier'}
          </button>
        )}
      </dd>
    </div>
  )
}
