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
