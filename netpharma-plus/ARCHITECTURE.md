# Architecture — NetPharma+

Document de référence. Toute décision qui s'écarte de la spécification initiale y est
justifiée explicitement (section [Écarts assumés](#écarts-assumés--et-justifications)).

---

## 1. Vue d'ensemble

NetPharma+ est une application de gestion de pharmacie **multi-branches** : un back-office
(catalogue, stocks, achats, caisse, clients, rapports, audit) et un point de vente conçus
pour fonctionner aussi **hors connexion**, puis se synchroniser.

```
┌─────────────────────────  Poste de vente (Windows / navigateur / PWA)  ─────────────────────────┐
│  React 19 + TypeScript + Vite + Tailwind v4        Service Worker (shell hors-ligne)             │
│  ├─ écran d'authentification + PIN                 IndexedDB `outbox` (écritures mises en file)  │
│  ├─ sélection de branche                           État réseau : online / offline / syncing      │
│  ├─ dashboard, POS, produits, stocks, caisse,                                                       │
│  │  clients, ventes, achats, rapports, paramètres                                                   │
│  └─ Tauri 2 (.exe Windows, même bundle web)                                                         │
└───────────────────────────────────────┬──────────────────────────────────────────────────────────┘
                                        │ HTTPS · Authorization: Bearer · X-Branch-Id
                                        ▼
┌────────────────────────────────  API Django / DRF  ─────────────────────────────────┐
│  13 apps métier · 45 modèles · 31 routers · 36 codes de permission                   │
│  couche de scope (entreprise/branche) → services métier → modèles → audit            │
│  JWT (access 15 min, refresh 7 j rotatif + blacklist) · throttling par scope         │
└──────┬──────────────────────────┬───────────────────────────┬───────────────────────┘
       │                          │                           │
       ▼                          ▼                           ▼
  PostgreSQL 16              Redis 7                    Celery worker
  (production)         (broker + cache + file           (sauvegardes, notifications,
                       de tâches)                       resynchronisations)
```

Le frontend ne contient **aucune règle métier de prix, de stock ou de solde** : il affiche
une estimation et le serveur recalcule tout. C'est un choix contractuel, pas une convention
de style (voir §6).

Le même code sert **deux montages**, et la caisse n'en connaît pas le numéro :

| Montage | API | Base | Livrable |
| --- | --- | --- | --- |
| **Local embarqué (livré, 1.0.1)** | Django congelé par PyInstaller, lancé par le shell Tauri, `127.0.0.1:8000-8007` | SQLite dans `C:\ProgramData\NetPharmaPlus` | `NetPharmaPlus-Setup-1.0.1.exe` |
| **Serveur loué (étape d'après)** | gunicorn derrière nginx, HTTPS | PostgreSQL | mêmes caisses, adresse saisie dans Paramètres |

La caisse découvre l'API à l'exécution (`server.json`, balayage de ports, `/health/`) plutôt
que de lire une URL compilée : c'est ce qui rend un `.exe` unique distribuable à tous les
clients, et ce qui fait qu'une coupure Internet ne ferme pas la boutique.

---

## 2. Stack retenue

| Couche | Choix | Version | Justification |
| --- | --- | --- | --- |
| API | Django + DRF | Django 6.1.2, DRF 3.18.3 | Exigé par la spécification ; migrations, ORM relationnel solide pour du commercial, écosystème auth/permissions. |
| Auth | djangorestframework-simplejwt | 5.5.1 | JWT courts + refresh rotatif, blacklist à la rotation. |
| Filtres / schéma | django-filter, drf-spectacular | 26.2 / 0.30.0 | Recherche, tri, filtres déclaratifs ; OpenAPI 3 généré (`docs/openapi.yaml`, `/api/schema/`, `/api/docs/`). |
| Base | PostgreSQL 16 (prod) · SQLite (développement local) | — | Voir écarts §9. |
| Tâches | Celery + Redis | 5.6.3 / 8.1.0 | Sauvegardes, notifications, recalculs lourds hors chemin de requête. |
| Hash passwords | Argon2 (`PASSWORD_HASHERS[0]`), BCrypt et PBKDF2 en repli | argon2-cffi 25.1.0 | Exigence de la spécification ; la liste ordonnée permet une migration transparente des hashs. |
| Frontend | React + TypeScript + Vite | React 19.2, TS 6.0, Vite 8.3 | Exigé. TS en `strict` + `noUnusedLocals` + `noUnusedParameters`. |
| Style | Tailwind CSS v4 | 4.3.3 | Plugin `@tailwindcss/vite`, zéro postcss.config. |
| Routing | react-router-dom v7, `HashRouter` | 7.18.4 | HashRouter = le bundle `file://` de Tauri et le PWA installable fonctionnent sans réécriture serveur. |
| Desktop | Tauri 2 | installateur NSIS produit et validé | Binaire ~10 Mo contre ~200 Mo pour Electron, accès direct WebView natif pour l'impression. |
| Lint | oxlint | 1.81.0 | Rapide, déjà présent ; `tsc -b` reste la vraie porte de validation. |

---

## 3. Structure du dépôt

```
backend/
  config/            settings/{base,development,production,test}.py, urls.py, wsgi.py, asgi.py, celery.py
  core/              modèles transverses (devise, taux de change, SystemSetting), scope branche,
                     mixins audités, pagination, permissions, module_catalog, permission_codes,
                     logging JsonFormatter, management/commands/{seed_demo,smoke_api}.py
  accounts/          User, Role, Permission, PIN, LoginLog, réinitialisation de mot de passe
  companies/         Entreprise + TaxTemplate
  branches/          Branche, modules activés, type d'activité, devise effective
  products/          Category, Product, ProductVariant, ProductAttribute, import CSV, scan
  inventory/         Stock, StockMovement, ajustements, inventaire initial, évaluation, alertes
  transfers/         StockTransfer + lignes, cycle demandé → expédié → reçu / annulé
  purchases/         Supplier, PurchaseOrder + lignes, réception (totale ou partielle)
  customers/         Customer, CreditMovement, LoyaltyEntry, crédit client et fidélité
  sales/             Sale, SaleLine, Payment, PaymentMethod, PendingBasket, SaleReturn + lignes,
                     ticket ESC/POS, idempotence
  cash/              CashRegister, CashSession, CashMovement, Expense, rapport de clôture
  licensing/         License (clé, sièges, échéance), Activation (empreinte poste),
                     activate/heartbeat publics throttlés, create_license
  audit/             AuditLog + AuditContextMiddleware
  docs/openapi.yaml  Schéma généré

frontend/
  src/api/           client.ts (fetch, refresh, file d'attente), session.ts, resources.ts,
                     types.ts, offline.ts (IndexedDB), useAsync.ts
  src/desktop/       licensing.ts (activation, heartbeat, grâce hors-ligne), ActivationGate.tsx
  src/components/    ui.tsx (primitives + Table + Modal + icônes), Charts.tsx, AppShell.tsx
  src/lib/format.ts  num/money/qty, formats de date — gestion des Decimal « string »
  src/pages/         Login, PinLock, BranchSelect, Dashboard, Pos, Products, Stock, Cash,
                     Customers, Sales, Purchasing, Reports, Settings
  public/            manifest.webmanifest, sw.js, icônes
  src-tauri/         tauri.conf.json, capabilities/, src/main.rs

docs/                TESTS_LOCAUX.md, HORS_LIGNE_ET_DESKTOP.md, PRODUCTION.md
ops/                 pg-backup.sh, pg-restore.sh
Dockerfile · docker-compose.yml · .env.example
```

---

## 4. Modèle multi-tenant et portée des données

```
Company (1) ──< Branch (N) ──< Stock / Sale / CashSession / PurchaseOrder / StockTransfer
                Branch (N) >── User (via Role + affectations de branche)
```

- **Toute ligne métier est rattachée à une branche** (ou à une entreprise quand elle est
  transverse : devise, rôle, utilisateur).
- L'API résout la branche active via l'en-tête `X-Branch-Id`, contrôlée par
  `core/branch_scope.resolve_active_branch()` : une branche demandée qui ne fait pas partie
  des droits de l'utilisateur est **refusée**, pas ignorée (`ScopedDataAccess`).
- `ScopedQuerysetMixin` applique `get_allowed_branch_ids()` / `get_allowed_company_ids()` à
  chaque queryset de viewset. Il n'existe pas de route « globale » non contrôlée.
- Les **modules activés** (`Branch.enabled_modules`, catalogue `core/module_catalog.py`,
  22 modules) filtrent à la fois le menu et l'accès aux endpoints concernés.

## 5. Permissions

- 36 codes (lecture/écriture séparées : `product.view` ≠ `product.manage`,
  `sale.view` / `sale.create` / `sale.void`, `cash.view` / `cash.manage` / `cash.close`,
  `stock.adjust`, `transfer.manage`, `credit.manage`, `loyalty.manage`, `return.manage`,
  `purchase.manage`, `supplier.manage`, `report.view`, `audit.view`, `settings.manage`,
  `user.manage`, `role.manage`, `backup.manage`, `discount.apply`, `product.import`…).
- Modèle `Role` → `Permission`, affecté aux utilisateurs ; `is_super_admin` court-circuite.
- Contrôlé **côté serveur sur chaque endpoint** par `RolePermission`, jamais par le seul
  masquage UI. Le frontend masque (`session.can(...)`) pour l'ergonomie, le serveur refuse
  pour la sécurité — les deux sont indépendants et volontairement redondants.

> **Granularité vérifiée par test** : les `@action(detail=True, required_permissions=…)` sont
> bien effectifs. Django `View.as_view()` passe les kwargs de l'action en **attributs
> d'instance**, qui écrasent donc la carte `required_permissions` du viewset : `customers/{id}/
> repay/` et `customers/{id}/credit/` exigent `credit.manage`, `customers/{id}/loyalty/` exige
> `loyalty.manage`, et non le simple `customer.manage`. Deux tests le verrouillent
> (`core/tests.py`) : refus 403 avec `customer.manage` seul, puis autorisation dès que
> `credit.manage` est ajouté au rôle. Une action déclarée `methods=['get']` **sans**
> `required_permissions` retombe sur la carte du viewset (`customer.view` pour les débiteurs),
> ce qui est le comportement attendu : aucune action n'est un blanc-seing.

## 6. Contrat API et règles métier côté serveur

- **Montants et quantités voyagent en chaînes `Decimal`** (`"1200.00"`), jamais en floats :
  `MONETARY_DECIMAL_PLACES = 2`, `MONETARY_MAX_DIGITS = 12`, quantités 14,3. Le frontend
  convertit à l'affichage via `num()` et n'arrondit jamais pour une valeur envoyée.
- Le **checkout** (`POST /sales/`) recalcule tout : prix unitaires depuis les variantes,
  remises plafonnées, TVA par taxe template, arrondi fiscal, points de fidélité
  (1 point = 10 FCFA, 500 FCFA d'achat = 1 point), et refuse si :
  - la somme des paiements ≠ total exact (trop → « dépassent le total », pas assez → « solde impayé ») ;
  - un paiement espèces a `tendered < amount` ;
  - un `mobile_money` n'a pas de `reference` ;
  - un paiement `credit` n'a pas de client ;
  - une remise absorbe la totalité du panier ;
  - une ligne est remisée sans `sale.discount`.
- **Stock** : toute sortie passe par `inventory.services.apply_movement()` qui écrit un
  `StockMovement` (journal immuable) et met à jour la ligne de stock. Une vente sous zéro
  exige la permission `stock.allow_negative` **et** une catégorie qui l'autorise.
- **Idempotence** : `idempotency_key` sur la vente et les ajustements ; un doublon renvoie
  le mouvement déjà enregistré (`DuplicateMovement`) au lieu d'exécuter deux fois.
- **Suppression logique** : les données commerciales ne sont jamais effacées physiquement —
  statuts `archived` / `inactive` / `voided` / `cancelled`. Un `DELETE` de produit archive ;
  un `DELETE` de vente l'annule (`void`) avec motif d'audit ; les transferts et commandes
  s'annulent plutôt que de disparaître.
- Pagination par défaut 25, `page_size=100` demandé par la couche `list()` côté frontend.
- Erreurs normalisées : `{error: {code, message, details}}` en français, avec `fieldErrors`
  côté client (`ApiError`).

## 7. Frontend

- **Couche réseau** (`src/api/client.ts`) : jeton Bearer + `X-Branch-Id`, re-validation du
  session en vol unique sur 401 (un seul refresh, les requêtes en attente sont rejouées),
  mise en file des `POST` métier dans IndexedDB quand le réseau est absent, machine à états
  `online | offline | syncing | error` exposée à toute l'UI (`useApp().net`).
- **Session** (`src/api/session.ts`) : accès/refresh/profil/branche dans `localStorage`
  (choix assumé pour un poste partagé, voir §9), `can()` pour le gating UI, déconnexion qui
  purge le cache API du service worker.
- **Primitives** (`src/components/ui.tsx`) : une seule famille de composants — `Card`,
  `Button`, `Badge`, `Field`, `Input`, `Select`, `Stat`, `Empty`, `Skeleton`, `ErrorState`,
  `Table<T>`, `Modal`, `ConfirmDialog`, `Toggle`, jeu d'icônes SVG inline. Chaque écran
  métier respecte la même grille : en-tête + filtres, table paginée, états vide/chargement/
  erreur, confirmation avant toute action destructive.
- **Graphiques** (`src/components/Charts.tsx`) : SVG pur, sans dépendance de librairie de
  charts (poids du bundle et PWA hors-ligne).

## 8. Hors-ligne, PWA et desktop

Quatre couches distinctes, détaillées dans `docs/HORS_LIGNE_ET_DESKTOP.md` :

1. **Service Worker** (`public/sw.js`) : shell pré-caché, navigation en réseau-d'abord avec
   repli `index.html`, assets hachés en stale-while-revalidate, `GET /api/v1` en
   réseau-d'abord vers un cache « dernière valeur connue » (un `502/503/504` de passerelle
   est traité comme backend injoignable), photos `/media/…` en cache d'abord dès la première
   consultation, et réponse 504 `{code:"offline"}` quand rien n'est disponible. Les `POST`
   ne sont **jamais** interceptés par le SW. Ce cache ne couvre **que l'origine de l'app** :
   dans le `.exe`, la caisse est servie par `tauri://localhost` et l'API par `127.0.0.1:8001`,
   donc le SW ne voit jamais ces réponses — d'où la couche 3.
2. **Outbox + cache de lecture IndexedDB** (`src/api/offline.ts`) : les écritures métier (vente)
   sont files, horodatées, déduppliquées par `dedupeKey`, puis rejouées **dans l'ordre** par
   `sync()`, avec quarantaine après `MAX_ATTEMPTS` plutôt qu'un arrêt de toute la file. Le store
   `reads` garde une copie du socle d'encaissement (produits, catégories, variantes, stocks,
   clients, séance, réglages) resservie serveur injoignable ; `purgeApiCache()` le vide à la
   déconnexion.
3. **Journal disque de la file** (`mirror()` / `unmirror()` / `catchUpJournal()`) : chaque écriture
   en attente est dupliquée dans `C:\ProgramData\NetPharmaPlus\outbox\` dès que le moteur local
   est joignable, et retirée quand elle est partie. IndexedDB reste un **tampon**, l'historique
   vit dans la base serveur.
4. **Tauri** (`frontend/src-tauri/`) : même bundle web dans une WebView native, fenêtre 1360×860,
   plugin single-instance, commande `machine_id` (MachineGuid Windows) et **aucune** capacité `fs`
   ni `shell` : le poste n'écrit sur le disque que par le cache du navigateur et par l'API HTTP du
   moteur local. La CSP laisse `http:` et `https:` ouverts dans `connect-src` et `img-src` parce
   que l'adresse du serveur est découverte à l'exécution (port 8000-8007, IP d'un autre poste du
   réseau, futur VPS HTTPS) et qu'une allowlist fixe casserait ces trois montages — c'est le
   contrôle d'identité `/health/` qui joue le rôle de garde-fou, pas la liste d'origines.
5. **Serveur local congelé** (`backend/netpharma-serveur.spec`, `backend/desktop_server.py`) :
   Django + SQLite + dépendances dans un dossier PyInstaller **onedir**, lancé et coupé par le
   shell Tauri, port dynamique publié dans `server.json`, écoute `127.0.0.1` par défaut. Le client
   n'installe ni Python ni Node et n'ouvre jamais de terminal.
6. **Licence par poste** (`backend/licensing/` + `frontend/src/desktop/`) : au premier
   lancement d'une caisse, un écran d'activation demande la clé `NPHA-…` ; le poste
   s'enregistre par empreinte matérielle (un siège par machine, réinstallation comprise) et
   reçoit un jeton signé (`TimestampSigner`, validité 30 jours) qui prouve sa grâce
   hors-ligne et sert de credential au heartbeat. Le serveur reste la seule autorité :
   suspension, révocation, échéance et plafond de sièges sont revérifiés à chaque
   renouvellement, et le refus reverrouille la caisse. Tout est journalisé (`LICENSE`,
   `LICENSE_REFUSED`). Hors desktop (`isDesktop()`), l'écran n'apparaît pas : le web et la
   PWA passent directement par la connexion classique.

## 9. Écarts assumés — et justifications

La règle imposée est « ne remplace pas la stack sans justification écrite ici ». Voici les
écarts, tous dictés par l'environnement d'exécution ou par une contrainte d'exploitation,
aucun par goût.

| Écart | Impact | Justification | Repli prévu |
| --- | --- | --- | --- |
| **SQLite** (développement, tests **et** montage local livré : `C:\ProgramData\NetPharmaPlus\netpharma.db`) au lieu de PostgreSQL. | Concurrency limitée, pas de `SELECT … FOR UPDATE` réel, types de date moins stricts. | Pour un poste unique, SQLite supprime un serveur à installer, à sauvegarder et à surveiller chez un client qui n'a ni équipe technique ni budget d'hébergement — et survit à une coupure Internet. `DATABASE_URL` est lu par `env.db()` : passer à `postgres://…` ne demande aucune modification de code ni de migration. | Multi-boutiques : **centraliser la base sur un serveur loué**, une base commune — pas une base par boutique. `docker-compose.yml` fournit PostgreSQL 16 ; `config/settings/production.py` le suppose (HSTS, SSL redirect). Tant que les écritures restent mono-poste, rien ne presse. |
| **`.exe` Windows** | Écart **levé** le 14/10/2026 (chaîne Rust + MSVC installée) puis dépassé : au 20/10/2026, l'installateur unique `NetPharmaPlus-Setup-1.0.0.exe` embarque aussi le serveur (preuves §10). Reste à valider sur une machine client vierge. | — | Procédure de build dans `docs/PRODUCTION.md` §4. |
| **`localStorage` pour les jetons** au lieu d'un cookie httpOnly. | Un XSS stocké pourrait exfiltrer le refresh token. | L'API est purement Bearer (sans cookie de session) et doit fonctionner hors-ligne, en PWA installée et dans Tauri, sur des origines variables (`tauri://localhost`, `file://`). Un cookie httpOnly n'est pas transportable dans ces contextes. | Mitigations en place : CSP, `X_FRAME_OPTIONS=DENY`, `SECURE_CONTENT_TYPE_NOSNIFF`, refresh rotatif + blacklist, rotation de secret, throttling. À réévaluer si un déploiement strictement same-origin en HTTPS est retenu. |
| **CSP `connect-src`/`img-src` ouverts aux schémas `http:` et `https:`** au lieu d'une liste d'hôtes. | La WebView peut parler à n'importe quelle URL ; un jeton partrait vers un hôte malveillant si une faille XSS existait par ailleurs. | Le port du moteur local change tout seul (8000-8007), le serveur peut être l'IP d'un autre poste du réseau, et le VPS n'existe pas encore : aucune liste fixe ne couvre les trois montages sans casser la caisse. | Revenir à une allowlist par montage (`http://127.0.0.1:*` + le domaine du client) dès que le VPS est en service, avec `PRODUCTION.md` §4.2. |
| **Aucune dépendance à un hébergement gratuit** | — | Choix d'exploitation : une caisse ne doit pas s'arrêter parce qu'un crédit d'essai ou un plan gratuit tombe. Le livrable 1.0.1 fonctionne réseau coupé, Internet compris. | Louer un VPS (4-6 €/mois) quand les boutiques seront plusieurs : domaine, **HTTPS obligatoire**, PostgreSQL si écritures simultanées, sauvegardes hors site, admin protégé. |

Autre renoncement, dicté par le montage desktop : **l'API locale ouvre CORS sans liste
d'origines** (`CORS_ALLOW_ALL_ORIGINS` dans `config/settings/local.py`). La caisse tourne sur
`tauri://localhost`, appelle `http://127.0.0.1:<port>` et n'utilise **aucun cookie de session**
(jetons en `localStorage`, `CORS_ALLOW_CREDENTIALS` reste faux) : une allowlist d'origines ne
protège rien ici, alors qu'un port dynamique et une IP de réseau local variable imposent de
l'assouplir. Le garde-fou retenu est applicatif : contrôle d'identité `/health/` avant toute
écriture (§8). Le montage serveur loué, lui, garde `CORS_ALLOWED_ORIGINS` strict.

## 10. Preuves et limites

Ce qui a été **exécuté et vérifié** sur ce poste :

- `pytest` backend : **231 tests** verts (authentification, scope, permissions et granularité
  d'action, catalogue, stock, transferts, achats, clients/crédit/fidélité,
  ventes/encaissement/retours, recherche par référence client, caisse, licences — activation,
  sièges, jeton expiré, heartbeat, révocation, journalisation des refus — et
  sauvegarde/restauration de la base).
- `npx tsc -b` frontend : zéro erreur (strict mode), build Vite produit (`dist/`, 54 modules).
- **Serveur congelé exécuté tel qu'emballé dans l'installeur** (`packaging\staging\netpharma-serveur`,
  PyInstaller onedir) sur un poste simulé neuf — dossier de données vide, port 8005, **55 contrôles
  passés, zéro échec** : migration faite, sauvegarde du jour créée au démarrage
  (`sauvegarde-2026-10-20-21h27.zip`), `server.json` publié (`product`, `version`
  `1.0.0`, port, pid, base), `/api/v1/health/` répond `{"status":"ok","product":"netpharma-pos",
  "edition":"local","configured":false}`, assistant → catalogue → code-barres → caisse → vente →
  **ticket papier à l'heure de la succursale** (14:29 Kinshasa pour un `occurred_at` 13:29 UTC,
  fuseau repris dans le payload que la facture écran utilise) → 590 octets ESC/POS → idempotence →
  licences → sauvegarde/restauration dans les deux sens → journal `outbox/` écrit, listé, effacé.
- Installateur desktop 0.1.0 (2,35 Mo) puis 0.2.x : compilés, installés par utilisateur et
  **activés pour de vrai** sur ce poste (1 siège consommé sur 5) ; relance → connexion directe
  (heartbeat silencieux), connexion caissier → tableau de bord avec les données réelles de l'API.
  Le préflight CORS du desktop (`http://tauri.localhost`, en-tête `X-Branch-Id`) a été vérifié en
  conditions réelles.
- Hors-ligne déroulé dans le navigateur (`vite preview`, backend coupé) puis **dans la caisse** :
  bandeau du bas, catalogue et séance relus depuis IndexedDB, encaissement espèces mis en file
  avec `idempotency_key`, copie dans `outbox/` au retour du moteur, puis `sent: 1`, file vidée et
  vente en base avec `source='offline'`, `occurred_at` 16:25 distinct de `created_at` 16:31.
- Port 8000 réoccupé par un logiciel tiers : le moteur publie 8001 et la caisse retrouve seule ce
  port. Une adresse de serveur tiers saisie dans Paramètres : test refusé, application refusée,
  et — forcée dans le stockage — bandeau rouge en haut, encaissement suspendu, file gelée.
- Sauvegarde du jour, forçage manuel, restauration d'une archive puis de l'archive
  `…-avant-restauration.zip` : ventes revenues à l'identique, aucun `*.restore.db` orphelin.
- `manage.py seed_demo --reset` (jeu de démonstration de **développement**, jamais sur une base
  client) : entreprise, 4 branches, 5 utilisateurs, 12 produits et leurs visuels, 21 ventes sur
  7 jours, clients, caisses, fournisseurs, commandes, transferts.

Ce qui **ne peut pas** être affirmé ici :

- `docker compose up` jamais lancé (Docker absent) : Dockerfile, nginx.conf et les scripts
  `ops/*.sh` sont écrits mais non exécutés — le montage serveur loué est documenté
  (`docs/PRODUCTION.md` §1-§3) mais pas déroulée sur un vrai serveur.
- L'installeur est validé **à la fabrication et sur ce poste** (compilation NSIS hors-ligne,
  installation, activation, relance, connexion, mise à jour par-dessus) : rien d'automatisé sur
  SmartScreen, la désinstallation, ni le premier lancement sur une machine cliente vierge sans
  WebView2.
- Le **ticket papier et la facture** suivent le fuseau de la succursale ; les tableaux (Ventes,
  Inventaire, Sauvegardes) affichent l'heure de l'ordinateur. Un poste dont l'horloge Windows est
  mal réglée garde donc un papier juste et des listes décalées — c'est le réglage Windows qu'on
  corrige, pas le code.
- Aucun test **Vitest/RTL ni Playwright** : la spec les exige, ils restent à écrire.

## 11. Backlog structurant

Ordonné par risque, du plus dangereux au plus cosmétique :

1. **Tests frontend** — Vitest + RTL sur `client.ts` (refresh, file d'attente, contrôle
   d'identité), `session.ts`, `format.ts`, et les parcours POS ; Playwright sur login → PIN →
   vente. C'est le seul point de la spec qui reste **sans automatisation** : tout le reste
   de cette liste est du fonctionnel manquant, pas de la qualité.
2. **Impression thermique native** — le backend fournit les octets ESC/POS
   (`GET /api/v1/sales/{id}/ticket/` → `escpos_base64`), l'UI les télécharge encore en fichier
   texte ; WebUSB ou plugin sériel Tauri reste à écrire, sinon la caisse imprime par Excel.
3. **Centralisation multi-boutiques** — 4 boutiques : une **seule base** sur un serveur loué,
   pas une base par boutique. Attendre d'avoir les écritures simultanées (donc PostgreSQL,
   HTTPS, domaine, sauvegardes hors site, admin protégé) ; `docs/PRODUCTION.md` §1-§3 est déjà
   écrit pour ce jour-là.
4. **`Customer.total_spent` / `last_purchase_at`** — jamais mis à jour par le service de vente.
5. **Lots et péremption** de bout en bout (réception, caisse FEFO, alertes) ; **vente au poids
   et services** réellement utilisables ; **documents** (proforma, bon de livraison, reçu de
   remboursement) ; **rapports** par caissier, bénéfice réalisé, export PDF.
6. **Export CSV** — route serveur présente mais renderer non enregistré (406) ; l'UI génère
   le CSV côté client en attendant.
7. **Réception partielle de transfert** — le backend l'accepte (`{line, quantity}`), l'UI ne
   propose que la réception complète.
8. **Modules sans UI** : promotions, notifications, TVA éditable depuis l'interface.
   *(Sauvegardes : l'UI existe — **Paramètres → Réseau & sauvegardes**, liste, forçage, restauration.)*
9. **Signature de code du `.exe`** — sans certificat, SmartScreen avertit à l'installation chez
   le client ; l'empreinte SHA-256 de l'installeur est livrée avec (`INSTALLEUR-SHA256.txt`) en
   attendant, et le montage est décrit dans `docs/PRODUCTION.md` §4.
