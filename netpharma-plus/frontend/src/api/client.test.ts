import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, apiFailure, qs, sync } from './client'
import { session } from './session'
import type { SessionUser } from './session'

function testUser(): SessionUser {
  return {
    id: 21,
    email: 'awa@example.test',
    login_identifier: 'awa',
    full_name: 'Awa',
    phone: '',
    avatar_url: '',
    language: 'fr',
    theme: 'light',
    is_super_admin: false,
    must_change_password: false,
    permissions: [],
    roles: ['cashier'],
    branches: [],
    default_branch: null,
    available_companies: [],
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  session.clear()
  localStorage.clear()
})

describe('client · chaîne de requête', () => {
  it('ignore les valeurs vides et encode les paramètres', () => {
    expect(qs()).toBe('')
    expect(qs({ search: '', page: null, active: undefined })).toBe('')
    expect(qs({ search: 'paracétamol', page: 2, all: true })).toBe('?search=parac%C3%A9tamol&page=2&all=true')
  })

  it('répète les paramètres tableau', () => {
    expect(qs({ status: ['completed', 'returned'] })).toBe('?status=completed&status=returned')
  })
})

describe('client · erreurs lisibles', () => {
  it('expose les erreurs par champ en clés brutes et formate un message multiligne français', () => {
    const error = new ApiError(422, 'validation_error', 'Données invalides.', [
      { field: 'price', message: 'Doit être positif.' },
      { field: '', message: 'Ligne refusée.' },
      { field: 'non_field_errors', message: 'Lot incohérent.' },
      { field: 'detail', message: 'Détail global refusé.' },
    ])
    expect(error.fieldErrors).toEqual({ price: 'Doit être positif.' })
    expect(apiFailure(error)).toBe(
      'Données invalides :\nPrix : Doit être positif.\nLigne refusée.\nLot incohérent.\nDétail global refusé.',
    )
  })

  it('traduit une erreur inconnue sans masquer son message', () => {
    expect(apiFailure(new Error('Serveur injoignable'))).toBe('Serveur injoignable')
    expect(apiFailure('texte brut')).toBe('L’opération n’a pas abouti.')
  })

  it('ne répète jamais un message identique au détail (enveloppe 403 ou detail)', () => {
    const envelope = new ApiError(403, 'permission_denied', 'Accès refusé.', [{ field: '', message: 'Accès refusé.' }])
    expect(apiFailure(envelope)).toBe('Accès refusé.')
    expect(apiFailure(envelope)).not.toContain('API')
  })

  it('déduplique les lignes répétées tout en gardant deux champs distincts au même message', () => {
    const error = new ApiError(422, 'validation_error', 'Données invalides.', [
      { field: 'sale_price', message: 'Valeur invalide.' },
      { field: 'sale_price', message: 'Valeur invalide.' },
      { field: 'cost_price', message: 'Valeur invalide.' },
    ])
    const text = apiFailure(error)
    expect(text).toBe('Données invalides :\nPrix de vente : Valeur invalide.\nCoût d’achat : Valeur invalide.')
    expect(text.split('\n')).toHaveLength(3)
  })
})

describe('client · enveloppes et corps d’erreur réels', () => {
  it('conserve les clés brutes du backend en fieldErrors et exclut non_field_errors et detail', async () => {
    session.grant({ access: 'access-field-errors', refresh: 'refresh-field-errors' }, testUser())
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(422, {
          error: {
            code: 'validation_error',
            message: 'Données invalides.',
            details: [
              { field: 'min_stock', message: 'Assurez-vous que cette valeur est supérieure ou égale à 0.' },
              { field: 'sale_price', message: 'Ce champ est obligatoire.' },
              { field: 'sku', message: 'Ce code article existe déjà.' },
              { field: 'receipt_url', message: 'Adresse invalide.' },
              { field: 'credit_limit', message: 'Plafond trop bas.' },
              { field: 'non_field_errors', message: 'Le prix de vente doit couvrir le coût.' },
              { field: 'detail', message: 'Information complémentaire.' },
            ],
          },
        }),
      ),
    )

    const failure = await api.post('/products/', {}).catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(ApiError)
    if (!(failure instanceof ApiError)) throw failure

    expect(failure.fieldErrors).toEqual({
      min_stock: 'Assurez-vous que cette valeur est supérieure ou égale à 0.',
      sale_price: 'Ce champ est obligatoire.',
      sku: 'Ce code article existe déjà.',
      receipt_url: 'Adresse invalide.',
      credit_limit: 'Plafond trop bas.',
    })
    expect(failure.fieldErrors).not.toHaveProperty('min stock')
    expect(failure.fieldErrors).not.toHaveProperty('non_field_errors')
    expect(failure.fieldErrors).not.toHaveProperty('detail')

    const text = apiFailure(failure)
    expect(text).toContain('Stock minimum : Assurez-vous que cette valeur est supérieure ou égale à 0.')
    expect(text).toContain('Prix de vente : Ce champ est obligatoire.')
    expect(text).toContain('Code article (SKU) : Ce code article existe déjà.')
    expect(text).toContain('Justificatif : Adresse invalide.')
    expect(text).toContain('Plafond de crédit : Plafond trop bas.')
    expect(text).toContain('\nLe prix de vente doit couvrir le coût.')
    expect(text).toContain('\nInformation complémentaire.')
    expect(text).not.toContain('min stock')
    expect(text).not.toContain('API')
    // En-tête + 7 lignes de détail, aucune répétition du message générique.
    expect(text.split('\n')).toHaveLength(8)
  })

  it('n’affiche body.detail qu’une seule fois hors enveloppe', async () => {
    session.grant({ access: 'access-detail', refresh: 'refresh-detail' }, testUser())
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(403, { detail: 'Vous n’avez pas la permission d’effectuer cette action.' })),
    )

    const failure = await api.get('/stock/').catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(ApiError)
    if (!(failure instanceof ApiError)) throw failure
    expect(failure.fieldErrors).toEqual({})
    expect(apiFailure(failure)).toBe('Vous n’avez pas la permission d’effectuer cette action.')
  })

  it('combine body.detail et erreurs par champ hors enveloppe sans doublon', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(400, {
          detail: 'Impossible de valider le dossier.',
          min_stock: ['Valeur trop basse.'],
        }),
      ),
    )

    const failure = await api.post('/setup/', {}, { auth: false }).catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(ApiError)
    if (!(failure instanceof ApiError)) throw failure
    expect(failure.fieldErrors).toEqual({ min_stock: 'Valeur trop basse.' })
    expect(apiFailure(failure)).toBe(
      'Impossible de valider le dossier.\nStock minimum : Valeur trop basse.',
    )
  })
})

describe('client · garde d’authentification et annulation', () => {
  it('rejette sans fetch une requête protégée quand session.access est absent', async () => {
    session.clear()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const failure = await api.get('/products/').catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(ApiError)
    if (!(failure instanceof ApiError)) throw failure
    expect(failure.status).toBe(401)
    expect(failure.code).toBe('auth_required')
    expect(failure.message).not.toMatch(/serveur|API|port|jeton/i)

    await expect(api.post('/sales/', { total: 100 })).rejects.toMatchObject({ code: 'auth_required', status: 401 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('laisse passer les endpoints publics et auth:false sans jeton d’accès', async () => {
    session.clear()
    const fetchMock = vi.fn(async () => jsonResponse(200, { ok: true }))
    vi.stubGlobal('fetch', fetchMock)

    await api.get('/auth/pin-operators/')
    await api.get('/health/')
    await api.post('/auth/login/', { identifier: 'awa', password: 'x' })
    await api.post('/auth/password/forgot/', { identifier: 'awa' })
    await api.post('/auth/password/reset-pin/', { identifier: 'awa', pin: '123456' })
    await api.get('/licensing/resume/', { auth: false })
    expect(fetchMock).toHaveBeenCalledTimes(6)

    // Les endpoints liés au compte déjà connecté restent bloqués sans jeton d'accès.
    await expect(api.post('/auth/password/change/', { old_password: 'a', new_password: 'b' })).rejects.toMatchObject({
      code: 'auth_required',
    })
    await expect(api.get('/auth/me/')).rejects.toMatchObject({ code: 'auth_required' })
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('propage AbortError tel quel sans le convertir en erreur réseau ni effacer la session', async () => {
    session.grant({ access: 'access-abort', refresh: 'refresh-abort' }, testUser())
    const abortError = Object.assign(new Error('Requête annulée'), { name: 'AbortError' })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError))

    const failure = await api.get('/products/', { signal: new AbortController().signal }).catch(
      (cause: unknown) => cause,
    )
    expect(failure).toBe(abortError)
    expect(failure instanceof ApiError).toBe(false)
    expect(session.isAuthenticated).toBe(true)
  })

  it('ne sonde pas /health/ dans sync() quand aucune session n’est authentifiée', async () => {
    session.clear()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(sync()).resolves.toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('client · 401 et renouvellement de session', () => {
  it('efface la session sur 401 sans refresh token', async () => {
    session.grant({ access: 'expired-access-only', refresh: '' }, testUser())
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(401, { error: { code: 'token_not_valid', message: 'Jeton expiré.', details: [] } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.get('/products/')).rejects.toBeInstanceOf(ApiError)
    expect(session.user).toBeNull()
    expect(session.isAuthenticated).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('efface la session quand le refresh est refusé (dead)', async () => {
    session.grant({ access: 'expired-access-dead', refresh: 'refresh-dead-unique-1' }, testUser())
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input).endsWith('/auth/refresh/')) {
        return jsonResponse(401, { detail: 'Jeton de renouvellement invalide.' })
      }
      return jsonResponse(401, { error: { code: 'token_not_valid', message: 'Jeton expiré.', details: [] } })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.get('/products/')).rejects.toBeInstanceOf(ApiError)
    expect(session.user).toBeNull()
    expect(session.isAuthenticated).toBe(false)
  })

  it('conserve la session quand le refresh est injoignable et impose un cooldown anti-rafale', async () => {
    session.grant({ access: 'expired-access-unreachable', refresh: 'refresh-unreachable-unique-1' }, testUser())
    const fetchMock = vi.fn(async (input: unknown) => {
      if (String(input).endsWith('/auth/refresh/')) throw new TypeError('Réseau indisponible')
      return jsonResponse(401, { error: { code: 'token_not_valid', message: 'Jeton expiré.', details: [] } })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.get('/products/')).rejects.toMatchObject({ status: 401 })
    expect(session.isAuthenticated).toBe(true)
    expect(session.user).not.toBeNull()
    expect(session.refresh).toBe('refresh-unreachable-unique-1')

    // Deuxième requête immédiate : un refresh est encore refusé par le cooldown, pas de 2e appel refresh.
    await expect(api.get('/products/')).rejects.toMatchObject({ status: 401 })
    expect(session.isAuthenticated).toBe(true)
    const refreshCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/auth/refresh/'))
    expect(refreshCalls).toHaveLength(1)
  })

  it('partage une seule promesse de refresh pour des 401 simultanés et rejoue avec le nouveau jeton', async () => {
    session.grant({ access: 'expired-access-shared', refresh: 'refresh-shared-unique-1' }, testUser())
    let resolveRefresh!: (value: Response) => void
    const refreshResponse = new Promise<Response>((resolve) => {
      resolveRefresh = resolve
    })
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith('/auth/refresh/')) return refreshResponse
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      if (auth === 'Bearer fresh-access') return jsonResponse(200, { ok: true })
      return jsonResponse(401, { error: { code: 'token_not_valid', message: 'Jeton expiré.', details: [] } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const first = api.get<{ ok: boolean }>('/auth/me/')
    const second = api.get<{ ok: boolean }>('/auth/me/')
    await vi.waitFor(() => {
      const refreshCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/auth/refresh/'))
      expect(refreshCalls).toHaveLength(1)
    })

    resolveRefresh(jsonResponse(200, { access: 'fresh-access', refresh: 'fresh-refresh' }))
    await expect(Promise.all([first, second])).resolves.toEqual([{ ok: true }, { ok: true }])
    expect(session.access).toBe('fresh-access')
    expect(session.isAuthenticated).toBe(true)
    const refreshCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/auth/refresh/'))
    expect(refreshCalls).toHaveLength(1)
  })
})

describe('client · jeton de licence', () => {
  it('joint le jeton de licence stocké à chaque requête', async () => {
    localStorage.setItem('pos.license.token', 'jeton-de-test')
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      await api.post('/setup/', { company: 'Test' }, { auth: false })
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      expect((init.headers as Record<string, string>)['X-License-Token']).toBe('jeton-de-test')
    } finally {
      vi.unstubAllGlobals()
      localStorage.removeItem('pos.license.token')
    }
  })
})
