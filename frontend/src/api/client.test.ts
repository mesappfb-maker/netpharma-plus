import { describe, expect, it, vi } from 'vitest'
import { ApiError, api, apiFailure, qs } from './client'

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
  it('expose les erreurs par champ', () => {
    const error = new ApiError(400, 'validation_error', 'Données invalides.', [
      { field: 'price', message: 'Doit être positif.' },
      { field: '', message: 'Ligne refusée.' },
    ])
    expect(error.fieldErrors).toEqual({ price: 'Doit être positif.' })
    expect(apiFailure(error)).toBe('Données invalides. — price: Doit être positif. · Ligne refusée.')
  })

  it('traduit une erreur inconnue sans masquer son message', () => {
    expect(apiFailure(new Error('Serveur injoignable'))).toBe('Serveur injoignable')
    expect(apiFailure('texte brut')).toBe('L’opération n’a pas abouti.')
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
