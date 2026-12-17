import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { InstallApp } from '../components/InstallApp'
import { Button, Field, Icon, Input, Modal, ServerRemedy, icons } from '../components/ui'
import { ApiError, ensureServer, sidecarMessage } from '../api/client'
import { isDesktop } from '../desktop/bridge'
import { auth } from '../api/resources'
import { session } from '../api/session'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^\+?[0-9 ().-]{6,20}$/
const USERNAME_RE = /^[A-Za-z0-9._-]{3,48}$/

/** Le serveur dit combien de minutes reste le verrou : on l'affiche en direct plutôt qu'en texte figé. */
function minutesDeVerrou(message: string): number {
  return Number(message.match(/(?:dans|verrouillé)\s+(\d+)\s+minute/i)?.[1] ?? 0)
}

export default function Login() {
  const navigate = useNavigate()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<{ identifier?: string; password?: string; global?: string }>({})
  const [recoverMessage, setRecoverMessage] = useState<string | null>(null)
  const [recoverOpen, setRecoverOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [version, setVersion] = useState('')
  /** Téléphone : écran dédié, mot de passe obligatoire, pas de code PIN de caisse. */
  const [phone] = useState(
    () =>
      !isDesktop() &&
      typeof window !== 'undefined' &&
      window.matchMedia('(max-width: 1023px)').matches,
  )
  const [lockedUntil, setLockedUntil] = useState<number | null>(null)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const remaining = lockedUntil ? Math.max(0, lockedUntil - nowTick) : 0
  const countdown = `${String(Math.floor(remaining / 60000)).padStart(2, '0')}:${String(
    Math.floor((remaining % 60000) / 1000),
  ).padStart(2, '0')}`

  /** La vérification tourne en arrière-plan : le formulaire s'affiche sans attendre. */
  const serverCheck = useRef<Promise<boolean> | null>(null)

  /**
   * Un poste neuf n'a aucun compte, et un poste qui ne tombe pas sur la caisse ne doit laisser
   * personne taper son mot de passe dans le vide : on joint le serveur avant le formulaire.
   * Renvoie `false` quand la connexion ne peut pas aboutir (l'écran affiche alors la raison).
   */
  async function checkServeur(): Promise<boolean> {
    const identity = await ensureServer()
    if (identity.ours) setVersion(identity.version)
    if (identity.ours && !identity.configured) {
      navigate('/setup', { replace: true })
      return false
    }
    if (!identity.reachable) {
      setNotice(
        sidecarMessage() ||
          (isDesktop()
            ? 'Le moteur de la caisse ne répond pas sur ce poste. Il repart avec le bouton ci-dessous, ou en rouvrant la caisse après un redémarrage du PC.'
            : 'La caisse ne trouve pas son moteur sur ce poste. Vérifiez que l’application NetPharma+ est bien ouverte, puis réessayez ; en cas d’échec, relancez la caisse depuis son raccourci.'),
      )
      return false
    }
    if (!identity.ours) {
      setNotice('Ce n’est pas la caisse qui répond sur ce poste : un autre logiciel occupe la place. Vérifiez que NetPharma+ est bien ouverte, puis relancez la caisse.')
      return false
    }
    setNotice(null)
    return true
  }

  function connect(): Promise<boolean> {
    const pending = checkServeur()
    serverCheck.current = pending
    return pending
  }

  useEffect(() => {
    void connect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate])

  useEffect(() => {
    if (!lockedUntil) return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [lockedUntil])

  useEffect(() => {
    if (lockedUntil && remaining <= 0) setLockedUntil(null)
  }, [lockedUntil, remaining])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (remaining > 0) return
    const value = identifier.trim()
    const next: typeof errors = {}
    if (!value) next.identifier = 'E-mail, téléphone ou nom d’utilisateur obligatoire.'
    else if (!EMAIL_RE.test(value) && !PHONE_RE.test(value) && !USERNAME_RE.test(value))
      next.identifier = 'Saisissez un e-mail, un numéro de téléphone ou un nom d’utilisateur (3 à 48 caractères, sans espace).'
    // On ne rejoue pas ici la politique de mot de passe : un compte plus ancien doit pouvoir
    // se connecter, et le serveur reste seul juge des identifiants.
    if (!password) next.password = 'Mot de passe obligatoire.'
    setErrors(next)
    if (Object.keys(next).length) return
    setLoading(true)
    try {
      // Le formulaire est déjà utilisable : si la vérification du serveur n'est pas finie,
      // on l'attend ici, au moment de la vraie connexion, sans bloquer l'écran.
      if (!(await (serverCheck.current ?? connect()))) return
      const payload = await auth.login(value, password)
      session.grant({ access: payload.access, refresh: payload.refresh }, payload.user)
      if (payload.user.branches.length > 1 || !session.branchId) navigate('/branches')
      // Un caissier vient encaisser, souvent avant l'arrivée du patron : le tableau de bord n'est pas
      // sa fenêtre. On l'ouvre directement sur la caisse, comme sur l'écran à code.
      else if (session.role === 'cashier' && session.can('sale.create')) navigate('/app/pos')
      else navigate(window.matchMedia('(max-width: 1023px)').matches ? '/app/pilotage' : '/app/dashboard')
    } catch (error) {
      const failure = error as ApiError
      // L'enveloppe du moteur dit « Données invalides. » ; le motif utile (« Identifiants
      // invalides. », « Ce compte est désactivé. », verrou en cours) arrive dans les détails.
      const details = (failure.details ?? []).map((item) => item.message).filter(Boolean).join(' · ')
      const message =
        failure.status === 401 || failure.code === 'authentication_failed'
          ? 'Identifiants incorrects. Nouvelle tentative requise.'
          : failure.code === 'throttled'
            ? 'Trop de tentatives depuis cet appareil. Patientez une minute avant de réessayer.'
            : details || failure.message
      const minutes = minutesDeVerrou(message)
      if (minutes > 0 || failure.code === 'throttled') {
        const wait = Math.max(minutes, 1)
        setLockedUntil(Date.now() + wait * 60_000)
        setNowTick(Date.now())
        setPassword('')
      }
      setErrors({ global: message })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-paper px-5 py-10 dark:bg-slate-950">
      {/* L'écran d'ouverture ne vend rien : la marque, le formulaire, rien d'autre. */}
      <div className="flex w-full justify-center">
        <div className="w-full max-w-[390px]">
          <div className="mb-6 flex flex-col items-center gap-2">
            <Brand />
          </div>

          <div className="border border-line bg-white p-6 dark:border-white/10 dark:bg-slate-900">
            {notice && (
              <div className="mb-4 flex flex-wrap items-start gap-2 border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
                <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 leading-relaxed">{notice}</span>
                <ServerRemedy onDone={(ok) => ok && void connect()} />
              </div>
            )}
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {phone ? 'Connexion mobile' : 'Connexion'}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              {phone
                ? 'Saisissez votre e-mail, téléphone ou nom d’utilisateur puis votre mot de passe. Le code PIN de la caisse n’est pas accepté sur téléphone.'
                : 'Identifiez-vous pour accéder à votre espace de gestion.'}
            </p>

            <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
              <Field label="E-mail, téléphone ou nom d’utilisateur" required error={errors.identifier}>
                <Input
                  type="text"
                  name="identifier"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="nom@entreprise.com, +243 81 234 5678 ou pseudo"
                  autoComplete="username"
                  autoFocus
                  spellCheck={false}
                  autoCapitalize="none"
                  className={phone ? 'h-11 text-base' : undefined}
                />
              </Field>

              <Field label="Mot de passe" required error={errors.password}>
                <div className="relative">
                  <Input
                    type={show ? 'text' : 'password'}
                    name="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={phone ? 'h-11 pr-16 text-base' : 'pr-16'}
                    autoComplete="current-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShow((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10"
                  >
                    {show ? 'Masquer' : 'Afficher'}
                  </button>
                </div>
              </Field>

              <div className="flex justify-end text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setErrors({})
                    setRecoverMessage(null)
                    setRecoverOpen(true)
                  }}
                  className="font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Mot de passe oublié ?
                </button>
              </div>

              {recoverMessage && (
                <p role="status" className="border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
                  {recoverMessage}
                </p>
              )}

              {errors.global && (
                <p role="alert" className="flex items-start gap-2 border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                  <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                  {errors.global}
                </p>
              )}

              {remaining > 0 && (
                <p
                  role="status"
                  className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold tabular-nums text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"
                >
                  Nouvel essai possible dans {countdown}.
                </p>
              )}

              <Button type="submit" size="lg" className="w-full" disabled={loading || remaining > 0}>
                {loading ? (
                  <>
                    <span className="spin h-4 w-4 rounded-full border-2 border-white/40 border-t-white" />
                    Vérification…
                  </>
                ) : remaining > 0 ? (
                  `Réessayez dans ${countdown}`
                ) : (
                  'Se connecter'
                )}
              </Button>

              {phone ? (
                <p className="text-center text-[11px] leading-relaxed text-slate-500">
                  Cinq essais erronés verrouillent le compte pendant 15 minutes.
                </p>
              ) : (
                <>
                  <div className="flex items-center gap-3 text-[11px] uppercase tracking-wide text-slate-400">
                    <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
                    ou
                    <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
                  </div>

                  <Button type="button" variant="outline" size="lg" className="w-full" onClick={() => navigate('/pin')}>
                    <Icon path={icons.scan} className="h-4 w-4" />
                    Connexion rapide par PIN (caisse)
                  </Button>
                </>
              )}
            </form>
          </div>

          {phone && <InstallApp compact dismissible />}

          <RecoverModal
            open={recoverOpen}
            initialIdentifier={identifier}
            onClose={() => setRecoverOpen(false)}
            onDone={(message) => {
              setRecoverOpen(false)
              setRecoverMessage(message)
            }}
          />

          <p className="mt-5 text-center text-[11px] text-slate-400">
            Accès réservé au personnel autorisé.
          </p>
          <p className="mt-1 text-center text-[10px] text-slate-400">
            NetPharma+{version ? ` ${version}` : ''} · Assistance +243 999 071 754
          </p>
        </div>
      </div>
    </div>
  )
}

/**
 * Mot de passe oublié : le propriétaire refait le sien avec son code PIN de caisse (personne
 * au-dessus de lui pour le dépanner) ; les autres comptes passent par le propriétaire ou par
 * le lien e-mail.
 */
function RecoverModal({
  open,
  initialIdentifier,
  onClose,
  onDone,
}: {
  open: boolean
  initialIdentifier: string
  onClose: () => void
  onDone: (message: string) => void
}) {
  const [identifier, setIdentifier] = useState(initialIdentifier)
  const [pin, setPin] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (open) {
      setIdentifier(initialIdentifier)
      setPin('')
      setNext('')
      setConfirm('')
      setShow(false)
      setBusy(false)
      setLinkBusy(false)
      setError('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const busyNow = busy || linkBusy

  async function submit() {
    if (busyNow) return
    setError('')
    const value = identifier.trim()
    if (!value) {
      setError('Saisissez votre identifiant de connexion (e-mail, téléphone ou nom d’utilisateur).')
      return
    }
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Le code PIN de caisse compte 4 à 8 chiffres.')
      return
    }
    if (next.length < 10) {
      setError('Le nouveau mot de passe doit contenir au moins 10 caractères.')
      return
    }
    if (next !== confirm) {
      setError('La confirmation ne correspond pas au nouveau mot de passe.')
      return
    }
    setBusy(true)
    try {
      await auth.resetPasswordWithPin(value, pin, next)
      onDone('Mot de passe réinitialisé. Connectez-vous avec votre nouveau mot de passe.')
    } catch (cause) {
      const failure = cause as ApiError
      const details = (failure.details ?? []).map((item) => item.message).filter(Boolean).join(' · ')
      setError(details || failure.message || 'Réinitialisation impossible.')
    } finally {
      setBusy(false)
    }
  }

  async function sendLink() {
    if (busyNow) return
    setError('')
    const value = identifier.trim()
    if (!EMAIL_RE.test(value) && !PHONE_RE.test(value)) {
      setError('Saisissez l’adresse e-mail ou le numéro de téléphone du compte pour recevoir un lien.')
      return
    }
    setLinkBusy(true)
    try {
      await auth.forgotPassword(value)
      onDone(
        'Si un compte possède une adresse e-mail, un lien de réinitialisation vient d’être envoyé. Sinon, demandez au gérant de fixer un nouveau mot de passe.',
      )
    } catch (cause) {
      setError((cause as ApiError).message || 'Envoi impossible.')
    } finally {
      setLinkBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title="Mot de passe oublié"
      subtitle="Propriétaire : réinitialisez-le avec votre code PIN de caisse."
      width="max-w-md"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busyNow}>
            Fermer
          </Button>
          <Button type="button" variant="outline" onClick={() => void sendLink()} disabled={busyNow}>
            {linkBusy ? 'Envoi…' : 'Recevoir un lien par e-mail'}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={busyNow}>
            {busy ? 'Réinitialisation…' : 'Réinitialiser avec mon code'}
          </Button>
        </>
      }
    >
      <div
        className="space-y-3"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
            event.preventDefault()
            void submit()
          }
        }}
      >
        <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          Le propriétaire du magasin peut choisir un nouveau mot de passe avec le code PIN de caisse, sans connaître
          l’ancien. Pour tout autre compte, demandez au propriétaire de réinitialiser le mot de passe, ou recevez un
          lien par e-mail.
        </p>
        <Field label="E-mail, téléphone ou nom d’utilisateur" required>
          <Input
            type="text"
            value={identifier}
            onChange={(event) => setIdentifier(event.target.value)}
            autoComplete="username"
            spellCheck={false}
            autoCapitalize="none"
            autoFocus
          />
        </Field>
        <Field label="Code PIN de caisse" required hint="Le code à 4 à 8 chiffres qui ouvre la caisse du propriétaire.">
          <Input
            type={show ? 'text' : 'password'}
            inputMode="numeric"
            maxLength={8}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            autoComplete="off"
          />
        </Field>
        <Field label="Nouveau mot de passe" required hint="10 caractères minimum.">
          <Input
            type={show ? 'text' : 'password'}
            value={next}
            onChange={(event) => setNext(event.target.value)}
            autoComplete="new-password"
          />
        </Field>
        <Field label="Confirmer le nouveau mot de passe" required>
          <Input
            type={show ? 'text' : 'password'}
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
          />
        </Field>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)} className="h-3.5 w-3.5 accent-teal-700" />
          Afficher les saisies
        </label>
        {error && (
          <p role="alert" className="flex items-start gap-2 border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
