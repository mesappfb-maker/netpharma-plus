import { useState } from 'react'
import { platform } from '../api/resources'
import { money, parseDecimalInput } from '../lib/format'
import { formatRate } from '../lib/currencyDisplay'
import { useDisplayCurrency } from '../lib/displayCurrency'
import { Button, cx, Field, Input, Modal } from './ui'

function todayIso(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

/**
 * Bascule d'affichage FC / $ mémorisée sur le poste. L'affichage par défaut est FC, avec le petit
 * équivalent $ sans clic ; passer sur $ met les dollars en grand. Les données restent enregistrées en FC.
 */
export function CurrencySwitcher({ canManageRate }: { canManageRate: boolean }) {
  const { displayCurrency, setDisplayCurrency, rate, refreshRate } = useDisplayCurrency()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Un taux se stocke sur 8 décimales : ne jamais l'arrondir en silence à 2 décimales.
  const parsedRate = parseDecimalInput(draft, 8)
  const rateValue = parsedRate !== null ? Number(parsedRate) : null
  const rateValid =
    rateValue !== null &&
    Number.isFinite(rateValue) &&
    rateValue > 0 &&
    rateValue < 10_000_000_000
  const inputError =
    draft.trim() === ''
      ? 'Indiquez le taux du dollar en francs (FC).'
      : parsedRate === null
        ? 'Taux invalide : format Excel, 8 décimales maximum (ex. 2300 ou 2,300.5).'
        : !rateValid
          ? rateValue !== null && rateValue <= 0
            ? 'Le taux doit être strictement positif.'
            : 'Taux trop grand : 10 chiffres avant la virgule au maximum.'
          : undefined

  function openModal() {
    setDraft(rate !== null ? formatRate(rate) : '')
    setError('')
    setOpen(true)
  }

  async function saveRate() {
    if (!rateValid || parsedRate === null) return
    setSaving(true)
    setError('')
    try {
      await platform.setDailyRate({
        from: 'USD',
        to: 'CDF',
        rate: parsedRate,
        effective_at: todayIso(),
      })
      await refreshRate()
      setOpen(false)
    } catch {
      setError('Impossible d’enregistrer ce taux. Vérifiez que la caisse est bien en ligne et réessayez.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <div
        role="group"
        aria-label="Devise d’affichage des montants"
        title="Choisir la devise dans laquelle voir les montants à l’écran (les données restent enregistrées en FC)"
        className="flex border border-slate-300 dark:border-white/10"
      >
        <button
          type="button"
          onClick={() => setDisplayCurrency('CDF')}
          aria-pressed={displayCurrency === 'CDF'}
          title="Montants en francs congolais (FC), avec l’équivalent en dollars en petit sans clic"
          className={cx(
            'px-2.5 py-1.5 text-xs font-bold transition',
            displayCurrency === 'CDF'
              ? 'bg-brand-700 text-white'
              : 'bg-white text-slate-600 hover:bg-slate-100 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
          )}
        >
          FC
        </button>
        <button
          type="button"
          onClick={() => setDisplayCurrency('USD')}
          aria-pressed={displayCurrency === 'USD'}
          title="Montants principaux en dollars US ($), avec le montant en francs en petit"
          className={cx(
            'px-2.5 py-1.5 text-xs font-bold transition',
            displayCurrency === 'USD'
              ? 'bg-brand-700 text-white'
              : 'bg-white text-slate-600 hover:bg-slate-100 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
          )}
        >
          $
        </button>
      </div>

      {rate !== null && (
        <span className="hidden text-[11px] font-medium whitespace-nowrap text-slate-500 xl:inline dark:text-slate-400">
          1 $ = {formatRate(rate)} FC
        </span>
      )}
      {canManageRate && (
        <button
          type="button"
          onClick={openModal}
          title="Modifier le taux du dollar utilisé pour les équivalents"
          className="inline-block border border-slate-300 px-2 py-1.5 text-[11px] font-semibold text-slate-600 transition hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:text-white"
        >
          Modifier le taux
        </button>
      )}

      <Modal
        open={open}
        title="Taux du dollar"
        subtitle="Utilisé pour les équivalents à l’écran et dans la caisse."
        onClose={() => {
          if (!saving) setOpen(false)
        }}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
              Annuler
            </Button>
            <Button onClick={() => void saveRate()} disabled={!rateValid || saving}>
              {saving ? 'Enregistrement…' : 'Enregistrer le taux'}
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-slate-700 dark:text-slate-200">
          <Field
            label="1 dollar ($) vaut combien en francs (FC) ?"
            required
            error={inputError}
            hint="Format Excel, jusqu’à 8 décimales (ex. 2300 ou 2,300.5)."
          >
            <Input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value)
                setError('')
              }}
              inputMode="decimal"
              placeholder="2300"
            />
          </Field>
          {rateValid && rateValue !== null && (
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Exemple : 6 $ = {money(Math.round(6 * rateValue), { symbol: false })} FC.
            </p>
          )}
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Seul l’affichage change. Tous les prix et les ventes restent enregistrés en francs (FC) comme aujourd’hui.
          </p>
          {error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{error}</p>}
        </div>
      </Modal>
    </div>
  )
}
