import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { Button, Field, Icon, Input, ServerRemedy, icons } from '../components/ui'
import { ApiError, ensureServer, sidecarMessage } from '../api/client'
import { isDesktop } from '../desktop/bridge'
import { auth } from '../api/resources'
import { session } from '../api/session'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^\+?[0-9 ().-]{6,20}$/

export default function Login() {
  const navigate = useNavigate()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<{ identifier?: string; password?: string; global?: string }>({})
  const [recoverMessage, setRecoverMessage] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [version, setVersion] = useState('')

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

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const value = identifier.trim()
    const next: typeof errors = {}
    if (!value) next.identifier = 'Adresse e-mail ou téléphone obligatoire.'
    else if (!EMAIL_RE.test(value) && !PHONE_RE.test(value))
      next.identifier = 'Saisissez une adresse e-mail valide ou un numéro de téléphone.'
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
      // invalides. », « Ce compte est désactivé. ») arrive dans les détails par champ.
      const details = (failure.details ?? []).map((item) => item.message).filter(Boolean).join(' · ')
      setErrors({
        global:
          failure.status === 401 || failure.code === 'authentication_failed'
            ? 'Identifiants incorrects. Nouvelle tentative requise.'
            : details || failure.message,
      })
    } finally {
      setLoading(false)
    }
  }

  async function recover() {
    const value = identifier.trim()
    if (!EMAIL_RE.test(value) && !PHONE_RE.test(value)) {
      setErrors({ identifier: 'Saisissez d’abord un e-mail ou un numéro de téléphone.' })
      return
    }
    setErrors({})
    try {
      await auth.forgotPassword(value)
      setRecoverMessage(
        'Si un compte possède une adresse e-mail, un lien de réinitialisation vient d’être envoyé. Sinon, demandez au gérant de fixer un nouveau mot de passe.',
      )
    } catch (error) {
      setErrors({ global: (error as ApiError).message })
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
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Connexion</h1>
            <p className="mt-1 text-sm text-slate-500">Identifiez-vous pour accéder à votre espace de gestion.</p>

            <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
              <Field label="Adresse e-mail ou téléphone" required error={errors.identifier}>
                <Input
                  type="text"
                  name="identifier"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="nom@entreprise.com ou +243 81 234 5678"
                  autoComplete="username"
                  autoFocus
                  spellCheck={false}
                />
              </Field>

              <Field label="Mot de passe" required error={errors.password}>
                <div className="relative">
                  <Input
                    type={show ? 'text' : 'password'}
                    name="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pr-16"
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
                  onClick={recover}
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

              <Button type="submit" size="lg" className="w-full" disabled={loading}>
                {loading ? (
                  <>
                    <span className="spin h-4 w-4 rounded-full border-2 border-white/40 border-t-white" />
                    Vérification…
                  </>
                ) : (
                  'Se connecter'
                )}
              </Button>

              <div className="flex items-center gap-3 text-[11px] uppercase tracking-wide text-slate-400">
                <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
                ou
                <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
              </div>

              <Button type="button" variant="outline" size="lg" className="w-full" onClick={() => navigate('/pin')}>
                <Icon path={icons.scan} className="h-4 w-4" />
                Connexion rapide par PIN (caisse)
              </Button>
            </form>
          </div>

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
