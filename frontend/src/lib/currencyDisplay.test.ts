import { describe, expect, it } from 'vitest'
import {
  cdfToUsd,
  findPriceAnomalies,
  formatRate,
  formatUsd,
  parseCdfInput,
  parseUsdInput,
  usdToCdf,
  validRate,
} from './currencyDisplay'

describe('conversions FC / $ au taux de 2 300', () => {
  it('convertit les dollars en francs entiers et les francs en dollars', () => {
    expect(usdToCdf(6, 2300)).toBe(13800)
    expect(usdToCdf(6, 2500)).toBe(15000)
    expect(usdToCdf(0.5, 2300)).toBe(1150)
    expect(usdToCdf(1.0002, 2300)).toBe(2300)
    expect(cdfToUsd(13800, 2300)).toBe(6)
    expect(cdfToUsd(14483, 2300)).toBeCloseTo(6.297, 3)
  })

  it('refuse une saisie ou un taux non valable', () => {
    expect(usdToCdf(0, 2300)).toBeNull()
    expect(usdToCdf(-5, 2300)).toBeNull()
    expect(usdToCdf(6, null)).toBeNull()
    expect(usdToCdf(6, 0)).toBeNull()
    expect(cdfToUsd(13800, null)).toBeNull()
    expect(cdfToUsd(13800, -10)).toBeNull()
    expect(validRate(0)).toBe(false)
    expect(validRate(Number.NaN)).toBe(false)
    expect(validRate(2300)).toBe(true)
  })

  it('écrit les dollars comme dans Excel : virgule de milliers et point décimal', () => {
    expect(formatUsd(1947.5)).toBe('1,947.50 $')
    expect(formatUsd(6)).toBe('6.00 $')
    expect(formatUsd(13800)).toBe('13,800.00 $')
    expect(formatUsd(1415.88)).toBe('1,415.88 $')
    expect(formatUsd(410693.91)).toBe('410,693.91 $')
    expect(formatRate(2300)).toBe('2,300')
  })

  it('lit proprement les montants tapés en $ et en FC', () => {
    expect(parseUsdInput('6')).toBe(6)
    expect(parseUsdInput('6,50')).toBe(6.5)
    expect(parseUsdInput('6.5')).toBe(6.5)
    expect(parseUsdInput('1 500')).toBe(1500)
    expect(parseUsdInput('1,500.00')).toBe(1500)
    expect(parseUsdInput('13,800')).toBe(13800) // convention Excel : virgule de milliers
    expect(parseUsdInput('13,80')).toBe(13.8)
    expect(parseUsdInput('13,8')).toBe(13.8)
    expect(parseUsdInput('0,500')).toBeNull() // jamais 500 $ : 3 décimales refusées en $
    expect(parseUsdInput('0')).toBeNull()
    expect(parseUsdInput('-4')).toBeNull()
    expect(parseUsdInput('abc')).toBeNull()
    expect(parseUsdInput('')).toBeNull()

    expect(parseCdfInput('')).toBeNull()
    expect(parseCdfInput('0')).toBe(0)
    expect(parseCdfInput('13.800')).toBeNull() // point seul à 3 chiffres refusé à 2 décimales max
    expect(parseCdfInput('13,800')).toBe(13800)
    expect(parseCdfInput('8,554.00')).toBe(8554)
    expect(parseCdfInput('13 800')).toBe(13800)
    expect(parseCdfInput('13.800,00')).toBe(13800)
  })
})

describe('alarme prix anormal (facteur 3 par rapport au prix habituel)', () => {
  const base = { key: 'a', lineName: 'APETAMIN', fieldLabel: 'Prix' }

  it('laisse passer un prix proche du prix habituel (13 800 FC vs catalogue 14 483 FC)', () => {
    expect(findPriceAnomalies([{ ...base, valueCdf: 13800, referenceCdf: 14483 }])).toEqual([])
  })

  it('signale un montant FC tapé par erreur à la place de $ (31 740 000 FC au lieu de 13 800 FC)', () => {
    const found = findPriceAnomalies([{ ...base, valueCdf: 31740000, referenceCdf: 14483 }])
    expect(found).toHaveLength(1)
    expect(found[0].direction).toBe('high')
  })

  it('signale aussi une chute sous le tiers du prix habituel, sans bloquer les bornes exactes ni les prix nuls', () => {
    const low = findPriceAnomalies([{ ...base, valueCdf: 250, referenceCdf: 25000 }])
    expect(low).toHaveLength(1)
    expect(low[0].direction).toBe('low')
    // Exactement 3 fois ou 1/3 ne déclenche pas (seulement au-delà).
    expect(findPriceAnomalies([{ ...base, valueCdf: 3000, referenceCdf: 1000 }])).toEqual([])
    expect(findPriceAnomalies([{ ...base, valueCdf: 1000 / 3, referenceCdf: 1000 }])).toEqual([])
    expect(findPriceAnomalies([{ ...base, valueCdf: 0, referenceCdf: 1000 }])).toEqual([])
  })

  it('n’invente pas d’alarme quand aucun prix de référence n’existe', () => {
    expect(findPriceAnomalies([{ ...base, valueCdf: 999999, referenceCdf: null }])).toEqual([])
    expect(findPriceAnomalies([{ ...base, valueCdf: 999999, referenceCdf: 0 }])).toEqual([])
  })
})
