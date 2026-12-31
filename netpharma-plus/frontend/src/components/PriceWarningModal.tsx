import { Button, Modal } from './ui'
import { Money } from './Money'
import type { PriceAnomaly } from '../lib/currencyDisplay'

/**
 * Dernier filet avant enregistrement : un montant qui dépasse 3 fois le prix habituel (ou descend
 * sous son tiers) demande une confirmation explicite. Fermer la fenêtre n'envoie rien.
 */
export function PriceWarningModal({
  anomalies,
  onFix,
  onConfirm,
  pending = false,
}: {
  anomalies: PriceAnomaly[] | null
  onFix: () => void
  onConfirm: () => void
  pending?: boolean
}) {
  return (
    <Modal
      open={anomalies !== null && anomalies.length > 0}
      title="Vérifiez ces prix avant d’enregistrer"
      subtitle="Rien n’a encore été enregistré."
      onClose={onFix}
      width="max-w-xl"
      footer={
        <>
          <Button variant="primary" onClick={onFix} disabled={pending}>
            Corriger les prix
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={pending}>
            {pending ? 'Enregistrement…' : 'Je confirme ces prix'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-slate-700 dark:text-slate-200">
        <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          Ces montants sont très éloignés des prix habituels. Cela arrive quand on tape un montant en
          francs (FC) dans une zone en dollars ($), ou qu’on se trompe de zéros.
        </p>
        <ul className="space-y-2">
          {(anomalies ?? []).map((item) => (
            <li
              key={item.key}
              className="border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/5"
            >
              <p className="font-semibold text-slate-900 dark:text-white">{item.lineName}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{item.fieldLabel}</p>
              <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-lg font-bold text-rose-700 dark:text-rose-300">
                  <Money value={item.valueCdf} decimals={0} />
                </span>
                <span className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                  {item.direction === 'high' ? 'Plus de 3 fois le prix habituel' : 'Moins du tiers du prix habituel'}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Prix habituel de référence : <Money value={item.referenceCdf} layout="inline" />
              </p>
            </li>
          ))}
        </ul>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Si un montant est faux, cliquez sur « Corriger les prix » : il vous sera proposé de modifier
          la première ligne signalée avant d’enregistrer.
        </p>
      </div>
    </Modal>
  )
}
