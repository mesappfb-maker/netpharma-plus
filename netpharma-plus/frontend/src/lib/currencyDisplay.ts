import { moneyOf, num, parseDecimalInput, parseFcInput } from './format'

export type DisplayCurrency = 'CDF' | 'USD'

export const DISPLAY_CURRENCY_KEY = 'netpharma.displayCurrency'

/** Facteur d'écart au prix habituel au-delà duquel une confirmation explicite est exigée. */
export const PRICE_ANOMALY_FACTOR = 3

export function validRate(rate: number | null | undefined): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0
}

export function cdfToUsd(cdf: number, rate: number | null | undefined): number | null {
  if (!Number.isFinite(cdf) || !validRate(rate)) return null
  return cdf / rate
}

/** Convertit des dollars en francs entiers (le FC s'écrit sans décimales à l'écran). */
export function usdToCdf(usd: number, rate: number | null | undefined): number | null {
  if (!Number.isFinite(usd) || usd <= 0 || !validRate(rate)) return null
  const cdf = Math.round(usd * rate)
  return cdf > 0 && Number.isSafeInteger(cdf) ? cdf : null
}

/**
 * Dollars écrits comme dans les factures Excel : point décimal, virgule de milliers, symbole « $ »
 * après (« 1,947.50 $ », « 6.00 $ »), exactement comme les montants en FC.
 */
export function formatUsd(value: number): string {
  const formatted = value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${formatted} $`
}

export function formatRate(rate: number): string {
  return rate.toLocaleString('en-US', { maximumFractionDigits: 8 })
}

export function parseUsdInput(raw: string): number | null {
  // Même grammaire Excel qu'en FC : « 13,800 » = 13 800 $, « 13.80 » ou « 13,8 » = 13,8 $.
  const canonical = parseDecimalInput(raw, 2)
  if (canonical === null) return null
  const value = Number(canonical)
  return Number.isFinite(value) && value > 0 ? value : null
}

export function parseCdfInput(raw: string): number | null {
  if (raw.trim() === '') return null
  const canonical = parseFcInput(raw)
  if (canonical === null) return null
  const value = Number(canonical)
  return Number.isFinite(value) && value >= 0 ? value : null
}

export type PriceAnomaly = {
  key: string
  lineName: string
  fieldLabel: string
  valueCdf: number
  referenceCdf: number
  direction: 'high' | 'low'
}

export function findPriceAnomalies(
  items: {
    key: string
    lineName: string
    fieldLabel: string
    valueCdf: number | null
    referenceCdf: number | null | undefined
  }[],
  factor = PRICE_ANOMALY_FACTOR,
): PriceAnomaly[] {
  const anomalies: PriceAnomaly[] = []
  for (const item of items) {
    const ref = item.referenceCdf
    const value = item.valueCdf
    if (ref === null || ref === undefined || !(ref > 0) || value === null || !Number.isFinite(value)) continue
    if (value > ref * factor) {
      anomalies.push({
        key: item.key,
        lineName: item.lineName,
        fieldLabel: item.fieldLabel,
        valueCdf: value,
        referenceCdf: ref,
        direction: 'high',
      })
    } else if (value > 0 && value < ref / factor) {
      anomalies.push({
        key: item.key,
        lineName: item.lineName,
        fieldLabel: item.fieldLabel,
        valueCdf: value,
        referenceCdf: ref,
        direction: 'low',
      })
    }
  }
  return anomalies
}

export function formatCdfReference(value: number, decimals = 0): string {
  return moneyOf(num(value), decimals)
}
