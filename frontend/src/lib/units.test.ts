import { describe, expect, it } from 'vitest'
import { PHARMACY_UNIT_CODES, UNITS, defaultBaseUnit, unitLabel, unitsForProfile } from './units'

const EXCLUDED_FROM_PHARMACY = ['kg', 'g', 'l', 'm', 'sac', 'bidon', 'botte', 'douzaine', 'plateau']

const NEW_PHARMACY_LABELS: [string, string, string][] = [
  ['boite', 'Boîte', 'boîte'],
  ['comprime', 'Comprimé', 'comprimé'],
  ['gelule', 'Gélule', 'gélule'],
  ['plaquette', 'Plaquette', 'plaquette'],
  ['ampoule', 'Ampoule', 'ampoule'],
  ['flacon', 'Flacon', 'flacon'],
  ['sachet', 'Sachet', 'sachet'],
  ['tube', 'Tube', 'tube'],
  ['suppositoire', 'Suppositoire', 'suppositoire'],
  ['goutte', 'Goutte', 'goutte'],
  ['seringue', 'Seringue', 'seringue'],
  ['colis', 'Colis', 'colis'],
]

describe('units · catalogue et profil pharmacie', () => {
  it('conserve toutes les unités historiques et ajoute les 12 unités pharmacie', () => {
    const values = UNITS.map((unit) => unit.value)
    for (const code of ['unit', 'pc', 'kg', 'g', 'l', 'ml', 'm', 'pack', 'carton', 'sac', 'bidon', 'botte', 'douzaine', 'plateau']) {
      expect(values).toContain(code)
    }
    for (const [code, label, short] of NEW_PHARMACY_LABELS) {
      expect(values).toContain(code)
      expect(unitLabel(code)).toBe(label)
      expect(UNITS.find((unit) => unit.value === code)?.short).toBe(short)
    }
  })

  it('expose PHARMACY_UNIT_CODES dans l’ordre exact du contrat', () => {
    expect(PHARMACY_UNIT_CODES).toEqual([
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
    ])
  })

  it('pour une pharmacie, exclut les mesures et conditionnements non retenus et met boite en tête', () => {
    const list = unitsForProfile(true)
    const values = list.map((unit) => unit.value)
    expect(values).toEqual([...PHARMACY_UNIT_CODES])
    expect(values[0]).toBe('boite')
    expect(list[0]).toEqual({ value: 'boite', label: 'Boîte', short: 'boîte' })
    for (const code of EXCLUDED_FROM_PHARMACY) expect(values).not.toContain(code)
    expect(unitLabel('boite')).toBe('Boîte')
  })

  it('donne l’unité de base par défaut selon le métier', () => {
    expect(defaultBaseUnit(true)).toBe('boite')
    expect(defaultBaseUnit(false)).toBe('unit')
  })

  it('conserve currentUnit en fin quand il est absent de la liste pharmacie', () => {
    const list = unitsForProfile(true, 'kg')
    const values = list.map((unit) => unit.value)
    expect(values).toContain('kg')
    expect(values[values.length - 1]).toBe('kg')
    expect(list[list.length - 1]).toEqual({ value: 'kg', label: 'Kilogramme', short: 'kg' })
  })

  it('ne duplique pas currentUnit déjà présent', () => {
    const list = unitsForProfile(true, 'boite')
    expect(list.filter((unit) => unit.value === 'boite')).toHaveLength(1)
    expect(list.map((unit) => unit.value)).toEqual([...PHARMACY_UNIT_CODES])
  })

  it('hors pharmacie propose toutes les UNITS et ajoute un currentUnit inconnu le cas échéant', () => {
    const all = unitsForProfile(false)
    expect(all.map((unit) => unit.value)).toEqual(UNITS.map((unit) => unit.value))

    const withKg = unitsForProfile(false, 'kg')
    expect(withKg.map((unit) => unit.value)).toEqual(UNITS.map((unit) => unit.value))

    const withCustom = unitsForProfile(false, 'ampoule_10')
    expect(withCustom[withCustom.length - 1].value).toBe('ampoule_10')
    expect(withCustom[withCustom.length - 1].label).toBe('ampoule_10')
  })

  it('ne mute pas UNITS quand on modifie la liste retournée', () => {
    const list = unitsForProfile(false)
    list.pop()
    expect(UNITS.length).toBeGreaterThan(list.length)
  })
})
