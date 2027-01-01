import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import OnlineOrders from './OnlineOrders'
import { resetOnlineOrdersStoreForTests } from '../lib/onlineOrdersStore'
import type { SiteLiaisonConfig, SiteRequest, SiteRequestsResponse } from '../api/types'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  settings: vi.fn(),
  updateSettings: vi.fn(),
  reply: vi.fn(),
  prescriptionBlob: vi.fn(),
}))

const appState = vi.hoisted(() => ({ can: true, canCreate: true }))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    branch: { id: 1, name: 'BELLA LAND & F PHARMA', company_logo: null, currency_symbol: 'FC' },
    can: (code?: string) => (code === 'sale.create' ? appState.canCreate : appState.can),
  }),
}))

vi.mock('../api/resources', () => ({
  siteRequests: {
    list: mocks.list,
    settings: mocks.settings,
    updateSettings: mocks.updateSettings,
    reply: mocks.reply,
    prescriptionBlob: mocks.prescriptionBlob,
  },
}))

function makeConfig(overrides: Partial<SiteLiaisonConfig> = {}): SiteLiaisonConfig {
  return {
    configured: true,
    enabled: true,
    site_url: 'https://bellalandpharma.mesappfb.workers.dev',
    key_hint: '…abcd',
    last_revision: 'rev-1',
    last_sync_at: null,
    last_error: '',
    ...overrides,
  }
}

function makeRequest(overrides: Partial<SiteRequest> = {}): SiteRequest {
  return {
    id: 'a1b2c3d4',
    pickup_no: 'BLF-0001',
    created_at: '2026-12-31T10:00:00.000Z',
    updated_at: '2026-12-31T10:00:00.000Z',
    name: 'Client Test',
    phone: '+243 899 000 111',
    note: 'Appeler avant 18 h.',
    status: 'nouvelle',
    status_label: 'Nouvelle',
    reply: '',
    replied_at: '',
    requires_prescription: false,
    has_prescription_photo: false,
    items: [
      {
        product_id: '42',
        product_slug: 'paracetamol-500',
        product_name: 'Paracétamol 500',
        quantity: 2,
        requires_prescription: false,
        free: false,
      },
    ],
    ...overrides,
  }
}

function makeResponse(
  demandes: SiteRequest[] = [makeRequest()],
  config: SiteLiaisonConfig = makeConfig(),
): SiteRequestsResponse {
  return {
    configured: config.configured,
    revision: 'rev-1',
    demandes,
    config,
    branch: { id: 1, code: 'BLF01', name: 'BELLA LAND & F PHARMA' },
  }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/app/commandes-en-ligne']}>
      <OnlineOrders />
    </MemoryRouter>,
  )
}

describe('Commandes en ligne - demandes du site Bella', () => {
  beforeEach(() => {
    resetOnlineOrdersStoreForTests()
    vi.clearAllMocks()
    appState.can = true
    appState.canCreate = true
    mocks.updateSettings.mockImplementation(async (body) => ({
      ...makeConfig({ configured: true }),
      site_url: body.site_url,
      ...(body.liaison_key ? { key_hint: `…${body.liaison_key.slice(-4)}` } : {}),
    }))
  })

  it('charge les demandes du site, envoie une réponse puis marque la demande comme traitée', async () => {
    const initial = makeRequest()
    mocks.list.mockResolvedValue(makeResponse([initial]))
    const replied = makeRequest({
      status: 'repondue',
      status_label: 'Répondue',
      reply: 'Votre commande est prête au comptoir.',
      replied_at: '2026-12-31T10:01:00.000Z',
    })
    mocks.reply.mockResolvedValueOnce({ ok: true, demande: replied })
    const treated = makeRequest({
      ...replied,
      status: 'traitee',
      status_label: 'Traitée',
    })
    mocks.reply.mockResolvedValueOnce({ ok: true, demande: treated })

    renderPage()

    expect((await screen.findAllByText('BLF-0001')).length).toBeGreaterThan(0)
    expect(screen.getByText('Site Bella connecté')).toBeTruthy()
    expect(screen.getByText('Site Bella connecté · BELLA LAND & F PHARMA')).toBeTruthy()
    expect(screen.getByText('https://bellalandpharma.mesappfb.workers.dev')).toBeTruthy()
    expect(screen.getByText('Paracétamol 500')).toBeTruthy()
    expect(screen.getByText('Note du client :')).toBeTruthy()

    const replyBox = screen.getByRole('textbox', { name: /Réponse au client/ })
    fireEvent.change(replyBox, { target: { value: 'Votre commande est prête au comptoir.' } })
    fireEvent.click(screen.getByRole('button', { name: /Envoyer la réponse/ }))

    await waitFor(() =>
      expect(mocks.reply).toHaveBeenCalledWith('a1b2c3d4', {
        reply: 'Votre commande est prête au comptoir.',
      }),
    )
    expect(await screen.findByText('Réponse envoyée au client')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Marquer comme traitée/ }))
    await waitFor(() => expect(mocks.reply).toHaveBeenCalledWith('a1b2c3d4', { status: 'traitee' }))
    expect(await screen.findByText('Demande traitée')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Rouvrir la demande/ })).toBeTruthy()
  })

  it('enregistre les réglages de la liaison (URL + nouvelle clé) sans réafficher la clé', async () => {
    mocks.list.mockResolvedValue(makeResponse())
    mocks.updateSettings.mockResolvedValueOnce({
      ...makeConfig({ site_url: 'https://nouveau-site.example', key_hint: '…wxyz' }),
      message: 'Liaison enregistrée',
    })

    renderPage()
    expect((await screen.findAllByText('BLF-0001')).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: /Réglages de la liaison/ }))
    const dialog = screen.getByRole('dialog')
    const urlInput = within(dialog).getByLabelText(/Adresse du site Bella/) as HTMLInputElement
    expect(urlInput.value).toBe('https://bellalandpharma.mesappfb.workers.dev')
    fireEvent.change(urlInput, { target: { value: 'https://nouveau-site.example/' } })
    const keyInput = within(dialog).getByLabelText(/Nouvelle clé de liaison/) as HTMLInputElement
    fireEvent.change(keyInput, { target: { value: 'cle-secrete-tres-longue-1234' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }))

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        site_url: 'https://nouveau-site.example',
        liaison_key: 'cle-secrete-tres-longue-1234',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('affiche une liaison non configurée sans erreur et propose de la configurer', async () => {
    mocks.list.mockResolvedValue(makeResponse([], makeConfig({ configured: false, key_hint: '' })))

    renderPage()
    expect(await screen.findByText('Liaison au site Bella non configurée')).toBeTruthy()
    expect(screen.getByText('Liaison à configurer')).toBeTruthy()
    expect(screen.getByText('Liaison au site Bella à configurer')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /Configurer la liaison/ }).length).toBeGreaterThan(0)
  })

  it('masque les actions de traitement sans permission sale.create', async () => {
    appState.canCreate = false
    mocks.list.mockResolvedValue(makeResponse())

    renderPage()
    expect((await screen.findAllByText('BLF-0001')).length).toBeGreaterThan(0)
    expect(screen.getByText(/Consultation seule : la permission « sale.create »/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Envoyer la réponse/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Marquer comme traitée/ })).toBeNull()
  })
})
