import { useEffect, useRef, useState } from 'react'
import { Input } from './ui'

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * Saisie d'une péremption en mois/année, comme sur les boîtes de médicaments :
 * « 1/27 », « 01/27 », « 1/2027 » ou « 01/2027 ». Le serveur attend une date ISO ;
 * on stocke toujours le premier jour du mois, sans jamais demander un jour au pharmacien.
 */
export function parseMonthYear(raw: string): string | null {
  const match = raw.trim().match(/^(\d{1,2})\s*[/.-]\s*(\d{2}|\d{4})$/)
  if (!match) return null
  const month = Number(match[1])
  const year = match[2].length === 2 ? 2000 + Number(match[2]) : Number(match[2])
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null
  return `${year}-${pad2(month)}-01`
}

/** « 2027-01-01 » → « 01/2027 » ; une valeur inattendue est rendue telle quelle. */
export function formatMonthYear(iso: string | null | undefined): string {
  if (!iso) return ''
  const match = iso.match(/^(\d{4})-(\d{2})/)
  if (!match) return iso
  return `${match[2]}/${match[1]}`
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
  const [invalid, setInvalid] = useState(false)
  const focused = useRef(false)

  useEffect(() => {
    if (!focused.current) {
      setText(formatMonthYear(value))
      setInvalid(false)
    }
  }, [value])

  function handleChange(raw: string) {
    setText(raw)
    const iso = parseMonthYear(raw)
    if (iso) {
      setInvalid(false)
      onChange(iso)
    } else {
      setInvalid(raw.trim().length > 0)
      if (raw.trim() === '') onChange('')
    }
  }

  function handleBlur() {
    focused.current = false
    const iso = parseMonthYear(text)
    if (iso) {
      setText(formatMonthYear(iso))
      setInvalid(false)
      onChange(iso)
    } else {
      setInvalid(text.trim().length > 0)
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
        autoComplete="off"
        placeholder="MM/AAAA"
        aria-label="Mois et année de péremption"
        aria-invalid={invalid || undefined}
      />
      {invalid && (
        <span className="mt-1 block text-xs font-medium text-rose-600 dark:text-rose-400">
          Format attendu : mois/année (ex. 01/2027).
        </span>
      )}
    </div>
  )
}
