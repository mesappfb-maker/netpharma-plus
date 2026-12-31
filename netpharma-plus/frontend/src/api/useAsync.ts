import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, apiFailure, network } from './client'
import { session } from './session'

export type AsyncState<T> = {
  data: T | null
  loading: boolean
  error: string | null
  refetch: () => void
}

const message = (error: unknown): string =>
  error instanceof ApiError
    ? apiFailure(error)
    : error instanceof Error
      ? error.message
      : 'Requête impossible.'

const isAbortError = (error: unknown): boolean =>
  Boolean(error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError')

export function useAsync<T>(loader: (signal: AbortSignal) => Promise<T>, deps: unknown[], enabled = true): AsyncState<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const flight = useRef(0)

  useEffect(() => {
    if (!enabled) {
      // Invalide d'abord toute requête encore en vol : sa résolution tardive ne doit rien écrire.
      ++flight.current
      setLoading(false)
      return
    }
    const token = ++flight.current
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    loader(controller.signal)
      .then((value) => {
        if (token === flight.current) setData(value)
      })
      .catch((cause) => {
        if (isAbortError(cause)) return
        if (token === flight.current) setError(message(cause))
      })
      .finally(() => {
        if (token === flight.current) setLoading(false)
      })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled, nonce])

  useEffect(() => {
    if (!enabled) return
    // subscribe rappelle immédiatement l'état courant : ne réagir qu'aux vrais retours en ligne.
    let first = true
    return network.subscribe((state) => {
      if (first) {
        first = false
        return
      }
      if (state === 'online' && session.isAuthenticated) setNonce((value) => value + 1)
    })
  }, [enabled])

  const refetch = useCallback(() => setNonce((value) => value + 1), [])
  return { data, loading, error, refetch }
}

export type Mutation<State, TOutput = unknown> = {
  run: (input: State) => Promise<boolean>
  runOrThrow: (input: State) => Promise<TOutput>
  pending: boolean
  error: string | null
  reset: () => void
}

/**
 * Un seul appel à la fois : `pending` protège les boutons de validation double.
 * `run` avale l'erreur après l'avoir mise dans `error` ; `runOrThrow` relance l'erreur
 * d'origine (l'appelant garde `instanceof ApiError` et `fieldErrors`) après avoir rempli `error`.
 */
export function useMutation<State, TOutput = unknown>(
  action: (input: State) => Promise<TOutput>,
): Mutation<State, TOutput> {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = useCallback(
    async (input: State) => {
      setPending(true)
      setError(null)
      try {
        await action(input)
        return true
      } catch (cause) {
        if (mounted.current && !isAbortError(cause)) setError(message(cause))
        return false
      } finally {
        if (mounted.current) setPending(false)
      }
    },
    [action],
  )

  const runOrThrow = useCallback(
    async (input: State): Promise<TOutput> => {
      setPending(true)
      setError(null)
      try {
        const result = await action(input)
        if (mounted.current) setError(null)
        return result
      } catch (cause) {
        if (mounted.current && !isAbortError(cause)) setError(message(cause))
        throw cause
      } finally {
        if (mounted.current) setPending(false)
      }
    },
    [action],
  )

  const reset = useCallback(() => setError(null), [])

  return { run, runOrThrow, pending, error, reset }
}
