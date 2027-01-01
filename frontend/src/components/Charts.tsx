import type { ReactNode } from 'react'
import { cx } from './ui'

export function BarChart({
  data,
  height = 160,
  formatter = (v: number) => String(v),
}: {
  data: { label: string; value: number }[]
  height?: number
  formatter?: (v: number) => string
}) {
  const max = Math.max(...data.map((d) => d.value), 1)
  return (
    <div className="flex items-end gap-2 px-1" style={{ height }}>
      {data.map((d, i) => {
        const h = Math.max(6, (d.value / max) * (height - 34))
        return (
          <div key={d.label} className="group flex flex-1 flex-col items-center justify-end gap-2">
            <span className="text-[10px] font-semibold text-slate-400 opacity-0 transition group-hover:opacity-100">
              {formatter(d.value)}
            </span>
            <div
              className={cx(
                'w-full transition-colors',
                i === data.length - 1 ? 'bg-brand-700' : 'bg-slate-300 group-hover:bg-brand-400',
              )}
              style={{ height: h }}
            />
            <span className="text-[10px] font-medium text-slate-500">{d.label}</span>
          </div>
        )
      })}
    </div>
  )
}

export function AreaChart({ points, height = 120 }: { points: number[]; height?: number }) {
  const width = 320
  const max = Math.max(...points, 1)
  const step = width / (points.length - 1)
  const coords = points.map((p, i) => [i * step, height - (p / max) * (height - 12)] as const)
  const line = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const area = `${line} L${width},${height} L0,${height} Z`
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-full w-full">
      <path d={area} fill="rgb(15 95 87)" fillOpacity="0.10" />
      <path d={line} fill="none" stroke="rgb(15 95 87)" strokeWidth="2.5" strokeLinecap="round" />
      {coords.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="2.5" fill="white" stroke="rgb(15 95 87)" strokeWidth="2" />
      ))}
    </svg>
  )
}

export function Donut({
  data,
  size = 132,
  thickness = 16,
  center,
}: {
  data: { label: string; value: number; color: string }[]
  size?: number
  thickness?: number
  center?: string
}) {
  const total = data.reduce((s, d) => s + d.value, 0) || 1
  const r = (size - thickness) / 2
  const c = 2 * Math.PI * r
  return (
    <div className="flex items-center gap-5">
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={thickness} className="stroke-slate-100 dark:stroke-white/10" />
        {data.map((d, index) => {
          const len = (d.value / total) * c
          const dash = `${len} ${c - len}`
          // Position de départ = somme des segments précédents, calculée sans mutation pendant le rendu.
          const start = data.slice(0, index).reduce((sum, item) => sum + (item.value / total) * c, 0)
          return (
            <circle
              key={d.label}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={d.color}
              strokeWidth={thickness}
              strokeDasharray={dash}
              strokeDashoffset={-start}
            />
          )
        })}
      </svg>
      <div className="space-y-1.5">
        {center && <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{center}</p>}
        {data.map((d) => (
          <div key={d.label} className="flex items-center gap-2 text-xs">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
            <span className="text-slate-600 dark:text-slate-300">{d.label}</span>
            <span className="ml-auto font-semibold text-slate-800 dark:text-slate-100">{d.value}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ProgressRow({
  label,
  sub,
  value,
  max,
  tone = 'brand',
}: {
  label: string
  sub?: ReactNode
  value: number
  max: number
  tone?: 'brand' | 'emerald' | 'amber' | 'rose'
}) {
  const pct = Math.min(100, Math.round((value / (max || 1)) * 100))
  const tones = {
    brand: 'bg-brand-500',
    emerald: 'bg-emerald-500',
    amber: 'bg-amber-500',
    rose: 'bg-rose-500',
  }
  return (
    <div className="py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{label}</span>
        <span className="text-xs text-slate-500">{sub}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
        <div className={cx('h-full rounded-full transition-all', tones[tone])} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
