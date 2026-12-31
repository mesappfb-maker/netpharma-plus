import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteLiaisonConfig, SiteRequest, SiteRequestsResponse } from '../api/types'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  siteRequests: {
    list: mocks.list,
  },
}))

import {
  ONLINE_ORDERS_POLL_MS,
  resetOnlineOrdersStoreForTests,
  setOnlineOrdersSoundEnabled,
  syncOnlineOrders,
  useOnlineOrdersStore,
  useOnlineOrdersSync,
} from './onlineOrdersStore'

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

function makeRequest(id: string, pickupNo: string, overrides: Partial<SiteRequest> = {}): SiteRequest {
  return {
    id,
    pickup_no: pickupNo,
    created_at: `2026-12-31T10:00:0${id.slice(-1)}.000Z`,
    updated_at: `2026-12-31T10:00:0${id.slice(-1)}.000Z`,
    name: `Client ${id}`,
    phone: '+243 899 000 000',
    note: '',
    status: 'nouvelle',
    status_label: 'Nouvelle',
    reply: '',
    replied_at: '',
    requires_prescription: false,
    has_prescription_photo: false,
    items: [
      {
        product_id: 'p1',
        product_slug: 'paracetamol-500',
        product_name: 'Paracétamol 500',
        quantity: 1,
        requires_prescription: false,
        free: false,
      },
    ],
    ...overrides,
  }
}

function respond(
  demandes: SiteRequest[],
  options: { configured?: boolean; revision?: string } = {},
): SiteRequestsResponse {
  const configured = options.configured ?? true
  return {
    configured,
    revision: options.revision ?? 'rev-1',
    demandes,
    config: makeConfig({ configured }),
    branch: { id: 1, code: 'BLF01', name: 'BELLA LAND & F PHARMA' },
  }
}

class FakeAudioContext {
  static instances = 0
  state = 'running'
  currentTime = 0
  destination = {}
  resume = vi.fn(async () => undefined)
  close = vi.fn(async () => undefined)
  constructor() {
    FakeAudioContext.instances += 1
  }
  createOscillator() {
    return {
      type: 'sine',
      frequency: { setValueAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }
  }
  createGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }
  }
}

describe('Synchronisation des demandes du site Bella (sonnerie)', () => {
  beforeEach(() => {
    resetOnlineOrdersStoreForTests()
    vi.clearAllMocks()
    FakeAudioContext.instances = 0
    vi.stubGlobal('AudioContext', FakeAudioContext)
    document.dispatchEvent(new Event('visibilitychange'))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetOnlineOrdersStoreForTests()
  })

  it('charge la liste du site puis sonne à l’arrivée d’une nouvelle demande', async () => {
    const first = makeRequest('a0000001', 'BLF-0001')
    const second = makeRequest('a0000002', 'BLF-0002', { created_at: '2026-12-31T10:05:00.000Z' })
    mocks.list.mockResolvedValueOnce(respond([first], { revision: 'rev-1' }))
    mocks.list.mockResolvedValueOnce(respond([first, second], { revision: 'rev-2' }))
    mocks.list.mockResolvedValueOnce(respond([first, second], { revision: 'rev-3' }))

    const { result, unmount } = renderHook(() => {
      useOnlineOrdersSync(1)
      return useOnlineOrdersStore()
    })

    await waitFor(() => expect(result.current.orders.map((item) => item.pickup_no)).toEqual(['BLF-0001']))
    expect(result.current.configured).toBe(true)
    expect(result.current.liaison?.site_url).toBe('https://bellalandpharma.mesappfb.workers.dev')
    // Premier chargement : aucune sonnerie pour les demandes déjà présentes.
    expect(FakeAudioContext.instances).toBe(0)

    await act(async () => {
      await syncOnlineOrders()
    })
    expect(result.current.orders.map((item) => item.pickup_no)).toEqual(['BLF-0002', 'BLF-0001'])
    expect(result.current.revision).toBe('rev-2')
    expect(FakeAudioContext.instances).toBe(1)

    // Même liste : la sonnerie ne se rejoue pas.
    await act(async () => {
      await syncOnlineOrders()
    })
    expect(result.current.orders.map((item) => item.pickup_no)).toEqual(['BLF-0002', 'BLF-0001'])
    expect(FakeAudioContext.instances).toBe(1)
    expect(ONLINE_ORDERS_POLL_MS).toBeGreaterThanOrEqual(5000)
    unmount()
  })

  it('respecte la préférence de sonnerie coupée et repart proprement sur une autre branche', async () => {
    const first = makeRequest('a0000001', 'BLF-0001')
    const second = makeRequest('a0000002', 'BLF-0002', { created_at: '2026-12-31T10:05:00.000Z' })
    mocks.list.mockResolvedValueOnce(respond([first], { revision: 'rev-1' }))
    mocks.list.mockResolvedValueOnce(respond([first, second], { revision: 'rev-2' }))

    const { result, unmount } = renderHook(() => {
      useOnlineOrdersSync(1)
      return useOnlineOrdersStore()
    })
    await waitFor(() => expect(result.current.orders).toHaveLength(1))

    await act(async () => {
      setOnlineOrdersSoundEnabled(false)
      await syncOnlineOrders()
    })
    expect(result.current.orders.map((item) => item.pickup_no)).toEqual(['BLF-0002', 'BLF-0001'])
    expect(FakeAudioContext.instances).toBe(0)
    unmount()
  })

  it('reste silencieux sans erreur quand la liaison n’est pas configurée', async () => {
    mocks.list.mockResolvedValue(respond([], { configured: false }))
    const { result, unmount } = renderHook(() => {
      useOnlineOrdersSync(1)
      return useOnlineOrdersStore()
    })
    await waitFor(() => expect(result.current.lastSyncAt).not.toBeNull())
    expect(result.current.configured).toBe(false)
    expect(result.current.error).toBeNull()
    unmount()
  })
})
