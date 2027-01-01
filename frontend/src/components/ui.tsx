import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { restartCaisseServer } from '../lib/restartCaisse'

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

export function Card({
  children,
  className,
  title,
  action,
  subtitle,
}: {
  children?: ReactNode
  className?: string
  title?: ReactNode
  subtitle?: ReactNode
  action?: ReactNode
}) {
  return (
    <section
      className={cx(
        'border border-line bg-white',
        'dark:border-white/10 dark:bg-slate-900',
        className,
      )}
    >
      {(title || action) && (
        <header className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-3.5 dark:border-white/5">
          <div>
            {title && (
              <h2 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-slate-600 dark:text-slate-200">
                {title}
              </h2>
            )}
            {subtitle && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

const buttonStyles = {
  primary:
    'bg-brand-700 text-white hover:bg-brand-800 focus-visible:outline-brand-700',
  secondary:
    'border border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 dark:border-white/15 dark:bg-transparent dark:text-slate-100 dark:hover:bg-white/10',
  ghost:
    'bg-transparent text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10',
  success: 'bg-emerald-700 text-white hover:bg-emerald-800',
  danger: 'bg-rose-700 text-white hover:bg-rose-800',
  outline:
    'border border-slate-300 text-slate-700 hover:border-brand-500 hover:text-brand-700 dark:border-white/15 dark:text-slate-200 dark:hover:border-brand-400',
} as const

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  className,
  icon,
  ...rest
}: {
  children?: ReactNode
  variant?: keyof typeof buttonStyles
  size?: 'sm' | 'md' | 'lg' | 'xl'
  icon?: ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const sizes = {
    sm: 'h-9 px-3 text-xs rounded-xl gap-1.5',
    md: 'h-11 px-4 text-sm rounded-xl gap-2',
    lg: 'h-14 px-6 text-base rounded-2xl gap-2.5',
    xl: 'min-h-[4.5rem] px-6 text-lg rounded-2xl gap-3',
  }
  return (
    <button
      {...rest}
      className={cx(
        'inline-flex items-center justify-center font-semibold transition select-none',
        'disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2',
        'active:scale-[0.98]',
        sizes[size],
        buttonStyles[variant],
        className,
      )}
    >
      {icon}
      {children}
    </button>
  )
}

export function Badge({
  children,
  tone = 'slate',
  className,
}: {
  children: ReactNode
  tone?: 'slate' | 'green' | 'amber' | 'red' | 'blue' | 'violet'
  className?: string
}) {
  const tones = {
    slate: 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300',
    green: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    amber: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
    red: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
    blue: 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-200',
    violet: 'bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
  }
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Field({
  label,
  hint,
  error,
  required,
  children,
  below,
}: {
  label: string
  hint?: string
  error?: string
  required?: boolean
  children: ReactNode
  /** Contenu libre sous le champ, hors du <label> (évite qu'un bouton ou une 2e case ne devienne label du champ). */
  below?: ReactNode
}) {
  const controlLabel = (
    <label className="block">
      <span className="mb-1.5 flex items-center gap-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
        {label}
        {required && <span className="text-rose-500">*</span>}
      </span>
      {children}
      {error ? (
        <span className="mt-1 block text-xs font-medium text-rose-600 dark:text-rose-400">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-xs text-slate-400">{hint}</span>
      ) : null}
    </label>
  )
  if (!below) return controlLabel
  return (
    <div>
      {controlLabel}
      {below}
    </div>
  )
}

const control =
  'w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-600/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 dark:border-white/12 dark:bg-white/5 dark:text-slate-100 dark:disabled:bg-white/[0.03] dark:disabled:text-slate-400'

export function Input({ className, ...rest }: React.ComponentProps<'input'>) {
  return <input {...rest} className={cx(control, className)} />
}

export function Select({ className, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={cx(control, 'appearance-none', className)} />
}

export type PeriodValue = { from: string; to: string }

const pad2 = (n: number) => String(n).padStart(2, '0')
const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
const isoDaysAgo = (days: number) => {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** Filtre de période réutilisable : préréglages + dates personnalisées. */
export function PeriodFilter({
  value,
  onChange,
  className,
}: {
  value: PeriodValue
  onChange: (v: PeriodValue) => void
  className?: string
}) {
  const [preset, setPreset] = useState<'all' | 'today' | '7d' | '30d' | 'month' | 'custom'>(
    value.from || value.to ? 'custom' : 'all',
  )

  function apply(next: typeof preset) {
    setPreset(next)
    if (next === 'all') onChange({ from: '', to: '' })
    else if (next === 'today') onChange({ from: todayIso(), to: todayIso() })
    else if (next === '7d') onChange({ from: isoDaysAgo(6), to: todayIso() })
    else if (next === '30d') onChange({ from: isoDaysAgo(29), to: todayIso() })
    else if (next === 'month') {
      const d = new Date()
      onChange({ from: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`, to: todayIso() })
    }
  }

  return (
    <div className={cx('flex flex-wrap items-center gap-2', className)}>
      <div className="w-44">
        <Select value={preset} onChange={(e) => apply(e.target.value as typeof preset)}>
          <option value="all">Toute la période</option>
          <option value="today">Aujourd’hui</option>
          <option value="7d">7 derniers jours</option>
          <option value="30d">30 derniers jours</option>
          <option value="month">Ce mois-ci</option>
          <option value="custom">Personnalisé…</option>
        </Select>
      </div>
      {preset === 'custom' && (
        <>
          <div className="w-40">
            <Input
              type="date"
              value={value.from}
              onChange={(e) => onChange({ ...value, from: e.target.value })}
              aria-label="Date de début"
            />
          </div>
          <span className="text-xs text-slate-400">→</span>
          <div className="w-40">
            <Input
              type="date"
              value={value.to}
              onChange={(e) => onChange({ ...value, to: e.target.value })}
              aria-label="Date de fin"
            />
          </div>
        </>
      )}
    </div>
  )
}

export function Stat({
  label,
  value,
  delta,
  caption,
  tone = 'blue',
  icon,
  valueClassName,
}: {
  label: string
  value: ReactNode
  delta?: { value: string; up: boolean }
  /** Complément factuel sous la valeur, sans comparaison inventée. */
  caption?: ReactNode
  tone?: 'blue' | 'green' | 'amber' | 'violet' | 'rose'
  icon?: ReactNode
  valueClassName?: string
}) {
  const tones = {
    blue: 'text-brand-600 dark:text-brand-300',
    green: 'text-emerald-600 dark:text-emerald-300',
    amber: 'text-amber-600 dark:text-amber-300',
    violet: 'text-slate-500 dark:text-slate-400',
    rose: 'text-rose-600 dark:text-rose-300',
  }
  return (
    <div className="border border-line bg-white px-4 py-3.5 dark:border-white/10 dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-slate-500 dark:text-slate-400">
          {label}
        </span>
        {icon && <span className={cx('shrink-0', tones[tone])}>{icon}</span>}
      </div>
      <div className={cx('mt-1.5 text-[26px] font-semibold leading-tight tracking-tight tabular-nums text-slate-900 dark:text-white', valueClassName)}>
        {value}
      </div>
      {delta && (
        <div className="mt-1 flex items-center gap-1 text-xs font-medium">
          <span className={delta.up ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
            {delta.up ? '▲' : '▼'} {delta.value}
          </span>
          <span className="text-slate-400">vs semaine dernière</span>
        </div>
      )}
      {caption && <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{caption}</div>}
    </div>
  )
}

export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="grid h-12 w-12 place-items-center bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-400">
        <Icon path={icons.box} className="h-6 w-6" />
      </div>
      <div>
        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</p>
        {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
      </div>
      {action}
    </div>
  )
}

export function Skeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-10 animate-pulse rounded-xl bg-slate-100 dark:bg-white/5" />
      ))}
    </div>
  )
}

/**
 * Le remède en un clic quand le moteur local est tombé : relancer le serveur du poste, avec un mot
 * court. Un gérant au comptoir ne cherche pas la cause dans un manuel — il appuie, et la caisse repart.
 */
export function ServerRemedy({
  label = 'Relancer la caisse',
  onDone,
}: {
  label?: string
  onDone?: (ok: boolean) => void
}) {
  const [restarting, setRestarting] = useState(false)
  const [note, setNote] = useState('')

  async function run() {
    setRestarting(true)
    setNote('Relance en cours…')
    const outcome = await restartCaisseServer()
    setNote(outcome.ok ? 'Caisse relancée.' : outcome.message)
    setRestarting(false)
    onDone?.(outcome.ok)
  }

  return (
    <span className="flex flex-wrap items-center gap-2">
      {note && (
        <span className="text-[11px] font-semibold text-brand-700 dark:text-brand-200">{note}</span>
      )}
      <Button size="sm" variant="secondary" disabled={restarting} onClick={() => void run()}>
        {restarting ? 'Relance…' : label}
      </Button>
    </span>
  )
}

/**
 * Écran d'erreur de comptoir. Quand la cause est le serveur local tombé, le gérant ne lit pas un
 * manuel : il appuie sur « Relancer le serveur de la caisse », et le shell Windows réveille le moteur.
 */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const serveurTombe = /ne r[ée]pond pas|injoignable|Server error|network/i.test(message)
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <div className="grid h-14 w-14 place-items-center rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-300">
        <Icon path={icons.alert} className="h-6 w-6" />
      </div>
      <div>
        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Chargement impossible</p>
        <p className="mt-1 max-w-md text-xs text-slate-500">{message}</p>
        {serveurTombe && (
          <p className="mx-auto mt-2 max-w-md text-[11px] leading-relaxed text-slate-400">
            Le moteur de la caisse tourne sur ce même poste : il peut manquer s’il n’a pas été ouvert, ou si
            l’antivirus l’a arrêté. Vos ventes de la journée restent sur ce poste.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {onRetry && (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Réessayer
          </Button>
        )}
        {serveurTombe && <ServerRemedy onDone={(ok) => ok && onRetry?.()} />}
      </div>
    </div>
  )
}

export type Column<T> = { key: string; label: string; align?: 'left' | 'right' | 'center'; cell: (row: T) => ReactNode }

export function Table<T>({
  columns,
  rows,
  rowKey,
  empty,
  onRowClick,
  rowClassName,
}: {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string | number
  empty?: ReactNode
  onRowClick?: (row: T) => void
  rowClassName?: (row: T) => string | undefined
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-left text-xs">
        <thead>
          <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cx(
                  'whitespace-nowrap border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900',
                  column.align === 'right' && 'text-right',
                  column.align === 'center' && 'text-center',
                )}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const extra = rowClassName?.(row)
            return (
              <tr
                key={rowKey(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cx(
                  'border-b border-slate-200 odd:bg-white even:bg-slate-50/70 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60',
                  onRowClick && 'cursor-pointer',
                  'hover:bg-teal-50 dark:hover:bg-teal-950/40',
                  extra,
                )}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={cx(
                      'border-l border-slate-100 px-2 py-1 align-middle text-slate-700 dark:border-white/5 dark:text-slate-200',
                      column.align === 'right' && 'text-right font-mono tabular-nums',
                      column.align === 'center' && 'text-center',
                    )}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
      {rows.length === 0 && empty}
    </div>
  )
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = 'max-w-lg',
}: {
  open: boolean
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: string
}) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Quand une fenêtre d'alerte s'ouvre par-dessus un formulaire, seule la plus haute répond à Échap.
      const openDialogs = document.querySelectorAll('[data-modal-root="true"]')
      const last = openDialogs[openDialogs.length - 1]
      if (last !== undefined && rootRef.current !== null && last !== rootRef.current) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div ref={rootRef} data-modal-root="true" className="fixed inset-0 z-50 grid place-items-center p-4">
      <div className="absolute inset-0 bg-slate-900/60" onClick={onClose} />
      <div
        data-enter-scope
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx(
          'relative w-full overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-slate-900',
          width,
        )}
      >
        <header className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-4 dark:border-white/10">
          <div>
            <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10">
            ✕
          </button>
        </header>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-4 dark:border-white/10">
            {footer}
          </footer>
        )}
      </div>
    </div>
  )
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirmer',
  onConfirm,
  onCancel,
  danger,
}: {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
  danger?: boolean
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel}>
            Annuler
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-sm text-slate-600 dark:text-slate-300">{message}</p>
    </Modal>
  )
}

export function Toggle({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={() => onChange(!checked)}
      disabled={disabled}
      className={cx(
        'relative h-7 w-12 rounded-full transition',
        checked ? 'bg-brand-600' : 'bg-slate-300 dark:bg-white/15',
        disabled && 'cursor-not-allowed opacity-60',
      )}
      aria-pressed={checked}
    >
      <span
        className={cx(
          'absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all',
          checked ? 'left-6' : 'left-1',
        )}
      />
    </button>
  )
}

export function Icon({ path, className = 'h-5 w-5' }: { path: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className}>
      <path d={path} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export const icons = {
  dashboard: 'M3 13h8V3H3v10Zm0 8h8v-6H3v6Zm10 0h8V11h-8v10Zm0-18v6h8V3h-8Z',
  pos: 'M3 9h18M7 21V9M17 21V9M4 21h16M6 5h12l1 4H5l1-4Z',
  box: 'M21 8V21H3V8m18 0H3m18 0-3.5-5h-11L3 8m9 4v5m0 0-2.5-2.5M12 17l2.5-2.5',
  stock: 'M4 6h16M4 12h16M4 18h10M20 18h.01',
  transfer: 'M4 7h12m0 0-3-3m3 3-3 3M20 17H8m0 0 3-3m-3 3 3 3',
  cash: 'M3 7h18v10H3V7Zm0 0 9 5 9-5M7 12h.01M17 12h.01',
  report: 'M4 20V10m5 10V4m5 16v-7m5 7V8',
  users: 'M16 20v-2a4 4 0 0 0-8 0v2M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm9 8v-1a4 4 0 0 0-3-3.8',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8-3-2 .5-.6 1.4 1.2 1.7-1.5 1.5-1.7-1.2-1.4.6L13 17.5 12 20l-2-.5-.5-2.1-1.4-.6-1.7 1.2-1.5-1.5 1.2-1.7L4.5 12 3 11.5 3.5 9.5l2.1-.5.6-1.4L5 5.9 6.5 4.4l1.7 1.2 1.4-.6L10 3l2 .5.5 2.1 1.4.6 1.7-1.2 1.5 1.5-1.2 1.7.6 1.4Z',
  bell: 'M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9ZM13.7 21a2 2 0 0 1-3.4 0',
  wifi: 'M5 12.5a10 10 0 0 1 14 0M8.5 16a6 6 0 0 1 7 0M12 19.5h.01M2 9a15 15 0 0 1 20 0',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm10 2-4.35-4.35',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  edit: 'M4 20h4L18.5 10a2.1 2.1 0 0 0-3-3L5 17v3Zm10.5-13.5 3 3',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  print: 'M7 8V3h10v5M7 18H5v-6h14v6h-2M7 14h10v7H7v-7Z',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM12 1v3m0 16v3M4.2 4.2l2.1 2.1m11.4 11.4 2.1 2.1M1 12h3m16 0h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  check: 'M20 6 9 17l-5-5',
  scan: 'M3 8V5a2 2 0 0 1 2-2h3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3M7 12h10M9 9v6m4-6v6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  upload: 'M12 15V3m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  truck: 'M3 7h11v9H3V7Zm11 3h4l3 3v3h-7M6.5 19a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Zm11 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6M9 12h6M9 15h4',
  grid: 'M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  /** Sortie d'argent : la flèche qui descend vers le sol du tiroir, pour le menu « Dépenses ». */
  expense: 'M12 3v11m0 0-4-4m4 4 4-4M4 19h16',
  /** Étiquette de prix : promotions automatiques. */
  promo: 'M20.6 13.4 11 3.8H4v7l9.6 9.6a2 2 0 0 0 2.8 0l4.2-4.2a2 2 0 0 0 0-2.8ZM7.5 7.5h.01',
  /** Pointe vers la droite, pivotée d'un quart de tour quand la section du menu est ouverte. */
  chevron: 'M9 6l6 6-6 6',
  /** Téléphone : l'écran Pilotage et l'accès mobile. */
  phone: 'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm3 17h4',
  image: 'M4 5h16v14H4V5Zm0 9 4-4 5 5m2-2 2-2 3 3M9 9h.01',
  lock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Zm2 0V7a4 4 0 0 1 8 0v4',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  eyeOff: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.4 10.4 0 0 1 12 5c6.4 0 10 7 10 7a16.5 16.5 0 0 1-3.1 4.1M6.2 6.2A16.4 16.4 0 0 0 2 12s3.6 7 10 7a10.7 10.7 0 0 0 4.1-.8',
  copy: 'M9 9h10v12H9V9Zm-4 7H4V3h12v2',
}
