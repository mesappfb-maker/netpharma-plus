import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Money } from '../components/Money'
import { DisplayCurrencyProvider, useDisplayCurrency } from './displayCurrency'
import { DISPLAY_CURRENCY_KEY } from './currencyDisplay'

const mocks = vi.hoisted(() => ({
  currentRate: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  platform: {
    currentRate: mocks.currentRate,
  },
}))

function Controls() {
  const { displayCurrency, rate, setDisplayCurrency, refreshRate } = useDisplayCurrency()
  return (
    <div>
      <output data-testid="state">{`${displayCurrency}|${rate ?? 'null'}`}</output>
      <button type="button" onClick={() => setDisplayCurrency('USD')}>
        Passer en $
      </button>
      <button type="button" onClick={() => void refreshRate()}>
        Rafraîchir le taux
      </button>
      <Money value={14483} />
      <Money value={13800} layout="inline" />
    </div>
  )
}

describe('affichage de la devise choisie et petit équivalent sans clic', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.currentRate.mockReset()
  })

  it('hors Provider ou sans taux connu, n’affiche que le montant réel en FC (aucun équivalent inventé)', () => {
    const { unmount } = render(<Money value={14483} />)
    expect(screen.getByText('14,483 FC')).toBeInTheDocument()
    expect(screen.queryByText(/≈/)).toBeNull()
    unmount()

    render(
      <DisplayCurrencyProvider autoFetch={false} initialRate={null}>
        <Money value={14483} />
      </DisplayCurrencyProvider>,
    )
    expect(screen.getByText('14,483 FC')).toBeInTheDocument()
    expect(screen.queryByText(/≈/)).toBeNull()
  })

  it('par défaut en FC avec le petit équivalent $ en dessous sans aucun clic', () => {
    render(
      <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
        <Controls />
      </DisplayCurrencyProvider>,
    )
    expect(screen.getByTestId('state').textContent).toBe('CDF|2300')
    expect(screen.getByText('14,483 FC')).toBeInTheDocument()
    expect(screen.getByText('≈ 6.30 $')).toBeInTheDocument()
    expect(screen.getByText(/13,800 FC/)).toBeInTheDocument()
    expect(screen.getByText(/≈ 6\.00 \$/)).toBeInTheDocument()
  })

  it('bascule en $ au clic, montre le FC en petit repère, et mémorise le choix sur le poste', () => {
    const first = render(
      <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
        <Controls />
      </DisplayCurrencyProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Passer en $' }))
    expect(screen.getByTestId('state').textContent).toBe('USD|2300')
    expect(screen.getByText('6.30 $')).toBeInTheDocument()
    expect(screen.getByText('6.00 $')).toBeInTheDocument()
    expect(window.localStorage.getItem(DISPLAY_CURRENCY_KEY)).toBe('USD')

    first.unmount()
    render(
      <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
        <Money value={13800} />
      </DisplayCurrencyProvider>,
    )
    expect(screen.getByText('6.00 $')).toBeInTheDocument()
    expect(screen.getByText('13,800 FC')).toBeInTheDocument()
  })

  it('suit le taux modifié dans Paramètres (ou le bouton taux) quand on recharge le taux courant', async () => {
    mocks.currentRate.mockResolvedValue({
      available: true,
      from: 'USD',
      from_symbol: '$',
      to: 'CDF',
      to_symbol: 'FC',
      rate: '2500',
      effective_at: '2026-12-29',
    })
    render(
      <DisplayCurrencyProvider autoFetch={false} initialRate={2300} initialCurrency="USD">
        <Controls />
      </DisplayCurrencyProvider>,
    )
    expect(screen.getByText('6.30 $')).toBeInTheDocument()
    expect(screen.getByText('6.00 $')).toBeInTheDocument()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Rafraîchir le taux' }))
    })
    expect(mocks.currentRate).toHaveBeenCalledWith('USD', 'CDF')
    expect(screen.getByTestId('state').textContent).toBe('USD|2500')
    expect(screen.getByText('5.79 $')).toBeInTheDocument()
    expect(screen.getByText('5.52 $')).toBeInTheDocument()
  })

  it('retombe sur le FC réel si le taux courant devient indisponible', async () => {
    mocks.currentRate.mockResolvedValue({
      available: false,
      from: 'USD',
      from_symbol: '$',
      to: 'CDF',
      to_symbol: 'FC',
      rate: null,
      effective_at: null,
    })
    render(
      <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
        <Controls />
      </DisplayCurrencyProvider>,
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Rafraîchir le taux' }))
    })
    expect(screen.getByTestId('state').textContent).toBe('CDF|null')
    expect(screen.queryByText(/≈/)).toBeNull()
  })
})
