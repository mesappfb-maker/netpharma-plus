# Créer le site d'un nouveau client (template NetPharma+)

Ce dépôt est le **socle réutilisable** (template white-label) des sites pharmacies livrés avec NetPharma+.
Le site actuel (`BELLA LAND & F PHARMA`, branche `BLF01`) est l'exemple de référence : même mécanisme,
seuls la marque, les visuels, le stockage et le catalogue changent.

Principe : **on ne modifie jamais ce dossier pour un client**. On le copie, puis on lance un seul outil
de configuration. Le mécanisme (boutique, sélection multi-produits, demande libre, suivi `D-xxxx`,
réponse privée, notifications, PWA, admin, liaison NetPharma+) reste identique et déjà testé.

## Ce qui change par client / ce qui ne change jamais

| Élément | Nouveau client | Modifié par |
| --- | --- | --- |
| Marque (nom, slogan, URL, branche) | `src/site.config.json` | `outils/nouveau-client.mjs` |
| Worker Cloudflare + nom du package | `wrangler.jsonc`, `package.json` | `outils/nouveau-client.mjs` |
| Cache PWA + page hors-ligne | `public/sw.js`, `public/offline.html` | `outils/nouveau-client.mjs` |
| Stockage dédié (KV) | identifiant du namespace `SITE_DATA` | `wrangler kv namespace create` puis l'outil |
| Logo, icônes, photos d'ambiance | fichiers listés à l'étape 4 | à remplacer à la main |
| Admin (coordonnées, horaires, WhatsApp, Hero, mise en avant) | KV du client | `/admin` du site |
| Catalogue produits | KV du client | NetPharma+ ou `outils/publier-catalogue.mjs` |
| Code, pages, règles, tests | — | **jamais** |

## Prérequis

- Node.js 24 et npm.
- Un compte Cloudflare connecté sur le poste (`npx wrangler login`, une fois).
- NetPharma+ installé sur le poste (base `C:\ProgramData\NetPharmaPlus\netpharma.db`, lue **uniquement par copie**).
- Le dossier template : `C:\Users\Administrateur\Documents\03_PROJETS_DEV\SITE OFFICINE`.

## Étape 1 — Copier le template

Copier le dossier vers un nouvel emplacement (ex. `C:\Users\Administrateur\Documents\03_PROJETS_DEV\SITE PHARMACIE X`)
**sans** `node_modules`, `.next`, `.open-next`, `.wrangler`, `coverage`, ni `.git`.

## Étape 2 — Créer le stockage du client

```bash
cd "<copie du template>"
npx wrangler kv namespace create SITE_DATA
```

Repérer l'identifiant à 32 caractères hexadécimaux affiché (`id: "..."`).
**Ne jamais réutiliser le KV d'un autre client** (données, demandes et admin sont dedans).

## Étape 3 — Configurer la marque

```bash
node outils/nouveau-client.mjs --nom "PHARMACIE X" --slug pharmacie-x \
  --branche BLF02 --kv-id <identifiant 32 hex> [--court "X PHARMA"] [--slogan "..."] [--domaine https://...]
```

- `--slug` : nom du worker (minuscules, chiffres, tirets). URL par défaut : `https://<slug>.mesappfb.workers.dev`.
- `--branche` : code de la branche NetPharma+ du client (ex. `BLF02`) ; c'est la seule branche dont le catalogue sera lu.
- L'outil refuse de réécrire un dossier déjà configuré sans `--forcer`, et affiche la suite à faire.

## Étape 4 — Remplacer les visuels (mêmes noms de fichiers)

| Fichier | Rôle |
| --- | --- |
| `public/brand/embleme.png` | Logo / emblème affiché dans l'en-tête et le pied de page |
| `public/icons/icon-192.png`, `icon-512.png`, `maskable-512.png`, `apple-touch-icon.png` | Icônes PWA |
| `src/app/icon.png` | Favicon |
| `public/ambiances/accueil.jpg` | Photo d'ambiance de l'accueil (hero, parallaxe) |
| `public/ambiances/comptoir.jpg` | Photo d'ambiance du comptoir (pages internes) |
| `public/produits/visuel-pharma.svg` | Visuel par défaut des produits venant de NetPharma+ |

Les photos `public/produits/*.jpg` ne servent qu'aux produits d'exemple du seed : elles peuvent rester
(elles sont purgées avec les exemples) ou être supprimées. Utiliser les vrais actifs du client, jamais des visuels inventés.

## Étape 5 — Vérifier et déployer

```bash
npm install
npm run test && npm run typecheck
npx wrangler login        # si ce n'est pas déjà fait
npm run deploy
```

Le site répond sur l'URL configurée (ex. `https://pharmacie-x.mesappfb.workers.dev`).

## Étape 6 — Première connexion admin (par le client ou avec lui)

Ouvrir `https://<site>/admin/connexion` : **aucun mot de passe par défaut**, le premier visiteur crée
le mot de passe administrateur. Ensuite : `Admin → Coordonnées` (adresse, horaires, téléphone, WhatsApp,
itinéraire, **latitude/longitude** pour activer le partage de position livraison), `Admin → Contenu`
(Hero, textes, CTA), `Admin → Produits` (publication, mise en avant, ordonnance obligatoire, visuel).

## Étape 7 — Clé de liaison

Dans `https://<site>/admin/liaison`, cliquer sur **« Générer la clé de liaison »** et la copier tout de suite
(elle n'est plus réaffichée en entier ; en générer une nouvelle invalide l'ancienne).
Ne jamais committer cette clé ni l'écrire dans le chat.

## Étape 8 — Publier le catalogue NetPharma+

Deux moyens équivalents (même payload, jamais de prix ni de stock) :

1. **Depuis NetPharma+** : `Commandes en ligne` → réglages de liaison (adresse du site + clé), puis synchronisation de la branche.
2. **En ligne de commande** :

```bash
copy outils\publier-catalogue\config.example.json outils\publier-catalogue\config.json
```

Renseigner `config.json` (`siteUrl`, `cle`, `branche`, `dbPath` si différent), puis :

```bash
node outils/publier-catalogue.mjs --dry-run    # prépare et compte, sans rien envoyer
node outils/publier-catalogue.mjs              # publie
```

Le script lit une **copie temporaire** de la base (aucune écriture sur la base live), n'envoie que
noms, catégories, DCI, dosage, forme et conditionnement, et verrouille automatiquement les catégories
réglementées (antibiotiques, psychotropes…). `config.json` est ignoré par git (contient la clé).

Au premier push réel :
- les **produits d'exemple** du seed (marqués « Exemple ») et leurs catégories orphelines sont retirés
  automatiquement ; un exemple que l'admin a décoché « Exemple » est conservé ;
- les produits **saisis à la main** dans l'admin ne sont jamais supprimés ;
- un produit d'une catégorie réglementée est créé en brouillon et n'apparaît jamais en boutique.

## Étape 9 — Contrôles finaux

- `/` , `/boutique`, `/demande`, `/suivi`, `/admin` s'affichent ; la boutique montre le catalogue réel (pas les exemples).
- Aucun prix, aucune devise, aucun mot « rupture » ou « indisponible » côté visiteur.
- Une demande de test aboutit, la réponse admin s'affiche dans `/suivi`.
- `Admin → Coordonnées` : renseigner latitude/longitude active le bloc « Partager ma position » du formulaire.

## Limites à connaître

- Un site = un worker Cloudflare = un KV = une branche NetPharma+ (pas de mutualisation entre clients).
- Les tests du template couvrent catalogue, demandes, admin, géolocalisation ; relancer `npm run test` après toute évolution du code du template (les corrections profitent ensuite aux copies suivantes, pas aux copies déjà livrées).
- Les demandes, photos d'ordonnance et positions partagées expirent automatiquement au bout de 15 jours.
