# Site Officine — template de site pharmacie pour NetPharma+

Socle white-label (Next.js + Cloudflare Workers) pour publier le site vitrine et la boutique
« demande de prix » d'une pharmacie cliente de NetPharma+. Le site actuel **BELLA LAND & F PHARMA**
(branche `BLF01`, `https://bellalandpharma.mesappfb.workers.dev`) est l'exemple de référence.

Pour créer le site d'un nouveau client sans toucher au mécanisme, suivre
**[docs/SITE-CLIENT-PROCESSUS.md](docs/SITE-CLIENT-PROCESSUS.md)**.

## Fonctionnalités

- **Visiteur** : accueil (hero administrable, parallaxe), boutique alimentée par le catalogue NetPharma+ de la branche du client, fiche produit, sélection multi-produits + demande libre, partage de position facultatif pour la livraison (si la pharmacie a renseigné ses coordonnées GPS), `/suivi` personnel par numéro `D-xxxx` + téléphone, compte client facultatif (`/inscription`, `/connexion`, `/mon-compte` : profil + suivi de ses demandes, formulaire de demande prérempli), PWA installable, aucun prix, aucune devise. La demande reste possible sans compte (téléphone obligatoire, e-mail facultatif).
- **Admin** (`/admin/connexion`, mot de passe créé à la première visite) : demandes et réponses privées (alerte sonore, Notification, Web Push), produits (publication, mise en avant, ordonnance obligatoire + photo, visuel), catégories, contenu (Hero, CTA), coordonnées/horaires/itinéraire/GPS, clé de liaison NetPharma+.
- **NetPharma+** : push du catalogue d'une branche (noms, catégories, DCI, dosage, forme, conditionnement — jamais de prix ni de stock), catégories réglementées verrouillées automatiquement.
- **Données** : KV Cloudflare par client, demandes/ordonnances/positions supprimées automatiquement après 15 jours.

## Stack

Next.js 16.5.3 (build Webpack), React 19.3.1, TypeScript strict (`noUncheckedIndexedAccess`),
Zod 4, Vitest 4 + Testing Library, ESLint 9, `@opennextjs/cloudflare` 1.21.2, Wrangler 4, Node.js 24.

## Installation et scripts

```bash
npm install
npm run dev        # http://localhost:3000
npm run test       # Vitest
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit
npm run deploy     # build OpenNext + déploiement Cloudflare Workers
```

Ne jamais committer `.dev.vars`, `.env*`, `.wrangler/`, ni `outils/publier-catalogue/config.json`
(contient la clé de liaison).

## Outils

| Fichier | Rôle |
| --- | --- |
| `outils/nouveau-client.mjs` | Configure une copie du template pour un nouveau client (marque, worker, KV, PWA). |
| `outils/publier-catalogue.mjs` | Lit une branche NetPharma+ via une copie temporaire de la base et pousse le catalogue vers le site (`--dry-run` disponible). |
| `outils/publier-catalogue.cmd` | Raccourci Windows du script précédent. |

## Structure

```text
src/
  site.config.json          # Marque du client (nom, slug, URL, branche NetPharma+) — modifié par l'outil
  app/
    (site)/                 # Pages publiques : accueil, boutique, produit, demande, suivi, faq, à propos, contact…
    admin/                  # Back-office : demandes, produits, catégories, contenu, coordonnées, liaison
    api/                    # Demandes, suivi, liaison NetPharma+, push, SSE
    styleguide/             # Guide de style interne
    manifest.ts             # Manifest PWA
  components/               # Header, Footer, DemandeForm, ProductCard, MobileMenu…
  lib/site/                 # Types Zod, seed, store KV, catalogue, règles, géolocalisation, push, auth
public/
  brand/, icons/, ambiances/, produits/   # Visuels du client (mêmes noms pour un nouveau client)
  sw.js, offline.html, _headers         # Service worker, page hors-ligne, en-têtes
outils/                     # Outils de configuration client et de publication du catalogue
docs/SITE-CLIENT-PROCESSUS.md
```

## Règles non négociables

1. **Aucun prix public** : ni prix, ni devise, ni stock, ni « rupture » côté visiteur ; la réponse est privée dans `/suivi`.
2. **Actifs fournis, jamais inventés** : logo et photos viennent du client ; remplacer les fichiers du template.
3. **Catégories réglementées** (antibiotiques, psychotropes, médicaments) : verrouillées, jamais publiées.
4. **Téléphone obligatoire** normalisé `+243` ; e-mail facultatif ; consentement explicite. Le compte client (téléphone + mot de passe haché PBKDF2) est facultatif et ne bloque jamais une demande.
5. **Confidentialité** : partage de position toujours facultatif et expliqué ; suppression automatique sous 15 jours.
6. **Un client = un worker = un KV = une branche NetPharma+**.
