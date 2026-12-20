import type { Promotion } from '../api/types'

/**
 * Estimation locale de la promotion automatique, miroir de `sales.services.best_promotion`.
 *
 * Le serveur reste seul juge au moment de l'encaissement : ce calcul ne sert qu'à afficher
 * l'avantage avant paiement. Une seule promotion s'applique par vente — la plus avantageuse —
 * et sa remise est plafonnée par ce qui reste après la remise manuelle de chaque ligne.
 */

export type PromotionLine = {
  variantId: number
  productId: number | null
  categoryId: number | null
  quantity: number
  price: number
  manualDiscount: number
}

export type PromotionEstimate = {
  promotion: Promotion | null
  /** Remise de promotion par identifiant de variante. */
  discounts: Record<number, number>
  total: number
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100

type Row = PromotionLine & { gross: number; manual: number }

function isWithinWindow(promotion: Promotion, nowMs: number): boolean {
  if (promotion.starts_at) {
    const start = Date.parse(promotion.starts_at)
    if (!Number.isNaN(start) && start > nowMs) return false
  }
  if (promotion.ends_at) {
    const end = Date.parse(promotion.ends_at)
    if (!Number.isNaN(end) && end <= nowMs) return false
  }
  return true
}

function matches(promotion: Promotion, row: Row): boolean {
  if (promotion.scope === 'all') return true
  if (promotion.scope === 'category') {
    return promotion.category !== null && row.categoryId === promotion.category
  }
  if (promotion.scope === 'product') {
    return promotion.product !== null && row.productId === promotion.product
  }
  if (promotion.scope === 'variant') {
    return promotion.variant !== null && row.variantId === promotion.variant
  }
  return false
}

function rawVector(promotion: Promotion, rows: Row[], subtotal: number): Record<number, number> {
  const raw: Record<number, number> = {}
  const value = Number(promotion.value) || 0
  if (promotion.kind === 'percent') {
    for (const row of rows) {
      if (!matches(promotion, row)) continue
      raw[row.variantId] = round2((row.gross * value) / 100)
    }
    return raw
  }
  if (promotion.scope === 'all') {
    if (subtotal <= 0) return raw
    const amount = Math.min(round2(value), subtotal)
    let allocated = 0
    const eligible = rows.filter((row) => row.gross > 0)
    eligible.forEach((row, index) => {
      const remaining = Math.max(0, amount - allocated)
      const rawShare =
        index === eligible.length - 1 ? round2(remaining) : round2((amount * row.gross) / subtotal)
      const share = Math.min(Math.max(rawShare, 0), row.gross, remaining)
      if (share > 0) {
        allocated = round2(allocated + share)
        raw[row.variantId] = share
      }
    })
    return raw
  }
  for (const row of rows) {
    if (!matches(promotion, row)) continue
    const amount = round2(value * row.quantity)
    raw[row.variantId] = Math.min(amount, row.gross)
  }
  return raw
}

export function computePromotion(
  promotions: Promotion[],
  lines: PromotionLine[],
  nowMs: number = Date.now(),
): PromotionEstimate {
  const rows: Row[] = lines.map((line) => {
    const gross = round2(line.price * line.quantity)
    return { ...line, gross, manual: Math.min(Math.max(0, round2(line.manualDiscount)), gross) }
  })
  const subtotal = round2(rows.reduce((sum, row) => sum + row.gross, 0))
  let best: Promotion | null = null
  let bestDiscounts: Record<number, number> = {}
  let bestTotal = 0

  for (const promotion of promotions) {
    if (!promotion.is_active || !isWithinWindow(promotion, nowMs)) continue
    const minPurchase = Number(promotion.min_purchase) || 0
    if (minPurchase > 0 && subtotal < round2(minPurchase)) continue
    const raw = rawVector(promotion, rows, subtotal)
    const capped: Record<number, number> = {}
    let total = 0
    for (const row of rows) {
      const rawDiscount = raw[row.variantId] ?? 0
      if (rawDiscount <= 0) continue
      const available = Math.max(0, row.gross - row.manual)
      const discount = Math.min(round2(rawDiscount), available)
      if (discount > 0) {
        capped[row.variantId] = discount
        total += discount
      }
    }
    total = round2(total)
    if (total > bestTotal) {
      best = promotion
      bestDiscounts = capped
      bestTotal = total
    }
  }

  return { promotion: best, discounts: bestDiscounts, total: bestTotal }
}
