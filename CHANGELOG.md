# Journal des modifications

Toutes les évolutions notables du projet sont consignées ici, par étape du cahier des charges.

## Étape 1 — Fondations et design (2026-12-27)

### Ajouté
- Initialisation du projet **Next.js 16.5.3** (App Router, Webpack), **React 19.3.1**, **TypeScript strict** (`strict: true`, `noUncheckedIndexedAccess: true`).
- Adaptateur **OpenNext Cloudflare** `@opennextjs/cloudflare` 1.21.2 en runtime Node.js (`nodejs_compat`), `wrangler` 4.177.0, `wrangler.jsonc`, `open-next.config.ts` (cache incrémental statique sans R2, `enableCacheInterception: true`), `public/_headers` (cache immutable des fichiers `/_next/static/*`, sécurité).
- `images.unoptimized: true` dans `next.config.ts` pour rester dans l'offre gratuite Workers (pas de facturation Cloudflare Images).
- Polices **Catamaran** (700, 800) et **Poppins** (400, 500, 600) auto-hébergées au build via `next/font/google`, sans requête externe au navigateur.
- `src/app/globals.css` : tokens et classes exacts de la section 4 du CDC (`--brand-900`, `--brand-700`, `--brand-100`, `--bg`, `--surface`, `--ink`, `--muted`, `--line`, `--radius`, `--shadow`, `--font-title`, `--font-body`, `--step-*`, `.header`, `.btn`, `.hero`, `.promises`, `.grid-products`, `.card`, `.price-ask`, `.badge`, `.field`, `.footer`, `prefers-reduced-motion`) complétés par les états des composants (focus visible 3 px, erreurs, désactivé, chargement, badges stock, menu mobile, accessibilité `.sr-only` et `.skip-link`).
- Composants :
  - `Button` / `ButtonLink` (variants `primary` et `ghost`, taille `sm`, pleine largeur, état `loading` avec `aria-busy`, `disabled`).
  - `Field` (champ texte, zone de texte et liste déroulante avec `label` associé, `hint`, `error` en `role="alert"`, `aria-describedby`, `aria-invalid`, `aria-required`).
  - `ProductCard` (sans prop `price` garantie au typage, bouton favori `aria-pressed` 44×44, badges catégorie et disponibilité, mention « Prix communiqué en privé, uniquement à vous. » et bouton « Demander le prix »).
  - `Header`, `MobileMenu` (dialogue modal accessible : focus initial, boucle Tab, fermeture Échap, retour du focus au déclencheur, verrouillage du défilement, `aria-controls` toujours résolu sans identifiant dupliqué), `MobileMenuPanel`, `Footer` (aucune fausse adresse, horaire ou numéro).
- Icônes SVG maison (`currentColor`, `aria-hidden="true"`) et illustrations vectorielles plates d'origine (trousse de premiers secours, tensiomètre, oxymètre) pour la démonstration visuelle, sans logo ni marque copiés.
- Utilitaires : `normalizePhoneCd` (normalisation `+243` des numéros RDC) et schémas Zod (`contactFormSchema`), navigation principale et `isNavActive` tolérant `null`.
- Page `/styleguide` présentant chaque composant et ses états (palette, typographie, boutons, champs statiques et interactifs validés par Zod, cartes produits, engagements, menu mobile modal et tiroir, pied de page, hero CSS), en `noindex` et `Cache-Control: private, no-store`. Page d'accueil provisoire d'étape 1 avec bloc `.hero` et engagements.
- 17 tests unitaires Vitest (validation téléphone, absence de prop `price` et de montant dans le DOM de `ProductCard`, association label/erreur et non-fuite d'attributs DOM dans `Field`, états `Button`, ouverture/fermeture Échap/focus de `MobileMenu`).
- `README.md` et `CHANGELOG.md` initiaux.

### Vérifié
- `npm run lint` : 0 erreur, 0 avertissement. `npm run typecheck` : OK. `npm run test` : 17/17 réussis.
- Build OpenNext et déploiement Cloudflare Workers réussis (`site-officine`) : **gzip 904,06 KiB** (limite offre gratuite 3 MiB), démarrage Worker ~140 ms.
- Vérifications en navigateur Chrome réel (CDP) sur l'URL publique : codes HTTP 200 sur `/` et `/styleguide`, 404 sur page inexistante, cache `immutable` sur `/_next/static/*`, `private, no-store` sur `/styleguide`, dossier interne `/cdn-cgi/` non servi (404), polices woff2 servies, aucun débordement horizontal à 1280 px et 390 px, images produits carrées (ratio 1), aucun montant ni devise dans le texte, focus et fermeture Échap du menu fonctionnels, **axe-core WCAG 2.0/2.1/2.2 niveaux A et AA : 0 violation** (bureau, mobile, menu ouvert, accueil).

### Non encore vérifié / non concerné à cette étape
- Base Supabase, migrations SQL, RLS, authentification et tests d'isolation des prix et des demandes : étape 2.
- Les 12 pages publiques complètes et le catalogue branché : étape 3 (les liens du menu vers `/boutique`, `/faq`, etc. mènent pour l'instant à la page 404 Next.js par défaut, qui sera personnalisée à l'étape 3).
- Commandes, ordonnances R2, WhatsApp (étape 4), `/admin` (étape 5), PWA Serwist et Web Push (étape 6), hero 3D (étape 7).
- Scores Lighthouse mobiles (>= 85 performance / >= 95 accessibilité) et tests sur appareils physiques Android et iPhone : prévus à l'étape 8.
