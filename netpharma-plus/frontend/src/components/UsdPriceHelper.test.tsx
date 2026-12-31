import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { UsdPriceHelper } from './UsdPriceHelper'
import { DisplayCurrencyProvider } from '../lib/displayCurrency'

function Host({ initial = '13800', rate = 2300 as number | null }) {
  const [value, setValue] = useState(initial)
  return (
    <DisplayCurrencyProvider autoFetch={false} initialRate={rate}>
      <input
        aria-label="Case prix FC"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <UsdPriceHelper
        valueCdf={value}
        fieldLabel="Prix d’achat"
        usdAriaLabel="Zone dollars test"
        onApplyCdf={setValue}
      />
    </DisplayCurrencyProvider>
  )
}

function helperRoot() {
  const el = document.querySelector('[data-usd-helper="Prix d’achat"]')
  if (!(el instanceof HTMLElement)) throw new Error('Bloc aide $ introuvable')
  return el
}

describe('UsdPriceHelper — taper en $ sans jamais modifier la case FC sans clic', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('affiche l’équivalent $ de la case FC (13 800 FC ≈ 6.00 $) et le montant FC prévu par la zone $', () => {
    render(<Host initial="13800" />)
    expect(helperRoot().querySelector('[data-usd-equiv]')?.textContent).toBe('Dans la case : ≈ 6.00 $')

    const usdInput = screen.getByLabelText('Zone dollars test')
    fireEvent.change(usdInput, { target: { value: '6' } })
    expect(helperRoot().querySelector('[data-usd-preview]')?.textContent).toBe('= 13,800 FC')
    expect(screen.getByLabelText('Case prix FC')).toHaveValue('13800')
  })

  it('si on tape par erreur 13 800 dans la zone $, rien ne bouge dans la case FC avant le clic, et le total 31,740,000 FC saute aux yeux', () => {
    render(<Host initial="13800" />)
    fireEvent.change(screen.getByLabelText('Zone dollars test'), { target: { value: '13800' } })

    expect(helperRoot().querySelector('[data-usd-preview]')?.textContent).toBe('= 31,740,000 FC')
    // La case FC n'a pas changé : l'erreur est visible AVANT tout remplissage.
    expect(screen.getByLabelText('Case prix FC')).toHaveValue('13800')

    fireEvent.click(within(helperRoot()).getByRole('button', { name: 'Mettre dans la case' }))
    expect(screen.getByLabelText('Case prix FC')).toHaveValue('31740000')
    // Après remplissage, l'équivalent rappelle immédiatement 13 800 $ sous la case FC.
    expect(helperRoot().querySelector('[data-usd-equiv]')?.textContent).toBe(
      'Dans la case : ≈ 13,800.00 $',
    )
    expect(screen.getByLabelText('Zone dollars test')).toHaveValue('')
  })

  it('écrit des chiffres purs sans séparateurs dans la case FC au clic (6 → 13800)', () => {
    render(<Host initial="500" />)
    fireEvent.change(screen.getByLabelText('Zone dollars test'), { target: { value: '6' } })
    fireEvent.click(within(helperRoot()).getByRole('button', { name: 'Mettre dans la case' }))
    expect(screen.getByLabelText('Case prix FC')).toHaveValue('13800')
  })

  it('désactive « Mettre dans la case » si la saisie $ est vide, nulle ou invalide, ou si le taux manque', () => {
    const { unmount } = render(<Host />)
    const button = () => within(helperRoot()).getByRole('button', { name: 'Mettre dans la case' })
    expect(button()).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Zone dollars test'), { target: { value: '0' } })
    expect(button()).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Zone dollars test'), { target: { value: 'abc' } })
    expect(button()).toBeDisabled()
    unmount()

    render(<Host rate={null} />)
    expect(button()).toBeDisabled()
    expect(helperRoot().querySelector('[data-usd-preview]')?.textContent).toContain(
      'Taux $ en cours de chargement',
    )
  })
})
