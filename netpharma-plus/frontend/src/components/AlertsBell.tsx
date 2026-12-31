/**
 * La cloche de la caisse : une vraie boîte d'alertes, pas un décor.
 *
 * Chaque ligne vient d'un état vérifié côté serveur ou sur le poste, et propose le geste qui termine
 * le problème : ouvrir la caisse du jour, compter un tiroir oublié, regarder la file hors-ligne,
 * réapprovisionner un rayon, relancer le moteur local. Le badge compte ces états — il reste caché
 * tant que la boutique est en ordre, sinon personne ne le regarde plus.
 */

import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Icon, cx, icons } from './ui'
import { plural } from '../lib/format'
import type { Alert } from '../lib/useAlerts'

const TONES = {
  bad: { ring: 'bg-rose-500/14 text-rose-600 dark:text-rose-300', dot: 'bg-rose-500', label: 'Bloque la vente' },
  warn: { ring: 'bg-amber-500/16 text-amber-700 dark:text-amber-200', dot: 'bg-amber-500', label: 'À régler aujourd’hui' },
  info: { ring: 'bg-sky-500/14 text-sky-700 dark:text-sky-200', dot: 'bg-sky-500', label: 'À savoir' },
} as const

export type AlertsBellProps = {
  alerts: Alert[]
  blocking: number
  /** Demander l'état frais au serveur : on le fait à l'ouverture du volet. */
  onOpen?: () => void
  /** Acquitter une notification interne avant d'ouvrir l'écran qui la détaille. */
  onRead?: (notificationId: number) => Promise<void> | void
  restarting: boolean
  restartMessage: string
  restart: () => void
}

export function AlertsBell({ alerts, blocking, onOpen, onRead, restarting, restartMessage, restart }: AlertsBellProps) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function toggle() {
    const next = !open
    setOpen(next)
    if (next) onOpen?.()
  }

  function follow(row: Alert) {
    if (row.fix === 'restart') {
      restart()
      return
    }
    setOpen(false)
    const go = () => {
      if (row.to) navigate(row.to)
    }
    if (row.notificationId !== undefined && onRead) {
      // La notification est acquittée avant la navigation : si le serveur ne répond pas, on ouvre
      // quand même l'écran, qui retentera la lecture.
      void Promise.resolve()
        .then(() => onRead(row.notificationId as number))
        .catch(() => undefined)
        .finally(go)
      return
    }
    go()
  }

  const count = alerts.length
  const badge = blocking > 0 ? 'bg-rose-500' : 'bg-amber-500'

  return (
    <div className="relative" ref={anchor}>
      <button
        onClick={toggle}
        title={count > 0 ? plural(count, 'chose à signaler', 'choses à signaler') : 'Rien à signaler'}
        className={cx(
          'relative rounded-xl border p-2 shadow-sm transition',
          open
            ? 'border-brand-400 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-200'
            : 'border-slate-200 text-slate-500 hover:border-brand-300 dark:border-white/10 dark:text-slate-300',
        )}
      >
        <Icon path={icons.bell} className="h-4 w-4" />
        {count > 0 && (
          <span
            className={cx(
              'absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full px-1 text-[10px] font-bold text-white',
              badge,
            )}
          >
            {count}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-2 w-[360px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-white/10">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
              À signaler {count > 0 && <span className="text-slate-400">· {count}</span>}
            </p>
            <button
              onClick={() => onOpen?.()}
              className="rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10"
            >
              Actualiser
            </button>
          </div>

          {count === 0 ? (
            <div className="flex items-center gap-3 px-4 py-6">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-500/14 text-emerald-600 dark:text-emerald-300">
                <Icon path={icons.check} className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Rien à signaler</p>
                <p className="text-xs text-slate-500">La caisse est ouverte, la file est vide, les rayons sont pleins.</p>
              </div>
            </div>
          ) : (
            <ul className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto dark:divide-white/5">
              {alerts.map((row) => {
                const tone = TONES[row.tone]
                return (
                  <li key={row.id}>
                    <button
                      onClick={() => follow(row)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-slate-50 dark:hover:bg-white/5"
                    >
                      <span className={cx('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl', tone.ring)}>
                        <Icon path={row.icon} className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-bold leading-snug text-slate-800 dark:text-slate-100">
                          {row.title}
                        </span>
                        <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          {row.detail}
                        </span>
                        <span className="mt-1.5 flex items-center gap-2">
                          <span className={cx('h-1.5 w-1.5 rounded-full', tone.dot)} />
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            {tone.label}
                          </span>
                          <span className="ml-auto text-[11px] font-bold text-brand-600 dark:text-brand-300">
                            {row.action} →
                          </span>
                        </span>
                        {row.fix === 'restart' && (
                          <span className="mt-2 block text-[11px] text-slate-500 dark:text-slate-400">
                            {restarting ? 'Relance en cours…' : restartMessage || 'Vous pouvez continuer à vendre pendant la relance.'}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          <div className="flex items-center gap-2 border-t border-slate-100 bg-slate-50 px-4 py-2.5 dark:border-white/10 dark:bg-white/5">
            <p className="text-[10px] leading-tight text-slate-400">
              Ces états sont relus automatiquement chaque minute sur ce poste.
            </p>
            <Button
              size="sm"
              variant="secondary"
              className="ml-auto"
              disabled={restarting}
              onClick={() => void restart()}
            >
              {restarting ? 'Relance…' : 'Relancer la caisse'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
