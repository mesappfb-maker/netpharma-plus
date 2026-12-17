import { useEffect, useRef, useState } from 'react'
import { Input } from './ui'

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * Saisie d'une péremption en mois/année, comme sur les boîtes de médicaments : « 01/27 » ou
 * « 01/2027 ». La barre s'insère seule après les deux chiffres du mois ; le serveur attend une
 * date ISO, on stocke toujours le premier jour du mois.
 */
export function parseMonthYear(raw: string, currentYear = new Date().getFullYear()): string | null {
  const compact = raw.trim().replace(/[\s/.-]/g, '')
  if (!/^\d+$/.test(compact)) return null
  if (compact.length !== 4 && compact.length !== 6) return null
  const month = Number(compact.slice(0, 2))
  const yearPart = compact.slice(2)
  const year = yearPart.length === 2 ? 2000 + Number(yearPart) : Number(yearPart)
  if (month < 1 || month > 12 || year < currentYear || year > 2100) return null
  return `${year}-${pad2(month)}-01`
}

/** Message d'erreur précis pour une saisie de péremption ; null si la saisie est valide (ou vide). */
export function monthYearIssue(raw: string, currentYear = new Date().getFullYear()): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const compact = trimmed.replace(/[\s/.-]/g, '')
  if (!/^\d+$/.test(compact) || compact.length < 3) {
    return 'Format attendu : mois/année (ex. 01/2027).'
  }
  if (compact.length === 5) {
    return 'Année incomplète : écrivez 2 chiffres (27) ou 4 chiffres (2027).'
  }
  if (compact.length !== 4 && compact.length !== 6) {
    return 'Format attendu : mois/année (ex. 01/2027).'
  }
  const month = Number(compact.slice(0, 2))
  if (month < 1 || month > 12) {
    return 'Mois invalide : les deux premiers chiffres vont de 01 à 12.'
  }
  const yearPart = compact.slice(2)
  const year = yearPart.length === 2 ? 2000 + Number(yearPart) : Number(yearPart)
  if (year < currentYear) {
    return `Année déjà passée (${year}) : indiquez ${currentYear} ou plus tard.`
  }
  if (year > 2100) return 'Format attendu : mois/année (ex. 01/2027).'
  return null
}

/** « 2027-01-01 » → « 01/2027 » ; une valeur inattendue est rendue telle quelle. */
export function formatMonthYear(iso: string | null | undefined): string {
  if (!iso) return ''
  const match = iso.match(/^(\d{4})-(\d{2})/)
  if (!match) return iso
  return `${match[2]}/${match[1]}`
}

/** Ne garde que les chiffres (6 au plus) et place la barre après le mois : « 0127 » → « 01/27 ». */
function autoFormat(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 6)
  if (digits.length <= 2) return digits
  return `${digits.slice(0, 2)}/${digits.slice(2)}`
}

export function MonthYearInput({
  value,
  onChange,
  disabled,
  id,
}: {
  /** Date ISO du premier jour du mois, ou chaîne vide. */
  value: string
  /** Reçoit la date ISO du premier jour du mois, ou chaîne vide. */
  onChange: (value: string) => void
  disabled?: boolean
  id?: string
}) {
  const [text, setText] = useState(() => formatMonthYear(value))
  const [showError, setShowError] = useState(false)
  const focused = useRef(false)
  const issue = monthYearIssue(text)

  useEffect(() => {
    if (!focused.current) {
      setText(formatMonthYear(value))
      setShowError(false)
    }
  }, [value])

  function handleChange(raw: string) {
    const formatted = autoFormat(raw)
    setText(formatted)
    const nextIssue = monthYearIssue(formatted)
    const digits = formatted.replace(/\D/g, '')
    setShowError(nextIssue !== null && digits.length >= 4)
    if (!nextIssue) {
      const iso = parseMonthYear(formatted)
      if (iso) onChange(iso)
    } else if (formatted === '') {
      onChange('')
    }
  }

  function handleBlur() {
    focused.current = false
    const nextIssue = monthYearIssue(text)
    setShowError(nextIssue !== null)
    const iso = nextIssue ? null : parseMonthYear(text)
    if (iso) {
      setText(formatMonthYear(iso))
      onChange(iso)
    }
  }

  return (
    <div>
      <Input
        id={id}
        value={text}
        onChange={(event) => handleChange(event.target.value)}
        onFocus={() => {
          focused.current = true
        }}
        onBlur={handleBlur}
        disabled={disabled}
        inputMode="numeric"
        maxLength={7}
        autoComplete="off"
        placeholder="MM/AAAA"
        aria-label="Mois et année de péremption"
        aria-invalid={showError || undefined}
      />
      {showError && issue && (
        <span className="mt-1 block text-xs font-medium text-rose-600 dark:text-rose-400">{issue}</span>
      )}
    </div>
  )
}
