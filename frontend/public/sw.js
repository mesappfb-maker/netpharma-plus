/* NetPharma+ — hors-ligne.
   - shell  : network-first pour la navigation (l'app relance HashRouter hors-ligne), stale-while-revalidate pour les assets hachés
   - API    : network-first, lecture GET relue depuis le cache si le backend est injoignable
   - médias : photos produits servies depuis le cache dès la première consultation (repli hors-ligne)
   - écritures : jamais touchées ici — elles passent par l'outbox IndexedDB du client (src/api/offline.ts)
*/

const VERSION = 'netpharma-v6'
const SHELL = `${VERSION}-shell`
const API = `${VERSION}-api`
const MEDIA = `${VERSION}-media`
const ENTRY = '/index.html'
const PRECACHE = [
  ENTRY,
  '/manifest.webmanifest',
  '/favicon.png',
  '/logo.png',
  '/logo-reversed.png',
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-1024.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  const keep = [SHELL, API, MEDIA]
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !keep.includes(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

/* Données financières, RH et fichiers privés : jamais dans le cache hors-ligne du navigateur. */
const NO_CACHE_API = [
  '/api/v1/reports/',
  '/api/v1/backups',
  '/api/v1/audit',
  '/api/v1/customers',
  '/api/v1/expenses',
  '/api/v1/outbox',
  '/api/v1/users',
  '/api/v1/roles',
  '/api/v1/system-settings',
  '/api/v1/licensing',
  '/api/v1/local-server',
  '/api/v1/updates',
  '/api/v1/ecommerce',
  '/api/v1/online-orders',
  '/api/v1/public/storefront',
]
const PRIVATE_MEDIA = ['/media/depenses/', '/media/produits/documents/', '/media/private/']

function isPrivateApi(pathname) {
  return NO_CACHE_API.some((prefix) => pathname.startsWith(prefix))
}

function isPrivateMedia(pathname) {
  return PRIVATE_MEDIA.some((prefix) => pathname.toLowerCase().startsWith(prefix))
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'purge-api-cache') {
    /* La déconnexion doit aussi effacer les justificatifs et documents privés mis en cache. */
    event.waitUntil(
      Promise.all([caches.delete(API), caches.delete(MEDIA)])
        .then(() => self.clients.matchAll())
        .then((clients) => clients.map((client) => client.postMessage({ type: 'api-cache-purged' }))),
    )
  }
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/v1')) {
    event.respondWith(isPrivateApi(url.pathname) ? fetch(request) : apiRead(request))
    return
  }
  if (url.pathname.startsWith('/media/')) {
    event.respondWith(isPrivateMedia(url.pathname) ? fetch(request) : media(request))
    return
  }
  if (request.mode === 'navigate') {
    event.respondWith(navigation(request))
    return
  }
  event.respondWith(asset(request))
})

async function apiRead(request) {
  try {
    if (isPrivateApi(new URL(request.url).pathname)) return fetch(request)
    const response = await fetch(request)
    if (response.ok && (response.headers.get('content-type') || '').includes('json')) {
      const cache = await caches.open(API)
      await cache.put(request, response.clone())
    }
    /* 502/503/504 = passerelle sans amont (nginx, proxy) : backend à terre, pas une
       réponse métier — on sert la dernière lecture connue. */
    if ([502, 503, 504].includes(response.status)) return offlineRead(request)
    return response
  } catch {
    return offlineRead(request)
  }
}

async function offlineRead(request) {
  const cached = await caches.match(request)
  if (cached) return cached
  return new Response(
    JSON.stringify({ error: { code: 'offline', message: 'Le serveur de la caisse ne répond pas et ce poste n’a aucune lecture en mémoire.', details: [] } }),
    { status: 504, headers: { 'Content-Type': 'application/json' } },
  )
}

async function navigation(request) {
  try {
    return await fetch(request)
  } catch {
    return (await caches.match(ENTRY)) || Response.error()
  }
}

/* Photos produits : cache d'abord (elles ne changent pas en cours de session), rafraîchies
   en arrière-plan quand le réseau répond — c'est ce qui les rend visibles en réception hors-ligne. */
async function media(request) {
  const cache = await caches.open(MEDIA)
  const cached = await cache.match(request)
  const fresh = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone())
      return response
    })
    .catch(() => null)
  return cached || (await fresh) || Response.error()
}

async function asset(request) {
  const cache = await caches.open(SHELL)
  const cached = await cache.match(request)
  const fresh = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone())
      return response
    })
    .catch(() => null)
  return cached || (await fresh) || Response.error()
}
