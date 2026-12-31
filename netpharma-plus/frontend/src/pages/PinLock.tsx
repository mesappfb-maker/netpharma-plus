import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { ErrorState, Icon, icons, cx } from '../components/ui'
import { ApiError } from '../api/client'
import { isDesktop } from '../desktop/bridge'
import { auth } from '../api/resources'
import { session } from '../api/session'
import { useAsync } from '../api/useAsync'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'ok']

const initials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')

export default function PinLock() {
  const navigate = useNavigate()
  const [pick, setPick] = useState(0)
  const [code, setCode] = useState('')
  const [shake, setShake] = useState(false)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  // Sur téléphone, la connexion passe obligatoirement par le mot de passe : le PIN reste à la caisse.
  const phone =
    !isDesktop() && typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches

  const operators = useAsync(() => auth.pinOperators(session.branchId), [session.branchId], !phone)

  const list = (operators.data?.results ?? []).slice(0, 6)
  const selected = list[pick]

  function fail(message: string) {
    setCode('')
    setError(message)
    setShake(true)
    setTimeout(() => setShake(false), 320)
  }

  async function validate() {
    if (!selected) return
    if (code.length < 4) {
      fail('Le code PIN compte au moins 4 chiffres.')
      return
    }
    setChecking(true)
    try {
      const payload = await auth.pinLogin(selected.id, code)
      session.grant({ access: payload.access, refresh: payload.refresh }, payload.user)
      navigate(payload.user.branches.length > 1 && !session.branchId ? '/branches' : '/app/pos')
    } catch (cause) {
      const failure = cause as ApiError
      fail(failure.code === 'throttled' ? 'Trop de tentatives — patientez avant de recommencer.' : failure.message)
    } finally {
      setChecking(false)
    }
  }

  function press(key: string) {
    if (checking) return
    if (key === 'clear') return setCode('')
    if (key === 'ok') return void validate()
    if (code.length >= 8) return
    setCode(code + key)
  }

  if (phone) return <Navigate to="/login" replace />

  return (
    <div className="flex min-h-full items-center justify-center bg-[#082B52] px-5 py-10 text-white">
      <div className="w-full max-w-sm text-center">
        <div className="mb-7 flex justify-center">
          <Brand tone="dark" />
        </div>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-200">
          {session.user?.branches.find((b) => b.id === session.branchId)?.name ?? 'Toutes branches'}
        </p>
        <h1 className="mt-1 text-2xl font-semibold">Connexion rapide</h1>

        {operators.loading && (
          <div className="mt-8 flex justify-center gap-3">
            {[0, 1, 2].map((i) => (
              <span key={i} className="h-16 w-16 border border-white/10 bg-white/10" />
            ))}
          </div>
        )}

        {operators.error && (
          <div className="mt-6 border border-white/10 bg-white/5 p-4 text-left">
            <ErrorState message={operators.error} onRetry={operators.refetch} />
          </div>
        )}

        {!operators.loading && !operators.error && list.length === 0 && (
          <p className="mt-6 border border-white/10 bg-white/5 px-4 py-6 text-sm text-slate-300">
            Aucun code PIN de caisse n’est encore attribué. Connectez un compte gérant, puis Paramètres → Utilisateurs →
            « PIN caisse ».
          </p>
        )}

        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {list.map((u, i) => (
            <button
              key={u.id}
              onClick={() => {
                setPick(i)
                setCode('')
                setError('')
              }}
              className={cx(
                'grid h-16 w-16 place-items-center border text-lg font-bold transition',
                i === pick
                  ? 'border-brand-400 bg-brand-700 text-white'
                  : 'border-white/10 bg-white/10 text-slate-200 hover:border-white/25 hover:bg-white/15',
              )}
              title={u.name}
            >
              {initials(u.name)}
            </button>
          ))}
        </div>
        {selected && (
          <>
            <p className="mt-3 text-sm font-semibold">{selected.name}</p>
            <p className="text-xs text-slate-400">{selected.job_title || selected.branch || 'Opérateur de caisse'}</p>
          </>
        )}

        <div className={cx('mt-6 flex justify-center gap-3', shake && 'shake')}>
          {Array.from({ length: Math.max(4, code.length) }).map((_, i) => (
            <span
              key={i}
              className={cx(
                'h-4 w-4 rounded-full border-2 transition',
                i < code.length ? 'border-brand-300 bg-brand-300' : 'border-white/30',
              )}
            />
          ))}
        </div>

        {error && (
          <p className="mx-auto mt-4 max-w-xs rounded-xl bg-rose-500/15 px-3 py-2 text-xs font-semibold text-rose-300">
            {error}
          </p>
        )}

        <div className="mt-7 grid grid-cols-3 gap-3">
          {KEYS.map((k) => (
            <button
              key={k}
              onClick={() => press(k)}
              disabled={!selected || checking}
              className={cx(
                'touch-btn text-xl font-bold transition disabled:opacity-40',
                k === 'ok'
                  ? 'bg-brand-700 text-white hover:bg-brand-600'
                  : k === 'clear'
                    ? 'bg-white/10 text-sm font-semibold text-slate-200 hover:bg-white/15'
                    : 'bg-white/10 hover:bg-white/15',
              )}
            >
              {k === 'ok' ? (
                <Icon path={icons.check} className="mx-auto h-6 w-6" />
              ) : k === 'clear' ? (
                'Effacer'
              ) : (
                k
              )}
            </button>
          ))}
        </div>

        <p className="mt-5 text-[11px] text-slate-500">
          La caisse limite les tentatives et verrouille le compte après cinq échecs.
        </p>
        <button onClick={() => navigate('/login')} className="mt-3 text-xs font-semibold text-brand-200 hover:underline">
          ← Retour à la connexion classique
        </button>
      </div>
    </div>
  )
}
