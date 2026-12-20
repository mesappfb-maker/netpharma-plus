# Lancer et tester NetPharma+ en local

Testé sur Windows avec le Python du système (`C:\Python314\python.exe`), **sans Docker ni
PostgreSQL** : en local Django utilise le SQLite `backend/netpharma.db`. Les scripts
console de pip ne sont pas dans le `PATH`, d'où `python manage.py …` et `python -m pytest`.

> `seed_demo` est un jeu de **développement**. Il ne doit **jamais** être lancé sur la base d'un
> client : la livraison 1.1.0 naît vide et se remplit par l'assistant « Première configuration ».
> Le poste de développement a son propre fichier `backend/netpharma.db` ; les tests, eux,
> tournent sur une base SQLite en mémoire et n'y touchent pas.

## 1. Backend

```powershell
cd backend
$env:PYTHONIOENCODING="utf-8"        # sans cela les accents plantent sous Windows
C:\Python314\python.exe manage.py migrate                 # crée les tables
C:\Python314\python.exe manage.py seed_demo               # jeu de données de démonstration (idempotent)
C:\Python314\python.exe manage.py seed_demo --reset       # vide la base puis recharge tout le jeu de démo
C:\Python314\python.exe manage.py smoke_api               # 27 vérifications du cycle API (code de sortie non nul si échec)
C:\Python314\python.exe manage.py runserver 8000          # API + Swagger
```

`seed_demo --reset` reconstruit un univers complet et cohérent, écrit **uniquement via les
services métier** (les journaux `StockMovement` / `CashMovement` / `CreditMovement` /
`LoyaltyEntry` ne sont jamais créés à la main). Le jeu contient :

| Entité | Quantité |
| --- | --- |
| Succursales / utilisateurs / produits / variantes | 4 / 5 / 12 / 14 |
| Clients (particuliers + sociétés, plafonds de crédit) | 8 |
| Ventes (7 derniers jours, espèces/carte/mobile money/crédit/virement) | 21 |
| — dont retours clients / vente annulée / paniers en attente | 2 / 1 / 2 |
| Fournisseurs / bons de commande / transferts inter-branches | 4 / 4 / 4 |
| Registres de caisse / séances ouvertes | 3 / 3 |

### Endpoints

| Endpoint | URL |
| --- | --- |
| Santé | http://127.0.0.1:8000/api/v1/health/ |
| Tableau de bord | http://127.0.0.1:8000/api/v1/dashboard/summary/ |
| Clients | http://127.0.0.1:8000/api/v1/customers/ |
| Ventes / ticket | http://127.0.0.1:8000/api/v1/sales/ · `/sales/{id}/ticket/` |
| Caisse (séances) | http://127.0.0.1:8000/api/v1/cash-sessions/ |
| Transferts / achats | http://127.0.0.1:8000/api/v1/transfers/ · `/purchase-orders/` |
| Swagger UI | http://127.0.0.1:8000/api/docs/ |
| Schéma OpenAPI | http://127.0.0.1:8000/api/schema/ |
| Django admin | http://127.0.0.1:8000/admin/ |

Les listes branchées (ventes, caisse, transferts…) exigent l'en-tête `X-Branch-Id`.

Comptes créés par `seed_demo` — **mot de passe commun `Soleil#2026`**, PIN de caisse indiqué :

| Rôle | Identifiant | PIN |
| --- | --- | --- |
| Super-admin | `admin@soleil.ci` | `2468` |
| Responsable régional | `marc.manager@soleil.ci` | `9090` |
| Caissier (BLV01) | `koffi.n@soleil.ci` | `1357` |
| Caissière (COC02) | `aicha.cocody@soleil.ci` | `1122` |
| Caissière (PHA03) | `fatou.pharma@soleil.ci` | `3344` |

### Tests unitaires et d'intégration

```powershell
cd backend
$env:PYTHONIOENCODING="utf-8"
C:\Python314\python.exe -m pytest -p no:warnings -q   # 379 tests
C:\Python314\python.exe -m pytest -p no:warnings -q accounts
```

La configuration pytest est `config/settings.test` (base SQLite en mémoire, SHA/MD5 pour les
hashages, throttling désactivé) définie dans `backend/pytest.ini`. Les tests utilisent une base
`:memory:` séparée : `seed_demo` n'a aucun impact sur `pytest`.

### Export du schéma OpenAPI

```powershell
cd backend
C:\Python314\python.exe manage.py spectacular --file ../docs/openapi.yaml
```

## 2. Frontend (branché sur l'API)

```powershell
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build    # vérifie les types (tsc -b) puis génère dist/
npm test         # tests frontend Vitest + Testing Library
npm run lint     # oxlint
```

Les écrans lisent `/api/v1` via le proxy Vite : lancer le backend d'abord. Sans base peuplée,
l'application s'ouvre sur l'assistant « Première configuration » — c'est le parcours client, et
il vaut le coup d'être refait à chaque modification de `Setup.tsx`. Après un `seed_demo`, les
comptes de test sont ceux du tableau plus haut (`admin@soleil.ci` / `Soleil#2026`, PIN `2468`).

## 3. Vérifier l'API à la main

```bash
# jeton d'accès
curl -s -X POST http://127.0.0.1:8000/api/v1/auth/login/ \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@soleil.ci","password":"Soleil#2026"}'

# avec le jeton (remplacer $TOKEN) — la branche active passe par l'en-tête
curl -s "http://127.0.0.1:8000/api/v1/stocks/?branch=1" \
  -H "Authorization: Bearer $TOKEN" -H "X-Branch-Id: 1"

curl -s "http://127.0.0.1:8000/api/v1/variants/scan/?barcode=6181006000004" \
  -H "Authorization: Bearer $TOKEN"
```

## 4. Moteur congelé et installeur, sans écraser son propre poste

Le serveur livré est un binaire PyInstaller, pas `runserver`. Pour le tester **sans toucher** à
l'installation de `C:\ProgramData\NetPharmaPlus` ni au port 8000 (qui peut être occupé par un
logiciel tiers sur ce poste), on lui donne un dossier de données jetable et un port d'essai :

```powershell
cd backend
$env:DJANGO_SETTINGS_MODULE = "config.settings.local"
python -m PyInstaller --noconfirm netpharma-serveur.spec `
  --distpath "$env:TEMP\netpharma-test-dist" --workpath "$env:TEMP\netpharma-test-build"

& "$env:TEMP\netpharma-test-dist\netpharma-serveur\netpharma-serveur.exe" `
  --port 8005 --data-dir "$env:TEMP\netpharma-test-donnees"
# → « MOTEUR DÉMARRÉ — http://127.0.0.1:8005/api/v1 »
curl -s http://127.0.0.1:8005/api/v1/health/   # product = netpharma-pos, configured = false
```

Vérifications attendues : migration faite au premier lancement, `secret.key` créé, sauvegarde du
jour dans `$TEMP\netpharma-test-donnees\backups`, `server.json` publié avec le port retenu. Pour
l'installeur complet (Python + Node + Rust dans le `PATH`, NSIS déjà téléchargé par Tauri) :

```powershell
$env:PATH += ";$HOME\.cargo\bin"
powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1
# → livraison\NetPharmaPlus-1.1.0\NetPharmaPlus-Setup-1.1.0.exe + INSTALLEUR-SHA256.txt
```

Le test d'installation se fait sur une **machine cliente vierge** (ou une machine virtuelle),
jamais par-dessus le poste de développement : l'installeur écrit dans
`$LOCALAPPDATA\Programs\NetPharmaPlus` et déposerait par-dessus la caisse déjà installée ici.
`packaging\webview2\` vide, l'installeur reste petit et se contente de vérifier le moteur du
poste ; avec le runtime Microsoft dedans, il embarque l'affichage hors-ligne (~250 Mo).

## 5. En production

Le mode opératoire complet est dans **[PRODUCTION.md](PRODUCTION.md)** : serveur Docker
(PostgreSQL + Redis + gunicorn + nginx), HTTPS, sauvegardes, licences, installateur `.exe`
et mises à jour. Sur ce poste de développement, Docker reste absent : `docker compose up`
n'a pas encore été déroulé.
