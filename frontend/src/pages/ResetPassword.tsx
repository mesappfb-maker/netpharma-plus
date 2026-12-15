import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError } from '../api/client'
import { auth } from '../api/resources'
import { Brand } from '../components/Brand'
import { Button, Field, Icon, Input, icons } from '../components/ui'

type Errors = {
  password?: string
  confirm?: string
  token?: string
  global?: string
}

/**
 * Page ouverte depuis l'e-mail de réinitialisation.
 *
 * Le frontend utilise un HashRouter : le lien doit donc ressembler à
 * `/#/reset-password?token=…` et non `/reset-password?token=…`, sinon React ne voit jamais
 * la route et le jeton est perdu.
 */
export default function ResetPassword() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const token = (params.get('token') ?? '').trim()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)
  const [errors, setErrors] = useState<Errors>({})

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const next: Errors = {}
    if (!token) next.token = 'Lien incomplet : le jeton de réinitialisation est absent.'
    if (password.length < 10) next.password = '10 caractères minimum.'
    if (confirm !== password) next.confirm = 'Les deux mots de passe ne correspondent pas.'
    setErrors(next)
    if (Object.keys(next).length) return

    setLoading(true)
    try {
      await auth.resetPassword(token, password)
      setDone(true)
    } catch (error) {
      const failure = error as ApiError
      const fields = failure.fieldErrors
      const tokenError = fields.token
      const passwordError = fields.new_password
      setErrors({
        token: tokenError,
        password: passwordError,
        global:
          tokenError || passwordError
            ? undefined
            : failure.message || 'La réinitialisation a échoué. Demandez un nouveau lien.',
      })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-100 px-5 py-10 dark:bg-slate-950">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex justify-center">
          <Brand />
        </div>

        <div className="border border-slate-300 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-900">
          {done ? (
            <div className="text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300">
                <Icon path={icons.check} className="h-6 w-6" />
              </span>
              <h1 className="mt-4 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
                Mot de passe modifié
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                Vous pouvez maintenant vous connecter avec votre nouveau mot de passe.
              </p>
              <Button size="lg" className="mt-6 w-full" onClick={() => navigate('/login')}>
                Se connecter
              </Button>
            </div>
          ) : (
            <>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
                Nouveau mot de passe
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                Choisissez un mot de passe solide pour votre compte.
              </p>

              {!token && (
                <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-100">
                  <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Ce lien est incomplet. Recommencez depuis « Mot de passe oublié ? » sur
                    l’écran de connexion.
                  </span>
                </p>
              )}

              <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
                <Field
                  label="Nouveau mot de passe"
                  required
                  error={errors.password}
                  hint="10 caractères minimum."
                >
                  <div className="relative">
                    <Input
                      type={show ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="pr-16"
                      autoComplete="new-password"
                      autoFocus={Boolean(token)}
                      disabled={!token}
                    />
                    <button
                      type="button"
                      onClick={() => setShow((value) => !value)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10"
                    >
                      {show ? 'Masquer' : 'Afficher'}
                    </button>
                  </div>
                </Field>

                <Field label="Confirmer le mot de passe" required error={errors.confirm}>
                  <Input
                    type={show ? 'text' : 'password'}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    autoComplete="new-password"
                    disabled={!token}
                  />
                </Field>

                {(errors.token || errors.global) && (
                  <p className="flex items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
                    <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                    {errors.token ?? errors.global}
                  </p>
                )}

                <Button type="submit" size="lg" className="w-full" disabled={loading || !token}>
                  {loading ? (
                    <>
                      <span className="spin h-4 w-4 rounded-full border-2 border-white/40 border-t-white" />
                      Enregistrement…
                    </>
                  ) : (
                    'Enregistrer le mot de passe'
                  )}
                </Button>

                <Link
                  to="/login"
                  className="block text-center text-xs font-semibold text-slate-500 hover:underline dark:text-slate-400"
                >
                  Retour à la connexion
                </Link>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
