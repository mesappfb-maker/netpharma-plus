# Changelog

Toutes les modifications notables du projet NetPharma+.
Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/), versionnement sémantique.

## [1.1.4] - 2027-01-01

**Correctifs de finition 1.1.3 : rapports, caisse, QR, sécurité et mise à jour (version 3 segments pour être vue par les postes 1.1.3).**

### Ajouté

- **Alerte stock négatif** dans le rapport journalier et le rapport mensuel : nombre de références, valeur au coût, liste SKU/produit/branche/quantité et bouton **Corriger** direct (comptage physique) pour régulariser.
- **Vérification publique du QR** : le QR utilise en priorité le site internet de la pharmacie réglé dans Paramètres → Général (sinon l'adresse réseau publiée Wi-Fi/Tailscale au lieu de `127.0.0.1`), et l'API publique de vérification est exemptée du verrou de licence.
- **Correction directe** d'un stock négatif depuis l'alerte du rapport (permission `stock.adjust`).

### Corrigé

- **Ventes** : blocage serveur et caisse de toute vente qui rendrait un stock suivi négatif ; les services et produits sans suivi restent vendables.
- **Rapports** : prise en compte des stocks négatifs dans la clôture et le coût des marchandises vendues (plus de bénéfice faussé), suppression des messages d'écart de coût trop confus, libellés « coût d'achat » explicites.
- **Prix** : blocage des lettres/symboles et des formats invalides à la saisie, message clair sans casser l'écran.
- **Sécurité (red team)** : plus de verrouillage des gérants par un mauvais PIN de remise ; réinitialisation du mot de passe propriétaire par PIN limitée au poste local ; protection des médias privés contre `logos/../depenses/...` ; mot de passe retiré des URL (`DELETE` en corps JSON) ; throttling des actions sensibles ; garde taille avant décodage base64 des ordonnances.
- **Installateur** : nettoyage automatique des anciennes copies `.prev-*` / `.old-*` / `.mixte-*` et des anciens installeurs téléchargés ; support des versions à quatre segments (`1.1.4`) et numéro de version Windows à quatre champs.
- **Téléchargement des mises à jour** : reprise automatique après coupure réseau (`Range` HTTP), jusqu'à 8 tentatives, fichier partiel conservé pour reprendre au clic suivant, vérification SHA-256 complète avant activation.
- **Installeur allégé** : le paquet 1.1.4 (47 Mo) n'embarque plus le runtime WebView2 (204 Mo), déjà présent sur Windows 10/11 et les postes mis à jour depuis 1.1.3.
- **Version** : `1.1.4` dans le produit, les réglages et l'OpenAPI ; Tauri/Cargo/package restent en `1.1.3`.

## [1.1.3.0] - 2026-12-31

**Version intermédiaire de finition 1.1.3 : import des entrées, rapport journalier par plage de dates, tableau de bord par caissier et droits de prix du gérant.**

### Ajouté

- **Rapport journalier par période** : le gérant choisit une date de début (« Du ») et une date de fin (« Au ») — par exemple du 10 au 20 décembre — ou reste sur une seule journée. Le serveur agrège les ventes, entrées, retours et dépenses de la plage et calcule le stock d'ouverture au début et le stock de clôture à la fin. Endpoint : `GET /api/v1/reports/journalier/?debut=AAAA-MM-JJ&fin=AAAA-MM-JJ` (l'ancien paramètre `date` reste accepté).
- **Lecture claire du stock au prix de vente** : le rapport journalier affiche désormais, en plus du coût comptable, la valeur au prix de vente décomposée en « coût d'achat + marge potentielle » au début et à la fin de la période (ex. 5 unités à 3 000 FC achetées 2 000 FC : 15 000 FC au départ = coût 10 000 FC + marge 5 000 FC ; après vente d'une unité : 12 000 FC restant = coût 8 000 FC + marge 4 000 FC).
- **Tableau de bord par caissier** : un caissier ne voit que ses propres ventes du jour (montant, nombre de tickets, articles vendus et liste des produits vendus) ; le gérant voit le total de la branche (ex. 13 tickets) avec la ventilation par caissier (4 / 6 / 3) et les montants. Rafraîchissement automatique au retour sur la fenêtre et toutes les 30 secondes.
- **Prix modifiables directement par le gérant** : le rôle `manager` reçoit la permission `product.price` (migration `accounts.0014` pour les rôles déjà en place). Dans Produits, le gérant modifie d'un clic le **prix de vente** et le **prix d'achat** directement sur la ligne, au format Excel.
- **Bouton « Importer une fiche » (`.npentree`)** remis en avant sur la page Entrées de stock, en complément du circuit d'import/export déjà livré.

### Corrigé

- **Onglets et actions inutiles masqués au caissier** : les onglets Ajustements, Archives mensuelles, Lots & péremption et Transferts de la page Stock ne s'affichent plus sans la permission correspondante ; le bouton « Remise ligne » de la caisse disparaît sans `sale.discount` ; les boutons de modification de prix restent réservés aux profils ayant `product.price`.
- **Compteurs statiques du tableau de bord** : pour un caissier, « Produits actifs » et « Variantes » (qui ne diminuent pas après une vente) sont remplacés par ses ventes réelles du jour et les produits qu'il a vendus.
- **Mises à jour** : le numéro de version accepte quatre segments (`1.1.3.0`) sans casser la comparaison avec les versions `1.1.3` ou `1.2.0`.
- **Version et documentation** : produit, réglages et OpenAPI en `1.1.3.0` ; les clés de licence signées 1.1.4 restent en préparation et le fonctionnement de licence 1.1.3 est conservé dans cette version intermédiaire.

## [1.1.3] - 2026-12-30

**Affichage FC/$ au choix, montants au format facture Excel, garde-fous de saisie des prix et aperçu des commandes en ligne.**
Aucune migration de schéma : produits, ventes, licences et réglages existants sont conservés.

### Ajouté

- **Bascule FC / $ à l'écran** : le menu du haut affiche les montants en francs (équivalent $ en petit) ou en dollars (montant réel en FC en dessous) ; le choix est mémorisé sur le poste, les données restent enregistrées en FC. Le taux du jour (`1 USD = ... CDF`) est relu au retour sur la fenêtre et toutes les 5 minutes ; un compte avec `settings.manage` peut le modifier depuis la barre du haut, avec 8 décimales conservées.
- **Montants au format facture Excel, de bout en bout** : milliers par virgule et décimales par point (`1,000`, `26,016,728`, `8,554.00`) pour l'affichage (`money`, `qty`), le rapport mensuel (écran, PDF, XLSX), les tickets, factures, bons et exports ; les quantités gardent jusqu'à 3 décimales (`0.500`) et les taux de change jusqu'à 8 décimales. La saisie (`parseDecimalInput` côté écran, `LocalDecimalField` côté API et imports CSV) suit une seule grammaire : `13,800` = 13 800, `0,500` = 0,5 (jamais 500), `1.234` = 1,234 pour une quantité mais refusé pour un montant à 2 décimales ; les écritures ambiguës comme `1 500,000` sont refusées au lieu d'être devinées.
- **Aide à la conversion $ → FC** dans les entrées, commandes fournisseur et création de produit : la case de prix reste en FC, le bouton « Mettre dans la case » y reporte le montant converti.
- **Alerte d'écart de prix** avant enregistrement d'une entrée, d'un bon de commande ou d'un prix forcé : confirmation explicite au-delà de 3 fois le prix habituel ou en dessous du tiers.
- **Rapport mensuel** : phrases d'analyse recomposées avec les montants dans la devise d'affichage ; valorisation du stock par branche active dans Stock et Rapports ; résumé des produits des bons de commande (3 premiers + « + N autres »).
- **Rapport journalier du gérant** : nouvel écran « Rapport journalier » (`/app/rapport-journalier`) et endpoint `GET /api/v1/reports/journalier/?date=AAAA-MM-JJ&branche=`. Une seule journée dans le fuseau du magasin : ventes de la caisse `occurred_at` du jour hors tickets annulés, stock d'ouverture/clôture lu sur le grand livre (ouverture stricte), CMV = ouverture + entrées − clôture, bénéfice brut/net, dépenses, encaissé/crédit/remises/TVA/coût direct, ventilation par caissier, produit et ticket, analyse rédigée en devise d'affichage. Permissions exigées en ET : `report.financial` et `product.cost` (écran et API) ; pas d'export PDF/XLSX journalier.
- **Cloisonnement strict des coûts et des finances** : sans `product.cost`, aucun coût, marge ou prix d'achat n'est servi ni affiché (produits, variantes, stock, lots, transferts, achats, réquisitions, entrées, rayons, historique, exports) ; l'écran Entrées est réservé à `product.cost`, les colonnes/fiches de coût et les totaux d'achat sont masqués ailleurs. Sans `report.financial`, les indicateurs financiers, graphiques, performances, listes de ventes et contenus financiers sont masqués côté serveur (tableau de bord) et côté écran (Pilotage, Dashboard, Rapports) ; les entrées de menu « Rapport journalier » et « Rapport mensuel » exigent les deux permissions.
- **Bascule FC / $ étendue** : les montants d'écran restants suivent la devise d'affichage (caisse et panier, ventes, séances de caisse, clients, rayons, promotions, commandes en ligne, achats, réquisition, stock, historique produit). Les saisies de prix, paiements en devise réelle, rendu de monnaie, fonds de caisse, tickets, factures, bons et documents imprimés restent dans leur devise réelle.
- **Commandes en ligne (aperçu local)** : nouvel écran « Commandes en ligne » avec faux site client téléphone, exemples de commandes et d'ordonnances, cloche d'alerte et réglages de liaison. Aperçu en mémoire uniquement (aucune écriture en base ni dans le stock) ; horloge et « il y a X min » rafraîchis, quantités du panier client plafonnées par le stock.

### Corrigé

- **Exports du rapport mensuel (PDF/XLSX)** : `lisible()` passe au format Excel (`9,615,046.98`) pour suivre l'écran et les factures ; quantités PDF/XLSX à 3 décimales max.
- **Taux de change** : rafraîchissement au retour de fenêtre et toutes les 5 minutes, synchronisation de la devise d'affichage entre onglets du même poste ; la modale « Modifier le taux » et les Paramètres conservent 8 décimales et envoient la valeur canonique (plus d'arrondi silencieux à 2 décimales).
- **Saisie sans conversion silencieuse** : postes et durée de licence de l'assistant de première configuration, ordre des rayons, points de fidélité et copies d'étiquettes valident explicitement les entiers au lieu de tronquer ou de transformer une saisie invalide en 0 ; montants et quantités refusent les écritures ambiguës avec un message clair (format Excel).
- **Catalogue de la caisse** : les produits à stock suivi en rupture (quantité zéro ou négative) sont désormais filtrés côté serveur par `/api/v1/products/pos/` en plus de l'écran, dans la liste, la recherche, les filtres et les compteurs de rayons ; la dernière unité, les quantités fractionnaires positives, les services et les produits sans suivi de stock restent visibles. Les paniers en attente déjà enregistrés restent rechargeables.
- **Cloisonnement coûts/marges (red team 1.1.3)** : le filtre par marge des produits, la marge en lot et le tri des archives de stock par valeur au coût exigent `product.cost` ; le dernier prix d'achat fournisseur de la réquisition est masqué sans cette permission. Les contrôles sont côté API, pas seulement à l'écran.
- **Rapports et retours** : le rapport journalier et le rapport mensuel déduisent les remboursements de retours du chiffre d'affaires et neutralisent dans le CMV les mouvements de stock des ventes annulées (y compris une annulation différée), pour ne plus fabriquer de bénéfice artificiel.
- **Rayons du catalogue** : la valeur et les quantités de stock affichées par rayon sont limitées à la branche active, au lieu de cumuler tous les magasins de l'entreprise.
- **Médias privés et cache PWA** : les justificatifs de dépense et pièces du dossier produit ne sont plus servis par `/media/` ni par l'ancienne racine WhiteNoise ; les justificatifs passent par l'API authentifiée et bornée au périmètre. Le service worker ne met plus en cache les API financières/privées et purge le cache médias à la déconnexion.
- **Connexion PIN à distance** : le PIN et la liste des opérateurs PIN sont refusés derrière un relais distant (Tailscale Serve / reverse proxy) ; le mot de passe reste utilisé à distance.
- **Commandes en ligne (démo)** : badge « Aperçu démo — prochaine mise à jour 1.1.4 » ajouté sans modifier le parcours local.
- **Aide $** : message « Saisissez un montant en $. » au lieu d'un « = … FC » sans montant.
- **Installateur et livraison** : build PyInstaller avec `--clean`, contrôle de la version dans la documentation embarquée, sidecar SHA-256 toujours réécrit et nom de l'installeur vérifié lors de la publication.
- **Version et documentation** : 1.1.3 dans le produit, l'OpenAPI, le frontend/Tauri, les guides et scripts de livraison ; catalogue de référence régénéré dans `livraison/NetPharmaPlus-1.1.3`.

### Tests

- Frontend : 28 fichiers / 162 tests verts (dont rapport journalier et permissions ET, masquage coûts/finance, devise d'affichage, badge démo Commandes en ligne), typecheck OK, lint sans erreur (avertissements existants), build web OK.
- Backend : 620 tests verts en copie isolée (dont `reports/tests.py` pour le rapport journalier, les retours/annulations et le cloisonnement `report.financial` + `product.cost`, `core/test_redteam_113.py` dont la valorisation des rayons par branche, `core/test_media_privacy.py`, `products/test_pos_catalog.py` et `products/test_catalogue_107.py`), `manage.py check` et `makemigrations --check --dry-run` OK.

## [1.1.2] — 2026-12-27

**Fiabilité comptable des retours et des annulations, sécurité et parcours de caisse validés en conditions réelles.**
Aucune migration de schéma : produits, ventes, licences et réglages existants sont conservés.

### Corrigé

- **Annulation d'une vente à crédit** : ne crée plus une entrée d'espèces fictive dans le tiroir ; la dette du client est annulée par un mouvement de crédit dédié (`ADJUSTMENT`, référence de la vente).
- **Retour sur un ticket à crédit** : le mode de remboursement proposé par défaut est désormais **« Crédit client »**, qui réduit la dette du client sans toucher au tiroir. Un remboursement en espèces qui dépasserait les espèces réellement encaissées sur un ticket dont la dette est encore due est refusé (évite la double perte : argent sorti du tiroir + dette toujours due). La caisse choisie pour un remboursement espèces doit appartenir à la branche de la vente.
- **Mise à jour en un clic (serveur local réutilisé)** : fermer la caisse ou lancer « Redémarrer et installer » arrête désormais aussi le serveur local déjà lancé par Windows ou une session précédente (`taskkill` de secours dans la caisse et dans le script d'installation après 30 s), avec nouvelles tentatives de nettoyage du dossier serveur par l'installateur — fini les mises à jour bloquées 30 minutes puis abandonnées.
- **Stock initial par l'API** (`/stock/initial/`) : plus d'erreur 500 après validation ; écriture et réponse sérialisées atomiquement.
- **Création de produit et montants en format français** : `LocalDecimalField` accepte espaces, séparateurs de milliers et virgule décimale sur produits, dépenses, mouvements de caisse et crédits clients (plus de rejet `422` sur « 50 000 » ou « 12,50 »).
- **Justificatif de dépense** : bouton d'import d'une photo (PNG/JPEG) ou d'un PDF directement depuis le poste, lien « Voir » fonctionnel dans la liste et le détail.
- **Catalogue et marge en lot** : filtre par plage de marge (marge min / marge max) pour appliquer un nouveau taux uniquement aux produits visés (ex. 35 % → 40 %, 50 % → 45 %), pagination de 100 lignes, unités de pharmacie (Boîte, Comprimé, Gélule…), valorisation du stock lisiblement séparée par milliers.

### Tests

- Nouveaux tests de régression dédiés : annulation de crédit sans espèces fantômes, retours sur crédit (mode crédit, défaut intelligent, refus de double perte, annulation atomique, branche de la caisse), stock initial par API, import justificatif, création produit et montants locaux.

## [1.1.1] — 2026-12-24

**Correctifs de l'audit de sécurité 1.1.0, cloisonnement renforcé et listes Entrées/catalogue
plus rapides.** Aucune migration : produits, ventes, licences et réglages existants sont conservés.

### Ajouté

- **Déverrouillage d'un compte** : `POST /api/v1/users/{id}/unlock/` (permission `user.manage`)
  remet à zéro les verrous de connexion et de PIN et journalise l'action dans l'audit.
- **Pagination des listes** : helper `listPage` (`frontend/src/api/client.ts`) et pagination
  serveur des entrées et du catalogue (`frontend/src/api/resources.ts`,
  `frontend/src/pages/Entries.tsx`, `backend/products/views.py` et `serializers.py`), avec tests
  backend et frontend dédiés.
- **Rotation de la clé de signature des mises à jour** documentée (`docs/PRODUCTION.md` §7,
  `packaging/README.md`) : version de transition signée avec l'ancienne clé embarquant la nouvelle
  clé publique, puis bascule de signature.

### Sécurité

- **Médias protégés par la licence** : `/media/` exige le jeton signé du poste
  (`X-License-Token` ou `?t=` pour les balises `<img>` ; `licenseToken()`/`mediaUrl()` l'ajoutent
  automatiquement), et une licence révoquée coupe aussi les médias. La reprise de licence renvoie
  une clé masquée (`activation_payload(..., reveal_key=False)`) ; les jetons historiques sans
  licence ni empreinte restent traités ; l'écran web n'ouvre plus la reprise sans grâce restante.
- **Permissions et cloisonnement** : `RolePermission` est fermé par défaut (attribut absent ou
  méthode non déclarée refusés, `None`/`{}` explicites toujours permis) ; `ScopedDataAccess` est
  fail-closed ; utilisateurs, rôles, réglages, devises/taux de change, valorisation du stock,
  catégories, sociétés et journal d'audit sont bornés au périmètre entreprise/branche. L'audit
  n'accepte `X-Forwarded-For` que derrière un relais local et masque les champs sensibles.
- **File hors-ligne** : `RolePermission` sur le journal/outbox (lecture caisse/stock, écriture
  caisse/stock) et plafonds globaux de **2 000 écritures / 100 Mio** ; cache de lecture indexé par
  compte et branche ; `sync()` classe désormais les erreurs transitoires (0, 408, 425, 429, 5xx)
  sans `markFailed` (pas de quarantaine pour une panne passagère), les refus métier restant
  comptabilisés.
- **Comptes et initialisation** : une réinitialisation de mot de passe par un gestionnaire impose
  `must_change_password=True` ; `ForgotPasswordView` n'envoie ni ne journalise le jeton avec les
  backends console/filebased/dummy ; `bootstrap_client` est sérialisé (verrou de thread et
  `pg_advisory_xact_lock` PostgreSQL) pour fermer la course de double initialisation ; `SetupView`
  renvoie un message générique et journalise l'exception.
- **Réseau et exploitation** : en-tête `Retry-After` sur les réponses 429 ; `open_outbound` épingle
  la connexion sur l'adresse IP validée (anti-DNS rebinding, mandataires d'environnement ignorés)
  pour les mises à jour et webhooks ; journal local en rotation (5 × 5 Mo) ; scripts
  `ops/pg-backup.sh` et `ops/pg-restore.sh` en `bash` avec `pipefail` ; `keygen/ui/app.js` construit
  le DOM sans `innerHTML` (XSS stockée) ; `packaging/construire-installeur.ps1` lit la version
  depuis `backend/core/product.py`.
- **Intégrité des opérations** : contrôles d'idempotence limités à la même caisse/client/stock,
  verrous `select_for_update` sur les lignes de caisse, réceptions d'achat, transferts et
  inventaires, pour empêcher doubles mouvements et négatifs concurrents.

### Corrigé

- **Interface (constats d'audit 1.1.0)** : onglets Paramètres qui reviennent à la ligne, modale
  de vente lisible sur mobile, filtres et recherche de la caisse lisibles, colonne entreprise
  pour la TVA multi-sociétés, prix et SKU non tronqués.
- **Sauvegardes** : téléchargement d'archive corrigé pour Django 6 (`FileResponse` sur flux ouvert)
  et restauration bornée au dossier média.
- **Première configuration** : l'assistant dans la fenêtre Tauri pouvait rester bloqué en `403`
  (le WebView envoie `Sec-Fetch-Site: cross-site` depuis `http://tauri.localhost` tout en étant
  dans les origines autorisées) ; les erreurs de mot de passe refusées par le serveur ramènent à
  l'étape du compte et les échecs réseau sont affichés au lieu de laisser le bouton sans effet.
- **Version** : 1.1.1 dans le produit, l'OpenAPI, le frontend/Tauri, les scripts de livraison et
  la documentation.

## [1.1.0] — 2026-12-19

**Caisse plus rapide, promotions automatiques, notifications internes, lots et documents
imprimables.** Les produits, ventes et réglages existants sont conservés ; les migrations
`core/0003`, `sales/0008`, `transfers/0002`, `accounts/0012` et `accounts/0013` s'appliquent au
premier démarrage après sauvegarde.

### Ajouté

- **Catalogue de caisse allégé** : action `GET /api/v1/products/pos/` (`pos_catalog`,
  `backend/products/views.py`) qui renvoie en une requête une liste plate (variante, prix,
  stock de la branche masqué sans `stock.quantity`, drapeau `has_lots`), et
  `GZipMiddleware` (`config/settings/base.py`) pour compresser les réponses. La caisse
  (`frontend/src/pages/Pos.tsx`) utilise cette source unique. Tests `products/test_pos_catalog.py`.
- **Promotions automatiques** : modèle `Promotion` (`backend/sales/models.py`, migration
  `0008`) — pourcentage ou montant fixe, portée panier / catégorie / produit / variante,
  minimum d'achat, fenêtre de dates, activation ; `best_promotion` et `_promotion_vector`
  (`backend/sales/services.py`) retiennent la promotion la plus avantageuse sans jamais rendre
  une ligne négative ni dépasser la remise manuelle ; la part automatique est enregistrée à
  part (`promotion_discount` sur `Sale` et `SaleLine`). API `/api/v1/promotions/` (action
  `active`), écran **Promotions** (`frontend/src/pages/Promotions.tsx`), estimation en direct
  dans la caisse (`frontend/src/lib/promotions.ts`). Tests `sales/test_promotions.py` et
  `frontend/src/lib/promotions.test.ts`.
- **Notifications internes** : modèles `Notification` et `NotificationRead`
  (`backend/core/models.py`, migration `0003`), API `/api/v1/notifications/` avec
  `read` / `read-all`, permission `notification.manage` (`accounts/0012`), module
  `promotions` dans le catalogue de modules. Écran **Notifications**
  (`frontend/src/pages/Notifications.tsx`), cloche d'alertes et rafraîchissement partagé
  (`frontend/src/lib/notificationsBus.ts`, `useAlerts.ts`). Tests `core/test_notifications.py`.
- **TVA éditable** : onglet **Paramètres → TVA** (`frontend/src/pages/Settings.tsx`) pour
  créer, modifier et supprimer les taux (`TaxTemplate`) : libellé, code, taux, type
  (standard / réduit / zéro / exonéré), taux par défaut unique par société, actif ; réservé à
  `settings.manage`, avec journal d'audit serveur.
- **Lots et péremption** : API `/api/v1/lots/` en lecture (filtres statut, recherche) et
  action `stock/lots/` avec lots périmés et proches de la péremption (`backend/inventory/`),
  onglet **Stock → Lots & péremption** (recherche, filtres, quantités, valeur du stock,
  alertes). Tests `inventory/test_lots.py`.
- **Réception partielle des transferts** : `variance_reason` sur `StockTransferLine`
  (migration `transfers/0002`), motif obligatoire dès qu'un écart existe, détail des écarts
  repris dans le journal d'audit (`backend/transfers/services.py`, `views.py`). Tests
  `transfers/tests.py`.
- **Totaux clients recalculés** : `refresh_customer_stats` (`backend/sales/services.py`)
  met à jour `total_spent` et `last_purchase_at` à chaque vente, annulation et retour.
- **Documents commerciaux** : construction du **bon de livraison** et du **reçu d'avoir**
  (texte et ESC/POS) dans `backend/sales/receipts.py`, exposés par
  `sales/{id}/delivery-note/` et `sales-returns/{id}/ticket/` (`escpos_base64` inclus) ;
  fenêtres d'impression dédiées dans `frontend/src/pages/Sales.tsx`.
- **Export CSV serveur** : `perform_content_negotiation` dans `backend/core/mixins.py`
  (le CSV n'échoue plus en 406), mêmes filtres et périmètre que la liste, neutralisation des
  formules ; l'écran n'assemble plus le CSV côté navigateur. Test `core/test_csv_export.py`.
- **Impression thermique ESC/POS** : module `frontend/src/lib/printer.ts` (Web Serial,
  9600 bauds, port choisi au premier envoi puis mémorisé, repli en téléchargement `.bin`,
  annulation sans fichier) ; bouton **Imprimante thermique** dans le ticket de caisse, le
  ticket de vente, le bon de livraison et le reçu d'avoir. Test `printer.test.ts`.
- **Tests frontend** : Vitest 5 + jsdom + Testing Library (`frontend/vitest.config.ts`,
  `src/test/setup.ts`, script `npm test`) — 8 fichiers, 41 tests (format, promotions, session,
  client d'API, impressions ESC/POS, composants `ConfirmDialog` / `Toggle`, écran de démarrage et
  catalogue de caisse `PosCatalog.test.tsx` : paliers, recherche, filtres de colonnes, sélection,
  rayons et actions).

### Modifié

- **Formes galéniques abrégées** : le catalogue de référence (`catalogue_reference.json.gz`,
  `Catalogue-reference-NetPharmaPlus-1.1.0.xlsx`), l'import CSV/Excel et le catalogue de
  référence stockent des formes courtes (`PDR INJ`, `CPR PELL`, `GELU`…) via
  `backend/products/presentations.py` ; l'impression (`line_label`) abrège aussi les formes
  longues des produits déjà importés pour garder des factures et tickets compacts. Tests
  `products/test_catalogue_107.py` et `sales/tests.py`.
- **Caisse POS** : catalogue issu de `products.posCatalog()`, estimation de la promotion
  automatique dans le récapitulatif, bouton d'impression thermique dans la fenêtre de ticket ;
  recherche, filtres de colonnes et choix du rayon isolés dans `frontend/src/pages/PosCatalog.tsx`
  avec lignes/cartes mémoïsées pour que la frappe ne re-rende ni le panier ni les modales.
- **Ventes** : fenêtres d'impression du ticket, du bon de livraison et du reçu d'avoir avec
  impression thermique et repli `.bin`.
- **Stock** : onglet **Lots & péremption** et réception partielle motivée des transferts.
- **Paramètres** : onglet **TVA** (CRUD et taux par défaut).
- **Alertes** : la cloche remonte les notifications internes non lues et leur acquittement.
- **Version** : 1.1.0 (`backend/core/product.py`, `config/settings/base.py`, `frontend/package.json`,
  `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `packaging/construire-installeur.ps1`).

### Corrigé

- **Latence de la caisse à la recherche et aux filtres** : la liste des produits ne fige plus la
  saisie ni son effacement. Le catalogue POS est sorti de `Pos` dans `PosCatalog` (état local
  `query`, `filters`, `cat`, `view`, `visibleCount`), les champs de recherche sont pré-normalisés
  une fois par catalogue, la saisie et les filtres passent par `useDeferredValue` pour que le champ
  réponde immédiatement, les lignes et vignettes sont mémoïsées (`React.memo`, callbacks stables
  `onPick` / `onSelectVariant`) et les éléments hors écran sont sautés au rendu
  (`content-visibility: auto` + `contain-intrinsic-size`). L'index `itemsByVariant` est mémoïsé
  pour `selectedItem` et `promoLines`. Tests `frontend/src/pages/PosCatalog.test.tsx`.
- **Export CSV des ventes** : plus de 406 côté DRF sur `Accept: text/csv`, export calculé
  avec les mêmes filtres que l'écran et protégé contre l'injection de formules Excel.

### Sécurité (durcissement)

- **CSP stricte** : `script-src 'self'` pour l'interface et l'admin Django (l'exception Swagger UI
  reste limitée à `/api/docs/` quand la documentation est activée) — `backend/core/security.py`.
- **Reprise de licence limitée au poste local** : `licensing/resume/` refuse une requête dont
  l'adresse n'est pas la boucle locale (journal d'audit + message explicite) —
  `backend/licensing/views.py`.
- **Sièges navigateur plafonnés** : 3 navigateurs actifs par appareil souscrit (minimum 3),
  libérés à la désactivation — `backend/licensing/services.py`.
- **PIN de caisse renforcé** : 6 à 8 chiffres pour les nouveaux PIN, verrouillage progressif après
  chaque série de 5 échecs (5, 10, 20, 40, 80, 160, 240 minutes) — migration `accounts/0013`,
  `backend/accounts/models.py`, assistant de configuration et écran Paramètres.
- **Mises à jour signées** : le manifeste publié est signé RSA PKCS#1 v1.5 / SHA-256 (clé
  publique embarquée dans `backend/core/update_signing.py`), vérifié à la lecture, au
  téléchargement et avant redémarrage ; `packaging/publier-release.py` signe le manifeste avec
  la clé privée de l'éditeur (`~/.netpharma/update-signing-key.pem`, hors dépôt).
- **Sélecteurs de produits allégés** : `GET /api/v1/products/pos/?light=1` renvoie uniquement les
  champs nécessaires aux étiquettes, promotions et relations produit.
- **Avertissement Wi-Fi** : Paramètres → Réseau signale que le partage local circule en clair et
  oriente vers Tailscale (HTTPS).

## [1.0.7] — 2026-12-19

**Le catalogue pharmaceutique de référence et le dossier documentaire de chaque produit entrent
dans la caisse.** Les produits, variantes, ventes et réglages existants sont conservés.

### Ajouté

- **Catalogue de référence embarqué** (`backend/products/reference_catalog.py`,
  `backend/products/data/catalogue_reference.json.gz`) : **8 094 références** issues de
  8 167 lignes sources, **73 doublons fusionnés** (signature insensible aux accents, à la casse,
  aux espaces et à la ponctuation, en préservant la frontière chiffre/lettre), **6 983 vérifiées**
  et **1 111 à confirmer**, **37 numéros d'AMM** et **1 585 codes-barres**. Chaque référence porte
  DCI, dosage, forme, marque, conditionnement, mode de vente, taille de colis, source (document,
  article, page, note) et statut de vérification. **Aucun prix ni contenu clinique** n'est fourni :
  les prix restent à 0 FC et les champs absents à compléter par le pharmacien.
- **Écran Catalogue de référence** (`/app/catalogue-reference`) : recherche intelligente, filtres
  par catégorie, vérification, statut d'import et présence d'AMM, compteurs, pagination et
  sélection multiple. L'import se fait en deux temps : **aperçu sans écriture** (`dry_run`) puis
  confirmation définitive. Le rattachement suit l'identifiant de référence, le code-barres puis le
  nom normalisé avec contrôle de compatibilité dosage/forme/conditionnement ; les produits déjà à
  jour ou déjà rattachés sont ignorés sans doublon, et les prix existants ne sont jamais écrasés.
  Chaque import est tracé au journal d'audit.
- **Fiche produit enrichie** : champs DCI, dosage, forme galénique, conditionnement, numéro et
  document d'AMM, référence source, page, note de catalogue, statut de vérification et mode de
  vente ; affichage « À compléter » pour les champs absents.
- **Dossier documentaire par produit** : onglet **Documents** ajouté à la fiche produit, avec
  ajout, liste, téléchargement et suppression de pièces PDF, PNG ou JPEG (10 Mo maximum, type réel
  contrôlé côté serveur), classées par type (notice, AMM, certificat, photo, liste de prix, autre)
  avec titre, référence source et notes. Stockage sur le serveur de la boutique, permissions
  `product.view` / `product.manage` et audit immuable des ajouts et suppressions.
- **Fiche produit PDF A4** téléchargeable et imprimable (identification, traçabilité source et
  sommaire du dossier documentaire), depuis la fiche produit ou son onglet Documents.
- **Catalogue Excel livré** : `Catalogue-reference-NetPharmaPlus-1.0.7.xlsx` dans le dossier
  `catalogue-reference` de la livraison.

### Modifié

- **Désignations en majuscules** : les noms de produits sont enregistrés, importés (catalogue de
  référence et CSV/Excel) et affichés en majuscules ; une migration met à niveau les produits
  existants. Les doublons actifs de même nom sont refusés à la création et à la modification.
- **Import CSV/Excel enrichi** : reconnaissance des colonnes DCI, dosage, forme, conditionnement,
  marque/laboratoire, AMM et vérification ; dédoublonnage par SKU, code-barres ou nom normalisé
  et enrichissement des fiches existantes sans écraser les prix.
- **Recherche produits** étendue au DCI, dosage, forme, conditionnement, AMM et référence.

## [1.0.6] — 2026-12-15

**La caisse se pilote depuis le téléphone, se met à jour toute seule et porte une nouvelle identité
visuelle.** Les ventes, produits et réglages ne bougent pas ; le poste gagne une mise à jour
silencieuse depuis Pilotage, l'accès mobile complet et la marque NetPharma+ déclinée partout.

### Ajouté

- **Mise à jour silencieuse depuis l'application** (`backend/core/updates.py`) : le gérant règle
  une fois l'adresse d'un **manifeste** JSON `{version, installer_url, sha256, size, notes}`
  (Paramètres → Réseau & sauvegardes, ou variable `NETPHARMA_UPDATE_MANIFEST_URL`). Le bouton
  **MAJ** de l'écran **Pilotage** interroge le manifeste, enchaîne le téléchargement de
  l'installeur en arrière-plan dans `<données>/updates/telechargements` (progression suivie toutes
  les 800 ms), contrôle la taille et l'empreinte **SHA-256** (un écart abandonne la mise à jour),
  puis propose « Redémarrer et installer ». Les notes de version du manifeste s'affichent avant le
  téléchargement.
- **API `/api/v1/updates/`** : `GET` renvoie l'état complet (`current_version`, source configurée,
  statut, version disponible, progression, erreur, prêt à redémarrer) ; `POST` accepte
  `source`, `check`, `download`, `restart`. `source` exige `settings.manage`, les autres actions
  `update.manage` (gérants et administrateurs ; nouvelle permission ajoutée par la migration
  `accounts/0009_role_update_manage_permission.py`, action d'audit `app_update`).
- **Redémarrage automatique** : commande Tauri `quit_for_update` (arrête le serveur local puis
  quitte la caisse) ; le serveur écrit `appliquer-mise-a-jour.cmd` qui attend la fermeture de
  `NetPharmaPlus.exe` et de `netpharma-serveur.exe` (30 minutes maximum pour laisser le temps de
  fermer depuis le téléphone), lance l'installeur en silencieux (`/S`), puis relance la caisse en
  relisant son dossier d'installation dans le registre Windows. Une version déjà appliquée remet
  l'état à zéro au démarrage suivant (`restart.flag`, réconciliation de version).
- **Installeur NSIS** : la mise à jour en mode silencieux n'est plus bloquée par les boîtes de
  dialogue « caisse ouverte » / « serveur en cours » ; le script sort avec le code 1 pour que
  l'appelant sache que l'installation n'a pas eu lieu. Nouvelles bannières d'accueil et d'en-tête
  et icône de l'installeur issues de la marque.
- **Nouvelle identité visuelle** : logo horizontal clair et version renversée, icône carrée
  déclinée en favicon, icônes PWA (64, 180, 192, 512 et 1024 px), icônes Tauri (Windows, macOS,
  Android, iOS), bannières NSIS ; palette bleu nuit `#082B52`, turquoise `#10B8C4`, vert menthe
  `#67DDA4` reprise dans les jetons Tailwind (`brand-50` à `brand-900`). Écran de connexion,
  écran de verrouillage PIN (fond bleu nuit), écran de démarrage et installeur portent la marque.
- **Pilotage depuis le téléphone et accès distant** : le serveur local sert l'interface web
  complète (`dist-web`), partage Wi-Fi chiffré par QR code, publication Tailscale Serve, PWA
  installable (voir `docs/NOUVEAUTES.md`).
- **Sécurité** : verrouillage du compte après 5 échecs (15 min), en-têtes de sécurité CSP et
  compagnie, ACL Windows sur `C:\ProgramData\NetPharmaPlus`, contrôle des archives de sauvegarde
  restaurées et des images produit, mots de passe de 10 caractères minimum partout.

### Corrigé

- **Ticket 58/80 mm** : la largeur du rouleau est de nouveau appliquée à chaque ligne.
- **Logo sur la facture et le PDF**, y compris après changement de port du serveur local.
- **Formulaire produit** : se referme après « Enregistrer » sans laisser la fiche détail sur
  d'anciens prix ; la croix et le clic hors de la fenêtre ferment aussi.
- **Session** : rouvrir la caisse redemande le mot de passe ; un rechargement la conserve.
- **Renommer une branche** met à jour l'en-tête sans se déconnecter.
- **Entrée = champ suivant** comme Tab dans les formulaires de gestion ; scan et recherches gardent
  leur Entrée.
- **Péremption en mois/année** (`1/27`, `01/27`, `1/2027`, `01/2027`).
- **Clôture de caisse** : le motif reste facultatif côté formulaire pour les séances aveugles,
  aligné sur ce qu'attend l'API.

### Inventaire tournant mobile, multi-devises et vérification des tickets (passe du 17 décembre 2026)

- **Inventaire tournant mobile** : nouvelles tables `StockCountSession` / `StockCountLine` et API
  `/api/v1/stock-counts/` (`create`, `lines`, `remove-line`, `cancel`, `validate`). Le caissier ou le
  magasinier crée une session, scanne ou saisit un code-barres **ou un SKU** et enregistre la quantité
  réellement comptée pendant que la boutique continue de vendre (aucun verrou de caisse). Le stock
  théorique et l'écart sont masqués sans `stock.quantity` (comptage à l'aveugle) ; la validation
  définitive exige `stock.validate` (le gérant ne l'a pas), compare au stock réel du moment, écrit des
  mouvements `inventory_gain` / `inventory_loss` idempotents (`stock-count-<session>-<variante>`) et
  trace chaque écart au journal d'audit (`stock_adjustment`). Écran mobile **Inventaire tournant**
  (`/app/inventaire`) avec liste des sessions, comptage, retrait d'une ligne, abandon et validation.
- **Multi-devises USD/CDF** : taux du jour configurable par date, paiement dans une devise différente
  de la vente avec **rendu mixte** (le rendu est calculé dans la devise de la vente et peut être remis
  dans une autre devise), contrôles stricts sur les paiements en devise de vente, taux résolu à la
  date boutique. Les **rapports consolident** ventes, lignes, paiements, retours et dépenses dans la
  devise de référence de l'entreprise au taux de la date de chaque opération ; un taux manquant
  interrompt le rapport avec un message explicite (devises, date, « Devises ») au lieu de mélanger
  les montants. Coût des lignes vendues converti au même taux que la ligne.
- **Ticket 80 mm vérifiable** : chaque ticket porte un **QR code anti-faux** pointant vers
  `/#/verif/<token>/`. La route publique `/verif/:token` interroge
  `GET /api/v1/sales/verify/<token>/` (sans authentification, limitée à 60 requêtes/minute, 404 pour
  un token inconnu) et affiche numéro, date, total, devise, entreprise, branche et statut d'annulation,
  sans aucune donnée client. Le QR est généré en SVG par le serveur (`qr_data_uri`).
- **Synchronisation sortante e-commerce / livraison** (Paramètres → Réseau & sauvegardes) : une URL
  de webhook **HTTPS** et un secret partagé (16 caractères minimum, jamais relu en clair) par
  entreprise ; événements `sale.created`, `sale.voided`, `sale.returned`, `test` placés dans une
  outbox idempotente et livrés avec les en-têtes `X-NetPharma-Signature`
  (`sha256=HMAC_SHA256(secret, timestamp + "." + delivery_id + "." + body)`), `X-NetPharma-Event`,
  `X-NetPharma-Delivery`, `X-NetPharma-Timestamp`. Reprises avec délai progressif (30 s à 12 h,
  8 tentatives), échec définitif sur 4xx (hors 408/425/429), aucune redirection ni proxy suivis,
  fil d'envoi en arrière-plan, actions manuelles `test`, `flush`, `retry`, `retry-failed` (API
  `/api/v1/ecommerce/`, `settings.manage`, auditées sans le secret) et panneau de supervision.
- **Caisse (POS)** : une seule **longue liste de produits** remplace la grille, avec un **menu
  déroulant de catégories** (`#pos-category`) au lieu de pastilles ; paiement dans la fenêtre
  d'encaissement avec sélecteur de devise (espèces), montants rapides, montant exact et aperçu du
  rendu.
- **RBAC affiné** : `product.manage` ne donne plus le droit de modifier les prix ; `product.price`
  pour les prix de vente/achat, `product.cost` pour les coûts et marges, `stock.quantity` pour les
  quantités exactes et la valeur, `stock.count` pour compter, `stock.validate` pour les entrées et
  écarts définitifs, `report.financial` pour les indicateurs financiers et le rapport mensuel,
  `sale.view.all` pour les ventes des autres caissiers, `backup.manage` pour lister, créer et
  télécharger les sauvegardes. Clôture de caisse **à l'aveugle** pour les non-responsables (écart et
  fond attendu masqués, motif par défaut « Écart constaté à la clôture à l'aveugle »), annulation de
  vente refusée hors connexion, journal d'audit rendu **immuable** au niveau du modèle (mise à jour et
  suppression interdites), attribution des rôles et permissions encadrée.
- **Durcissement réseau et mise à jour** : nouveau garde `core/net_guard.py` (HTTPS obligatoire sauf
  boucle locale, refus des identifiants, caractères de contrôle et URL > 500 caractères, résolution
  DNS limitée aux adresses publiques, revérification des redirections, aucun proxy) utilisé par les
  mises à jour et l'e-commerce. Le script d'installation attend la fermeture de la caisse au plus
  30 minutes puis abandonne sans rien installer (journal « mise à jour abandonnée », nettoyage du
  drapeau) ; le chemin de l'installeur est vérifié dans `updates/telechargements`, son nom commence
  par `NetPharmaPlus-Setup-` et son SHA-256 doit correspondre au manifeste. Les noms de branche
  passés au journal hors-ligne sont validés (entier, branche existante) et l'écriture du journal est
  atomique (fichier temporaire + `os.replace`). La réquisition masque coûts et quantités exactes sans
  `product.cost` / `stock.quantity`.

### Tests

- **427 tests backend** (`pytest --create-db`), dont `core/test_updates.py` (vérification →
  téléchargement → redémarrage avec faux serveur HTTP, empreinte SHA-256 erronée, permissions,
  adresses sortantes dangereuses refusées, abandon du script d'installation),
  `core/test_ecommerce.py` (livraisons signées, reprise, échec permanent, file, API, thread),
  `inventory/test_counts.py` (comptage aveugle, SKU, validation, non-blocage pendant une vente,
  cloisonnement), `sales/tests.py` (multi-devises, rendu, QR, vérification publique) et
  `reports/tests.py` (consolidation en devise de référence, taux manquant). `npx tsc -b`,
  `npm run lint`, `npm run build` et `npm run build:web` passent.

## [1.0.5] — 2026-12-12

**Le poste se durcit et le gérant peut consulter la pharmacie depuis un navigateur.** La caisse
continue de fonctionner seule, sans Internet ; l'accès par navigateur est une option, sur le réseau
de la boutique ou via un réseau privé.

### Ajouté

- **Import direct des listes Excel P-Connect** : le catalogue lit un `.xlsx` sans conversion CSV.
  La feuille « Référentiel » est reconnue par son nom, même quand « Origine » est la première
  feuille. Les colonnes françaises **Code, Libellé, Dosage, Forme, Catégorie, PA, PV, TVA, Lot,
  Péremption, Stock mini** sont ramenées aux champs internes ; le nom affiché assemble
  *Libellé + Dosage + Forme*. Le Code devient le SKU, la catégorie absente est créée, le produit est
  suivi par lot et péremption, et deux listes successives (P0001–P2000 puis P2001–P2224) se
  complètent. Un avertissement signale les prix provisoires **PA = 0 / PV = 1 000 FC** des listes
  fournies. Le modèle est servi sur `/modele-catalogue-netpharma.xlsx` et livré en pièce jointe.
- **Interface web servie par le serveur local** : le même bundle React est embarqué dans
  l'installateur (`dist-web`, API relative `/api/v1`) et servi à la racine du serveur. **Paramètres →
  Réseau & sauvegardes** affiche l'adresse de consultation et rappelle qu'un accès distant exige un
  réseau privé (Tailscale) ou un tunnel TLS.
- **Verrouillage du compte** après 5 mots de passe erronés, 15 minutes par défaut
  (`LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_LOCK_MINUTES`), remis à zéro par une connexion réussie, un
  changement ou une réinitialisation de mot de passe.
- **En-têtes de sécurité** sur toutes les réponses : CSP distincte API/HTML,
  `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, COOP,
  `Cache-Control: no-store` sur l'API.
- **ACL Windows** sur le dossier de données, `secret.key`, la base et ses annexes WAL/SHM.
- **Journal hors-ligne** : lecture filtrée par branche, chemins internes uniquement, suppression
  contrôlée.
- **`psutil`** pour énumérer les adresses réelles du poste (Wi-Fi, VPN, Tailscale) dans
  `ALLOWED_HOSTS`, avec `NETPHARMA_EXTRA_HOSTS` pour les noms supplémentaires.

### Corrigé

- **Fermeture du formulaire produit** : après « Enregistrer », la fiche détail restée ouverte sous
  le formulaire affichait encore l'ancien prix. L'édition ferme maintenant la fiche avant d'ouvrir le
  formulaire, et l'enregistrement referme les deux. La croix et le clic sur le fond fonctionnent.
- **Mot de passe redemandé à la réouverture** : les jetons restaient dans `localStorage`, donc fermer
  puis rouvrir la caisse reprenait la session du gérant. Un garde `sessionStorage` distingue un
  nouveau lancement (session effacée, écran de connexion) d'un simple rechargement (session gardée).
- **Nom de branche immédiat** : renommer la branche active met à jour `session.user.branches` et
  l'en-tête sans déconnexion ; le code reste immuable.
- **Entrée = champ suivant** : un gestionnaire global, limité à l'application connectée, avance le
  focus comme Tab. Les champs de scan/recherche de la caisse, le PIN de remise et les zones de texte
  gardent leur Entrée natif.
- **Péremption en mois/année** : le champ `type="date"` est remplacé par une saisie `MM/AAAA`
  acceptant `1/27`, `01/27`, `1/2027` et `01/2027`. Le serveur reçoit le premier jour du mois, et
  l'affichage des lignes reste `MM/AAAA`.
- **Logo sur la facture** : les logos et vignettes sont désormais stockés en chemin `/media/…`
  relatif, résolu vers l'origine réelle de l'API. Un port local qui change ou une consultation depuis
  le réseau n'invalide plus l'image ; l'ancien URL absolu reste rattrapé à l'affichage. La facture
  **PDF** générée par `exporter_factures` imprime elle aussi le logo, lu uniquement sous
  `MEDIA_ROOT` (aucune URL distante, aucune sortie de dossier).
- **Ticket 58/80 mm** : la largeur est de nouveau transmise à chaque ligne du ticket
  (`sales/receipts.py`), les montants restent alignés.
- **`MEDIA_URL`** corrigé en `/media/`, les photos produits sont servies par Django.
- **Révocation JWT** activée (`CHECK_REVOKE_TOKEN=True`) ; changement et réinitialisation de mot de
  passe effacent aussi le verrou de connexion.
- **Restauration de sauvegarde** : refus des chemins hors `media/`, des liens symboliques, des
  bombes ZIP, des fichiers non SQLite (en-tête + `PRAGMA quick_check`), plafond de 8 Gio.
- **Imports d'images** : décodage et ré-encodage Pillow (24 M pixels maximum), une fausse signature
  PNG n'est plus acceptée.
- **Surfaces sensibles** : `/admin/`, `/api/docs/` et `/api/schema/` fermés par défaut
  (`ENABLE_ADMIN`, `ENABLE_API_DOCS`, `ADMIN_PATH`), activables par variable d'environnement.
- **`ALLOWED_HOSTS`** : plus de joker dans le profil local ; les hôtes réels sont énumérés.
- **Cohérence de la politique de mot de passe** : l'écran de connexion ne rejoue plus une règle de
  longueur qui pouvait bloquer un compte ancien ; création, changement et réinitialisation
  annoncent et appliquent les **10 caractères minimum** du serveur.
- **Première configuration plus juste** : l'assistant parle de l'**établissement** (et de la
  **pharmacie** quand ce profil est choisi), propose des exemples de nom, place le curseur dans le
  premier champ et termine sur un écran « Configuration terminée » sans ambiguïté.
- **Paramètres** : l'onglet réseau et sauvegardes s'appelle désormais **Réseau & sauvegardes** ;
  une carte **À propos** affiche la version, l'édition, l'assistance et l'éditeur. La santé du
  système parle du moteur local plutôt que de l'URL technique.
- **Documentation alignée sur l'interface** : les guides citent **Paramètres → Système** et
  **Paramètres → Réseau & sauvegardes**, et le décompte des tests est ramené à **342** partout.

### Vérifié

- Suite backend complète : 342 tests, dont verrouillage, journal par branche, zip-slip, fausse base
  SQLite, faux PNG, import `.xlsx`, lecture réelle des deux listes P-Connect, logo relatif
  ré-enregistrable, logo réellement servi en `image/png` et logo présent dans la facture PDF.
- Import réel des deux listes P-Connect : **2 000** produits depuis la première, **224** depuis la
  seconde, **0 erreur, 0 doublon** ; le second passage met à jour les fiches par leur Code.
- Mise à jour réelle de l'installateur sur ce poste : code **0** en **187,1 s**, données conservées,
  `/modele-catalogue-netpharma.xlsx` servi en **200** (163 231 octets), surfaces sensibles en 404.
- `manage.py check --deploy` avec `config.settings.production` : aucun problème de sécurité.
- `tsc -b`, `npm run build:web` ; le bundle web ne contient aucune URL `127.0.0.1:8000`.
- Installation, démarrage, connexion, migration et désinstallation sur ce poste ; installation
  neuve « Première configuration » vérifiée séparément (détail dans `LIVRAISON.md`).

## [1.0.4] — 2026-12-10

**L'installateur s'adapte à l'activité : une pharmacie reçoit son propre profil dès la première
configuration.** Le produit prend son nom définitif, NetPharma+, et le poste unique ne parle plus
de serveur à l'utilisateur : ventes, stock, médias et sauvegardes restent en place lors d'une mise
à jour.

### Renommé

- **Le produit s'appelle NetPharma+** : caisse, serveur local (`netpharma-serveur`), installateur,
  icônes, titres de fenêtre, documentation client et dossier de données
  (`C:\ProgramData\NetPharmaPlus`). L'identité publiée sur `/health/` devient `netpharma`, la caisse
  et le moteur restent donc accordés.
- **Identité visuelle** : croix pharmacie blanche sur fond teal profond, déclinée en `.ico`, `.icns`,
  PNG et PWA ; la palette de l'interface passe du bleu acier au vert pharmacie.
- **Vocabulaire du poste unique** : la recherche du catalogue, les libellés de prix et les messages
  de panne emploient les mots de la caisse locale (« Moteur local prêt », « Relancer la caisse »)
  au lieu de « recherche serveur ». La configuration multi-postes reste disponible dans Paramètres
  pour la suite.

### Ajouté

- **Type d'activité dans l'assistant** : pharmacie, supermarché, boutique générale, prêt-à-porter,
  quincaillerie ou restaurant. Le choix pilote `Company.business_type`, `Branch.business_type` et
  les modules activés (`PROFILE_MODULES`), au lieu du profil « supermarché » codé en dur.
- **Profil pharmacie** : lots et péremption, achats, retours, stock, caisse, rapports, impression et
  hors-ligne sont actifs d'emblée ; le champ de nom devient « Nom de la pharmacie ».
- `manage.py init_client --business-type` accepte le même choix pour les installations administrées
  en terminal.

### Corrigé

- La sonde publique `/api/v1/health/` ne renvoie plus le détail d'une erreur de connexion SQL
  (hôte, utilisateur, nom de base) : le journal serveur garde la trace, la réponse dit seulement
  « error ».
- Une adresse inconnue ou mal saisie ne renvoie plus vers l'écran de connexion quand la session est
  valide : elle revient au tableau de bord.
- Le menu horizontal mobile ne montre plus de barre de défilement.

### Vérifié

- Suite backend complète, `tsc -b`, lint et build de production.
- Installation neuve : l'assistant crée bien une société et une branche de type `pharmacy`, avec
  les modules `lots` et `péremption`.

## [1.0.3] — 2026-10-24

**Le rapport mensuel s'imprime, l'installeur part vierge, et la caisse se montre en français.** Un
poste déjà installé garde ses ventes, ses médias, ses sauvegardes et sa `secret.key` sans changement.

### Ajouté

**Le rapport mensuel sort en PDF et en classeur Excel (`backend/reports/exports.py`)**
- Deux boutons de plus sur l'écran « Rapport mensuel » : **PDF** et **Excel**. Le PDF tient sur des
  A4 françaises — compte de résultat, ventes par rayon, produits, achats, dépenses, stock,
  comparaison avec le mois d'avant, alertes et analyse — avec « Page 1 sur 6 » en pied de page. Le
  classeur reprend les mêmes chiffres sur neuf onglets, en vrais nombres : le comptable trie, somme
  et conteste une ligne.
- Aucun des deux ne recalcule quoi que ce soit : ils reçoivent le dictionnaire exact que l'écran
  affiche. La feuille et le moniteur montrent le même franc, au centime près.
- Noms de fichiers parlants : `rapport-2026-09.pdf` pour un mois plein,
  `rapport-2026-09-02_au_2026-09-15.xlsx` pour une période libre.
- Permissions identiques à l'écran : un caissier reçoit 403, une boutique hors périmètre aussi.
  `reportlab` et `openpyxl` entrent dans `backend/requirements.txt` et dans le serveur congelé.
- Un mois sans écriture s'imprime quand même : c'est une pièce que le gérant montre à sa banque.

### Corrigé

**Le compte de résultat ne sort plus un coût des marchandises négatif (`backend/reports/services.py`)**
- Vérification écran sur un mois d'ouverture : chiffre d'affaires 274 350 FC, « coût des marchandises
  vendues » **-1 126 660 FC**, marge brute **510 %**. Le compte de résultat ne lisait comme entrée que
  les réceptions d'achat ; or la marchandise arrive aussi par le **stock saisi à l'ouverture**, les
  gains d'inventaire et les transferts reçus. Un stock final supérieur au stock cumulé donnait donc un
  coût négatif, et le rapport imprimait quand même une marge de 500 %.
- Le compte de résultat affiche maintenant « Achats du mois », puis **« Autres entrées de marchandise »**
  et le total des entrées, dans le rapport, l'écran, le PDF, le classeur et la comparaison de périodes.
  Les sorties sans vente (transfert expédié, retour fournisseur, casse) y entrent signées, comme dans le
  grand livre ; la famille de la caisse (vente, annulation, retour client) en reste exclue puisqu'elle
  porte déjà son coût sur les lignes de ticket.
- Trois tests verrouillent l'invariant : le stock saisi dans le mois compte dans le coût, **le coût ne
  peut plus devenir négatif** quel que soit le mélange d'entrées, et le classeur Excel imprimable
  montre les achats, les autres entrées et leur total sur trois lignes distinctes.

**L'installeur n'emporte plus la boutique de démonstration (`packaging/construire-installeur.ps1`)**
- Le paquet 1.0.2 contenait la base SQLite du poste de développement : un client ouvrait la caisse
  et trouvait « Groupe Soleil Commerce », ses ventes et ses comptes. Le rassemblement purge
  désormais `*.db*`, `secret.key`, `server.json`, `media/`, `backups/`, `outbox/` et `logs/` du
  serveur congelé, puis **refuse de fabriquer l'installeur** s'il en reste une trace — fichiers ou
  mentions dans la documentation jointe.
- Seuls `INSTALLATION.md`, `HORS_LIGNE_ET_DESKTOP.md` et `NOUVEAUTES.md` sont emballés : README et
  TESTS_LOCAUX donnaient les mots de passe du jeu de démonstration, CHANGELOG est l'historique
  technique du dépôt et PRODUCTION le runbook d'un serveur distant — rien de tout cela n'a sa place
  sur le poste d'un commerçant qui n'a ni terminal ni VPS.
- L'éditeur déclaré dans Windows passe de « Groupe Soleil Commerce » au nom du produit.

**L'installeur déposait le serveur congelé au mauvais endroit (`packaging/installeur.nsi`)**
- `File /r "…\multicommerce-serveur\*.*"` était écrit sous `SetOutPath "$INSTDIR"` : le lanceur et
  son dossier `_internal` étaient **étalés à la racine** de l'installation. La caisse cherche pourtant
  `<dossier de l'exe>\multicommerce-serveur\multicommerce-serveur.exe` ; elle ne le trouvait donc
  jamais, aucun moteur ne démarrait, et le comptoir s'ouvrait sur « Le serveur de la caisse ne répond
  pas » — le 404 et la carte blanche signalés sur le poste. Le défaut venait du paquet, pas du code :
  il était invisible tant qu'on testait le serveur congelé à la main.
- Les fichiers sont maintenant écrits dans `$INSTDIR\multicommerce-serveur\`, et l'installation
  **purge les traces de l'ancienne disposition** (`multicommerce-serveur.exe` et `_internal\` à la
  racine) avant d'écrire la bonne — un poste mis à jour depuis 1.0.0/1.0.1/1.0.2 n'en garde pas un
  double. La section de désinstallation, qui visait déjà le sous-dossier, devient exacte.
- Preuve sur ce poste, après réinstallation silencieuse : `multicommerce-serveur.exe` est bien
  **enfant** de `MultiCommercePOS.exe`, écoute sur 8001 (8000 étant pris par un autre logiciel),
  republie `server.json` en `"version": "1.0.3"` avec son propre pid, et la caisse demande
  `/cash-sessions/current/`, `/dashboard/summary/`, `/stocks/alerts/` et `/outbox/journal/` — réponse
  401 : le moteur est vivant, aucune session ouverte, **l'écran affiché est bien la connexion**.

**Le rapport de séance de la caisse s'imprime enfin (`frontend/src/pages/Cash.tsx`)**
- « Imprimer / PDF » sortait une page blanche : le document était monté dans une fenêtre modale,
  dans `#root`, que la feuille de style masque à l'impression. Il passe par le portail
  `#print-root`, comme les factures.
- Les impressions prennent maintenant une vraie page A4 (`@page`) et une ligne de tableau ne se coupe
  plus entre deux pages.

**Le démarrage n'est plus une affiche (`frontend/src/desktop/ActivationGate.tsx`, `frontend/index.html`)**
- Le panneau bleu de promotion laisse place à un fond sobre, le logo, le nom du produit et une ligne
  d'état : ce qui se passe pendant que le serveur local prépare la base.
- **L'écran de connexion perd sa plaquette (`frontend/src/pages/Login.tsx`)** : le volet bleu de
  gauche est supprimé, la carte de connexion est centrée sur la page, surmontée du logo et du nom du
  produit. Les trois arguments de vente, l'accroche « Vos boutiques. Une seule plateforme. » et les
  pastilles « 100 % hébergé chez vous / FC + USD / 0 donnée envoyée au cloud » ont disparu — on ouvre
  sa caisse pour encaisser.
- Un écran de chargement statique tient la fenêtre dès l'ouverture : plus de battement blanc avant
  que la caisse n'apparaisse.

**Le poste ne peut plus se tromper de serveur (`frontend/vite.config.ts`, `frontend/src/api/client.ts`)**
- Le port 8000 est souvent occupé par un autre logiciel sur le poste. La caisse et le serveur de
  développement testent les ports 8000 à 8019 — la même fenêtre que le lanceur du poste congelé —
  et ne retiennent que celui qui répond
  `product: multicommerce-pos` sur `/health/` : une réponse d'un logiciel tiers n'est jamais prise
  pour la nôtre, et l'écran n'affiche plus une page d'erreur HTML brute.

**Le comptoir parle français (`frontend/src/pages/…`)**
- Les adresses d'API, les ports, les slugs de permission (`report.view`) et le franglais
  (« search serveur ») disparaissent des messages vus par le gérant. `ScreenGuard` garde le détail
  technique, mais replié dans « Détail technique (à transmettre au support) ».
- L'assistant « Première configuration » ne pré-remplit plus une fausse boutique : les champs sont
  vides, les exemples disent ce qu'on attend, et le code PIN ne propose plus `1234`.

### Testé

- 307 tests backend (`python -m pytest`), dont 11 sur les exports : pièce jointe et nom du fichier,
  compte de résultat relu dans le classeur, mêmes chiffres que l'écran, refus du caissier, boutique
  hors périmètre, mois vide, et parts de fournisseurs qui ne dépassent jamais 100 %.
- `npx tsc -b` sans erreur. `npx oxlint src` : 0 erreur, 13 avertissements (pureté d'un composant et
  repli hors-ligne, aucun impact sur le comptoir).
- **Le paquet installé, pas seulement le serveur testé à la main** : désinstallation puis installation
  silencieuse de la 1.0.3 sur ce poste, ouverture de la caisse, arbre des processus et `server.json`
  relus (voir le bloc « L'installeur déposait le serveur congelé au mauvais endroit »).
- **Les exports prouvés dans le binaire congelé** : le serveur emballé (`packaging\staging`) a produit,
  sur un poste vierge, un PDF de 6 667 octets (`%PDF`…`%%EOF`) et un classeur de 13 804 octets
  (en-tête `PK`) — `reportlab` embarque ses polices via `collect_data_files` dans
  `multicommerce-serveur.spec`, sinon le PDF n'aurait planté que chez le client.
- **Gate d'installation vierge** passé sur le staging réel : aucun `*.db*`, `secret.key`, `server.json`,
  `.env`, `media/`, `backups/`, `outbox/`, `logs/`, et aucune mention de la boutique de démonstration.



**Le comptoir ne peut plus tomber en écran noir, la caisse devient ronde, et l'« Unité de base » se
voit depuis le catalogue.** Les données d'un poste déjà installé (`C:\ProgramData\MultiCommercePOS`)
sont conservées à l'identique : base, médias, sauvegardes, file hors-ligne et `secret.key`.

### Corrigé

**« Entrées de stock » ne plonge plus la fenêtre dans le noir (`frontend/src/pages/Entries.tsx`)**
- Cause : un bon d'achat lu depuis le cache de lecture du poste (réponse d'une version précédente)
  n'avait ni `lines` ni `receipts` ; l'écran demandait leur longueur et l'exception démontait toute
  l'application. Les lignes et les entrées sont maintenant normalisées à la lecture : **zéro affiche
  zéro**, et rien n'arrête l'écran.
- **Barrière d'écran** (`frontend/src/components/ScreenGuard.tsx`) posée sur chaque page et sur
  l'ensemble de la caisse : si un écran devait encore se planter, il se remplace lui-même par un
  message en français (« L'écran « … » s'est arrêté. Rien n'est perdu ») avec *Rouvrir cet écran*,
  *Revenir au tableau de bord*, *Recharger la caisse* et le remède serveur. Le reste du comptoir
  continue de fonctionner autour de lui.

### Ajouté

**La base du client est archivée avant de changer de forme (`backend/desktop_server.py`)**
- Mettre à jour un poste, c'est faire courir des migrations sur les ventes réelles du commerçant. Le
  lanceur congelé détecte maintenant s'il reste des migrations à appliquer et, dans ce cas seulement,
  écrit une archive `sauvegarde-…-avant-mise-a-jour.zip` **avant** de toucher à la base. Une base à
  jour ne produit pas d'archive de plus à chaque ouverture.
- Si l'archive échoue (disque plein, droits refusés), le serveur démarre quand même et le note dans
  le journal : l'archivage ne bloque jamais la caisse.

**Unité de base : visible, modifiable et filtrable (`backend/products/`, `frontend/src/lib/units.ts`)**
- 14 unités de comptoir en français : unité, pièce, kg, g, litre, ml, mètre, lot/pack, carton, sac,
  bidon, botte, douzaine, plateau. Une seule liste côté serveur (`UNIT_CHOICES`) : l'import CSV,
  l'écran Produits et la caisse puisent dans la même grille, et `carton` ou `Bidon` passés en CSV
  sont acceptés.
- Colonne **« Unité de base »** dans Produits, réglable **en ligne** sans rouvrir la fiche, plus un
  filtre « Toutes unités de base » (`?base_unit=carton`) côté serveur. Changer l'unité ne touche pas
  le stock déjà compté : c'est une façon de lire la même quantité.
- **« Rayons du catalogue »** affiche les unités réellement rangées dans chaque rayon ; un rayon qui
  mélange plusieurs unités se signale en ambre. Une seule requête de plus pour la liste, grâce au
  `prefetch` des produits (`products/views.py`).

**Menu « Nouvelle dépense » (`frontend/src/components/AppShell.tsx`, `pages/Cash.tsx`)**
- Entrée directe dans le menu (droit `expense.manage`) qui **ouvre le formulaire tout de suite** :
  fini de chercher le bouton dans la page du fond de caisse. Mêmes contrôles qu'avant (libellé,
  montant, motif, espèces seulement si une séance est ouverte).

### Modifié

**Caisse (POS) ronde**
- Bouton flottant **« Caisse »** devenu un cercle de 80 px, et coins arrondis sur toute la fenêtre de
  caisse : vignettes produits, moyens de paiement, sélecteur de vue, quantités, fidélité, remises et
  bandeau des totaux.
- Les unités s'affichent en abrégé (« 4 carton », « 12 unité ») au lieu d'un code `u` brut.

**Version et packaging**
- `backend/core/product.py`, `SPECTACULAR_SETTINGS`, `frontend/src-tauri/tauri.conf.json`,
  `packaging/construire-installeur.ps1` et `docs/openapi.yaml` passent à **1.0.2**.

## [1.0.1] — 2026-10-22

**Livraison de proximité : la caisse du matin s'ouvre seule, la cloche devient utile, et le langage
client remplace le jargon technique.**
`MultiCommercePOS-Setup-1.0.1.exe` s'installe par-dessus la 1.0.0 sans toucher aux données du poste
(`C:\ProgramData\MultiCommercePOS` est conservé) : base, médias, sauvegardes, file hors-ligne et
`secret.key` restent en place.

### Corrigé

**Le caissier ouvre et clôture sa propre séance (`backend/accounts/`, `frontend/src/pages/Till.tsx`, `Pos.tsx`)**
- Un caissier qui arrive le matin trouvait la caisse fermée, sans pouvoir l'ouvrir : il restait bloqué
  avant la première vente. Il dispose maintenant des droits `CASH_VIEW` + `CASH_SHIFT` — assez pour
  ouvrir, encaisser, entrer et sortir de l'argent, et clôturer sa séance.
- Le **fond de caisse** et les écritures des séances des autres opérateurs restent en **lecture seule** :
  il ne peut ni les modifier ni clôturer une séance qui n'est pas la sienne (`CASH_CLOSE` garde le gérant).
- Écarts de caisse et totaux recalculés côté serveur à la clôture, comme pour le gérant.

**« Backend injoignable » n'est plus une impasse (`frontend/src/components/ui.tsx`, `SyncBar`, `AppShell.tsx`)**
- Tout ce qui tournait autour de « le serveur est injoignable » devient un remède en français de comptoir :
  le moteur tourne **sur ce même poste**, il ne peut manquer que s'il n'a pas été ouvert, s'il a changé de
  port, ou si l'antivirus l'a arrêté.
- Bouton **« Relancer le serveur de la caisse »** et **Réessayer** sur chaque bandeau rouge, l'écran
  Serveur, la sonnerie et les écrans de rapport.
- Le message de la file d'attente ne dit plus « ces écritures échoueront » en abstraction : il nomme ce qui
  est réellement gardé sur le poste et ce qui repartira seul au retour du serveur.

### Ajouté

**La cloche est une vraie boîte d'alertes (`frontend/src/lib/useAlerts.ts`, `AppShell.tsx`)**
- Chaque alerte est un bouton qui **mène à l'écran concerné** (caisse à ouvrir, stock en rupture,
  file de synchronisation, licence sur le point d'expirer, écritures refusées).
- Le relevé est relu **chaque minute** quand le réseau répond, et immédiatement après une vente, une
  clôture ou un renvoi de file : le badge ne reste plus figé sur un chiffre de la veille.
- Trois sources seulement : la caisse du poste, les alertes de stock, la licence et le poste activés.
  Une alerte « serveur injoignable » y figure, avec son remède, au lieu d'un bandeau permanent.

### Modifié

**Langage client : plus un seul mot technique visible (`frontend/src/`)**
- Les rôles s'affichent en français (Propriétaire, Gérant, Caissier, Magasinier, Comptable,
  Consultation) avec une phrase qui dit ce que chacun peut faire, sur l'écran Utilisateurs comme
  dans les menus.
- Les étiquettes d'écran : « Application (frontend) » → « Écran de la caisse », « API (backend) » →
  « Serveur de la caisse », « Backend injoignable » → « Chiffres non à jour ».
- Fini `POST /sales-returns/`, `RETURN_IN`, `ESC/POS`, `WebUSB`, `PWA`, `.exe`, « idempotence »,
  « couche API » : les tickets, retours, avoirs et exports sont décrits avec les mots du comptoir.
- Le service worker (`frontend/public/sw.js`) ne renvoie plus « Backend injoignable hors-ligne » au
  magasin : « Le serveur de la caisse ne répond pas et ce poste n'a aucune lecture en mémoire. »
- Écran d'accueil : les trois arguments de vente remplacent le vocabulaire de la technique.

**Version et packaging**
- `backend/core/product.py`, `SPECTACULAR_SETTINGS`, `frontend/src-tauri/tauri.conf.json` et
  `packaging/construire-installeur.ps1` passent à **1.0.1** ; `/health/` et `server.json` publient la
  nouvelle version, que l'écran Serveur affiche.
- Le serveur congelé est **refabriqué** pour cette version (la 1.0.0 embarquée datait du 20/10 et ne
  contenait pas les permissions de la caisse du matin) : `pip`-free, PyInstaller onedir, même pipeline.

### Vérifié

- `npx tsc -b` sans erreur, `npx oxlint src` 10 avertissements / 0 erreur, `pytest` **265 passés**.
- Interface reconstruite puis testée dans le navigateur **serveur arrêté** : aucun des textes retirés
  n'apparaît dans le bundle (`dist`) ni à l'écran, chez le gérant comme chez la caissière.
- Caisse du matin validée en session caissière réelle : ouverture, vente, entrée/sortie d'espèces,
  clôture avec écart, fond de caisse en lecture seule.

## [1.0.0] — 2026-10-20

**Livraison : un seul installeur, tout embarqué, aucune installation technique chez le client.**
`MultiCommercePOS-Setup-1.0.0.exe` dépose la caisse, le serveur Django congelé, la base SQLite et
le moteur d'affichage WebView2. Le client ne voit ni Python, ni Node, ni terminal, et le poste
continue d'encaisser réseau coupé.

### Ajouté

**Serveur local congelé (`backend/multicommerce-serveur.spec`, `backend/desktop_server.py`)**
- PyInstaller **onedir** (pas onefile : démarrage rapide, journaux lisibles) — `migrate`,
  `collectstatic` et la sauvegarde du jour s'exécutent au lancement, sans intervention.
- **Port dynamique** : 8000 demandé, sinon le premier libre jusqu'à 8007. Une écoute déjà tenue
  par un autre logiciel du poste n'est jamais écrasée ni détournée (`SO_EXCLUSIVEADDRUSE`).
- Publication de `server.json` (`product`, `version`, `host`, `port`, `api_base`, `shared`,
  `lan_url`, `pid`, `migrated`) que la caisse lit pour se brancher seule.
- Données dans `C:\ProgramData\MultiCommercePOS` (base, `media/`, `logs/`, `backups/`, `outbox/`,
  `secret.key`) ; survit à la désinstallation et à la mise à jour.
- Écoute `127.0.0.1` par défaut ; le partage avec les autres caisses est un réglage explicite
  (`partage-reseau.json`, appliqué au redémarrage, règle de Pare-feu Windows comprise).
- La console Windows est en CP1252 : le lanceur force l'UTF-8 pour que ses messages français
  arrivent lisibles chez le client.

**Sidecar et démarrage automatique (`frontend/src-tauri/`)**
- La caisse Tauri lance le moteur à l'ouverture, **réutilise un serveur déjà vivant** au lieu
  d'en ouvrir un second, et le coupe à la fermeture. Commande `server_status` pour l'écran Serveur.
- `seedAutostart()` enregistre la caisse dans `HKCU\...\Run` : le poste est prêt à l'ouverture de
  Windows, sans droits administrateur.

**Assistant « Première configuration » (`frontend/src/pages/Setup.tsx`)**
- Nom de la boutique, devise, compte du gérant, PIN de caisse, imprimante — trois écrans qui
  remplacent `python manage.py init_client` et le terminal. Piloté par le drapeau `configured`
  renvoyé par l'API ; jamais de donnée de démonstration.

**Contrôle d'identité du serveur avant toute écriture (`frontend/src/api/client.ts`)**
- `/health/` est interrogé avant la connexion, avant l'encaissement et avant chaque
  synchronisation ; la caisse exige `product == "multicommerce-pos"`.
- Un serveur qui répond mais n'est pas MultiCommerce **bloque** la caisse : bandeau rouge en haut,
  encaissement refusé dans la fenêtre de vente, file de synchronisation gelée. Une réponse `200 OK`
  menteuse ne peut plus faire croire à un ticket qu'il est enregistré.
- `adoptBase()` garantit que l'adresse utilisée et l'identité vérifiée restent cohérentes ; une
  adresse de serveur tiers saisie dans Paramètres est refusée avant application.

**Cache de lecture côté application (`frontend/src/api/offline.ts`, objet store `reads`)**
- Le service worker ne met en cache que les GET de sa propre origine : dans le `.exe`, la caisse
  est servie par `tauri://localhost` et parle à `127.0.0.1:8001`, donc rien n'était resservi et le
  caissier se retrouvait devant un panier vide. Catalogue, catégories, variantes, stocks, clients,
  séance de caisse et réglages sont désormais copiés en IndexedDB et resservis serveur injoignable.
- `purgeApiCache()` vide ce cache à la déconnexion : aucune donnée commerciale ne reste lisible
  sur un poste partagé.

**Journal disque de la file (`mirror()` / `unmirror()` / `catchUpJournal()`)**
- Chaque écriture en attente est dupliquée dans `C:\ProgramData\MultiCommercePOS\outbox\` dès que
  le moteur est joignable, et retirée quand elle est partie. IndexedDB et le disque tiennent le
  même coup : si le poste de caisse tombe avant l'envoi, la trace existe hors du navigateur.
- Règle d'exploitation actée dans la doc : la file reste un **tampon**, l'historique vit dans la
  base serveur.

**Sauvegarde quotidienne et restauration en un clic (`backend/core/backup.py`)**
- Archive `sauvegarde-AAAA-MM-JJ-HhMM.zip` (base + `media/` + `manifest.json`) créée au démarrage
  si le jour n'a pas la sienne, forçage manuel et liste avec restauration depuis Paramètres.
- L'heure du nom est **celle de la machine**, pour correspondre à la date affichée à l'écran ;
  deux sauvegardes dans la même minute gardent chacune leur archive (suffixe `-{secondes}s`).
- Avant d'écraser, l'état courant est archivé sous `…-avant-restauration.zip`.
- Sur Windows le serveur tient ses annexes `-wal`/`-shm` ouvertes : `PermissionError [WinError 32]`
  sur l'écrasement du fichier. La restauration passe par `sqlite3.backup()` et remplace le contenu
  **table par table, serveur debout**, sans jamais déplacer un fichier en cours d'usage.

**Installateur NSIS unique (`packaging/installeur.nsi`, `packaging/construire-installeur.ps1`)**
- Remplace l'installateur Tauri et le téléchargement WebView2 au premier lancement : le moteur
  d'affichage est **embarqué hors-ligne** quand le runtime Microsoft est présent dans
  `packaging/webview2/`, sinon l'installeur avertit au lieu de dépendre d'Internet.
- Installation par utilisateur courant (`$LOCALAPPDATA\Programs\MultiCommercePOS`), aucun élévation,
  refus explicite si la caisse est encore ouverte, « Programmes et fonctionnalités » (HKCU),
  raccourcis menu Démarrer et bureau, compression `/SOLID lzma`.
- Sortie datée et horodatée : `livraison\MultiCommerce-POS-1.0.0\` avec son empreinte
  `INSTALLEUR-SHA256.txt` (le `.exe` n'est pas signé — certificat à acheter avant diffusion large).

### Modifié
- **Bandeaux de statut** : le file en attente, la synchronisation et le serveur injoignable sont
  passés **en bas** de la fenêtre (neutre, orange doux, vert), l'erreur bloquante d'une vente est
  affichée **dans** la fenêtre de vente, et le rouge en haut est réservé au seul cas non négociable :
  serveur joint incompatible. Textes normalisés — « 3 ventes en attente · Dernière synchronisation :
  12:41 », « 3 ventes envoyées avec succès ».
- **Fenêtre de vente hors-ligne** : seules les espèces sont acceptées ; le mobile, la carte et le
  crédit ne peuvent pas être vérifiés. Aucun prix, aucune TVA ni plafond de crédit recalculé côté
  client.
- **Date du ticket** : `occurred_at` porte l'instant réel de la vente et survit à la
  synchronisation ; `created_at` reste l'heure d'arrivée au serveur. Le ticket imprimé et l'écran
  Ventes utilisent `occurred_at`.
- **Heure du ticket** : les réglages sont en UTC, le papier sortait donc avec une heure décalée de
  la montre du client (`backend/sales/receipts.py`, `shop_tz()`). C'est le fuseau de la succursale
  — celui de l'entreprise en secours, le fuseau du serveur en dernier recours — qui s'imprime.
  Un fuseau mal saisi dans les réglages ne casse plus le ticket. Le payload transmet ce fuseau
  (`timezone`) et la facture à l'écran l'utilise : l'écran et le papier ne peuvent plus se
  contredire si l'horloge Windows du poste est mal réglée.
- **Recherche des ventes** : l'écran Ventes affiche « Référence client : … » mais la recherche ne
  portait que sur le numéro, les notes et le client. `client_reference` rejoint `search_fields` :
  la référence écrite par le poste de caisse retrouve bien son ticket (`backend/sales/views.py`).
- La caisse découvre le serveur local (ports 8000-8007) au lieu de dépendre d'une URL compilée :
  le même `.exe` convient à tous les clients.

### Testé
- `pytest` backend : **231 tests** verts. `npx tsc -b` frontend : zéro erreur (mode strict).
- Déroulé réel sur ce poste : vente hors-ligne remise en file puis synchronisée seule (base avec
  `source = 'offline'`, `occurred_at` 16:25 distinct de `created_at` 16:31) ; port 8000 repris par
  un autre logiciel → moteur publié sur 8001 et retrouvé par la caisse ; adresse d'un ERP tiers
  saisie dans Paramètres → test refusé, application refusée, bandeau rouge et encaissement suspendu
  après forçage ; sauvegarde du jour, forçage manuel, restauration d'une archive puis de l'archive
  témoin (ventes revenues à l'identique, aucun fichier `.restore.db` orphelin) ; installeur monté
  sans accès Internet.
- **Binaire livré reconstruit puis redéroulé de bout en bout** (`packaging\staging\multicommerce-serveur`
  sur un poste simulé neuf, dossier de données vide, port 8005, 20/10/2026 à 21:29) : `/health/`
  `configured: false` → assistant (licence `MCPOS-…` créée, 2 sièges) → connexion → catalogue →
  stock → code-barres → caisse + séance → vente 201 → **ticket papier 14:29 pour 13:29 UTC**
  (fuseau `Africa/Kinshasa` repris dans le payload) → ESC/POS 590 octets → rejouement de la même
  clé = un seul ticket et `?search=` retrouve la référence client → activation, heartbeat, refus
  d'une clé inconnue (403) et d'une empreinte trop courte (422) → sauvegarde/restauration dans les
  deux sens → `/admin/`, `/static/`, `/api/schema/` → journal `outbox/` écrit, listé, effacé →
  `server.json` au port réel. **55 contrôles, aucun échec.**
- Installeur final `MultiCommercePOS-Setup-1.0.0.exe` (236,3 Mo) produit à partir de ce staging
  vérifié, avec son `INSTALLEUR-SHA256.txt` et une note de livraison `LIVRAISON.md` dans
  `livraison\MultiCommerce-POS-1.0.0\`.

## [0.2.2] — 2026-10-19

### Corrigé
- **Changement de PIN** : `POST /api/v1/users/<id>/set-pin/` répondait 404 — l'action était
  exposée sous `set_pin` (le `url_path` par défaut conserve le soulignement). `url_path="set-pin"`
  explicite ; `user.manage` requis, action journalisée.
- **Taux de change en édition partielle** : un PATCH qui n'apporte que le taux levait un
  422 « Données invalides » (la validation comparait les devises absentes du payload).
  `ExchangeRateSerializer.validate` reprend désormais les devises de l'instance.
- **Erreur interne (500) à l'enregistrement d'une entreprise** : `_json_safe` du journal
  d'audit ne sérialisait pas les structures imbriquées (liste/dict contenant des `datetime`).
  La conversion est récursive.
- **Import du logo** : le champ URL seul ne permettait pas de choisir un fichier. Nouvel
  endpoint `POST /api/v1/companies/<id>/logo/` (multipart, `company.manage`) avec validation
  stricte par signature d'octets (JPEG `FF D8 FF`, PNG `89 50 4E 47 …`), plafond 2 Mo et
  noms générés `logos/<entreprise>-<hasard>.<ext>` ; côté interface, bouton **« Parcourir… »**,
  aperçu et message d'erreur en français. Le client API envoie les `FormData` sans
  `Content-Type` JSON et ne les met jamais en file d'attente hors-ligne.

### Ajouté
- 11 tests : PIN (succès / longueur invalide / caissier sans droit), logo (PNG stocké,
  non-image, trop volumineux, fichier manquant, 403 caissier), taux (PATCH partiel, devises
  identiques). `MEDIA_ROOT` isolé en temporary directory pour la suite de tests.

**Qualité** — 192 tests pytest (167 → 192), `tsc -b` propre, installateur
`MultiCommerce POS_0.2.2_x64-setup.exe` compilé, installé et lancé sur le poste.

## [0.2.1] — 2026-10-14

Purge de toutes les traces de démonstration visibles (comptes de démo pré-remplis,
placeholders +225/Abidjan, copyright « Groupe Soleil », 12 visuels de démo), commande
`init_client` pour créer une installation client propre en une passe, et
**MultiCommerce Keygen 0.1.0** : application Tauri séparée, réservée à l'éditeur, qui
génère les clés de licence via l'API admin (`licensing/admin/licenses/`) — ne jamais la
laisser chez un client.

### Ajouté

**Licences d'exploitation (backend)**
- App `licensing` : `License` (clé `MCPOS-XXXX-XXXX-XXXX` sans caractères ambigus, sièges,
  échéance, statuts actif / suspendu / révoqué — jamais de suppression), `Activation`
  (empreinte matérielle MachineGuid, dernier contact, IP), endpoints publics throttlés
  `POST /api/v1/licensing/activate/` et `/heartbeat/`, refus explicites en français (clé
  inconnue, suspendue, révoquée, expirée, sièges épuisés), jeton signé `TimestampSigner`
  (30 jours) qui porte la grâce hors-ligne, commande `create_license`, admin Django, 14 tests.
- Journalisation dédiée : activations, renouvellements et **refus** tracés
  (`LICENSE`, `LICENSE_REFUSED`).

**Desktop (Tauri 2) — écran d'activation et installateur**
- `frontend/src/desktop/` : client d'activation/heartbeat (`licensing.ts`, état de grâce,
  erreurs typées) et `ActivationGate.tsx` (phases vérification / activation / refus /
  grâce épuisée / prêt) affiché uniquement en desktop (`__TAURI_INTERNALS__`).
- Commande Rust `machine_id` (MachineGuid Windows) pour l'empreinte du poste.
- **Installateur NSIS `MultiCommerce POS_0.1.0_x64-setup.exe` compilé, installé et activé
  pour de vrai sur le poste** : 1 siège consommé sur 5, relance → connexion directe
  (heartbeat silencieux), connexion caissier → tableau de bord sur les données réelles.
- Grâce hors-ligne 30 jours : serveur injoignable (réseau coupé, 429, 5xx) → la caisse
  démarre sans bruit ; grâce épuisée → écran dédié avec relance.

### Corrigé
- CORS : les origines Tauri (`http(s)://tauri.localhost`) sont **toujours** fusionnées dans
  `CORS_ALLOWED_ORIGINS` — un `.env` de production qui fixe la variable ne peut plus casser
  le `.exe` ; `x-branch-id` ajouté à `CORS_ALLOW_HEADERS` (sans lui, le préflight de toute
  requête authentifiée du desktop échoue).
- Reverse proxy TLS : `SECURE_PROXY_SSL_HEADER` ajouté à `production.py` (sans lui,
  `SECURE_SSL_REDIRECT` bouclait derrière un proxy qui termine le TLS) ; `frontend/nginx.conf`
  relaie le `X-Forwarded-Proto` d'origine (`map` avec repli `$scheme` pour l'accès direct).
- `tauri.conf.json` : `installMode` NSIS `perUser` (invalide) → `currentUser`.
- `licensing/tests.py` : le jeton volontairement expiré est forgé en monkeypatchant l'horloge
  de `django.core.signing` (`signing.dumps` n'accepte pas de `timestamp`).
- `LicenseError.unreachable` : 429 et 5xx comptent comme « serveur injoignable » (fenêtre de
  grâce) et non comme un refus — une passerelle en 502 ne reverrouille plus une caisse en
  règle.

### Documentation
- `docs/PRODUCTION.md` : mode opératoire de bout en bout — serveur, HTTPS, sauvegardes,
  build de l'installateur de production (URL HTTPS + CSP), licences client, installation en
  boutique, mises à jour, table de conformité à la spécification.
- `README.md`, `ARCHITECTURE.md`, `docs/HORS_LIGNE_ET_DESKTOP.md` et `docs/TESTS_LOCAUX.md`
  mis à jour (compteurs réels, desktop licencié, preuves d'exécution).

**Qualité** — 167 tests pytest (153 → 167 : licences — activation, sièges, jeton expiré,
heartbeat, révocation, journalisation des refus).

## [0.2.0] — 2026-10-13

### Ajouté

**Frontend branché sur l'API (fin du tout-maquette)**
- Couche réseau `src/api/` : client fetch avec Bearer + `X-Branch-Id`, revalidation de
  session en vol unique sur 401, erreurs normalisées en français avec `fieldErrors`,
  pagination automatique, machine à états `online / offline / syncing / error`.
- Session réelle `src/api/session.ts` : profils, branches autorisées, droits `can()`,
  déconnexion qui purge le cache et blacklist le refresh token.
- 13 écrans câblés sur les endpoints : Login, PIN, sélection de branche, tableau de bord,
  POS, produits, stocks et transferts, caisse, clients, ventes et retours, achats,
  rapports, paramètres. Suppression de `src/data/mock.ts` : plus aucune donnée inventée.
- Tableau de bord : 6 KPI serveur, courbe d'encaissement 7 jours, mix de paiement,
  performance par branche sur 30 jours, meilleures ventes, alertes de stock, flux d'audit.
- POS aligné sur le contrat serveur : remises par ligne, fidélité (1 point = 10 FCFA,
  plafonds serveur), paiements multi-modes avec somme exacte exigée, `mobile_money` avec
  référence, crédit adossé à un client, paniers en attente, scan code-barres, ticket ESC/POS.

**Hors-ligne et desktop**
- PWA : `manifest.webmanifest` (standalone, raccourcis POS et tableau de bord), service
  worker `sw.js` (shell pré-caché, navigation réseau-d'abord, assets en
  stale-while-revalidate, `GET /api/v1` en cache « dernière valeur connue », repli 504
  `offline`), enregistrement limité au build de production.
- File d'attente hors-ligne IndexedDB `multicommerce-pos/outbox` : écritures métier mises
  en file, dédupliquées, rejouées dans l'ordre par `sync()`, arrêt sur premier échec.
- Squelette desktop Tauri 2 : fenêtre 1360×860, CSP fermée, plugin single-instance,
  bundle NSIS + MSI, **aucune capacité `fs` ni `shell`** ; scripts `desktop:dev|build|icons`.

**Livrables d'exploitation**
- `docker-compose.yml` : PostgreSQL 16, Redis 7, API gunicorn, worker Celery, web nginx
  (même origin, `/api` relaié, `sw.js` non caché, assets hachés immutable).
- `Dockerfile` (backend) et `frontend/Dockerfile` + `frontend/nginx.conf`.
- `ops/pg-backup.sh` : dump gzip horodaté, intégrité vérifiée, rétention 14 jours.
- `ops/pg-restore.sh` : procédure documentée, contrôle du dump puis du nombre de migrations.
- `backend/requirements.txt`, `.env.example`, `frontend/.env.example`.
- `README.md`, `ARCHITECTURE.md` (avec les écarts de stack justifiés), ce `CHANGELOG.md`,
  `docs/HORS_LIGNE_ET_DESKTOP.md`.

### Corrigé
- `src/api/offline.ts` : typage de la clé IndexedDB (`IDBValidKey` puis conversion), qui
  bloquait la compilation stricte.
- `frontend/vite-env.d.ts` absent : `import.meta.env` n'était pas typé.
- POS : le mécanisme de mise en attente du panier utilisait une variable de module non
  réactive qui n'atteignait jamais la charge utile de la vente ; remplacé par un état.
- Montants et quantités reçus en chaînes `Decimal` : ajout de `num()`, `moneyOf()`, `qtyOf()`
  plutôt qu'une conversion implicite en nombre.
- `resources.ts` : la réception de transfert attend `{line, quantity}` côté serveur, pas
  `{variant, quantity}` ; la signature est alignée sur le backend.
- Déconnexion : purge du cache API du service worker (fin de vie de session propre).
- `ExpenseSerializer` : le champ déclaré `category_label` manquait dans `Meta.fields`, ce qui faisait
  planter `GET /api/v1/expenses/` en 500 et vidait l'onglet Dépenses de la caisse. Champ redondant
  supprimé (`category` est déjà exposé) ; un contrôle programmatique des 121 sérialiseurs du projet
  n'en trouve plus aucun dans cet état, et `cash/tests.py` couvre désormais la liste elle-même.
- Numérotation des ventes : `_next_number()` se basait sur le nombre de ventes du jour, ce qui entrait
  en collision avec la contrainte unique `(company, branch, number)` dès qu'une ligne était datée en
  arrière (jeu de démonstration, import, annulation). La séquence suit maintenant le plus grand numéro
  posé sur la série du jour, branche verrouillée par `select_for_update()`.
- Caisse du POS : `/cash-sessions/current/` renvoie une enveloppe `{session, movements, registers}` ;
  le POS la traitait comme la séance elle-même, envoyait `session: null` à chaque encaissement et
  n'affichait jamais l'avertissement « aucune séance ouverte ». Typé `CashCurrent`, branché sur
  `.session`, espèces de nouveau journalisées.
- `AuditEntry` : le type frontend ne correspondait pas au sérialiseur (colonnes restées vides) ;
  réaligné sur `action_label` / `user_label`, filtre d'action indexé sur `code`.
- Achats : `receive` attend `{line, quantity}` (identifiant de la ligne) et non `{variant, quantity}` ;
  type frontend et charge utile alignés, la clé `variant` inutile supprimée.

### Complété (suite du câblage)
- Couche API achats : `archiveSupplier` (DELETE = archivage logique côté serveur, le champ `status`
  étant en lecture seule au sérialiseur), `updateOrder` (PATCH) et `cancelOrder` (DELETE → `cancelled`).
- Écran Achats : bouton « Annuler » avec confirmation, message d'erreur serveur remonté, pied de tableau
  qui décrit le comportement réel au lieu de l'ancienne limite. Les trois gestes sont testés
  (`purchases/tests.py`).
- Granularité des permissions d'action **prouvée par test** : `customers/{id}/repay/` est refusé (403)
  avec `customer.manage` seul, accordé dès l'ajout de `credit.manage` ; une action `GET` muette retombe
  sur la carte du viewset. `ARCHITECTURE.md` §5 corrige l'avertissement initial, qui ne tenait pas.
- POS : appel `Boolean()` redondant sur le bouton ticket (oxlint).

### Complété (photos produits dans les achats)

- Ligne de bon de commande enrichie d'une `image_url` serveur (vignette de la variante, sinon
  du produit) ; `purchases/tests.py` couvre la présence, le repli sur l'image produit et
  l'absence de visuel (chaîne vide, jamais d'erreur).
- Écran Achats : miniature dans l'aperçu de variante (création de bon) et sur chaque ligne de
  la modale de réception, avec repli initiales si le visuel manque — reconnaître l'article au
  déchargement même si la photo n'a jamais été chargée.
- Service worker : cache `mc-pos-v1-media` pour les `/media/…` (cache d'abord, rafraîchi en
  arrière-plan) ; proxy `/media` ajouté à Vite en dev et en preview pour rester sur une seule
  origine, condition pour que les photos entrent dans le cache.
- Repli passerelle du SW : un `502/503/504` sur un GET `/api/v1` (nginx ou proxy sans amont)
  est traité comme backend injoignable et sert la dernière lecture en cache au lieu de le
  remonter tel quel à l'écran.
- `seed_demo` rattache 12 visuels livrés avec le dépôt (`backend/media/products/`) à la
  première exécution, sans jamais écraser un visuel déjà posé.

**Qualité** — 153 tests pytest (144 → 150 : liste des dépenses, deux garde-fous de permission
d'action, annulation / bon réceptionné non annulable / édition limitée au brouillon ;
150 → 153 : vignette de ligne de bon — présente, repli produit, absente).

## [0.1.0] — 2026-10-13

### Ajouté

**Fondation backend**
- Django 6.1 + DRF 3.18, settings séparés `base / development / production / test`,
  configuration lue par `django-environ`.
- 12 apps : `core`, `audit`, `companies`, `branches`, `accounts`, `products`, `inventory`,
  `customers`, `sales`, `cash`, `transfers`, `purchases` — 44 modèles, 20 migrations.
- Authentification : mot de passe, code PIN à 4 chiffres, rotation de jeton, déconnexion,
  changement de branche, réinitialisation par e-mail ; `LoginLog` (succès et échecs).
- Autorisation : 36 codes de permission, rôles paramétrables, `ScopedDataAccess`,
  catalogue de 22 modules activables par branche.
- Sécurité : Argon2 en premier hasheur, JWT 15 min + refresh 7 j rotatif et blacklisté,
  throttling distinct login/pin/reset/sensitive/sync, HSTS et cookies sûrs en production,
  `X_FRAME_OPTIONS=DENY`, `SECURE_CONTENT_TYPE_NOSNIFF`.
- Audit : `AuditLog` immuable + middleware de contexte, journalisation des connexions,
  rôles, annulations, remises, suppressions, ajustements, mouvements de caisse.

**Domaine métier**
- Catalogue : catégories, produits, variantes (SKU, code-barres, prix, TVA), attributs,
  génération de variantes, import CSV avec `dry_run`, recherche par scan.
- Stock : `Stock` par branche, `StockMovement` immuable, ajustements avec idempotence,
  inventaire initial, évaluation coût/vente, alertes de rupture et de seuil bas.
- Transfers inter-branches : cycle demandé → expédié → reçu / annulé, disponibilité source,
  décote de valeur.
- Achats : fournisseurs, bons de commande, réception totale ou partielle qui entre le stock.
- Clients : fiches, crédit client avec plafond et remboursements, fidélité (500 FCFA = 1
  point, 1 point = 10 FCFA).
- Ventes : encaissement multi-modes (espèces, mobile money, carte, virement, crédit),
  remises plafonnées, TVA et arrondi fiscal recalculés serveur, paniers en attente,
  retours et avoirs, annulation motivée, ticket ESC/POS, idempotence de caisse.
- Caisse : registres, ouverture avec fond, dépôts/retraits/dépenses, clôture avec écart
  calculé serveur et rapport.
- Transverse : multi-devises et taux de change, modèles de TVA, `SystemSetting`,
  `dashboard/summary`, journal d'audit, `seed_demo` (--reset), `smoke_api`.

**Qualité**
- 144 tests pytest (authentification, portée, permissions, catalogue, stock, transferts,
  achats, clients, ventes, caisse).
- Schéma OpenAPI 3 généré (`docs/openapi.yaml`, `/api/schema/`, `/api/docs/`).
- `docs/TESTS_LOCAUX.md` : commandes de validation sur un poste sans Docker.

[0.3.0]: #top
[0.2.0]: #top
[0.1.0]: #top
