import { describe, expect, it } from 'vitest'
import { computePromotion } from './promotions'
import type { Promotion } from '../api/types'

function promo(overrides: Partial<Promotion>): Promotion {
  return {
    id: 1,
    company: 1,
    name: 'Promo',
    code: '',
    kind: 'percent',
    kind_label: '',
    scope_label: '',
    category_name: '',
    product_name: '',
    variant_sku: '',
    scope: 'all',
    value: '10',
    min_purchase: '0',
    category: null,
    product: null,
    variant: null,
    starts_at: null,
    ends_at: null,
    is_active: true,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

const NOW = Date.parse('2026-12-19T10:00:00Z')

describe('computePromotion', () => {
  it('applique un pourcentage sur les lignes éligibles', () => {
    const result = computePromotion(
      [promo({ kind: 'percent', scope: 'product', product: 7, value: '10' })],
      [
        { variantId: 1, productId: 7, categoryId: 2, quantity: 2, price: 500, manualDiscount: 0 },
        { variantId: 2, productId: 8, categoryId: 2, quantity: 1, price: 1000, manualDiscount: 0 },
      ],
      NOW,
    )
    expect(result.discounts).toEqual({ 1: 100 })
    expect(result.total).toBe(100)
    expect(result.promotion?.product).toBe(7)
  })

  it('déduit un montant fixe et retient la promotion la plus avantageuse', () => {
    const result = computePromotion(
      [
        promo({ id: 1, kind: 'amount', scope: 'all', value: '200' }),
        promo({ id: 2, kind: 'amount', scope: 'all', value: '1500' }),
      ],
      [{ variantId: 1, productId: 1, categoryId: 1, quantity: 1, price: 1000, manualDiscount: 0 }],
      NOW,
    )
    expect(result.promotion?.id).toBe(2)
    expect(result.total).toBe(1000)
    expect(result.discounts[1]).toBe(1000)
  })

  it('respecte le minimum d’achat', () => {
    const result = computePromotion(
      [promo({ kind: 'amount', scope: 'all', value: '100', min_purchase: '2000' })],
      [{ variantId: 1, productId: 1, categoryId: 1, quantity: 1, price: 1000, manualDiscount: 0 }],
      NOW,
    )
    expect(result.promotion).toBeNull()
    expect(result.total).toBe(0)
  })

  it('plafonne la promotion après la remise manuelle de la ligne', () => {
    const result = computePromotion(
      [promo({ kind: 'percent', scope: 'all', value: '50' })],
      [{ variantId: 1, productId: 1, categoryId: 1, quantity: 1, price: 1000, manualDiscount: 700 }],
      NOW,
    )
    expect(result.total).toBe(300)
  })

  it('ignore les promotions inactives ou hors période', () => {
    const result = computePromotion(
      [
        promo({ id: 1, is_active: false }),
        promo({ id: 2, ends_at: '2026-12-01T00:00:00Z' }),
        promo({ id: 3, starts_at: '2027-01-01T00:00:00Z' }),
      ],
      [{ variantId: 1, productId: 1, categoryId: 1, quantity: 1, price: 1000, manualDiscount: 0 }],
      NOW,
    )
    expect(result.promotion).toBeNull()
    expect(result.total).toBe(0)
  })

  it('cible une catégorie et une variante', () => {
    const result = computePromotion(
      [promo({ kind: 'amount', scope: 'variant', variant: 9, value: '250' })],
      [
        { variantId: 9, productId: 1, categoryId: 1, quantity: 2, price: 400, manualDiscount: 0 },
        { variantId: 10, productId: 1, categoryId: 1, quantity: 1, price: 400, manualDiscount: 0 },
      ],
      NOW,
    )
    expect(result.discounts).toEqual({ 9: 500 })
    expect(result.total).toBe(500)
  })
})
