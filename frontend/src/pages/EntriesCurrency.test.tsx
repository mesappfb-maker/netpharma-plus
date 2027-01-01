import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Entries from './Entries'
import { DisplayCurrencyProvider } from '../lib/displayCurrency'

const mocks = vi.hoisted(() => ({
  can: vi.fn((code: string) =>
    ['purchase.manage', 'stock.adjust', 'product.view', 'report.view', 'product.cost'].includes(code),
  ),
  variantsPage: vi.fn(),
  suppliersPage: vi.fn(),
  ordersPage: vi.fn(),
  createSupplier: vi.fn(),
  createOrder: vi.fn(),
  currentRate: vi.fn(),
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
  platform: { currentRate: mocks.currentRate },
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

function variantRow(cost: string) {
  return {
    id: 1,
    product_name: 'APETAMIN SP',
    name: 'Boîte de 20',
    sku: 'APET-1',
    total_stock: '12.000',
    cost,
    image_urls: [],
  }
}

function renderEntries() {
  return render(
    <DisplayCurrencyProvider autoFetch={false} initialRate={2300}>
      <Entries />
    </DisplayCurrencyProvider>,
  )
}

async function pickArticleInForm(cost: string, quantity = '1') {
  mocks.variantsPage.mockResolvedValueOnce({
    count: 1,
    next: null,
    previous: null,
    results: [variantRow(cost)],
  })

  renderEntries()
  const supplierSelect = await screen.findByDisplayValue('— choisir —')
  await waitFor(() => expect(supplierSelect.querySelectorAll('option').length).toBe(2))
  fireEvent.change(supplierSelect, { target: { value: '5' } })

  fireEvent.change(screen.getByPlaceholderText(/Tapez un nom/), { target: { value: 'APETAMIN' } })
  fireEvent.click(await screen.findByRole('button', { name: /APETAMIN SP/ }))

  // La case de prix FC reste unique et bien labellisée malgré la zone de conversion $.
  const priceInput = screen.getByLabelText(/Prix d’achat unitaire/) as HTMLInputElement
  expect(priceInput).toHaveValue(String(Number(cost)))
  fireEvent.change(screen.getByLabelText(/Quantité reçue/), { target: { value: quantity } })
  return priceInput
}

describe('Entrées de marchandise — devise, équivalent $ et alarme anti-erreur', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.can.mockImplementation((code: string) =>
      ['purchase.manage', 'stock.adjust', 'product.view', 'report.view', 'product.cost'].includes(code),
    )
    mocks.variantsPage.mockReset()
    mocks.suppliersPage.mockReset()
    mocks.ordersPage.mockReset()
    mocks.createOrder.mockReset()
    mocks.variantsPage.mockResolvedValue({ count: 0, next: null, previous: null, results: [] })
    mocks.suppliersPage.mockResolvedValue({
      count: 1,
      next: null,
      previous: null,
      results: [{ id: 5, name: 'Fournisseur Test', code: 'FT', company: 7, status: 'active' }],
    })
    mocks.ordersPage.mockResolvedValue({ count: 0, next: null, previous: null, results: [] })
    mocks.createOrder.mockResolvedValue({
      id: 99,
      reference: 'BC-TEST-1',
      lines: [],
      receipts: [],
      cost_total: '13800.00',
      benefit_total: '5000.00',
    })
  })

  it('convertit 6 $ en 13 800 FC uniquement au clic, affiche l’équivalent ≈ 6,00 $ et enregistre sans alarme (catalogue 14 483 FC)', async () => {
    const priceInput = await pickArticleInForm('14483.00', '2')

    // La zone $ calcule 6 $ → 13.800 FC, et ne remplit la case FC qu'au clic sur « Mettre dans la case ».
    const helper = document.querySelector('[data-usd-helper="Prix d’achat unitaire"]') as HTMLElement
    expect(helper).not.toBeNull()
    expect(priceInput.value).toBe('14483')
    fireEvent.change(within(helper).getByLabelText('Zone dollars : montant d’achat'), {
      target: { value: '6' },
    })
    expect(helper.querySelector('[data-usd-preview]')?.textContent).toBe('= 13,800 FC')
    expect(priceInput.value).toBe('14483')
    fireEvent.click(within(helper).getByRole('button', { name: 'Mettre dans la case' }))
    expect(priceInput.value).toBe('13800')

    fireEvent.click(screen.getByRole('button', { name: 'Ajouter à l’entrée' }))

    // Sur la ligne ajoutée (13 800 FC), le petit équivalent $ est affiché sans clic.
    expect(await screen.findByText('≈ 6.00 $')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entrée' }))
    await waitFor(() => expect(mocks.createOrder).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog', { name: 'Vérifiez ces prix avant d’enregistrer' })).toBeNull()
    expect(mocks.createOrder.mock.calls[0][0].lines[0].unit_cost).toBe('13800')
  })

  it('bloque un prix 3 600 fois plus cher (13800 tapé dans $ = 31.740.000 FC) jusqu’à confirmation explicite', async () => {
    const priceInput = await pickArticleInForm('14483.00', '1')
    const helper = document.querySelector('[data-usd-helper="Prix d’achat unitaire"]') as HTMLElement
    fireEvent.change(within(helper).getByLabelText('Zone dollars : montant d’achat'), {
      target: { value: '13800' },
    })
    // Avant le clic, la case FC contient toujours le prix catalogue : l'erreur est visible d'avance.
    expect(priceInput.value).toBe('14483')
    expect(helper.querySelector('[data-usd-preview]')?.textContent).toBe('= 31,740,000 FC')
    fireEvent.click(within(helper).getByRole('button', { name: 'Mettre dans la case' }))
    expect(priceInput.value).toBe('31740000')
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter à l’entrée' }))

    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entrée' }))

    // 1. Rien n'est envoyé : la fenêtre d'alerte s'affiche en FC et en $.
    const dialog = await screen.findByRole('dialog', { name: 'Vérifiez ces prix avant d’enregistrer' })
    expect(mocks.createOrder).not.toHaveBeenCalled()
    expect(dialog.textContent).toContain('31,740,000 FC')
    expect(dialog.textContent).toContain('13,800.00 $')
    expect(dialog.textContent).toContain('Prix habituel de référence')

    // 2. Échap ferme seulement l'alerte, sans rien envoyer et sans perdre la liste.
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Vérifiez ces prix avant d’enregistrer' })).toBeNull(),
    )
    expect(mocks.createOrder).not.toHaveBeenCalled()

    // 3. Re-enregistrer puis cliquer « Corriger les prix » ramène la ligne dans le formulaire, sans envoi.
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entrée' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Corriger les prix' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Vérifiez ces prix avant d’enregistrer' })).toBeNull(),
    )
    expect(mocks.createOrder).not.toHaveBeenCalled()
    expect((screen.getByLabelText(/Prix d’achat unitaire/) as HTMLInputElement).value).toBe('31740000')

    // 4. « Je confirme ces prix » envoie une seule fois.
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entrée' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Je confirme ces prix' }))
    await waitFor(() => expect(mocks.createOrder).toHaveBeenCalledTimes(1))
    expect(mocks.createOrder.mock.calls[0][0].lines[0].unit_cost).toBe('31740000')
  })

  it('enregistre les frais de transport et de manutention dans l’entrée', async () => {
    await pickArticleInForm('14483.00', '1')
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter à l’entrée' }))
    fireEvent.change(screen.getByLabelText(/^Transport \(FC\)/), { target: { value: '5 000' } })
    fireEvent.change(screen.getByLabelText(/^Manutention \(FC\)/), { target: { value: '2000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entrée' }))
    await waitFor(() => expect(mocks.createOrder).toHaveBeenCalledTimes(1))
    expect(mocks.createOrder.mock.calls[0][0]).toMatchObject({
      transport_cost: '5000',
      handling_cost: '2000',
    })
  })

  it('lit un montant FC collé façon Excel « 13,800 » comme 13 800 FC (et jamais 13,8)', async () => {
    const priceInput = await pickArticleInForm('14483.00', '1')
    fireEvent.change(priceInput, { target: { value: '13,800' } })
    expect(priceInput.value).toBe('13,800')

    fireEvent.click(screen.getByRole('button', { name: 'Ajouter à l’entrée' }))
    expect((await screen.findAllByText('13,800 FC')).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer l’entrée' }))
    await waitFor(() => expect(mocks.createOrder).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog', { name: 'Vérifiez ces prix avant d’enregistrer' })).toBeNull()
    expect(mocks.createOrder.mock.calls[0][0].lines[0].unit_cost).toBe('13800')
  })
})
