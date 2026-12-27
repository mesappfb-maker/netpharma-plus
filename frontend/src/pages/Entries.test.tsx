import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Entries from './Entries'

const mocks = vi.hoisted(() => ({
  can: vi.fn((code: string) =>
    ['purchase.manage', 'stock.adjust', 'product.view', 'report.view'].includes(code),
  ),
  variantsPage: vi.fn(),
  suppliersPage: vi.fn(),
  ordersPage: vi.fn(),
  createSupplier: vi.fn(),
  createOrder: vi.fn(),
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
  products: { variantsPage: mocks.variantsPage },
  purchases: {
    suppliersPage: mocks.suppliersPage,
    ordersPage: mocks.ordersPage,
    createSupplier: mocks.createSupplier,
    createOrder: mocks.createOrder,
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
    mocks.can.mockImplementation((code: string) => ['purchase.manage', 'stock.adjust', 'product.view', 'report.view'].includes(code))
    mocks.variantsPage.mockReset()
    mocks.suppliersPage.mockReset()
    mocks.ordersPage.mockReset()
    mocks.variantsPage.mockResolvedValue(emptyPage)
    mocks.suppliersPage.mockResolvedValue(emptyPage)
    mocks.ordersPage.mockResolvedValue(emptyPage)
    mocks.createOrder.mockReset()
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
    mocks.can.mockImplementation((code: string) => ['purchase.manage', 'product.view', 'report.view'].includes(code))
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
})
