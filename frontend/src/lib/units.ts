/**
 * Le vocabulaire du catalogue : les codes reconnus par le serveur (`UNIT_CHOICES` et
 * `Product.Type` côté Django) et leurs mots français. Un caissier n'a rien à faire d'un « weighted »
 * ou d'un « unit » brut : l'écran doit parler comme le magasin.
 *
 * `short` sert aux surfaces étroites (vignettes de caisse) : les mesures gardent leur symbole
 * habituel, les unités de comptage s'écrivent en toutes lettres.
 */
export const UNITS: { value: string; label: string; short: string }[] = [
  { value: 'unit', label: 'Unité', short: 'unité' },
  { value: 'pc', label: 'Pièce', short: 'pièce' },
  { value: 'kg', label: 'Kilogramme', short: 'kg' },
  { value: 'g', label: 'Gramme', short: 'g' },
  { value: 'l', label: 'Litre', short: 'l' },
  { value: 'ml', label: 'Millilitre', short: 'ml' },
  { value: 'm', label: 'Mètre', short: 'm' },
  { value: 'pack', label: 'Lot / pack', short: 'pack' },
  { value: 'carton', label: 'Carton', short: 'carton' },
  { value: 'sac', label: 'Sac', short: 'sac' },
  { value: 'bidon', label: 'Bidon', short: 'bidon' },
  { value: 'botte', label: 'Botte', short: 'botte' },
  { value: 'douzaine', label: 'Douzaine', short: 'douzaine' },
  { value: 'plateau', label: 'Plateau', short: 'plateau' },
  { value: 'boite', label: 'Boîte', short: 'boîte' },
  { value: 'comprime', label: 'Comprimé', short: 'comprimé' },
  { value: 'gelule', label: 'Gélule', short: 'gélule' },
  { value: 'plaquette', label: 'Plaquette', short: 'plaquette' },
  { value: 'ampoule', label: 'Ampoule', short: 'ampoule' },
  { value: 'flacon', label: 'Flacon', short: 'flacon' },
  { value: 'sachet', label: 'Sachet', short: 'sachet' },
  { value: 'tube', label: 'Tube', short: 'tube' },
  { value: 'suppositoire', label: 'Suppositoire', short: 'suppositoire' },
  { value: 'goutte', label: 'Goutte', short: 'goutte' },
  { value: 'seringue', label: 'Seringue', short: 'seringue' },
  { value: 'colis', label: 'Colis', short: 'colis' },
]

/** Ordre métier des unités proposées à une pharmacie (`boite` en tête, conditionnement en fin). */
export const PHARMACY_UNIT_CODES: readonly string[] = [
  'boite',
  'comprime',
  'gelule',
  'plaquette',
  'ampoule',
  'flacon',
  'sachet',
  'tube',
  'suppositoire',
  'ml',
  'goutte',
  'seringue',
  'unit',
  'pack',
  'carton',
  'colis',
]

export const PRODUCT_TYPES: { value: string; label: string }[] = [
  { value: 'simple', label: 'Produit simple' },
  { value: 'weighted', label: 'Produit pondéré' },
  { value: 'batch', label: 'Produit avec lot / péremption' },
  { value: 'service', label: 'Service (sans stock)' },
  { value: 'combo', label: 'Ensemble' },
]

/** Un code inconnu (import CSV d'une version précédente) s'affiche tel quel plutôt que de mentir. */
export const unitLabel = (code: string | undefined): string =>
  UNITS.find((unit) => unit.value === code)?.label ?? (code || 'Unité')

export const typeLabel = (code: string | undefined): string =>
  PRODUCT_TYPES.find((type) => type.value === code)?.label ?? (code || 'Produit simple')

/** La forme courte, en minuscules, lisible sur une vignette de caisse : « 6 kg », « 4 carton ». */
export const unitShort = (code: string | undefined): string => {
  const unit = UNITS.find((item) => item.value === code)
  return unit ? unit.short : unitLabel(code).toLowerCase()
}

const unitEntry = (code: string): { value: string; label: string; short: string } => {
  const unit = UNITS.find((item) => item.value === code)
  return unit ? { ...unit } : { value: code, label: unitLabel(code), short: unitShort(code) }
}

/**
 * Unités proposées à la création / l'édition d'un produit selon le métier de la branche.
 * Une valeur déjà enregistrée hors liste (`kg` sur un produit pharmacie importé) reste proposée
 * en fin pour que le select affiche la valeur réelle plutôt que du vide.
 */
export function unitsForProfile(
  isPharmacy: boolean,
  currentUnit?: string,
): { value: string; label: string; short: string }[] {
  const list = isPharmacy ? PHARMACY_UNIT_CODES.map(unitEntry) : UNITS.map((unit) => ({ ...unit }))
  if (currentUnit && !list.some((unit) => unit.value === currentUnit)) list.push(unitEntry(currentUnit))
  return list
}

export function defaultBaseUnit(isPharmacy: boolean): string {
  return isPharmacy ? 'boite' : 'unit'
}
