export type Money = number

/** Symbole affiché, piloté par la devise de la branche / entreprise (défaut : FC). */
export let CURRENCY = 'FC'

export function setCurrency(symbol: string | null | undefined) {
  CURRENCY = (symbol || 'FC').trim() || 'FC'
}

// Milliers par point (« 177.787.616 ») et décimales par virgule : demandé au comptoir,
// une espace fine se confond à l'écran et fait lire 177 787 au lieu de 177 millions.
export function groupThousands(formattedFr: string) {
  return formattedFr.replace(/[\u202f\u00a0 ]/g, '.')
}

export function money(value: Money, opts: { decimals?: number; symbol?: boolean } = {}) {
  const { decimals = 0, symbol = true } = opts
  const formatted = groupThousands(
    value.toLocaleString('fr-FR', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }),
  )
  return symbol ? `${formatted} ${CURRENCY}`.trim() : formatted
}

export function qty(value: number) {
  return groupThousands(value.toLocaleString('fr-FR', { maximumFractionDigits: 3 }))
}

const GROUP_SEP_RE = /[ \u00a0\u202f'’]/
const GROUP_SEP_RUN_RE = /[ \u00a0\u202f'’]{2}/

/**
 * Partie entière sans le séparateur décimal. Deux styles de milliers, jamais mélangés :
 * - `thousandsChar` (`.` ou `,` quand l'autre est décimal) en groupes stricts de 3 ;
 * - espaces (classique, insécable, fine insécable) ou apostrophes en groupes stricts de 3
 *   après un premier groupe de 1 à 3 chiffres.
 */
function parseIntGroupDigits(intRaw: string, thousandsChar?: '.' | ','): string | null {
  if (!intRaw) return null
  if (thousandsChar === '.') {
    return /^\d{1,3}(?:\.\d{3})*$/.test(intRaw) ? intRaw.split('.').join('') : null
  }
  if (thousandsChar === ',') {
    return /^\d{1,3}(?:,\d{3})*$/.test(intRaw) ? intRaw.split(',').join('') : null
  }
  if (!GROUP_SEP_RE.test(intRaw)) return /^\d+$/.test(intRaw) ? intRaw : null
  if (GROUP_SEP_RUN_RE.test(intRaw)) return null
  if (GROUP_SEP_RE.test(intRaw[0]) || GROUP_SEP_RE.test(intRaw[intRaw.length - 1])) return null
  const groups = intRaw.split(/[ \u00a0\u202f'’]/)
  if (!/^\d{1,3}$/.test(groups[0])) return null
  for (let index = 1; index < groups.length; index += 1) {
    if (!/^\d{3}$/.test(groups[index])) return null
  }
  return groups.join('')
}

/**
 * Normalise une saisie de montant ou de quantité en chaîne décimale canonique à point
 * (`"1.500,50"` → `"1500.50"`), ou `null` si la saisie est vide, invalide ou ambiguë.
 *
 * Règles strictes choisies :
 * - virgule unique ou point unique : toujours le séparateur décimal (`"1,234"` est donc `1.234`,
 *   accepté à `maxDecimals = 3` et refusé à `maxDecimals = 2`), avec au moins un chiffre de part
 *   et d'autre et au plus `maxDecimals` chiffres après la virgule/point ;
 * - plusieurs points en groupes stricts de 3 : milliers à point comme à l'affichage
 *   (`"177.787.616"` → `"177787616"`) ; plusieurs virgules sans point : refusé (`"12,3,4"`) ;
 * - point ET virgule ensemble : le dernier est décimal, l'autre doit être un séparateur de milliers
 *   régulier en groupes de 3 (`"1.500,50"`, `"1,500.50"`) ;
 * - milliers par espaces insécables / classiques / apostrophes uniquement en groupes de 3 valides
 *   (`"1 50,00"` est refusé), jamais dans la partie décimale ;
 * - négatif refusé sauf `allowNegative = true` (préfixe `-` conservé) ; aucune notation `1e3`, lettre,
 *   `NaN` ou `Infinity` acceptée.
 */
export function parseDecimalInput(raw: string, maxDecimals = 2, allowNegative = false): string | null {
  if (typeof raw !== 'string') return null
  const decimals = Number.isInteger(maxDecimals) && maxDecimals > 0 ? maxDecimals : 0
  let text = raw.trim()
  if (!text) return null

  let negative = false
  if (text.startsWith('-')) {
    if (!allowNegative) return null
    negative = true
    text = text.slice(1)
  }
  if (!/^[0-9., \u00a0\u202f'’]+$/.test(text)) return null

  const dotCount = text.split('.').length - 1
  const commaCount = text.split(',').length - 1
  let intRaw = text
  let fracRaw: string | null = null
  let thousandsChar: '.' | ',' | undefined

  if (dotCount > 0 && commaCount > 0) {
    const lastDot = text.lastIndexOf('.')
    const lastComma = text.lastIndexOf(',')
    if (lastDot > lastComma) {
      intRaw = text.slice(0, lastDot)
      fracRaw = text.slice(lastDot + 1)
      thousandsChar = ','
    } else {
      intRaw = text.slice(0, lastComma)
      fracRaw = text.slice(lastComma + 1)
      thousandsChar = '.'
    }
  } else if (commaCount === 1) {
    const at = text.indexOf(',')
    intRaw = text.slice(0, at)
    fracRaw = text.slice(at + 1)
  } else if (dotCount === 1) {
    const at = text.indexOf('.')
    intRaw = text.slice(0, at)
    fracRaw = text.slice(at + 1)
  } else if (commaCount > 1) {
    return null
  } else if (dotCount > 1) {
    thousandsChar = '.'
  }

  const intDigits = parseIntGroupDigits(intRaw, thousandsChar)
  if (intDigits === null) return null
  if (fracRaw !== null && (!/^\d+$/.test(fracRaw) || fracRaw.length > decimals)) return null

  const intCanonical = intDigits.replace(/^0+(?=\d)/, '')
  const canonical = fracRaw !== null ? `${intCanonical}.${fracRaw}` : intCanonical
  if (!Number.isFinite(Number(canonical))) return null
  return `${negative ? '-' : ''}${canonical}`
}

/** Les montants et quantités arrivent du backend en chaîne Decimal ("1200.00"). */
export function num(value: string | number | null | undefined): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (!value) return 0
  const parsed = Number.parseFloat(value.replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Les rôles arrivent de la session en anglais (`cashier`, `manager`…) : le comptoir n'a rien à faire
 * d'un slug. Ce tableau donne le mot que l'on prononce dans un magasin francophone, et sert aussi de
 * choix par défaut dans l'écran des utilisateurs.
 */
const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Propriétaire',
  manager: 'Gérant',
  cashier: 'Caissier',
  stock_keeper: 'Magasinier',
  accountant: 'Comptable',
  viewer: 'Consultation',
}

export function roleLabel(slug: string): string {
  return ROLE_LABELS[slug] ?? slug.replace(/_/g, ' ')
}

/** Ce que le rôle permet de faire, dit en une ligne au gérant qui choisit le rôle d'un nouveau compte. */
const ROLE_HINTS: Record<string, string> = {
  super_admin: 'Tous les magasins, tous les écrans et tous les réglages.',
  manager: 'Ventes, stock, caisse et rapports de ses branches.',
  cashier: 'Encaisse, ouvre et clôture sa caisse.',
  stock_keeper: 'Réceptionne, ajuste et transfère le stock.',
  accountant: 'Caisse, dépenses et rapports financiers.',
  viewer: 'Consulte les écrans sans rien modifier.',
}

export function roleHint(slug: string): string {
  return ROLE_HINTS[slug] ?? 'Droits attribués à ce rôle.'
}

export function roleLabels(slugs: string[]): string {
  return slugs.map(roleLabel).join(' · ')
}

/** « Awa (caissier) » — ou le seul nom quand le rôle n'est pas connu, cache d'ancien poste compris. */
export function personLabel(name: string, roleSlugs?: string[]): string {
  if (name === '') return ''
  const role = roleSlugs && roleSlugs.length > 0 ? roleLabels(roleSlugs) : ''
  return role === '' ? name : `${name} (${role})`
}

export function moneyOf(value: string | number | null | undefined, decimals = 0): string {
  return money(num(value), { decimals })
}

export function qtyOf(value: string | number | null | undefined): string {
  return qty(num(value))
}

/**
 * « 1 client », « 4 clients » : le nom s'accorde avec le nombre. Le « client(s) » des gabarits
 * automatiques se lit comme une machine ; un comptoir parle français.
 */
export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${qty(count)} ${count > 1 ? (pluralForm ?? `${singular}s`) : singular}`
}

export function dateLabel(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })
}

/** Péremption affichée mois/année : un jour inventé au premier du mois n'a rien à montrer. */
export function monthYearLabel(iso: string) {
  const match = iso.match(/^(\d{4})-(\d{2})/)
  return match ? `${match[2]}/${match[1]}` : iso
}

export function dateTimeLabel(iso: string) {
  return new Date(iso).toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
