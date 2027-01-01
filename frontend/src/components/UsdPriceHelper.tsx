import { useState } from 'react'
import { useDisplayCurrency } from '../lib/displayCurrency'
import { cdfToUsd, parseCdfInput, parseUsdInput, usdToCdf, formatUsd } from '../lib/currencyDisplay'
import { money } from '../lib/format'

/**
 * Aide à la saisie anti-erreur $ → FC.
 * La case de prix reste TOUJOURS en FC : taper un montant en dollars dans la petite zone ne modifie
 * rien tant qu'on n'a pas cliqué sur « Mettre dans la case ». Disposition compacte sur une ligne
 * pour ne pas casser l'alignement des champs de l'entrée.
 */
export function UsdPriceHelper({
  valueCdf,
  onApplyCdf,
  fieldLabel,
  usdAriaLabel,
}: {
  valueCdf: string
  onApplyCdf: (cdfText: string) => void
  fieldLabel: string
  /** Nom accessible de la case en $ : distinct du libellé exact de la case FC. */
  usdAriaLabel: string
}) {
  const { rate } = useDisplayCurrency()
  const [usdInput, setUsdInput] = useState('')

  const usdTyped = parseUsdInput(usdInput)
  const cdfPreview = usdTyped !== null ? usdToCdf(usdTyped, rate) : null
  const cdfTyped = parseCdfInput(valueCdf)
  const equivUsd = cdfTyped !== null && cdfTyped > 0 ? cdfToUsd(cdfTyped, rate) : null

  return (
    <div
      data-usd-helper={fieldLabel}
      className="mt-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 dark:border-white/10 dark:bg-white/5"
    >
      {equivUsd !== null && (
        <p className="mb-1 text-[10px] font-semibold text-teal-700 dark:text-teal-300" data-usd-equiv={fieldLabel}>
          Dans la case : ≈ {formatUsd(equivUsd)}
        </p>
      )}
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          Convertir depuis $
        </span>
        <input
          type="text"
          inputMode="decimal"
          aria-label={usdAriaLabel}
          placeholder="Ex. 6 $"
          value={usdInput}
          onChange={(e) => setUsdInput(e.target.value)}
          className="h-7 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 text-[11px] text-slate-800 outline-none focus:border-brand-600 dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
        />
        <button
          type="button"
          data-enter-ignore
          disabled={cdfPreview === null}
          onClick={() => {
            if (cdfPreview === null) return
            onApplyCdf(String(cdfPreview))
            setUsdInput('')
          }}
          className="h-7 shrink-0 rounded-md border border-brand-700 px-2 text-[10px] font-semibold text-brand-700 transition hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-brand-400 dark:text-brand-200 dark:hover:bg-brand-500/10"
        >
          Mettre dans la case
        </button>
      </div>
      <p className="mt-1 text-[11px] font-bold text-slate-900 dark:text-white" data-usd-preview={fieldLabel}>
        {cdfPreview !== null
          ? `= ${money(cdfPreview)}`
          : rate !== null && rate > 0
            ? 'Saisissez un montant en $.'
            : 'Taux $ en cours de chargement…'}
      </p>
    </div>
  )
}
