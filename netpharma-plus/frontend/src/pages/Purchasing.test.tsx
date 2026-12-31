import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Purchasing, { orderProductsSummary } from './Purchasing'
import { purchases } from '../api/resources'
import type { PurchaseOrder } from '../api/types'

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    branch: { id: 3, company: 1, name: 'BELLA LAND & F PHARMA', code: 'BLF01' },
    user: {
      id: 1,
      branches: [{ id: 3, company: 1, name: 'BELLA LAND & F PHARMA', code: 'BLF01' }],
    },
    can: () => true,
    net: 'online',
    pendingSync: [],
  }),
}))

vi.mock('../api/resources', () => ({
  products: { variants: vi.fn(async () => []) },
  purchases: {
    orders: vi.fn(),
    suppliers: vi.fn(async () => []),
  },
}))

function makeLine(id: number, name: string, quantity: string, sku = `P${id}`): PurchaseOrder['lines'][number] {
  return {
    id,
    variant: 8000 + id,
    variant_sku: sku,
    product_name: name,
    image_url: '',
    quantity,
    received_quantity: quantity,
    unit_cost: '14483.00',
    discount_percent: '0.00',
    expiry_date: '2028-01-01',
    lot_code: 'ATL',
    margin_type: 'percent',
    margin_value: '70.00',
    sale_price: '25000.00',
    unit_landed_cost: '14483.00',
    line_total: '14483.00',
    suggested_sale_price: '25000.00',
    expected_benefit: '0.00',
  }
}

function makeOrder(id: number, reference: string, lines: PurchaseOrder['lines']): PurchaseOrder {
  return {
    id,
    company: 1,
    branch: 3,
    branch_name: 'BELLA LAND & F PHARMA',
    supplier: 6,
    supplier_name: 'UNIQUE',
    reference,
    status: 'received',
    status_label: 'Reçue',
    order_date: '2026-12-26',
    expected_date: null,
    supplier_invoice_number: '001',
    invoice_date: '2026-12-26',
    created_by: 1,
    created_by_name: 'Fabricefb',
    created_by_role_slugs: ['proprietaire'],
    notes: '',
    subtotal: '14483.00',
    tax_total: '0.00',
    total: '14483.00',
    cost_total: '14483.00',
    benefit_total: '0.00',
    lines,
    receipts: [],
  }
}

describe('Fournisseurs & achats — noms des produits sous le numéro du bon', () => {
  beforeEach(() => {
    vi.mocked(purchases.orders).mockReset()
  })

  it('affiche le nom du produit et sa quantité sous PO-00001-00065 dans la colonne Bon de commande', async () => {
    vi.mocked(purchases.orders).mockResolvedValue([
      makeOrder(66, 'PO-00001-00065', [makeLine(68, 'APETAMIN SP', '1.000', 'P0121-BLF')]),
    ])

    render(
      <MemoryRouter>
        <Purchasing />
      </MemoryRouter>,
    )

    const refCell = (await screen.findByText('PO-00001-00065')).closest('td') as HTMLElement
    expect(refCell).not.toBeNull()
    expect(within(refCell).getByText('APETAMIN SP')).toBeInTheDocument()
    expect(within(refCell).getByText('× 1')).toBeInTheDocument()
    expect(within(refCell).getByText(/facture 001/)).toBeInTheDocument()
  })

  it('affiche 3 produits puis « + N autres produits » et le détail complet au survol quand un bon a beaucoup de lignes', async () => {
    vi.mocked(purchases.orders).mockResolvedValue([
      makeOrder(68, 'PO-00001-00068', [
        makeLine(1, 'PARACETAMOL 500MG', '20.000'),
        makeLine(2, 'AMOXICILLINE 500MG', '10.000'),
        makeLine(3, 'VITAMINE C 1000', '5.000'),
        makeLine(4, 'SIROP TOUX', '3.000'),
        makeLine(5, 'BANDE STERILE', '2.000'),
      ]),
    ])

    render(
      <MemoryRouter>
        <Purchasing />
      </MemoryRouter>,
    )

    const refCell = (await screen.findByText('PO-00001-00068')).closest('td') as HTMLElement
    expect(within(refCell).getByText('PARACETAMOL 500MG')).toBeInTheDocument()
    expect(within(refCell).getByText('AMOXICILLINE 500MG')).toBeInTheDocument()
    expect(within(refCell).getByText('VITAMINE C 1000')).toBeInTheDocument()
    expect(within(refCell).queryByText('SIROP TOUX')).toBeNull()
    expect(within(refCell).getByText('+ 2 autres produits')).toBeInTheDocument()
    expect(refCell.querySelector('[title]')?.getAttribute('title')).toContain('BANDE STERILE')
  })

  it('retombe sur le code article si le nom du produit est absent et calcule correctement le résumé', () => {
    const lines = [
      makeLine(1, '', '2.000', 'SKU-ONLY'),
      makeLine(2, 'PRODUIT B', '1.000'),
      makeLine(3, 'PRODUIT C', '4.000'),
      makeLine(4, 'PRODUIT D', '7.000'),
    ]
    const summary = orderProductsSummary(lines)
    expect(summary.shown).toHaveLength(3)
    expect(summary.moreCount).toBe(1)
    expect(summary.tooltip.split('\n')[0]).toBe('SKU-ONLY × 2')
    expect(summary.tooltip.split('\n')).toHaveLength(4)
  })
})
