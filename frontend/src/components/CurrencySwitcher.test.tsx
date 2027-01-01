import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CurrencySwitcher } from './CurrencySwitcher'
import { DisplayCurrencyProvider } from '../lib/displayCurrency'

const mocks = vi.hoisted(() => ({
  currentRate: vi.fn(),
  setDailyRate: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  platform: {
    currentRate: mocks.currentRate,
    setDailyRate: mocks.setDailyRate,
  },
}))

function renderSwitcher(canManageRate = true) {
  return render(
    <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
      <CurrencySwitcher canManageRate={canManageRate} />
    </DisplayCurrencyProvider>,
  )
}

describe('CurrencySwitcher — boutons FC / $ et modification du taux', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.currentRate.mockReset()
    mocks.setDailyRate.mockReset()
    mocks.currentRate.mockResolvedValue({
      available: true,
      from: 'USD',
      from_symbol: '$',
      to: 'CDF',
      to_symbol: 'FC',
      rate: '2500',
      effective_at: '2026-12-29',
    })
    mocks.setDailyRate.mockResolvedValue({
      id: 9,
      from: 'USD',
      to: 'CDF',
      rate: '2500',
      effective_at: '2026-12-29',
    })
  })

  it('affiche FC par défaut et bascule en $ au clic', () => {
    renderSwitcher(false)
    const fc = screen.getByRole('button', { name: 'FC' })
    const usd = screen.getByRole('button', { name: '$' })
    expect(fc.getAttribute('aria-pressed')).toBe('true')
    expect(usd.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText('1 $ = 2,300 FC')).toBeInTheDocument()

    fireEvent.click(usd)
    expect(usd.getAttribute('aria-pressed')).toBe('true')
    expect(fc.getAttribute('aria-pressed')).toBe('false')
  })

  it('masque « Modifier le taux » sans droit de réglage, et l’affiche avec le droit', () => {
    const { unmount } = renderSwitcher(false)
    expect(screen.queryByRole('button', { name: 'Modifier le taux' })).toBeNull()
    unmount()
    renderSwitcher(true)
    expect(screen.getByRole('button', { name: 'Modifier le taux' })).toBeInTheDocument()
  })

  it('enregistre le nouveau taux puis rafraîchit l’affichage sans toucher aux prix enregistrés', async () => {
    renderSwitcher(true)
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le taux' }))

    const input = screen.getByLabelText(/1 dollar \(\$\) vaut combien en francs/)
    expect(input).toHaveValue('2,300')
    fireEvent.change(input, { target: { value: '2500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le taux' }))

    await waitFor(() =>
      expect(mocks.setDailyRate).toHaveBeenCalledWith(
        expect.objectContaining({ from: 'USD', to: 'CDF', rate: '2500' }),
      ),
    )
    await waitFor(() => expect(screen.getByText('1 $ = 2,500 FC')).toBeInTheDocument())
    expect(screen.queryByRole('dialog', { name: 'Taux du dollar' })).toBeNull()
    expect(mocks.currentRate).toHaveBeenCalledWith('USD', 'CDF')
  })

  it('conserve les 8 décimales du taux et envoie la chaîne canonique', async () => {
    renderSwitcher(true)
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le taux' }))

    const input = screen.getByLabelText(/1 dollar \(\$\) vaut combien en francs/)
    fireEvent.change(input, { target: { value: '2,300.12345678' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le taux' }))

    await waitFor(() =>
      expect(mocks.setDailyRate).toHaveBeenCalledWith(
        expect.objectContaining({ from: 'USD', to: 'CDF', rate: '2300.12345678' }),
      ),
    )
  })

  it('refuse une saisie de taux ambiguë ou hors format sans appeler le serveur', () => {
    renderSwitcher(true)
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le taux' }))

    const input = screen.getByLabelText(/1 dollar \(\$\) vaut combien en francs/)
    fireEvent.change(input, { target: { value: '1 500,000' } })
    expect(screen.getByText(/Taux invalide/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enregistrer le taux' })).toBeDisabled()

    fireEvent.change(input, { target: { value: '2,300.123456789' } })
    expect(screen.getByText(/Taux invalide/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enregistrer le taux' })).toBeDisabled()

    fireEvent.change(input, { target: { value: '0' } })
    expect(screen.getByText('Le taux doit être strictement positif.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enregistrer le taux' })).toBeDisabled()
    expect(mocks.setDailyRate).not.toHaveBeenCalled()
  })

  it('affiche une erreur en langage commerçant si l’enregistrement du taux échoue', async () => {
    mocks.setDailyRate.mockRejectedValue(new Error('boom'))
    renderSwitcher(true)
    fireEvent.click(screen.getByRole('button', { name: 'Modifier le taux' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer le taux' }))

    const error = await screen.findByText(/Impossible d’enregistrer ce taux/)
    expect(error.textContent).not.toMatch(/serveur|API|port/i)
  })
})
