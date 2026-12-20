import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Splash, SplashCurtain, SPLASH_MIN_MS, SPLASH_OUT_MS } from './Splash'

describe('écran de démarrage', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('montre le nom et le filet, sans texte « patienter »', () => {
    render(<Splash />)
    expect(screen.getByRole('status', { name: /NetPharma/ })).toBeInTheDocument()
    expect(screen.getByText('NetPharma+')).toBeInTheDocument()
    expect(screen.queryByText(/patienter/i)).not.toBeInTheDocument()
  })

  it('garde l’écran par-dessus le contenu le temps de l’intro, fond puis retire l’écran', () => {
    vi.useFakeTimers()
    const { container } = render(
      <SplashCurtain ready>
        <p>Écran de connexion</p>
      </SplashCurtain>,
    )
    // Le contenu se prépare derrière l'écran opaque, jamais visible avant la fin de l'intro.
    expect(screen.getByText('Écran de connexion')).toBeInTheDocument()
    expect(container.querySelector('.splash')).not.toBeNull()
    expect(container.querySelector('.splash--leaving')).toBeNull()

    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS)
    })
    expect(container.querySelector('.splash--leaving')).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(SPLASH_OUT_MS)
    })
    expect(container.querySelector('.splash')).toBeNull()
    expect(screen.getByText('Écran de connexion')).toBeInTheDocument()
  })

  it('attend que le contenu soit prêt même si l’intro est déjà terminée', () => {
    vi.useFakeTimers()
    const { rerender, container } = render(
      <SplashCurtain ready={false}>
        <p>Écran de connexion</p>
      </SplashCurtain>,
    )
    act(() => {
      vi.advanceTimersByTime(SPLASH_MIN_MS + 500)
    })
    expect(container.querySelector('.splash')).not.toBeNull()
    expect(container.querySelector('.splash--leaving')).toBeNull()
    expect(screen.queryByText('Écran de connexion')).not.toBeInTheDocument()

    rerender(
      <SplashCurtain ready>
        <p>Écran de connexion</p>
      </SplashCurtain>,
    )
    expect(screen.getByText('Écran de connexion')).toBeInTheDocument()
    expect(container.querySelector('.splash--leaving')).not.toBeNull()
    act(() => {
      vi.advanceTimersByTime(SPLASH_OUT_MS)
    })
    expect(container.querySelector('.splash')).toBeNull()
  })
})
