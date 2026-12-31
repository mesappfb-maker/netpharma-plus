import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Stock from './Stock'
import { DisplayCurrencyProvider } from '../lib/displayCurrency'

const BLF01 = {
  id: 3,
  name: 'BELLA LAND & F PHARMA',
  code: 'BLF01',
  company: 7,
  company_name: 'Pharmacie test',
  is_main: false,
  business_type: 'pharmacy',
  enabled_modules: ['catalogue', 'stock', 'pos'],
}

const MAG01 = {
  ...BLF01,
  id: 1,
  name: 'MAGASIN CENTRAL',
  code: 'MAG01',
}

const mocks = vi.hoisted(() => ({
  activeBranch: null as null | { id: number; name: string; code: string },
  branches: [] as { id: number; name: string; code: string }[],
  can: vi.fn((code: string) =>
    ['stock.view', 'stock.quantity', 'product.cost'].includes(code),
  ),
  stockList: vi.fn(),
  valuation: vi.fn(),
  alerts: vi.fn(),
  movements: vi.fn(),
  lots: vi.fn(),
  transfersList: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  platform: { currentRate: vi.fn() },
  stock: {
    list: mocks.stockList,
    valuation: mocks.valuation,
    alerts: mocks.alerts,
    movements: mocks.movements,
    lots: mocks.lots,
  },
  transfers: { list: mocks.transfersList },
  branches: { list: vi.fn().mockResolvedValue([]) },
  products: { variantsPage: vi.fn().mockResolvedValue({ count: 0, results: [] }) },
}))

vi.mock('../api/session', () => ({
  session: { isAuthenticated: true },
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    user: { branches: mocks.branches },
    branch: mocks.activeBranch,
    can: mocks.can,
  }),
}))

function Harness({ activeBranch }: { activeBranch: typeof BLF01 }) {
  mocks.activeBranch = activeBranch
  return (
    <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
      <Stock />
    </DisplayCurrencyProvider>
  )
}

function scopeSelect(): HTMLSelectElement {
  const found = Array.from(document.querySelectorAll('select')).find((el) =>
    Array.from(el.options).some((option) => option.value === 'all' && option.textContent === 'Tout périmètre'),
  )
  if (!(found instanceof HTMLSelectElement)) throw new Error('Sélecteur de périmètre introuvable')
  return found
}

describe('Stock — valorisation alignée sur le périmètre choisi', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.activeBranch = BLF01
    mocks.branches = [BLF01, MAG01]
    mocks.can.mockImplementation((code: string) =>
      ['stock.view', 'stock.quantity', 'product.cost'].includes(code),
    )
    mocks.stockList.mockReset()
    mocks.valuation.mockReset()
    mocks.alerts.mockReset()
    mocks.transfersList.mockReset()

    mocks.stockList.mockResolvedValue([])
    mocks.alerts.mockResolvedValue({ low_stock: [], out_of_stock: [], expired_lots: [], expiring_lots: [] })
    mocks.transfersList.mockResolvedValue([])
    mocks.valuation.mockImplementation((branchId?: number) => {
      if (branchId === 3) {
        return Promise.resolve({ cost_value: '4620066.66', retail_value: '7876594.80', total_units: '1606.000' })
      }
      if (branchId === 1) {
        return Promise.resolve({ cost_value: '4000', retail_value: '8000', total_units: '5.000' })
      }
      return Promise.resolve({ cost_value: '944596002.46', retail_value: '1283917007.30', total_units: '92691.000' })
    })
  })

  it('calcule la valorisation sur la branche active par défaut, avec le format Excel et le vrai calcul expliqué', async () => {
    render(<Harness activeBranch={BLF01} />)

    await waitFor(() => expect(mocks.valuation).toHaveBeenCalledWith(3))
    expect(mocks.stockList).toHaveBeenCalledWith(expect.objectContaining({ branch: 3 }))

    expect(await screen.findByText('4,620,066.66 FC')).toBeInTheDocument()
    expect(screen.getByText('≈ 2,008.72 $')).toBeInTheDocument()
    expect(screen.getByText('7,876,594.80 FC')).toBeInTheDocument()
    expect(screen.getByText('1,606')).toBeInTheDocument()
    expect(screen.queryByText('944,596,002.46 FC')).toBeNull()

    const note = screen.getByText(/Valorisation affichée pour/)
    expect(note.textContent).toContain('BELLA LAND & F PHARMA (branche active)')
    expect(note.textContent).toContain('quantité × dernier coût d’achat de la fiche')
    expect(note.textContent).toContain('quantité × prix de vente catalogue')
    expect(note.textContent).not.toMatch(/serveur|API|port/i)
  })

  it('passe à « Tout périmètre » puis à une autre branche active sans mélanger les périmètres', async () => {
    const view = render(<Harness activeBranch={BLF01} />)
    await screen.findByText('4,620,066.66 FC')

    mocks.valuation.mockClear()
    mocks.stockList.mockClear()
    fireEvent.change(scopeSelect(), { target: { value: 'all' } })

    await waitFor(() => expect(mocks.valuation).toHaveBeenCalledWith(undefined))
    expect(mocks.stockList).toHaveBeenCalledWith(expect.objectContaining({ branch: undefined }))
    expect(await screen.findByText('944,596,002.46 FC')).toBeInTheDocument()
    expect(screen.getByText('92,691')).toBeInTheDocument()
    expect(screen.getByText(/Valorisation affichée pour/).textContent).toContain('tout votre périmètre')

    // On repasse sur « Branche active » puis on change la branche active en haut de l’application.
    fireEvent.change(scopeSelect(), { target: { value: 'branch' } })
    await waitFor(() => expect(mocks.valuation).toHaveBeenCalledWith(3))
    await screen.findByText('4,620,066.66 FC')

    mocks.valuation.mockClear()
    view.rerender(<Harness activeBranch={MAG01} />)
    await waitFor(() => expect(mocks.valuation).toHaveBeenCalledWith(1))
    expect(await screen.findByText('4,000.00 FC')).toBeInTheDocument()
    expect(screen.getByText(/Valorisation affichée pour/).textContent).toContain('MAGASIN CENTRAL (branche active)')
  })

  it('masque la valorisation et ne demande rien sans product.cost', async () => {
    mocks.can.mockImplementation((code: string) => ['stock.view', 'stock.quantity'].includes(code))
    render(<Harness activeBranch={BLF01} />)

    await waitFor(() => expect(mocks.stockList).toHaveBeenCalled())
    expect(mocks.valuation).not.toHaveBeenCalled()
    expect(screen.queryByText('Valorisation au coût')).toBeNull()
    expect(screen.queryByText('Valeur de détail')).toBeNull()
    expect(screen.queryByText(/Valorisation affichée/)).toBeNull()
    expect(screen.getByText('Alertes de stock')).toBeInTheDocument()
  })

})
