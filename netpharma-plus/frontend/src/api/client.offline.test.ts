import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, sync } from './client'
import { session } from './session'
import type { SessionUser } from './session'

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
  outboxAll: vi.fn(),
  outboxDrop: vi.fn(),
  outboxMarkFailed: vi.fn(),
  outboxHas: vi.fn(),
  outboxPush: vi.fn(),
  outboxClear: vi.fn(),
}))

vi.mock('./offline', () => ({
  cacheableRead: (path: string) => path.startsWith('/products/'),
  readCache: { load: mocks.load, save: mocks.save, clear: mocks.clear },
  outbox: {
    get pending() {
      return 0
    },
    all: mocks.outboxAll,
    drop: mocks.outboxDrop,
    markFailed: mocks.outboxMarkFailed,
    has: mocks.outboxHas,
    push: mocks.outboxPush,
    clear: mocks.outboxClear,
  },
}))

function user(id: number): SessionUser {
  return {
    id,
    email: `compte${id}@example.test`,
    login_identifier: `compte${id}`,
    full_name: `Compte ${id}`,
    phone: '',
    avatar_url: '',
    language: 'fr',
    theme: 'light',
    is_super_admin: id === 7,
    must_change_password: false,
    permissions: [],
    roles: [id === 7 ? 'super_admin' : 'cashier'],
    branches: [],
    default_branch: 3,
    available_companies: [],
  }
}

function queuedRow() {
  return {
    id: 1,
    dedupeKey: 'vente-hors-ligne-1',
    method: 'POST' as const,
    path: '/sales/',
    body: { total: '1000' },
    branchId: 3,
    label: 'Vente hors-ligne',
    createdAt: '2026-12-24T10:00:00.000Z',
    attempts: 0,
    lastError: '',
  }
}

function failureResponse(status: number): Response {
  return new Response(JSON.stringify({ error: { code: 'erreur', message: 'Refusée.', details: [] } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  localStorage.clear()
  session.clear()
  vi.clearAllMocks()
  mocks.outboxAll.mockResolvedValue([])
})

afterEach(() => {
  vi.unstubAllGlobals()
  session.clear()
  localStorage.clear()
})

describe('cache hors-ligne — clé par compte', () => {
  it('sépare le cache de lecture par compte et par branche', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('hors ligne')))
    mocks.load.mockImplementation(async (key: string) => ({ source: key }))

    session.grant({ access: 'jeton-g', refresh: 'r' }, user(7))
    const gerant = await api.get<{ source: string }>('/products/', { branchId: 3 })
    expect(mocks.load).toHaveBeenCalledWith('7:3 /products/')
    expect(gerant.source).toBe('7:3 /products/')

    session.grant({ access: 'jeton-c', refresh: 'r' }, user(9))
    const caissier = await api.get<{ source: string }>('/products/', { branchId: 3 })
    expect(mocks.load).toHaveBeenLastCalledWith('9:3 /products/')
    expect(caissier.source).toBe('9:3 /products/')
  })
})

describe('synchronisation — erreurs transitoires et refus métier', () => {
  it.each([0, 408, 425, 429, 500, 503])(
    'laisse la vente en file sans brûler d’essai sur une erreur transitoire (%i)',
    async (status) => {
      session.grant({ access: 'jeton-local', refresh: 'r' }, user(7))
      mocks.outboxAll.mockResolvedValue([queuedRow()])
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input)
          const method = (init?.method ?? 'GET').toUpperCase()
          if (method === 'POST' && url.endsWith('/sales/')) {
            if (status === 0) throw new TypeError('réseau coupé')
            return failureResponse(status)
          }
          throw new TypeError('hors service')
        }),
      )

      await sync()

      expect(mocks.outboxMarkFailed).not.toHaveBeenCalled()
      expect(mocks.outboxDrop).not.toHaveBeenCalled()
    },
  )

  it('marque un refus métier (422) pour la quarantaine sans perdre la vente', async () => {
    session.grant({ access: 'jeton-local', refresh: 'r' }, user(7))
    mocks.outboxAll.mockResolvedValue([queuedRow()])
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'POST' && url.endsWith('/sales/')) return failureResponse(422)
        throw new TypeError('hors service')
      }),
    )

    await sync()

    expect(mocks.outboxMarkFailed).toHaveBeenCalledTimes(1)
    expect(mocks.outboxMarkFailed.mock.calls[0][0].dedupeKey).toBe('vente-hors-ligne-1')
    expect(mocks.outboxDrop).not.toHaveBeenCalled()
  })
})
