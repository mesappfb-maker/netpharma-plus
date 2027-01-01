# Red team — acquis NetPharma+ 1.1.3 et préparation de l'installateur 1.1.4

Date : 30/12/2026  
Périmètre : code 1.1.3 non commité, serveur local `127.0.0.1:8001`, export Tailscale, API, packaging/NSIS, mise à jour signée.  
Méthode : revue de code ciblée sur le diff 1.1.3, sondes HTTP en lecture seule sur le serveur local et `https://depot-facturation.tail2d900f.ts.net`, tests isolés dans une copie temporaire du backend. Aucune donnée métier ni configuration n'a été modifiée.

## Synthèse

Les acquis 1.1.3 sont globalement solides : le format de saisie Excel est cohérent, les rapports mensuel/journalier appliquent bien `report.financial` ET `product.cost`, les documents imprimés restent en devise réelle, le catalogue POS masque les ruptures à l'écran et l'installateur garde ses garde-fous (dossier de données protégé, nettoyage du staging, WebView2 embarqué, manifeste signé).

Plusieurs constats bloquent cependant la promesse « aucun coût sans `product.cost` » et doivent être corrigés avant la 1.1.4 :

1. **Trois fuites de coût/marge par l'API malgré le masquage des sérialiseurs** (confirmées par tests isolés pour deux d'entre elles, et en direct pour le filtre marge avec le rôle caissier).
2. **Le rapport journalier peut gonfler le bénéfice les jours de retour client ou d'annulation différée** (le remboursement n'est pas déduit du chiffre d'affaires alors que le retour en stock réduit le CMV).

Côté installateur, le livrable 1.1.3 n'est pas finalisé (normal à ce stade) et le dossier `packaging/staging` présent dans le dépôt est **périmé (documentation 1.1.1 et assets web différents du build courant)** : il ne faut jamais l'utiliser tel quel pour NSIS.

## Constats détaillés 1.1.3

### P1 — Fuites de coûts malgré `product.cost`

| # | Chemin | Preuve | Correction 1.1.4 |
|---|---|---|---|
| 1 | `GET /api/v1/products/?margin_min=…&margin_max=…` | Un caissier (sans `product.cost`) obtient `200` et `count=164` pour `margin_min=35&margin_max=35`, `count=591` pour 30–40 ; le coût et la marge restent `null` dans la fiche mais le filtre est un oracle de marge (le prix de vente étant public, on en déduit le coût). | Refuser ou ignorer les filtres `margin_min`/`margin_max` si l'utilisateur n'a pas `product.cost` ; ajouter un test API RBAC. |
| 2 | `POST /api/v1/products/bulk-margin/` | Un rôle personnalisé `product.manage` + `product.price` sans `product.cost` : la fiche produit renvoie `cost_price=null`, mais `dry_run=true, mode="set", value=0` renvoie dans `sample` un `new_price=420.00`, égal au coût réel (le `cost` est masqué mais pas `old_margin`, `new_margin`, `old_price`, `new_price`). | Exiger `product.cost` pour l'aperçu/applica­tion de marge, ou masquer aussi `old_margin`/`new_margin`/`new_price` (mais alors l'aperçu devient inutilisable) ; test d'API avec rôle sans `product.cost`. |
| 3 | `GET /api/v1/requisitions/suggestions/` | `build_requisition(..., can_cost=False)` masque `unit_cost` et `estimated_cost`, mais `last_supplier` contient toujours `unit_cost` (issu du dernier bon d'achat). Un profil `report.view` sans `product.cost` (rôle `viewer` par défaut) peut donc lire les prix d'achat fournisseurs. Test isolé reproduit : `last_supplier.unit_cost == "999.00"` avec `can_cost=False`. | Conditionner `last_supplier.unit_cost` à `can_cost` (ou retirer `unit_cost` de `last_supplier` quand interdit) ; test API avec un rôle sans `product.cost`. |

Points complémentaires à vérifier lors des correctifs :
- `ProductViewSet.bulk_margin` doit être testé avec les rôles par défaut et personnalisés ; le masquage frontend ne suffit pas.
- `StockSnapshotViewSet` autorise le tri par `cost_value` (inférence relative) ; à restreindre sans `product.cost` si ce n'est pas déjà couvert.
- L'import CSV produit (`product.import`) permet d'écrire `cost_price` sans `product.cost` ; vérifier si cela doit aussi exiger `product.cost`/`product.price`.

### P1 — Rapport journalier : retours et annulations différées

Le calcul `CMV = stock ouverture + entrées − stock clôture` inclut les mouvements `RETURN_IN` (retour client) et `SALE_REVERSAL` (annulation), mais :
- le chiffre d'affaires du jour ne déduit pas les remboursements/avoirs ;
- les retours ne sont affichés qu'à part (`ventes.retours`).

Conséquence : un retour client un jour sans vente augmente le stock final, rend le CMV négatif et affiche un **bénéfice positif égal au coût du produit**, sans déduire le remboursement. Une annulation de vente différée (vente la veille, annulation le lendemain) produit le même effet. Le commentaire de `_autres_entrees()` indique que les mouvements de caisse sont exclus pour ne pas compter deux fois la marchandise, mais le résultat périodique reste déséquilibré.

Décision attendue avant 1.1.4 : soit déduire les remboursements/avoirs du chiffre d'affaires et présenter un résultat net cohérent, soit baser le résultat sur le coût direct des lignes vendues et afficher l'écart de stock séparément. Ajouter des tests : retour client le jour même, retour le lendemain, annulation le lendemain, stock négatif.

Autres remarques rapport journalier :
- les quantités négatives sont ignorées dans `_valeur_stock` (comme dans le mensuel) ;
- en consolidation multi-branches, le fuseau retenu est celui de la première branche ;
- les contrôles de permissions ET, la validation de date/branche et l'absence d'export journalier sont conformes (vérifié en direct : `403` sans permission, `400` date invalide, `403` branche hors périmètre, `200` avec les deux permissions).

### P2 — Catalogue POS sans ruptures

Le masquage des ruptures est fait **uniquement côté frontend** (`PosCatalog.tsx::visibleInPosCatalog`) ; `GET /api/v1/products/pos/` continue de renvoyer tout le catalogue, y compris les produits à stock suivi à zéro/négatif (réponse observée ~3,3 Mo pour le caissier, `stock_state: "out"`). Conséquences :
- cohérence : tout autre consommateur de l'API POS (futur site client, écran mobile, tests API) verra encore les ruptures ;
- performance : le payload reste complet et le tri/filtrage des ruptures coûte côté navigateur.

Recommandation : filtrer côté serveur (ou ajouter un paramètre `in_stock_only`) tout en conservant les produits sans suivi de stock, les services et les quantités fractionnaires positives ; garder le repli frontend pour les anciens serveurs. Vérifier aussi que la vente directe par API refuse bien un produit en rupture sans `stock.allow_negative` (les paniers en attente restent rechargeables).

### P2 — Format Excel / devise d'affichage

- La grammaire `parseDecimalInput` / `normalize_decimal_text` est cohérente et couverte par les tests ; `0,500` reste `0.5`, `1,500` est traité comme 1 500 (format Excel) et les écritures ambiguës échouent.
- Les documents imprimés (factures, tickets, bons, étiquettes) utilisent toujours `moneyOf`/la devise réelle et non le contexte d'affichage USD ; le serveur produit les tickets en devise réelle. Bon point.
- Divergence mineure : `bulk_margin` et `ExchangeRateViewSet.set_daily` utilisent encore `Decimal(str(...))` et non `normalize_decimal_text` (notations scientifiques/format non unifié côté API) ; harmoniser serait plus propre, sans impact sécurité majeur.
- `set_daily` n'impose pas de borne haute côté serveur (seulement `> 0`) ; le frontend limite à 10 milliards. À aligner.

### P2 — Commandes en ligne (démo 1.1.3)

- Aperçu local uniquement confirmé (mémoire/localStorage, aucune écriture backend/stock) ; les tests imposent zéro requête réseau.
- Un badge **« Aperçu démo — prochaine mise à jour 1.1.4 »** a été ajouté à l'écran interne, sans modifier le parcours démo.
- Le module sécurisé (persistance serveur, API publique, sync, cloche/sonnerie) reste à implémenter en 1.1.4 ; les exigences du rapport red team précédent restent valables (médias privés, cache PWA, PIN/énumération, health, séparation public/interne).

## Installateur et livraison — état réel

### Constats bloquants / à corriger avant de produire l'installeur 1.1.4

1. **Livrable 1.1.3 incomplet** : `livraison/NetPharmaPlus-1.1.3/` ne contient que le catalogue `.xlsx` (pas de `NetPharmaPlus-Setup-1.1.3.exe`, ni `INSTALLEUR-SHA256.txt`, ni `manifest.json`). C'est cohérent avec la consigne de ne pas construire d'installeur maintenant, mais il faudra produire le paquet complet pour 1.1.4.
2. **`packaging/staging` est périmé et ne doit pas être empaqueté tel quel** :
   - documentation embarquée encore en **1.1.1** ;
   - assets web `index-oTBU73HZ.js` / `index-BZMKS_Ky.css` alors que `frontend/dist-web` courant contient `index-0oPFG8tm.js` / `index-DgBwtHyF.css` ;
   - `NetPharmaPlus.exe` du staging (5 771 776 octets) différent du binaire `src-tauri/target/release` courant (5 795 840 octets).
   Le script `construire-installeur.ps1` supprime et reconstruit `staging` ; si quelqu'un lance `makensis` directement, il produit un paquet obsolète. Ajouter un contrôle bloquant avant NSIS : version dans la documentation staging == `product.VERSION`, hash `index.html` staging == `frontend/dist-web/index.html`, et vérifier la version du serveur staging.
3. **Signature Authenticode toujours absente** : l'installeur est non signé (SmartScreen). La signature RSA du manifeste protège uniquement la MAJ intégrée ; elle ne remplace pas la signature du `.exe` pour une diffusion USB/téléchargement. Décider : certificat disponible pour 1.1.4, ou maintien assumé de l'avertissement SmartScreen avec publication HTTPS + SHA-256 + manifeste signé.
4. **`publier-release.py` : côté SHA-256 conditionnel** : `INSTALLEUR-SHA256.txt` n'est réécrit que s'il n'existe pas. Si on reconstruit le même numéro de version, l'ancien sidecar SHA peut être envoyé avec le nouvel installeur. Toujours réécrire/vérifier le sidecar avant upload, et vérifier que le nom de l'installeur (`--installer`) correspond à `NetPharmaPlus-Setup-<version>.exe`.
5. **Migrations et nouveaux modules 1.1.4** : `_snapshot_before_upgrade()` sauvegarde la base avant toute migration (bon point). Pour 1.1.4 :
   - ajouter toute nouvelle app Django à `APPS` dans `backend/netpharma-serveur.spec` (sinon imports/migrations absents du binaire PyInstaller) ;
   - si les ordonnances/justificatifs privés sortent de `media/`, les inclure dans `core/backup.py` (création + restauration) ou les stocker dans un sous-dossier sauvegardé ;
   - vérifier `makemigrations --check --dry-run`, puis tester une installation neuve et une mise à jour depuis 1.1.3 sur VM ;
   - mettre à jour toutes les versions (product.py, settings/OpenAPI, package.json, Cargo.toml, tauri.conf.json, docs, packaging/README, nouveau dossier `livraison/NetPharmaPlus-1.1.4` + catalogue + manifest + SHA).
6. **Mise à jour silencieuse** : le helper vérifie signature + SHA avant de lancer `/S`, attend la fermeture 30 min puis `taskkill /F /IM netpharma-serveur.exe` ; le `tasklist`/`taskkill` par nom d'image peut viser une autre session Windows si plusieurs utilisateurs ouvrent NetPharma+ sur le même poste. Risque faible mais à documenter/tester. Le helper relance l'application même si l'installeur a renvoyé un code d'erreur ; journaliser explicitement le code et ne pas masquer l'échec.
7. **NSIS** : `RequestExecutionLevel user`, refus si `NetPharmaPlus.exe`/`netpharma-serveur.exe` tourne, nettoyage des anciennes installations, conservation de `C:\ProgramData\NetPharmaPlus`, WebView2 hors-ligne embarqué (214 Mo présent dans `packaging/webview2`) : bons points. Pas de rollback si la copie échoue à mi-chemin ; à couvrir par un test VM.

### Points vérifiés conformes

- `packaging/staging` contrôlé : aucun `.db`, `secret.key`, `server.json`, `.env`, journal ou dossier de données client ; documentation sans identifiants de démo.
- ACL de `C:\ProgramData\NetPharmaPlus` : racine, `secret.key`, base et sous-dossiers `media`/`backups`/`logs`/`outbox` réservés à SYSTEM, Administrateurs et utilisateur du poste.
- Version 1.1.3 cohérente dans `product.py`, `config/settings/base.py`, `package.json`, `Cargo.toml`, `tauri.conf.json`, OpenAPI et guides ; `reports/journalier` présent dans `docs/openapi.yaml`.
- WebView2 embarqué et script de construction lisant la version depuis `backend/core/product.py` (pas de version en dur dans le script).

## Plan proposé pour 1.1.4

1. **Avant le module Commandes en ligne** :
   - corriger les 3 fuites RBAC (`margin_min/max`, `last_supplier.unit_cost`, `bulk_margin`) + tests API ;
   - corriger la comptabilité retours/annulations du rapport journalier + tests ;
   - durcissements du red team précédent : médias privés + cache PWA + PIN/énumération + health ; décider du partage Wi-Fi actif (recommandation : le désactiver au profit de Tailscale, ou le laisser seulement sur Wi-Fi de confiance avec HTTPS) ;
   - filtrer les ruptures aussi côté serveur POS.
2. **Module Commandes en ligne sécurisé** : persistance serveur, API publique isolée, idempotence, suivi par jeton aléatoire, ordonnances privées, machine à états, notifications + sync multi-postes + cloche/sonnerie, écran interne final, tests RBAC/sécurité.
3. **Installateur 1.1.4** : version bump complète, build propre PyInstaller/Tauri/web, contrôle staging (docs/hash/version), tests de mise à jour sur VM, manifeste signé RSA, sidecar SHA, décision Authenticode, publication.

## Décisions en attente

- **Partage Wi-Fi** : le désactiver (recommandé) ou le conserver ? Le serveur écoute actuellement sur `0.0.0.0:8001` en HTTP clair.
- **Retours dans le rapport journalier** : déduire les remboursements du chiffre d'affaires ou présenter un résultat basé sur le coût direct des ventes avec écart de stock séparé ?
- **Authenticode** : certificat prévu pour 1.1.4 ou livraison non signée assumée avec SHA-256/manifeste signé ?
