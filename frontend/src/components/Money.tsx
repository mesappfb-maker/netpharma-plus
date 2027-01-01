import { useDisplayCurrency } from '../lib/displayCurrency'
import { cx } from './ui'

/**
 * Montant d'écran (et du rapport mensuel imprimé ; jamais les tickets, factures ni exports serveur) :
 * - en mode FC : le montant en FC, et l'équivalent $ en petit caractère juste en dessous, sans clic ;
 * - en mode $ : le montant converti en $, et le montant réellement enregistré en FC en petit dessous.
 */
export function Money({
  value,
  decimals = 0,
  layout = 'stack',
  className,
  subClassName,
}: {
  value: number | string | null | undefined
  decimals?: number
  layout?: 'stack' | 'inline'
  className?: string
  subClassName?: string
}) {
  const { mainText, subText } = useDisplayCurrency()
  const main = mainText(value, { decimals })
  const sub = subText(value, { decimals })

  if (layout === 'inline') {
    return (
      <span className={cx('whitespace-nowrap', className)}>
        {main}
        {sub !== null && (
          <span
            className={cx(
              'text-[11px] font-normal',
              subClassName ?? 'text-slate-500 dark:text-slate-400',
            )}
          >
            {' '}
            ({sub})
          </span>
        )}
      </span>
    )
  }

  return (
    <span className={cx('inline-flex flex-col leading-tight', className)}>
      <span className="whitespace-nowrap">{main}</span>
      {sub !== null && (
        <span
          className={cx(
            'mt-0.5 text-[11px] font-normal tracking-normal text-slate-500 dark:text-slate-400',
            subClassName,
          )}
        >
          {sub}
        </span>
      )}
    </span>
  )
}
