import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, network } from './client'

export type AsyncState<T> = {
  data: T | null
  loading: boolean
  error: string | null
  refetch: () => void
}

const message = (error: unknown): string =>
  error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Requête impossible.'

export function useAsync<T>(loader: (signal: AbortSignal) => Promise<T>, deps: unknown[], enabled = true): AsyncState<T> {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const flight = useRef(0)

  useEffect(() => {
    if (!enabled) {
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
        if (cause instanceof DOMException && cause.name === 'AbortError') return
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
      if (state === 'online') setNonce((value) => value + 1)
    })
  }, [enabled])

  const refetch = useCallback(() => setNonce((value) => value + 1), [])
  return { data, loading, error, refetch }
}

export type Mutation<State> = {
  run: (input: State) => Promise<boolean>
  pending: boolean
  error: string | null
  reset: () => void
}

/** Un seul appel à la fois : `pending` protège les boutons de validation double. */
export function useMutation<TInput, TOutput = unknown>(action: (input: TInput) => Promise<TOutput>): Mutation<TInput> {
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
    async (input: TInput) => {
      setPending(true)
      setError(null)
      try {
        await action(input)
        return true
      } catch (cause) {
        if (mounted.current) setError(message(cause))
        return false
      } finally {
        if (mounted.current) setPending(false)
      }
    },
    [action],
  )

  return { run, pending, error, reset: () => setError(null) }
}
