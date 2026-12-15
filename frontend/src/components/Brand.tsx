import { cx } from './ui'

/**
 * Signature produit : les deux verrous horizontaux du kit de marque.
 *
 * `light` = logo sur fond clair, `dark` = logo inversé sur fond bleu nuit (#082B52).
 */
export function Brand({
  size = 'md',
  tone = 'light',
  className,
}: {
  size?: 'sm' | 'md' | 'lg'
  /** `light` = fond clair, `dark` = fond bleu nuit. */
  tone?: 'light' | 'dark'
  className?: string
}) {
  const height = size === 'lg' ? 'h-12' : size === 'sm' ? 'h-8' : 'h-10'
  return (
    <img
      src={tone === 'dark' ? '/logo-reversed.png' : '/logo.png'}
      alt="NetPharma+"
      className={cx(height, 'w-auto shrink-0', className)}
    />
  )
}
