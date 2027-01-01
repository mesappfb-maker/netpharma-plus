import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Entries from './Entries'

const mocks = vi.hoisted(() => ({
  can: vi.fn((code: string) =>
    ['purchase.manage', 'stock.adjust', 'product.view', 'report.view', 'product.cost'].includes(code),
  ),
  variantsPage: vi.fn(),
  suppliersPage: vi.fn(),
  ordersPage: vi.fn(),
  createSupplier: vi.fn(),
  createOrder: vi.fn(),
  importEntry: vi.fn(),
  createProduct: vi.fn(),
  branch: {
    id: 3,
    name: 'Branche test',
    code: 'BLV01',
    company: 7,
    company_name: 'Pharmacie test',
    is_main: true,
    business_type: 'pharmacy',
    enabled_modules: ['catalogue', 'stock', 'pos'],
  },
}))

vi.mock('../api/resources', () => ({
  products: { variantsPage: mocks.variantsPage, create: mocks.createProduct },
  purchases: {
    suppliersPage: mocks.suppliersPage,
    ordersPage: mocks.ordersPage,
    createSupplier: mocks.createSupplier,
    createOrder: mocks.createOrder,
    importEntry: mocks.importEntry,
  },
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    user: { branches: [mocks.branch] },
    branch: mocks.branch,
    can: mocks.can,
  }),
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

interface VariantRow {
  id: number
  product_name: string
  name: string
  sku: string
  total_stock: string
  cost: string
  image_urls: string[]
}

interface Page<T> {
  count: number
  next: string | null
  previous: string | null
  results: T[]
}

const emptyPage: Page<VariantRow> = { count: 0, next: null, previous: null, results: [] }

function variantRow(index: number): VariantRow {
  return {
    id: index,
    product_name: `PARA ${index}`,
    name: 'Boîte de 20',
    sku: `PARA-${index}`,
    total_stock: '12.000',
    cost: '500.00',
    image_urls: [],
  }
}

describe('écran Entrées — sélecteur de catalogue', () => {
  beforeEach(() => {
    mocks.can.mockImplementation((code: string) => ['purchase.manage', 'stock.adjust', 'product.view', 'report.view', 'product.cost'].includes(code))
    mocks.variantsPage.mockReset()
    mocks.suppliersPage.mockReset()
    mocks.ordersPage.mockReset()
    mocks.variantsPage.mockResolvedValue(emptyPage)
    mocks.suppliersPage.mockResolvedValue(emptyPage)
    mocks.ordersPage.mockResolvedValue(emptyPage)
    mocks.createOrder.mockReset()
    mocks.importEntry.mockReset()
    mocks.createProduct.mockReset()
  })

  it('ne charge le catalogue qu’à la recherche, avec une seule page de 8 résultats', async () => {
    const pending = deferred<typeof emptyPage>()
    const first = pending.promise
    render(<Entries />)

    await waitFor(() => expect(mocks.ordersPage).toHaveBeenCalledTimes(1))
    expect(mocks.suppliersPage).toHaveBeenCalledTimes(1)
    expect(mocks.variantsPage).not.toHaveBeenCalled()

    // Même après le délai de debounce, aucune requête catalogue ne part sans saisie.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(mocks.variantsPage).not.toHaveBeenCalled()

    mocks.variantsPage.mockImplementationOnce(() => first)
    const input = screen.getByPlaceholderText(/Tapez un nom/)
    fireEvent.change(input, { target: { value: 'para' } })
    expect(screen.getByText('Recherche en cours…')).toBeInTheDocument()
    expect(mocks.variantsPage).not.toHaveBeenCalled()

    await waitFor(() => expect(mocks.variantsPage).toHaveBeenCalledTimes(1))
    const [query, options] = mocks.variantsPage.mock.calls[0]
    expect(query).toMatchObject({
      company: mocks.branch.company,
      status: 'active',
      search: 'para',
      ordering: 'sku',
      page_size: 8,
    })
    expect(options.signal).toBeInstanceOf(AbortSignal)
    expect(options.signal.aborted).toBe(false)
    expect(screen.getByText('Recherche en cours…')).toBeInTheDocument()

    const rows = Array.from({ length: 8 }, (_, index) => variantRow(index + 1))
    await act(async () => {
      pending.resolve({ count: 8, next: null, previous: null, results: rows })
    })
    await waitFor(() => expect(screen.queryByText('Recherche en cours…')).not.toBeInTheDocument())
    for (const row of rows) expect(screen.getByText(row.product_name)).toBeInTheDocument()
  })

  it('annule la recherche précédente quand la saisie change puis se démonte', async () => {
    const first = deferred<typeof emptyPage>()
    const second = deferred<typeof emptyPage>()
    mocks.variantsPage
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    const view = render(<Entries />)
    await waitFor(() => expect(mocks.ordersPage).toHaveBeenCalledTimes(1))

    const input = screen.getByPlaceholderText(/Tapez un nom/)
    fireEvent.change(input, { target: { value: 'para' } })
    await waitFor(() => expect(mocks.variantsPage).toHaveBeenCalledTimes(1))
    const firstSignal = mocks.variantsPage.mock.calls[0][1].signal as AbortSignal
    expect(firstSignal.aborted).toBe(false)

    fireEvent.change(input, { target: { value: 'parac' } })
    expect(screen.getByText('Recherche en cours…')).toBeInTheDocument()
    await waitFor(() => expect(mocks.variantsPage).toHaveBeenCalledTimes(2))
    expect(mocks.variantsPage.mock.calls[1][0]).toMatchObject({ search: 'parac', page_size: 8 })
    expect(firstSignal.aborted).toBe(true)
    const secondSignal = mocks.variantsPage.mock.calls[1][1].signal as AbortSignal
    expect(secondSignal.aborted).toBe(false)

    view.unmount()
    expect(secondSignal.aborted).toBe(true)
  })

  it('ne relance pas le catalogue quand un article est choisi puis ajouté', async () => {
    mocks.variantsPage.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [variantRow(1)],
    })
    render(<Entries />)
    await waitFor(() => expect(mocks.ordersPage).toHaveBeenCalledTimes(1))

    const input = screen.getByPlaceholderText(/Tapez un nom/)
    fireEvent.change(input, { target: { value: 'PARA' } })
    await waitFor(() => expect(mocks.variantsPage).toHaveBeenCalledTimes(1))

    fireEvent.click(await screen.findByRole('button', { name: /PARA 1/ }))
    expect(input).toHaveValue('PARA-1 · PARA 1')
    expect(screen.getByText(/Prix d’achat unitaire|Prix d'achat unitaire/)).toBeInTheDocument()

    // Le debounce du champ ne doit pas transformer le libellé choisi en nouvelle recherche.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(mocks.variantsPage).toHaveBeenCalledTimes(1)
  })
  it('sans droit de réception, enregistre un bon avec receive=false et ne prétend pas mettre le stock à jour', async () => {
    mocks.can.mockImplementation((code: string) => ['purchase.manage', 'product.view', 'report.view', 'product.cost'].includes(code))
    mocks.suppliersPage.mockResolvedValue({
      count: 1,
      next: null,
      previous: null,
      results: [{ id: 5, name: 'Fournisseur Test', code: 'FT', company: 7, status: 'active' }],
    })
    mocks.variantsPage.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [variantRow(1)],
    })
    mocks.createOrder.mockResolvedValue({
      id: 99,
      reference: 'BC-TEST-1',
      lines: [],
      receipts: [],
      cost_total: '500.00',
      benefit_total: '150.00',
    })

    render(<Entries />)
    await waitFor(() => expect(mocks.suppliersPage).toHaveBeenCalled())
    const supplierSelect = await screen.findByDisplayValue('— choisir —')
    await waitFor(() => expect(supplierSelect.querySelectorAll('option').length).toBe(2))
    fireEvent.change(supplierSelect, { target: { value: '5' } })

    fireEvent.change(screen.getByPlaceholderText(/Tapez un nom/), { target: { value: 'PARA' } })
    fireEvent.click(await screen.findByRole('button', { name: /PARA 1/ }))
    fireEvent.change(screen.getByLabelText(/Quantité reçue/), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText(/Prix d’achat unitaire/), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter à l’entrée' }))

    fireEvent.click(await screen.findByRole('button', { name: 'Enregistrer le bon de commande' }))
    await waitFor(() => expect(mocks.createOrder).toHaveBeenCalledTimes(1))
    expect(mocks.createOrder.mock.calls[0][0]).toMatchObject({ receive: false })
    expect(await screen.findByText(/Le stock n’a pas encore été modifié/)).toBeInTheDocument()
  })

  it('importe une fiche .npentree après aperçu et appelle l’API avec la branche courante', async () => {
    mocks.importEntry.mockResolvedValue({
      order: {
        id: 55,
        reference: 'PO-TEST-55',
        lines: [{ id: 1, variant: 1 }],
        receipts: [{ id: 9, reference: 'ENT-00001-000001', received_at: '2026-12-31T10:30:00Z', received_by: 'Awa' }],
        cost_total: '500.00',
        benefit_total: '175.00',
      },
      import_duplicate: false,
      supplier_created: false,
      imported_skus: ['PARA-1'],
      already_imported_skus: [],
      unknown_lines: [],
    })
    render(<Entries />)
    await waitFor(() => expect(mocks.ordersPage).toHaveBeenCalledTimes(1))

    expect(screen.getByRole('button', { name: /Importer une fiche/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Exporter la fiche/ })).toBeInTheDocument()

    const file = new File(['{}'], 'entree-test.npentree', { type: 'application/json' })
    Object.defineProperty(file, 'text', {
      value: async () =>
        JSON.stringify({
          format: 'netpharma.entree',
          version: 1,
          file_id: 'fiche-ui-0001',
          exported_at: '2026-12-31T10:00:00.000Z',
          entry: {
            branch_code: 'BLV01',
            branch_name: 'Branche test',
            supplier: { code: 'FRS-UI', name: 'Fournisseur UI' },
            order_date: '2026-12-30',
            invoice_date: '2026-12-30',
            supplier_invoice_number: 'FAC-UI-1',
            notes: '',
            lines: [
              {
                sku: 'PARA-1',
                product_name: 'PARA 1',
                variant_name: 'Boîte de 20',
                quantity: '12',
                unit_cost: '500.00',
                margin_type: 'percent',
                margin_value: '35',
              },
            ],
          },
        }),
    })
    const input = screen.getByLabelText(/Choisir une fiche d’entrée à importer/)
    fireEvent.change(input, { target: { files: [file] } })

    expect(await screen.findByRole('button', { name: /Importer l’entrée/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Importer l’entrée/ }))

    await waitFor(() => expect(mocks.importEntry).toHaveBeenCalledTimes(1))
    expect(mocks.importEntry.mock.calls[0][0]).toMatchObject({ file_id: 'fiche-ui-0001' })
    expect(mocks.importEntry.mock.calls[0][1]).toEqual({ branch: 3, receive: true })
    expect(await screen.findByText(/Entrée ENT-00001-000001 enregistr/)).toBeInTheDocument()
  })

  it('importe les lignes reconnues, liste les SKU inconnus puis les crée pour terminer l’import', async () => {
    const order = {
      id: 55,
      reference: 'PO-TEST-55',
      lines: [{ id: 1, variant: 1 }],
      receipts: [{ id: 9, reference: 'ENT-00001-000001', received_at: '2026-12-31T10:30:00Z', received_by: 'Awa' }],
      cost_total: '500.00',
      benefit_total: '175.00',
    }
    mocks.importEntry
      .mockResolvedValueOnce({
        order,
        import_duplicate: false,
        supplier_created: true,
        imported_skus: ['PARA-1'],
        already_imported_skus: [],
        unknown_lines: [
          {
            sku: 'SKU-INCONNU',
            product_name: 'Produit inconnu',
            variant_name: 'Boîte',
            quantity: '4.000',
            unit_cost: '800.00',
            discount_percent: '0',
            margin_type: 'percent',
            margin_value: '25',
            sale_price: null,
            expiry_date: '2027-12-31',
            lot_code: 'LOT-INCONNU',
          },
        ],
      })
      .mockResolvedValueOnce({
        order: { ...order, id: 56, reference: 'PO-TEST-56', receipts: [{ ...order.receipts[0], id: 10, reference: 'ENT-00001-000002' }] },
        import_duplicate: false,
        supplier_created: false,
        imported_skus: ['SKU-INCONNU'],
        already_imported_skus: ['PARA-1'],
        unknown_lines: [],
      })
    mocks.createProduct.mockResolvedValue({
      id: 88,
      name: 'Produit inconnu',
      variants: [{ id: 91, sku: 'SKU-INCONNU', is_default: true }],
    })

    render(<Entries />)
    await waitFor(() => expect(mocks.ordersPage).toHaveBeenCalledTimes(1))

    const file = new File(['{}'], 'entree-partielle.npentree', { type: 'application/json' })
    Object.defineProperty(file, 'text', {
      value: async () =>
        JSON.stringify({
          format: 'netpharma.entree',
          version: 1,
          file_id: 'fiche-ui-partielle',
          exported_at: '2026-12-31T10:00:00.000Z',
          entry: {
            branch_code: 'BLV01',
            branch_name: 'Branche test',
            supplier: { code: 'FRS-UI', name: 'Fournisseur UI' },
            order_date: '2026-12-30',
            invoice_date: '2026-12-30',
            supplier_invoice_number: 'FAC-UI-2',
            notes: '',
            lines: [
              {
                sku: 'PARA-1',
                product_name: 'PARA 1',
                variant_name: 'Boîte de 20',
                quantity: '12',
                unit_cost: '500.00',
                margin_type: 'percent',
                margin_value: '35',
              },
              {
                sku: 'SKU-INCONNU',
                product_name: 'Produit inconnu',
                variant_name: 'Boîte',
                quantity: '4',
                unit_cost: '800.00',
                margin_type: 'percent',
                margin_value: '25',
                expiry_date: '2027-12-31',
                lot_code: 'LOT-INCONNU',
              },
            ],
          },
        }),
    })
    fireEvent.change(screen.getByLabelText(/Choisir une fiche d’entrée à importer/), {
      target: { files: [file] },
    })
    fireEvent.click(await screen.findByRole('button', { name: /Importer l’entrée/ }))

    expect(await screen.findByText(/Produits à créer pour terminer l’import/)).toBeInTheDocument()
    expect(screen.getAllByText('SKU-INCONNU').length).toBeGreaterThan(0)
    expect(screen.getByText(/1 article importé dans ENT-00001-000001/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Importer l’entrée/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Créer ce produit/ }))

    await waitFor(() => expect(mocks.createProduct).toHaveBeenCalledTimes(1))
    expect(mocks.createProduct.mock.calls[0][0]).toMatchObject({
      company: 7,
      name: 'Produit inconnu',
      sku: 'SKU-INCONNU',
      type: 'simple',
      track_stock: true,
      cost_price: '800.00',
      sale_price: '1000.00',
    })
    await waitFor(() => expect(mocks.importEntry).toHaveBeenCalledTimes(2))
    expect(await screen.findByText(/Entrée ENT-00001-000002 enregistr/)).toBeInTheDocument()
  })
})
