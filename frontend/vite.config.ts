import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * Le 8000 n'est pas réservé : sur beaucoup de postes (et sur celui-ci) un autre logiciel tient déjà
 * ce port et répond en HTTP, ce qui fait échouer la caisse pour une raison incompréhensible. Le
 * backend publiant son identité sur `/health/`, le proxy vise le port qui se déclare NetPharma+.
 */
// Même fenêtre que le lanceur du poste congelé (`backend/desktop_server.py`) : un port retenu plus
// haut que 8007 doit rester trouvé, sinon le développement conclurait « serveur injoignable ».
const PORTS_LOCAUX = Array.from({ length: 20 }, (_, index) => 8000 + index)

async function trouverBackend(): Promise<string> {
  // Les sondes partent ensemble : un poste sans backend ne doit pas retarder le démarrage de
  // Vite de vingt fois le délai d'attente (auparavant ~14 s avant même d'afficher la page).
  const sondes = await Promise.all(
    PORTS_LOCAUX.map(async (port) => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/health/`, {
          signal: AbortSignal.timeout(700),
        })
        const corps = (await response.json().catch(() => null)) as { product?: string } | null
        return corps?.product === 'netpharma' ? port : null
      } catch {
        /* port libre, muet ou tenu par un autre programme */
        return null
      }
    }),
  )
  const trouve = sondes.find((port): port is number => port !== null)
  return trouve === undefined ? 'http://127.0.0.1:8000' : `http://127.0.0.1:${trouve}`
}

export default defineConfig(async ({ command, mode }) => {
  // Au build, aucun serveur de développement n'existe : sonder les ports ferait échouer une
  // compilation hors-ligne (poste de livraison sans backend démarré) et n'apporterait rien.
  const force = loadEnv(mode, '.', 'VITE_BACKEND').VITE_BACKEND
  const target = command === 'serve' ? (force ?? (await trouverBackend())) : 'http://127.0.0.1:8000'
  if (command === 'serve' && !force) console.log(`[caisse] serveur de développement : ${target}`)

  // Le proxy ne rend jamais son propre texte d'erreur : le client reconnaît le 502 et bascule
  // « serveur injoignable » comme sur le poste de caisse, au lieu d'afficher une page technique.
  const configure: NonNullable<ProxyOptions['configure']> = (proxy) => {
    proxy.on('error', (error, _request, response) => {
      // La réponse n'est pas toujours un ServerResponse (socket déjà refermé) : on n'écrit que si elle
      // peut l'être, sinon le client verra simplement une requête avortée, comme sur le poste.
      if (!response || !('writeHead' in response) || response.headersSent) return
      response.writeHead(502, { 'Content-Type': 'application/json' })
      response.end(
        JSON.stringify({
          error: {
            code: 'network_error',
            message: `Le serveur de la caisse ne répond pas sur ce poste (${error.message}).`,
            details: [],
          },
        }),
      )
    })
  }

  const proxy = {
    '/api': { target, changeOrigin: true, configure },
    // Même origine que l'app : les photos produits entrent dans le cache du service worker.
    '/media': { target, changeOrigin: true, configure },
  }

  return {
    plugins: [react(), tailwindcss()],
    server: { port: 5173, host: true, proxy },
    preview: { port: 4173, proxy },
  }
})
