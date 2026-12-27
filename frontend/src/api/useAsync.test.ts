import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, network } from './client'
import { session } from './session'
import type { SessionUser } from './session'
import { useAsync, useMutation } from './useAsync'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function testUser(): SessionUser {
  return {
    id: 4,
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

beforeEach(() => {
  session.clear()
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  session.clear()
  localStorage.clear()
})

describe('useAsync', () => {
  it('ignore la résolution d’une requête en vol après passage de enabled à false', async () => {
    const pending = deferred<string>()
    const loader = vi.fn(() => pending.promise)

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useAsync(loader, [enabled], enabled),
      { initialProps: { enabled: true } },
    )
    expect(result.current.loading).toBe(true)

    rerender({ enabled: false })
    expect(result.current.loading).toBe(false)

    await act(async () => {
      pending.resolve('tardif')
      await pending.promise.catch(() => undefined)
    })
    expect(result.current.data).toBeNull()
    expect(result.current.error).toBeNull()
    expect(result.current.loading).toBe(false)
  })

  it('expose les erreurs détaillées via apiFailure et ignore AbortError', async () => {
    const failure = new ApiError(422, 'validation_error', 'Données invalides.', [
      { field: 'sale_price', message: 'Doit être positif.' },
    ])
    const { result } = renderHook(() => useAsync(() => Promise.reject(failure), []))
    await waitFor(() => expect(result.current.error).toContain('Prix de vente'))
    expect(result.current.error).toContain('Doit être positif.')
    expect(result.current.loading).toBe(false)

    const aborted = renderHook(() =>
      useAsync(() => Promise.reject(Object.assign(new Error('annulé'), { name: 'AbortError' })), []),
    )
    await waitFor(() => expect(aborted.result.current.loading).toBe(false))
    expect(aborted.result.current.error).toBeNull()
  })

  it('ne refetch au retour en ligne que si une session est authentifiée', async () => {
    const listenerRef: { current?: (state: 'online' | 'offline') => void } = {}
    vi.spyOn(network, 'subscribe').mockImplementation((listener) => {
      listenerRef.current = listener as (state: 'online' | 'offline') => void
      return () => undefined
    })

    const loader = vi.fn((signal: AbortSignal) => {
      void signal
      return Promise.resolve('ok')
    })
    const { result } = renderHook(() => useAsync(loader, [], true))
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1))

    await act(async () => {
      listenerRef.current?.('online')
    })
    expect(loader).toHaveBeenCalledTimes(1)

    session.grant({ access: 'a', refresh: 'r' }, testUser())
    await act(async () => {
      listenerRef.current?.('online')
    })
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2))
    expect(result.current.data).toBe('ok')
  })
})

describe('useMutation · run et runOrThrow', () => {
  it('infère State et TOutput sans cast et runOrThrow retourne la valeur typée', async () => {
    const action = vi.fn(async (input: { name: string }) => ({ id: 12, label: input.name }))
    const { result } = renderHook(() => useMutation(action))

    let created: { id: number; label: string } | undefined
    await act(async () => {
      created = await result.current.runOrThrow({ name: 'Paracétamol' })
    })
    expect(created).toEqual({ id: 12, label: 'Paracétamol' })
    expect(result.current.error).toBeNull()
    expect(result.current.pending).toBe(false)
  })

  it('runOrThrow met error via apiFailure, retire pending et relance l’erreur originale avec fieldErrors', async () => {
    const failure = new ApiError(422, 'validation_error', 'Données invalides.', [
      { field: 'min_stock', message: 'Ne peut pas être négatif.' },
      { field: 'non_field_errors', message: 'Contrôle refusé.' },
    ])
    const action = async (_input: { sku: string }): Promise<string> => {
      void _input
      throw failure
    }
    const { result } = renderHook(() => useMutation(action))

    let caught: unknown
    await act(async () => {
      try {
        await result.current.runOrThrow({ sku: 'PARA' })
      } catch (cause) {
        caught = cause
      }
    })
    expect(caught).toBe(failure)
    expect(caught).toBeInstanceOf(ApiError)
    if (caught instanceof ApiError) expect(caught.fieldErrors).toEqual({ min_stock: 'Ne peut pas être négatif.' })
    expect(result.current.pending).toBe(false)
    expect(result.current.error).toContain('Stock minimum : Ne peut pas être négatif.')
    expect(result.current.error).toContain('Contrôle refusé.')
    expect(result.current.error).toContain('\n')

    act(() => result.current.reset())
    expect(result.current.error).toBeNull()
  })

  it('run ne jette jamais, retourne false/true et gère les AbortError sans error', async () => {
    const failing = vi.fn(async (_input: number): Promise<number> => {
      void _input
      throw new ApiError(400, 'invalid_data', 'Prix invalide.')
    })
    const failed = renderHook(() => useMutation(failing))
    let ok: boolean | undefined = true
    await act(async () => {
      ok = await failed.result.current.run(5)
    })
    expect(ok).toBe(false)
    expect(failed.result.current.error).toContain('Prix invalide.')

    const aborting = renderHook(() =>
      useMutation(async (input: void): Promise<never> => {
        void input
        throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      }),
    )
    await act(async () => {
      try {
        await aborting.result.current.runOrThrow()
      } catch {
        /* runOrThrow relance toujours : on vérifie juste l’absence d’erreur affichée */
      }
    })
    expect(aborting.result.current.error).toBeNull()

    const succeeding = renderHook(() => useMutation(async (value: number) => value * 2))
    await act(async () => {
      expect(await succeeding.result.current.run(3)).toBe(true)
    })
    expect(succeeding.result.current.error).toBeNull()
  })

  it('supporte useMutation<void> appelé sans argument (rétrocompatibilité)', async () => {
    const action = vi.fn(async () => undefined)
    const { result } = renderHook(() => useMutation<void>(action))
    await act(async () => {
      expect(await result.current.run()).toBe(true)
    })
    expect(action).toHaveBeenCalledTimes(1)
  })
})
