import { useEffect, useState } from 'react'
import { Button, Field, Input, Modal, icons, Icon } from './ui'
import { ApiError } from '../api/client'
import { auth } from '../api/resources'
import { useApp } from './AppShell'

/** Mon compte : remplacer un mot de passe temporaire (ou choisi par le gérant) par un mot de passe personnel. */
export function PasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, setUserPatch } = useApp()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  /** Propriétaire qui a oublié son mot de passe actuel : il repasse par son code PIN de caisse. */
  const [usePin, setUsePin] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (open) {
      setCurrent('')
      setNext('')
      setConfirm('')
      setShow(false)
      setUsePin(false)
      setBusy(false)
      setError('')
      setDone(false)
    }
  }, [open])

  async function submit() {
    if (busy) return
    setError('')
    if (!current) {
      setError(usePin ? 'Saisissez votre code PIN de caisse.' : 'Saisissez votre mot de passe actuel (ou temporaire).')
      return
    }
    if (usePin && !/^\d{4,8}$/.test(current)) {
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
    if (!usePin && next === current) {
      setError('Choisissez un mot de passe différent de l’actuel.')
      return
    }
    setBusy(true)
    try {
      if (usePin) await auth.resetPasswordWithPin(user?.login_identifier ?? '', current, next)
      else await auth.changePassword(current, next)
      setUserPatch({ must_change_password: false })
      setCurrent('')
      setNext('')
      setConfirm('')
      setDone(true)
    } catch (cause) {
      const apiError = cause as ApiError
      const details = (apiError.details ?? []).map((item) => item.message).filter(Boolean).join(' · ')
      setError(details || apiError.message || 'Changement impossible.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title="Mon compte"
      subtitle={user ? [user.full_name, user.login_identifier].filter(Boolean).join(' · ') : undefined}
      width="max-w-md"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Fermer
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            {busy ? 'Enregistrement…' : usePin ? 'Réinitialiser avec mon code' : 'Mettre à jour le mot de passe'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {user?.must_change_password && !done && (
          <p className="flex items-start gap-2 border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            Mot de passe temporaire : choisissez-en un personnel, facile à retenir pour vous et difficile à deviner.
          </p>
        )}
        {done && (
          <p role="status" className="border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-800 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-200">
            Mot de passe mis à jour. Gardez-le pour vous : personne d’autre n’a besoin de le connaître, pas même le gérant.
          </p>
        )}
        <Field label={usePin ? 'Code PIN de caisse' : 'Mot de passe actuel (ou temporaire)'} required>
          <Input
            type={show ? 'text' : 'password'}
            inputMode={usePin ? 'numeric' : undefined}
            maxLength={usePin ? 8 : undefined}
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            autoComplete={usePin ? 'off' : 'current-password'}
            disabled={done}
            autoFocus
          />
        </Field>
        {user?.is_super_admin && !done && (
          <label className="flex cursor-pointer items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={usePin}
              onChange={(event) => {
                setUsePin(event.target.checked)
                setCurrent('')
                setError('')
              }}
              className="mt-0.5 h-3.5 w-3.5 accent-teal-700"
            />
            <span>
              J’ai oublié mon mot de passe actuel : le réinitialiser avec mon code PIN de caisse (celui qui sert à
              ouvrir la caisse).
            </span>
          </label>
        )}
        <Field label="Nouveau mot de passe" required hint="10 caractères minimum ; évitez un mot de passe déjà utilisé ailleurs.">
          <Input
            type={show ? 'text' : 'password'}
            value={next}
            onChange={(event) => setNext(event.target.value)}
            autoComplete="new-password"
            disabled={done}
          />
        </Field>
        <Field label="Confirmer le nouveau mot de passe" required>
          <Input
            type={show ? 'text' : 'password'}
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
            disabled={done}
          />
        </Field>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)} className="h-3.5 w-3.5 accent-teal-700" />
          Afficher les mots de passe saisis
        </label>
        {error && (
          <p role="alert" className="border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
