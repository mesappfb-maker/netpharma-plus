import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Products from './Products'

const mocks = vi.hoisted(() => ({
  page: vi.fn(),
  categories: vi.fn(),
  update: vi.fn(),
}))

const productRow = vi.hoisted(() => ({
  id: 1,
  name: 'Amoxicilline 500mg',
  category: null,
  category_name: null,
  type: 'simple',
  base_unit: 'boite',
  status: 'active',
  track_stock: true,
  variant_count: 1,
  default_price: '4500.00',
  reference_price: '4500.00',
  reference_cost: '3000.00',
  sale_price: '9999.00',
  cost_price: '2000.00',
  margin: '33.33',
  min_stock: '5',
  variants: [
    { id: 11, name: 'Boîte', sku: 'AMX1', price: '4500.00', cost: '3000.00', stock: '10', is_default: true, status: 'active', image_urls: [] },
  ],
  tags: [],
  verification_status: 'non-verifie',
  document_count: 0,
  reference_id: null,
  image: null,
  image_urls: [],
  barcode: null,
}))

vi.mock('../api/resources', () => ({
  auth: { confirmPassword: vi.fn() },
  products: {
    page: mocks.page,
    categories: mocks.categories,
    update: mocks.update,
    remove: vi.fn(),
    updateVariant: vi.fn(),
    scan: vi.fn(),
    detail: vi.fn().mockResolvedValue(productRow),
    equivalents: vi.fn().mockResolvedValue({ results: [] }),
    get: vi.fn().mockResolvedValue(productRow),
  },
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    branch: { id: 1, code: 'MAG01', name: 'Principal', company: 1, business_type: 'pharmacy', enabled_modules: [] },
    can: (code: string) => ['product.view', 'product.manage', 'product.price'].includes(code),
  }),
}))

vi.mock('../components/CsvImport', () => ({ CsvImport: () => null }))
vi.mock('../components/ProductHistory', () => ({ ProductHistoryView: () => null }))
vi.mock('../components/ProductDocuments', () => ({ ProductDocumentsPanel: () => null }))
vi.mock('../components/BarcodeLabels', () => ({ BarcodeLabelsModal: () => null }))

describe('écran Produits — prix de vente', () => {
  beforeEach(() => {
    mocks.page.mockReset()
    mocks.categories.mockReset()
    mocks.update.mockReset()
    mocks.page.mockResolvedValue({ count: 1, next: null, previous: null, results: [productRow] })
    mocks.categories.mockResolvedValue([])
    mocks.update.mockResolvedValue(productRow)
  })

  it('affiche la colonne « Prix de vente » et modifie le prix directement sur la ligne', async () => {
    render(<Products />)
    expect(await screen.findByText('Prix de vente')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Modifier le prix de vente de Amoxicilline 500mg' }))
    const input = screen.getByLabelText('Prix de vente de Amoxicilline 500mg')
    fireEvent.change(input, { target: { value: '5 200' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith(1, { sale_price: '5200' }))
  })

  it('préremplit le formulaire de modification avec le prix réel de la variante, pas l’ancien sale_price', async () => {
    render(<Products />)
    fireEvent.click(await screen.findByRole('button', { name: 'Amoxicilline 500mg' }))
    const editBtn = await screen.findByRole('button', { name: 'Modifier le produit' })
    fireEvent.click(editBtn)
    await waitFor(() => {
      const field = screen.getAllByLabelText(/Prix de vente/)[0] as HTMLInputElement
      expect(field.value).toBe('4500.00')
    })
  })

  it('masque coût et marge sans product.cost', async () => {
    render(<Products />)
    expect(await screen.findByText('Prix de vente')).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Coût' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Marge' })).toBeNull()
    expect(screen.queryByText(/Marge en lot/)).toBeNull()
    expect(screen.queryByText('3,000 FC')).toBeNull()
  })

})
