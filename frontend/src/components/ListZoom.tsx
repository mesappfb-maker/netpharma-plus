import { useEffect, useLayoutEffect, useState } from 'react'
import { Icon, icons } from './ui'

const STORAGE_KEY = 'netpharma.list_zoom'
const STEPS = [0.85, 1, 1.15, 1.3, 1.45, 1.6]
const DEFAULT_STEP = 1

function storedStep(): number {
  try {
    const value = Number(window.localStorage.getItem(STORAGE_KEY))
    if (Number.isInteger(value) && value >= 0 && value < STEPS.length) return value
  } catch {
    // stockage local indisponible : taille par défaut
  }
  return DEFAULT_STEP
}

/**
 * Deux boutons flottants en bas à droite : agrandissent ou réduisent les tableaux et listes.
 * Utile sur un poste tactile, où le texte des grilles doit pouvoir grossir sans changer l'écran.
 */
export function ListZoom() {
  const [step, setStep] = useState(storedStep)

  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--list-zoom', String(STEPS[step]))
    try {
      window.localStorage.setItem(STORAGE_KEY, String(step))
    } catch {
      // rien à mémoriser si le stockage est refusé
    }
  }, [step])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const { key, code } = event
      if (key === '+' || key === '=' || code === 'NumpadAdd') {
        event.preventDefault()
        setStep((current) => Math.min(STEPS.length - 1, current + 1))
      } else if (key === '-' || key === '_' || code === 'NumpadSubtract') {
        event.preventDefault()
        setStep((current) => Math.max(0, current - 1))
      } else if (key === '0' || code === 'Numpad0') {
        event.preventDefault()
        setStep(DEFAULT_STEP)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const percent = Math.round(STEPS[step] * 100)
  const smaller = step > 0
  const larger = step < STEPS.length - 1
  const button =
    'grid h-11 w-11 place-items-center text-slate-700 transition hover:bg-teal-50 hover:text-teal-800 disabled:pointer-events-none disabled:opacity-35 dark:text-slate-200 dark:hover:bg-teal-950/50'

  return (
    <div
      role="group"
      aria-label="Zoom des listes"
      className="fixed bottom-3 right-3 z-40 flex flex-col overflow-hidden border border-slate-300 bg-white shadow-lg print:hidden dark:border-white/15 dark:bg-slate-900"
    >
      <button
        type="button"
        onClick={() => setStep((current) => Math.min(STEPS.length - 1, current + 1))}
        disabled={!larger}
        aria-label="Agrandir les listes"
        title={larger ? `Agrandir les listes (Ctrl +) — ${Math.round(STEPS[step + 1] * 100)} %` : 'Taille maximale atteinte'}
        className={button}
      >
        <Icon path={icons.plus} className="h-5 w-5" />
      </button>
      <span
        aria-hidden="true"
        className="border-y border-slate-200 py-0.5 text-center font-mono text-[10px] font-semibold tabular-nums text-slate-500 dark:border-white/10 dark:text-slate-400"
      >
        {percent}%
      </span>
      <button
        type="button"
        onClick={() => setStep((current) => Math.max(0, current - 1))}
        disabled={!smaller}
        aria-label="Réduire les listes"
        title={smaller ? `Réduire les listes (Ctrl −) — ${Math.round(STEPS[step - 1] * 100)} %` : 'Taille minimale atteinte'}
        className={button}
      >
        <Icon path={icons.minus} className="h-5 w-5" />
      </button>
    </div>
  )
}
