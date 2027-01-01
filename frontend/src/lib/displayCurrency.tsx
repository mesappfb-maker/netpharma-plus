import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { platform } from '../api/resources'
import { moneyOf, num } from './format'
import { cdfToUsd, formatUsd, validRate, DISPLAY_CURRENCY_KEY, type DisplayCurrency } from './currencyDisplay'

export type DisplayCurrencyState = {
  displayCurrency: DisplayCurrency
  rate: number | null
  rateLoading: boolean
  setDisplayCurrency: (next: DisplayCurrency) => void
  refreshRate: () => Promise<void>
  /** Montant principal formaté (dans la devise choisie si le taux est connu, sinon en FC réels). */
  mainText: (value: number | string | null | undefined, opts?: { decimals?: number }) => string
  /** Petit équivalent de contrôle, ou null quand il n'y a pas de taux fiable. */
  subText: (value: number | string | null | undefined, opts?: { decimals?: number }) => string | null
}

const defaultState: DisplayCurrencyState = {
  displayCurrency: 'CDF',
  rate: null,
  rateLoading: false,
  setDisplayCurrency: () => undefined,
  refreshRate: async () => undefined,
  mainText: (value, opts) => moneyOf(value, opts?.decimals ?? 0),
  subText: () => null,
}

const DisplayCurrencyContext = createContext<DisplayCurrencyState>(defaultState)

export function useDisplayCurrency(): DisplayCurrencyState {
  return useContext(DisplayCurrencyContext)
}

function readStoredCurrency(): DisplayCurrency {
  try {
    return window.localStorage.getItem(DISPLAY_CURRENCY_KEY) === 'USD' ? 'USD' : 'CDF'
  } catch {
    return 'CDF'
  }
}

export function DisplayCurrencyProvider({
  children,
  autoFetch = true,
  initialCurrency,
  initialRate,
}: {
  children: ReactNode
  autoFetch?: boolean
  initialCurrency?: DisplayCurrency
  initialRate?: number | null
}) {
  const [displayCurrency, setDisplayCurrencyState] = useState<DisplayCurrency>(
    () => initialCurrency ?? readStoredCurrency(),
  )
  const [rate, setRate] = useState<number | null>(() =>
    initialRate !== undefined ? (validRate(initialRate) ? initialRate : null) : null,
  )
  const [rateLoading, setRateLoading] = useState(false)

  const setDisplayCurrency = useCallback((next: DisplayCurrency) => {
    setDisplayCurrencyState(next)
    try {
      window.localStorage.setItem(DISPLAY_CURRENCY_KEY, next)
    } catch {
      // Le choix reste actif en mémoire même si le stockage local est bloqué.
    }
  }, [])

  const refreshRate = useCallback(async () => {
    setRateLoading(true)
    try {
      if (typeof platform?.currentRate !== 'function') return
      const data = await platform.currentRate('USD', 'CDF')
      const next = data?.rate ? Number(data.rate) : null
      setRate(data?.available !== false && validRate(next) ? next : null)
    } catch {
      // Sans taux lisible, l'écran retombe sur le FC réel plutôt que d'afficher une conversion fausse.
      setRate((prev) => prev)
    } finally {
      setRateLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!autoFetch) return
    void refreshRate()
    // Le taux du jour peut changer en cours de journée (autre poste, retour du lendemain) :
    // on le relit au retour sur la fenêtre et toutes les 5 minutes, sans bloquer l'écran.
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refreshRate()
    }
    const timer = window.setInterval(refreshIfVisible, 5 * 60_000)
    window.addEventListener('focus', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [autoFetch, refreshRate])

  // Un autre onglet/fenêtre du même poste a changé la devise d'affichage : on suit le choix.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === DISPLAY_CURRENCY_KEY) setDisplayCurrencyState(readStoredCurrency())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const value = useMemo<DisplayCurrencyState>(() => {
    const decimalsOf = (opts?: { decimals?: number }) => opts?.decimals ?? 0
    return {
      displayCurrency,
      rate,
      rateLoading,
      setDisplayCurrency,
      refreshRate,
      mainText: (amount, opts) => {
        const cdf = num(amount)
        if (displayCurrency === 'USD' && validRate(rate)) {
          const usd = cdfToUsd(cdf, rate)
          if (usd !== null) return formatUsd(usd)
        }
        return moneyOf(cdf, decimalsOf(opts))
      },
      subText: (amount, opts) => {
        const cdf = num(amount)
        if (!validRate(rate)) return null
        if (displayCurrency === 'CDF') {
          const usd = cdfToUsd(cdf, rate)
          return usd === null ? null : `≈ ${formatUsd(usd)}`
        }
        return moneyOf(cdf, decimalsOf(opts))
      },
    }
  }, [displayCurrency, rate, rateLoading, setDisplayCurrency, refreshRate])

  return <DisplayCurrencyContext.Provider value={value}>{children}</DisplayCurrencyContext.Provider>
}
