import { render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Reports from './Reports'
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
  can: vi.fn((_code: string) => true),
  dashboard: vi.fn(),
  salesList: vi.fn(),
  salesGet: vi.fn(),
  valuation: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  platform: { dashboard: mocks.dashboard, currentRate: vi.fn() },
  sales: {
    list: mocks.salesList,
    get: mocks.salesGet,
    exportCsv: vi.fn(),
  },
  stock: { valuation: mocks.valuation },
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    user: { is_super_admin: true, branches: [BLF01, MAG01] },
    branch: mocks.activeBranch,
    can: mocks.can,
  }),
}))

function Harness({ activeBranch }: { activeBranch: typeof BLF01 }) {
  mocks.activeBranch = activeBranch
  return (
    <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
      <Reports />
    </DisplayCurrencyProvider>
  )
}

describe('Rapports — carte « Stock valorisé »', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.activeBranch = BLF01
    mocks.can.mockReturnValue(true)
    mocks.dashboard.mockReset()
    mocks.salesList.mockReset()
    mocks.valuation.mockReset()

    mocks.dashboard.mockResolvedValue({
      kpis: { sales_today: '0', sales_count_today: 0, cash_today: '0', expenses_today: '0', debtors: 0, open_sessions: 1 },
      alerts: { low_stock: [], out_of_stock: [] },
      sales: { series: [], payment_mix: [], branch_performance: [] },
    })
    mocks.salesList.mockResolvedValue([])
    mocks.valuation.mockImplementation((branchId?: number) =>
      Promise.resolve(
        branchId === 1
          ? { cost_value: '4000', retail_value: '8000', total_units: '5.000' }
          : { cost_value: '4620066.66', retail_value: '7876594.80', total_units: '1606.000' },
      ),
    )
  })

  it('suit la branche active, écrit le vrai calcul (dernier coût, pas coût moyen) et affiche au format Excel', async () => {
    const view = render(<Harness activeBranch={BLF01} />)

    await waitFor(() => expect(mocks.valuation).toHaveBeenCalledWith(3))
    const card = (await screen.findByText('Stock valorisé')).closest('section') as HTMLElement
    expect(card).not.toBeNull()
    const scopeCard = within(card)

    expect(scopeCard.getByText(/BELLA LAND & F PHARMA \(BLF01\)/).textContent).toContain(
      'au coût : quantité × dernier coût d’achat de la fiche',
    )
    expect(card.textContent).not.toContain('coût moyen')
    expect(await scopeCard.findByText('4,620,066.66 FC')).toBeInTheDocument()
    expect(scopeCard.getByText('≈ 2,008.72 $')).toBeInTheDocument()
    expect(scopeCard.getByText('7,876,594.80 FC')).toBeInTheDocument()
    expect(scopeCard.getByText('3,256,528.14 FC')).toBeInTheDocument()
    expect(scopeCard.getByText('≈ 1,415.88 $')).toBeInTheDocument()
    expect(scopeCard.getByText('1,606')).toBeInTheDocument()

    // Changer la branche active en haut recharge la valorisation de la nouvelle branche.
    view.rerender(<Harness activeBranch={MAG01} />)
    await waitFor(() => expect(mocks.valuation).toHaveBeenCalledWith(1))
    expect((await scopeCard.findAllByText('4,000.00 FC')).length).toBeGreaterThan(0)
    expect(scopeCard.getByText(/MAGASIN CENTRAL \(MAG01\)/)).toBeInTheDocument()
  })

  it('refuse la valorisation sans product.cost', async () => {
    mocks.can.mockImplementation((code: string) => code !== 'product.cost')
    render(<Harness activeBranch={BLF01} />)

    await waitFor(() => expect(mocks.dashboard).toHaveBeenCalled())
    expect(mocks.valuation).not.toHaveBeenCalled()
    expect(screen.queryByText('Stock valorisé')).toBeNull()
  })

  it('masque les indicateurs financiers sans report.financial', async () => {
    mocks.can.mockImplementation((code: string) => code !== 'report.financial')
    render(<Harness activeBranch={BLF01} />)

    expect(await screen.findByText('Indicateurs financiers masqués')).toBeInTheDocument()
    expect(screen.queryByText('CA du jour')).toBeNull()
    expect(await screen.findByText('Stock valorisé')).toBeInTheDocument()
  })

})
