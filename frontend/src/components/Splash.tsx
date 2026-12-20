import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { playStartupSound } from '../lib/startupSound'

/** Durée minimale d'affichage (le temps que l'intro se joue en entier) et durée du fondu de sortie. */
export const SPLASH_MIN_MS = 1400
export const SPLASH_OUT_MS = 280

/**
 * Écran de démarrage : le N grandit au centre du bleu nuit, le nom et un filet turquoise se dessinent,
 * puis l'icône respire et le filet balaie tant que la caisse charge. Aucun texte « patienter ».
 * L'écran statique de index.html joue la même intro : le décalage négatif la reprend où elle en est.
 */
export function Splash({ leaving = false }: { leaving?: boolean }) {
  const [decalage] = useState(() =>
    typeof performance === 'undefined' ? 0 : Math.min(SPLASH_MIN_MS, Math.max(0, performance.now())),
  )
  useEffect(() => {
    playStartupSound()
  }, [])
  return (
    <div
      className={leaving ? 'splash splash--leaving' : 'splash'}
      style={{ '--splash-shift': `-${Math.round(decalage)}ms` } as CSSProperties}
      role="status"
      aria-label="NetPharma+ — démarrage"
    >
      <div className="splash-mark" aria-hidden="true">
        <div className="splash-icon">
          <div className="splash-icon-core">
            <img src="/icons/icon-512.png" alt="" draggable={false} />
          </div>
        </div>
        <div className="splash-name">NetPharma+</div>
        <div className="splash-line">
          <span className="splash-line-fill" />
          <span className="splash-line-sweep" />
        </div>
      </div>
    </div>
  )
}

/** Garde le Splash par-dessus `children` jusqu'à `ready`, durée minimale écoulée, puis fondu de sortie. */
export function SplashCurtain({ ready, children }: { ready: boolean; children?: ReactNode }) {
  const [minEcoule, setMinEcoule] = useState(false)
  const [fini, setFini] = useState(false)
  const leaving = ready && minEcoule && !fini

  useEffect(() => {
    const reste = Math.max(0, SPLASH_MIN_MS - performance.now())
    const minuterie = window.setTimeout(() => setMinEcoule(true), reste)
    return () => window.clearTimeout(minuterie)
  }, [])

  useEffect(() => {
    if (!leaving) return
    const minuterie = window.setTimeout(() => setFini(true), SPLASH_OUT_MS)
    return () => window.clearTimeout(minuterie)
  }, [leaving])

  return (
    <>
      {ready ? children : null}
      {!fini && <Splash leaving={leaving} />}
    </>
  )
}
