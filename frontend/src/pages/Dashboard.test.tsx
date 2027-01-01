import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './Dashboard'
import { DisplayCurrencyProvider } from '../lib/displayCurrency'

const mocks = vi.hoisted(() => ({
  dashboard: vi.fn(),
  can: vi.fn((code: string) => code === 'sale.view'),
}))

vi.mock('../api/resources', () => ({
  platform: { dashboard: mocks.dashboard },
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    branch: { id: 3, name: 'BELLA LAND & F PHARMA', code: 'BLF01', company: 7 },
    can: mocks.can,
  }),
}))

function summary(overrides: Record<string, unknown> = {}) {
  return {
    branch: 3,
    enabled_modules: ['catalogue', 'stock', 'pos'],
    kpis: {
      branches: 1,
      active_users: 4,
      products: 8959,
      variants: 8959,
      stock_units: '0',
      stock_cost_value: '0',
      stock_retail_value: '0',
      low_stock: 0,
      out_of_stock: 0,
      sales_today: '4000.00',
      sales_count_today: 4,
      units_sold_today: '4.000',
      cash_today: '0.00',
      expenses_today: '0.00',
      open_sessions: 0,
      debtors: 0,
    },
    sales: {
      scope: 'own',
      series: [],
      payment_mix: [],
      top_products: [],
      today_products: [{ sku: 'PARA-500', name: 'Paracétamol 500 mg', units: '4.000', revenue: '4000.00' }],
      by_cashier: [{ cashier: 3, name: 'Grâce Mbuyi', tickets: 4, total: '4000.00' }],
      branch_performance: [],
    },
    alerts: { low_stock: [], out_of_stock: [], expiring_lots: [] },
    recent_activity: [],
    recent_movements: [],
    ...overrides,
  }
}

describe('Tableau de bord 1.1.3.0 — ventes du caissier et ventilation gérant', () => {
  beforeEach(() => {
    mocks.dashboard.mockReset()
    mocks.can.mockImplementation((code: string) => code === 'sale.view')
    mocks.dashboard.mockResolvedValue(summary())
  })

  it('un caissier voit ses propres ventes du jour et les produits qu’il a vendus, pas les produits actifs statiques', async () => {
    render(
      <DisplayCurrencyProvider autoFetch={false} initialCurrency="CDF" initialRate={2300}>
        <Dashboard />
      </DisplayCurrencyProvider>,
    )
    expect(await screen.findByText('Mes ventes du jour')).toBeInTheDocument()
    expect(await screen.findByText('Mes tickets du jour')).toBeInTheDocument()
    expect(screen.getByText('4 tickets')).toBeInTheDocument()
    expect(screen.getByText('Ce que j’ai vendu aujourd’hui')).toBeInTheDocument()
    expect(screen.getByText('Paracétamol 500 mg')).toBeInTheDocument()
    expect(screen.queryByText('Produits actifs')).toBeNull()
  })

  it('un gérant voit les 13 tickets et la ventilation 4 / 6 / 3 par caissier', async () => {
    mocks.can.mockImplementation((code: string) => ['report.financial', 'sale.view', 'sale.view.all'].includes(code))
    mocks.dashboard.mockResolvedValue(
      summary({
        kpis: { ...summary().kpis, sales_today: '25000.00', sales_count_today: 13 },
        sales: {
          ...summary().sales,
          scope: 'all',
          by_cashier: [
            { cashier: 4, name: 'Dieudonné Kabongo', tickets: 6, total: '12000.00' },
            { cashier: 3, name: 'Grâce Mbuyi', tickets: 4, total: '4000.00' },
            { cashier: 5, name: 'Fabrice Ngoy', tickets: 3, total: '9000.00' },
          ],
        },
      }),
    )
    render(
      <DisplayCurrencyProvider autoFetch={false} initialCurrency="CDF" initialRate={2300}>
        <Dashboard />
      </DisplayCurrencyProvider>,
    )
    expect(await screen.findByText('Ventes par caissier')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('13 tickets')).toBeInTheDocument())
    expect(screen.getByText('Dieudonné Kabongo')).toBeInTheDocument()
    expect(screen.getByText('Grâce Mbuyi')).toBeInTheDocument()
    expect(screen.getByText('Fabrice Ngoy')).toBeInTheDocument()
  })
})
