import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import ActivationGate from './desktop/ActivationGate'
import { registerPwa } from './pwa'

registerPwa()

const racine = document.getElementById('root')!

createRoot(racine).render(
  <StrictMode>
    <ActivationGate>
      <App />
    </ActivationGate>
  </StrictMode>,
)

/**
 * L'écran de chargement statique de index.html tient la fenêtre pendant l'exécution du bundle : il ne
 * doit partir qu'une fois la caisse montée, sinon le client verrait un battement blanc au démarrage.
 * Le garde-fus horaire couvre un React qui n'atteindrait jamais le DOM (bundle corrompu, WebView2 en panne).
 */
function effacerDemarrage() {
  document.getElementById('demarrage')?.remove()
}

const observateur = new MutationObserver(() => {
  if (racine.childElementCount > 0) {
    observateur.disconnect()
    requestAnimationFrame(effacerDemarrage)
  }
})
observateur.observe(racine, { childList: true })
window.setTimeout(effacerDemarrage, 8000)
