# Site Officine — PWA e-commerce pour pharmacie

Application web (PWA à venir) pour **une seule officine**, présentant exclusivement de la parapharmacie, de la cosmétique, du diagnostic, de la protection et des premiers secours. **Aucun médicament n'est présenté.** Paiement et retrait au comptoir de la pharmacie ; aucun paiement en ligne ni livraison en V1.

## État d'avancement

- **Étape 1 — Fondations et design (terminée)** : initialisation Next.js + TypeScript strict, tokens CSS de la section 4 du cahier des charges, polices Catamaran et Poppins auto-hébergées via `next/font`, composants `Header`, `Footer`, `MobileMenu` / `MobileMenuPanel`, `Button` / `ButtonLink`, `ProductCard`, `Field`, icônes SVG, page `/styleguide` complète, tests unitaires, déploiement sur Cloudflare Workers via OpenNext.
- Étapes suivantes (non commencées) : base de données Supabase et règles RLS (étape 2), les 12 pages publiques et le catalogue branché (étape 3), commandes / ordonnances / WhatsApp (étape 4), back-office `/admin` (étape 5), PWA Serwist et notifications Web Push (étape 6), hero 3D React Three Fiber (étape 7), audit final de sécurité et Lighthouse (étape 8).

## Stack technique

- **Next.js 16.5.3** (App Router, build Webpack : `next build --webpack`), **React 19.3.1**, **TypeScript** en mode `strict` avec `noUncheckedIndexedAccess`.
- **Cloudflare Workers** via **`@opennextjs/cloudflare` 1.21.2** (runtime Node.js `nodejs_compat` — **pas** de runtime Edge, **pas** de `vinext`).
- Validation serveur et formulaires : **Zod 4**.
- Tests : **Vitest 4**, Testing Library, jsdom.
- Prévues aux étapes ultérieures : Supabase (PostgreSQL, Auth, Realtime, RLS), bucket **R2 privé** pour les ordonnances, Cloudflare Turnstile, Cron Triggers, Serwist (webpack), `browser-image-compression`, React Three Fiber, `@block65/webcrypto-web-push`.

## Installation

Prérequis : **Node.js >= 22.19** (testé sur Node 24) et **npm**.

```bash
npm install
cp .env.example .dev.vars   # sous Windows : copy .env.example .dev.vars
npm run dev
```

- Accueil local : `http://localhost:3000/`
- Guide de style : `http://localhost:3000/styleguide`

## Variables d'environnement

Copier `.env.example` vers `.env.local` (développement Next) ou `.dev.vars` (émulation Cloudflare locale via OpenNext). Ne jamais committer `.dev.vars` ni `.env.local`.

| Variable | Portée | Rôle |
| --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | Publique | URL publique du site (métadonnées, liens absolus). |
| `NEXT_PUBLIC_SUPABASE_URL` | Publique | URL du projet Supabase (étape 2). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Publique | Clé publique anonyme Supabase (protégée par RLS, étape 2). |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Publique | Clé de site Cloudflare Turnstile (étape 4). |
| `SUPABASE_SERVICE_ROLE_KEY` | **Serveur uniquement** | Contournement RLS pour opérations d'administration côté serveur. Ne jamais préfixer par `NEXT_PUBLIC_`. |
| `TURNSTILE_SECRET_KEY` | **Serveur uniquement** | Vérification des jetons Turnstile côté serveur. |
| `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | **Serveur uniquement** (sauf clé publique diffusée via endpoint dédié à l'étape 6) | Notifications Web Push VAPID. |

En production Cloudflare Workers, les secrets serveur se définissent avec `npx wrangler secret put NOM_DU_SECRET`, jamais dans `wrangler.jsonc` ni dans le code.

## Scripts

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement Next.js. |
| `npm run build` | Build de production Next.js (`next build --webpack`). |
| `npm run start` | Sert le build Next.js local. |
| `npm run preview` | Build OpenNext puis prévisualisation locale sur `workerd`. |
| `npm run deploy` | Build OpenNext puis déploiement sur Cloudflare Workers. |
| `npm run cf-typegen` | Génère `cloudflare-env.d.ts` depuis `wrangler.jsonc`. |
| `npm run lint` | ESLint (configuration Next + règles TypeScript strictes). |
| `npm run typecheck` | Vérification TypeScript sans émission (`tsc --noEmit`). |
| `npm run test` | Tests unitaires Vitest. |

## Déploiement Cloudflare Workers (offre gratuite)

Configuration : `wrangler.jsonc` (`main: .open-next/worker.js`, `compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"]`, binding `ASSETS`, service binding `WORKER_SELF_REFERENCE`) et `open-next.config.ts` (cache incrémental sur les fichiers statiques via `staticAssetsIncrementalCache` et `enableCacheInterception: true` : aucun bucket R2 n'est requis pour les pages statiques).

```bash
npx wrangler login        # une seule fois
npm run deploy
```

- Worker déployé : `site-officine` — `https://site-officine.egliseevangeliquelaconquete.workers.dev`
- Mesure du build de l'étape 1 : **Total Upload 4 330,15 KiB / gzip 904,06 KiB** (~0,88 Mo compressé), très en dessous de la limite de 3 MiB de l'offre gratuite Workers et du budget « sous 3 Mo » du cahier des charges. Temps de démarrage mesuré au déploiement : ~140 ms.
- Pour mesurer la taille sans déployer : `npm run build` non requis, lancer `npx opennextjs-cloudflare build` puis `npx wrangler deploy --dry-run`.
- `next/image` est configuré avec `images.unoptimized: true` : le binding Cloudflare Images facture à l'usage et n'entre pas dans le budget de l'offre gratuite.
- Dépannage réseau : sur un partage de connexion mobile à forte latence ou à MTU réduit, l'envoi des fichiers statiques peut échouer avec `fetch failed` (minuteur de connexion TCP+TLS de 10 s dans Undici). Se connecter sur une liaison fixe ou hotspot stable, ou relancer `npx wrangler deploy` une fois le build `.open-next` généré.

## Règles métier non négociables (rappel pour toutes les étapes)

1. **Confidentialité des prix** : aucun prix affiché ni envoyé au navigateur d'un visiteur ou client, sauf le total dans la réponse privée à sa propre demande. `ProductCard` n'accepte volontairement **aucune prop `price`** (garanti par TypeScript et un test unitaire) et affiche le bouton « Demander le prix ». Aucun filtre de prix, aucun faux avis. Prix enregistrés en USD côté personnel uniquement (`product_prices` sous RLS), convertis au taux figé `cdf_rate` uniquement dans la réponse privée.
2. **Identité de l'officine fournie, jamais inventée** : nom par défaut « Ma pharmacie » (clé `settings`), monogramme croix neutre en attendant le logo réel, aucune adresse, horaire ou numéro WhatsApp fictif affiché. Le nom, le logo, l'adresse, les horaires, le taux USD/CDF et les 2 à 4 numéros WhatsApp seront modifiables depuis `/admin`.
3. **Ordonnances** : photo compressée au téléphone (~300 Ko), stockée dans un bucket R2 privé, clé générée par le serveur, jamais de lien public ; consultation uniquement après contrôle du rôle et journalisée.
4. **WhatsApp** : message prérempli `wa.me` **sans donnée de santé ni prix**, toujours envoyé par le client ; numéro de téléphone obligatoire normalisé au format `+243…`.
5. **Notifications** : permission demandée uniquement après un clic explicite ; aucun nom de produit, prix ni détail de santé dans les notifications.
6. **Service worker (étape 6)** : ne mettra en cache ni prix, ni ordonnances, ni pages de compte, ni `/admin`, ni API privées.
7. **Design (section 4 du CDC)** : fond clair, un seul accent vert profond (`--brand-700: #0e5c45`, `--brand-900: #06291f`), Catamaran pour les titres, Poppins pour le texte. Pas de fond noir par défaut, pas de texte en dégradé, pas de néon ni halo, pas d'emoji dans l'interface.

## Structure du projet

```text
src/
  app/
    layout.tsx            # Polices next/font, métadonnées, Header, Footer, lien d'évitement
    page.tsx              # Accueil provisoire de l'étape 1 (bloc hero CSS + engagements)
    globals.css           # Tokens et classes de la section 4 du CDC + états des composants
    styleguide/
      page.tsx            # Page /styleguide (noindex, Cache-Control: private, no-store)
      Showcase.tsx        # Démonstrations interactives des états
  components/
    Button.tsx            # Button et ButtonLink (variants primary/ghost, tailles, loading, disabled)
    Field.tsx             # Field input / textarea / select, label, hint, erreur liée, aria-invalid
    ProductCard.tsx       # Carte produit sans prop price, favori accessible, « Demander le prix »
    Header.tsx            # En-tête collant, nav bureau, actions, bouton Menu mobile
    MobileMenu.tsx        # Dialogue modal accessible (focus piégé, Échap, retour focus, aria-controls stable)
    MobileMenuPanel.tsx   # Contenu de navigation du menu mobile
    Footer.tsx            # Pied de page (infos réelles uniquement, aucune donnée fictive)
    icons.tsx             # Icônes SVG currentColor (aria-hidden)
  lib/
    navigation.ts         # Liens principaux et détection de la page active
    validation.ts         # Normalisation téléphone RDC (+243) et schémas Zod
```
