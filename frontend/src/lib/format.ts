export type Money = number

/** Symbole affiché, piloté par la devise de la branche / entreprise (défaut : FC). */
export let CURRENCY = 'FC'

export function setCurrency(symbol: string | null | undefined) {
  CURRENCY = (symbol || 'FC').trim() || 'FC'
}

export function money(value: Money, opts: { decimals?: number; symbol?: boolean } = {}) {
  const { decimals = 0, symbol = true } = opts
  const formatted = value
    .toLocaleString('fr-FR', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })
    // L'espace fine insécable de fr-FR disparaît à fort corps (tuiles de synthèse) ;
    // l'espace insécable classique garde des milliers lisibles partout, sans coupure de ligne.
    .replace(/[\u202f\u00a0]/g, '\u00a0')
  return symbol ? `${formatted} ${CURRENCY}`.trim() : formatted
}

export function qty(value: number) {
  return value.toLocaleString('fr-FR', { maximumFractionDigits: 3 })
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

export function moneyOf(value: string | number | null | undefined): string {
  return money(num(value))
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
