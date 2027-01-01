import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import PublicStorefront from './PublicStorefront'
import type { PublicOrder, PublicStorefront as StorefrontConfig, PublicStorefrontCatalog } from '../api/types'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  catalog: vi.fn(),
  createOrder: vi.fn(),
  order: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  publicStorefront: {
    get: mocks.get,
    catalog: mocks.catalog,
    createOrder: mocks.createOrder,
    order: mocks.order,
  },
}))

const currency = { code: 'CDF', symbol: 'FC', name: 'Franc congolais', decimal_places: 2 }

function makeConfig(overrides: Partial<StorefrontConfig> = {}): StorefrontConfig {
  return {
    slug: 'gombe',
    public_path: '/#/commander/gombe',
    is_enabled: true,
    pickup_enabled: true,
    delivery_enabled: true,
    delivery_fee: '5000.00',
    mobile_money_number: '+243 899 000 000',
    instructions: 'Paiement vérifié à la confirmation.',
    branch: { id: 1, name: 'Pharmacie Gombe', code: 'GMB', city: 'Kinshasa', phone: '+243 999' },
    company: { name: 'Pharma Congo', logo_url: null },
    currency,
    currency_symbol: 'FC',
    ...overrides,
  }
}

function makeCatalog(): PublicStorefrontCatalog {
  return {
    count: 2,
    currency,
    categories: [
      { id: 1, name: 'Antalgiques' },
      { id: 2, name: 'Vitamines' },
    ],
    results: [
      {
        id: 101,
        product_id: 10,
        name: 'Paracétamol 500',
        variant_name: 'Boîte de 20',
        sku: 'PARA-20',
        category_id: 1,
        category_name: 'Antalgiques',
        unit: 'boîte',
        price: '3500.00',
        image: null,
        track_stock: true,
        is_weighted: false,
        max_quantity: 8,
      },
      {
        id: 102,
        product_id: 11,
        name: 'Vitamine C',
        variant_name: '',
        sku: 'VIT-C',
        category_id: 2,
        category_name: 'Vitamines',
        unit: 'boîte',
        price: '12000.00',
        image: null,
        track_stock: false,
        is_weighted: false,
        max_quantity: null,
      },
    ],
  }
}

function makeOrder(overrides: Partial<PublicOrder> = {}): PublicOrder {
  return {
    number: 'CMD-0001',
    status: 'new',
    status_label: 'Nouvelle',
    fulfillment: 'pickup',
    fulfillment_label: 'Retrait au comptoir',
    payment_method: 'mobile_money',
    payment_method_label: 'Mobile Money',
    customer_name: 'Grâce Mukendi',
    delivery_fee: '0.00',
    subtotal: '3500.00',
    total: '3500.00',
    currency,
    reject_reason: '',
    lines: [
      {
        id: 1,
        variant: 101,
        product_name: 'Paracétamol 500',
        variant_name: 'Boîte de 20',
        sku: 'PARA-20',
        unit_price: '3500.00',
        requested_quantity: '1.000',
        confirmed_quantity: '1.000',
        quantity: '1.000',
        line_total: '3500.00',
      },
    ],
    events: [
      {
        status: 'new',
        status_label: 'Nouvelle',
        label: 'Commande reçue',
        created_at: '2026-12-30T10:00:00.000Z',
      },
    ],
    created_at: '2026-12-30T10:00:00.000Z',
    updated_at: '2026-12-30T10:00:00.000Z',
    ...overrides,
  }
}

describe('Site client public — commande et suivi sans session personnel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    mocks.get.mockResolvedValue(makeConfig())
    mocks.catalog.mockResolvedValue(makeCatalog())
  })

  it('charge le catalogue public, prépare le panier et envoie la commande avec un jeton de suivi', async () => {
    const created = makeOrder({ tracking_token: 'jeton-prive-1234567890', tracking_url: '/api/v1/public/storefront/gombe/orders/jeton-prive-1234567890/' })
    mocks.createOrder.mockResolvedValue(created)
    mocks.order.mockResolvedValue(created)

    render(<PublicStorefront slug="gombe" />)

    expect(await screen.findByText('Paracétamol 500 · Boîte de 20')).toBeTruthy()
    expect(screen.getByText('3,500 FC')).toBeTruthy()
    expect(mocks.get).toHaveBeenCalledWith('gombe')
    expect(mocks.catalog).toHaveBeenCalledWith('gombe')

    fireEvent.click(screen.getAllByRole('button', { name: 'Ajouter' })[0])
    fireEvent.click(screen.getByRole('button', { name: /Ouvrir le panier/ }))
    expect(screen.getByText('Mon panier')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Passer la commande' }))

    fireEvent.change(screen.getByPlaceholderText('Ex. : Grâce Mukendi'), { target: { value: 'Grâce Mukendi' } })
    fireEvent.change(screen.getByPlaceholderText('+243 8.. ... ...'), { target: { value: '+243 899 000 111' } })
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer ma commande' }))

    await waitFor(() => expect(mocks.createOrder).toHaveBeenCalledTimes(1))
    const [slug, form] = mocks.createOrder.mock.calls[0] as [string, FormData]
    expect(slug).toBe('gombe')
    expect(form.get('customer_name')).toBe('Grâce Mukendi')
    expect(form.get('phone')).toBe('+243 899 000 111')
    expect(form.get('fulfillment')).toBe('pickup')
    expect(form.get('payment_method')).toBe('mobile_money')
    expect(JSON.parse(String(form.get('lines')))).toEqual([{ variant: 101, quantity: '1' }])
    expect(String(form.get('idempotency_key'))).toHaveLength(36)

    expect((await screen.findAllByText('CMD-0001')).length).toBeGreaterThan(0)
    expect(screen.getByText('Commande reçue')).toBeTruthy()
    expect(localStorage.getItem('np.storefront.tracking.gombe')).toContain('jeton-prive-1234567890')
  })

  it('reprend le suivi enregistré sur l’appareil et affiche le motif de refus', async () => {
    localStorage.setItem(
      'np.storefront.tracking.gombe',
      JSON.stringify({ number: 'CMD-0009', token: 'jeton-prive-abcdef123456' }),
    )
    const rejected = makeOrder({
      number: 'CMD-0009',
      status: 'rejected',
      status_label: 'Refusée',
      reject_reason: 'Ordonnance illisible',
    })
    mocks.order.mockResolvedValue(rejected)

    render(<PublicStorefront slug="gombe" />)
    expect(await screen.findByText('Paracétamol 500 · Boîte de 20')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Suivi/ }))

    expect((await screen.findAllByText('CMD-0009')).length).toBeGreaterThan(0)
    expect(screen.getByText('Motif : Ordonnance illisible')).toBeTruthy()
    expect(mocks.order).toHaveBeenCalledWith('gombe', 'jeton-prive-abcdef123456')
  })

  it('affiche une boutique indisponible quand la vitrine est fermée ou introuvable', async () => {
    mocks.get.mockRejectedValue(new Error('Boutique introuvable'))
    render(<PublicStorefront slug="inconnue" />)
    expect(await screen.findByText('Boutique indisponible')).toBeTruthy()
  })

  it('propose uniquement les modes de réception activés par la pharmacie', async () => {
    mocks.get.mockResolvedValue(makeConfig({ pickup_enabled: false, delivery_enabled: true }))
    render(<PublicStorefront slug="gombe" />)
    expect(await screen.findByText('Paracétamol 500 · Boîte de 20')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Ajouter' })[0])
    fireEvent.click(screen.getByRole('button', { name: /Ouvrir le panier/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Passer la commande' }))

    expect(screen.queryByRole('button', { name: 'Retrait au comptoir' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Livraison' })).toBeTruthy()
  })
})
