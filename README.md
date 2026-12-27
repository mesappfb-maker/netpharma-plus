# NetPharma+

> Gestion de la pharmacie au quotidien pour un contrôle total et transparent.
> **by fabricefb · +243 999 071 754**

Caisse et gestion de pharmacie **multi-branches** : lots et péremption, achats, retours,
stock, caisse, rapports, impression A4 et tickets 58/80 mm, avec un mode **hors-ligne** et un
conditionnement **desktop Windows** (installateur unique, sans terminal).

- Backend : **Django 6.1 · DRF 3.18 · PostgreSQL (prod) · Redis + Celery**
- Frontend : **React 19 · TypeScript 6 · Vite 8 · Tailwind 4**, PWA installable
- Desktop : **Tauri 2** — installateur NSIS compilé, installé et validé (activation par licence)
- 14 apps métier Django, 67 modèles, 38 routeurs DRF, 47 permissions, 22 modules activables
- **602 tests backend** (`pytest`) et suite frontend **Vitest / Testing Library**

Documentation : [ARCHITECTURE.md](ARCHITECTURE.md) ·
[CHANGELOG.md](CHANGELOG.md) · [mise en production](docs/PRODUCTION.md) ·
[démarrage et tests locaux](docs/TESTS_LOCAUX.md) ·
[hors-ligne et desktop](docs/HORS_LIGNE_ET_DESKTOP.md) ·
[schéma OpenAPI](docs/openapi.yaml)

---

## Démarrage rapide (poste de développement, sans Docker)

```bash
# 1. API Django (SQLite local)
cd backend
C:/Python314/python.exe -m pip install -r requirements.txt      # une seule fois
C:/Python314/python.exe manage.py migrate
C:/Python314/python.exe manage.py seed_demo                      # jeu de données de démo
C:/Python314/python.exe manage.py runserver 8000

# 2. Interface web (dans un autre terminal)
cd frontend
npm install
npm run dev                                                      # http://localhost:5173
```

Le proxy Vite relai `/api → http://127.0.0.1:8000` : aucune configuration n'est nécessaire.
`http://localhost:5173` → se connecter → code PIN → choisir une branche → tableau de bord.

### Comptes de démonstration

Mot de passe commun : `Soleil#2026`

| Rôle | Compte | PIN | Périmètre |
| --- | --- | --- | --- |
| Super-admin | `admin@soleil.ci` (Awa Traoré) | `2468` | toutes les branches |
| gérant | `marc.manager@soleil.ci` | `9090` | Marché Central + Pharmacie Nord |
| caissier | `koffi.n@soleil.ci` | `1357` | Marché Central |
| vendeuse | `aicha.cocody@soleil.ci` | `1122` | Cocody Mode |
| gérante pharmacie | `fatou.pharma@soleil.ci` | `3344` | Pharmacie Nord |

Branches : `BLV01` Marché Central (supermarché) · `COC02` Cocody Mode (boutique) ·
`PHA03` Pharmacie Nord (pharmacie) · `QUI04` Quincaillerie Sud (quincaillerie).
Régénérer le jeu : `python manage.py seed_demo --reset`.

## Commandes

| Objectif | Commande |
| --- | --- |
| Tests backend (602) | `cd backend && PYTHONIOENCODING=utf-8 C:/Python314/python.exe -m pytest -p no:warnings -q` |
| Vérification des types | `cd frontend && npx tsc -b` |
| Tests frontend (Vitest) | `cd frontend && npm test` |
| Build de production | `cd frontend && npm run build` (types `tsc -b` + bundle Vite) et `npm run build:web` (interface servie par le serveur local) |
| Lint | `cd frontend && npm run lint` |
| Schéma OpenAPI | `cd backend && C:/Python314/python.exe manage.py spectacular --file ../docs/openapi.yaml` |
| Smoke API de bout en bout | `cd backend && C:/Python314/python.exe manage.py smoke_api` |
| PWA en preview | `cd frontend && npm run build && npm run preview` |
| Application desktop (développement) | `cd frontend && npm run desktop:dev` |
| Installateur client complet | `powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1` (voir `packaging/README.md`) |
| Créer une licence client | `cd backend && C:/Python314/python.exe manage.py create_license --company 1 --months 12 --max-devices 3` |

## Prérequis exacts et structure du projet

Versions validées sur ce poste de construction (Windows 10/11 x64) :

- **Python 3.14** (`C:/Python314/python.exe`, Django 6.1.2, DRF 3.18.3) — paquets dans `backend/requirements.txt` (`pytest` et `pytest-django` pour les tests).
- **Node.js 24** (`v24.22.3` testé, npm 11) — dépendances dans `frontend/package.json`.
- **Chaîne Rust stable + Cargo** et **Visual Studio Build Tools C++** (pour Tauri 2), **WebView2 Runtime** (présent sur Windows 11).
- **PyInstaller** et **NSIS** (téléchargé automatiquement par Tauri dans `%LOCALAPPDATA%\tauri\NSIS\makensis.exe`).

```text
backend/                  Django + DRF : config/, 14 apps métier (core, accounts, products, inventory,
                          customers, sales, cash, purchases, transfers, branches, companies, reports,
                          audit, licensing), netpharma-serveur.spec (PyInstaller), manage.py
frontend/                 React 19 + TypeScript + Vite 8 + Tailwind 4 : src/pages, src/api, src/components,
                          src-tauri/ (Rust, tauri.conf.json, installeur NSIS)
packaging/                construire-installeur.ps1 (build complet + nettoyage anti-données), installeur.nsi,
                          publier-release.py (manifeste RSA signé + GitHub Releases)
docs/                     Guides d'installation, production, hors-ligne/desktop, nouveautés
```

### Déploiement et mise à jour de production

- **Poste commerçant Windows (standard)** : `powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1` produit `livraison/NetPharmaPlus-<version>/NetPharmaPlus-Setup-<version>.exe` (serveur local gelé sans aucune base de démonstration, interface desktop Tauri, interface web servie sur le réseau local, documentation). Installation par utilisateur sans droits administrateur ; les données vivent dans `%ProgramData%\NetPharmaPlus` (base SQLite, `secret.key`, `server.json`, sauvegardes) et ne sont jamais écrasées par une mise à jour.
- **Publication GitHub Releases et mise à jour en un clic** : commit/push des sources sur `main`, puis `python packaging/publier-release.py --version <version> --notes "..."` avec `GITHUB_TOKEN` (ou le gestionnaire d'identifiants Git) et la clé privée RSA hors dépôt `~/.netpharma/update-signing-key.pem`. L'application télécharge en tâche de fond le manifeste signé et l'installateur, vérifie la signature RSA et l'empreinte SHA-256, et n'installe/redémarre **qu'au clic** sur « Installer et redémarrer ».
- **Déploiement serveur conteneurisé (VPS)** : voir `docs/PRODUCTION.md` et la section « Déploiement conteneurisé » ci-dessous (`cp .env.example .env`, renseigner `DJANGO_SECRET_KEY`, `POSTGRES_PASSWORD`, `DJANGO_ALLOWED_HOSTS`, `DJANGO_CSRF_TRUSTED_ORIGINS`, puis `docker compose up --build` et `docker compose exec api python manage.py migrate`). La création de compte se fait par `createsuperuser` ou l'assistant de première configuration — jamais par `seed_demo` en production.

## Application desktop et licences

L'installateur Windows complet se construit avec `packaging\construire-installeur.ps1`
(serveur Django gelé par PyInstaller, caisse Tauri 2, interface web, documentation, NSIS) et
s'installe par utilisateur, sans droits administrateur. Au premier lancement, la caisse
demande une **clé de licence** (`NPHA-XXXX-XXXX-XXXX`) émise par le serveur :

```bash
# sur le serveur : entreprise → licence (la clé s'affiche une seule fois)
docker compose exec api python manage.py create_license --company 1 --months 12 --max-devices 3
```

Le poste est identifié par l'empreinte matérielle Windows (un siège par caisse, une
réinstallation ne consomme pas de siège), renouvelle sa licence par heartbeat à chaque
démarrage et fonctionne **30 jours hors-ligne** sans réseau. Une licence suspendue ou
révoquée reverrouille la caisse sur l'écran d'activation au retour du réseau.

Le mode opératoire complet — serveur, HTTPS, sauvegardes, build de l'installateur de
production, gestion des licences, installation chez le client — est dans
**[docs/PRODUCTION.md](docs/PRODUCTION.md)**.

## Déploiement conteneurisé

```bash
cp .env.example .env          # renseigner DJANGO_SECRET_KEY, POSTGRES_PASSWORD, DJANGO_ALLOWED_HOSTS
docker compose up --build
docker compose exec api python manage.py migrate
docker compose exec api python manage.py seed_demo     # ou createsuperuser pour démarrer propre
```

Services : `db` (PostgreSQL 16), `redis`, `api` (gunicorn), `worker` (Celery), `web`
(nginx : bundle Vite + relai `/api` sur le même origin, donc HTTPS sans CORS à ouvrir).

> **Ce `docker-compose.yml` n'a pas encore été exécuté** : Docker et PostgreSQL restent
> absents du poste de développement. Les fichiers sont fournis, leur validation reste à
> faire sur une machine conteneurisée. (La chaîne Rust, elle, est installée : l'installateur
> `.exe` a été compilé, installé et activé avec une vraie licence.) Justification détaillée
> dans `ARCHITECTURE.md`, section « Écarts assumés ».

### Sauvegarde et restauration

```bash
# quotidienne (à planifier : cron, Kubernetes CronJob, ou beat Celery une fois la tâche écrite)
docker compose exec db /usr/local/bin/pg-backup
# dumps produits dans /var/lib/postgresql/backups, rétention 14 jours, gzip -t vérifié

# restauration — ATTENTION : DROP SCHEMA public, la base en place est perdue
docker compose stop api worker
docker compose exec db /usr/local/bin/pg-restore /var/lib/postgresql/backups/netpharma-<horodatage>.sql.gz
docker compose up -d api worker
```

---

## Sécurité appliquée

| Exigence | Mise en œuvre |
| --- | --- |
| HTTPS en production | `SECURE_SSL_REDIRECT`, HSTS 31536000 s + includeSubdomains + preload, cookies `Secure`/`SameSite=Lax` (`config/settings/production.py`). |
| Mots de passe hachés | `Argon2PasswordHasher` en premier hasheur, BCrypt et PBKDF2 en replis de migration ; validateurs : 10 caractères minimum, non-commun, non-entier, non-similaire à l'identité. |
| JWT courts + refresh sécurisé | access 15 min, refresh 7 jours, `ROTATE_REFRESH_TOKENS` + `BLACKLIST_AFTER_ROTATION`. |
| Rate limiting | throttles distincts `login` 10/min, `pin` 15/min, `password_reset` 5/h, `sensitive` 60/min, `sync` 120/min, `licensing` 10/min — réglables par variable d'environnement. |
| Licences par poste | clés `NPHA-XXXX-XXXX-XXXX` (32 symboles sans ambiguïté), empreinte matérielle, activation/heartbeat publics throttlés, révocation serveur, grâce hors-ligne 30 j, journalisation `LICENSE` / `LICENSE_REFUSED`. |
| Permissions serveur | `RolePermission` + `ScopedDataAccess` sur chaque endpoint ; `X-Branch-Id` contrôlé contre les droits réels ; le masquage UI ne fait jamais foi. |
| XSS / CSRF / injection / IDOR | OR parameterisé, `X_FRAME_OPTIONS=DENY`, `SECURE_CONTENT_TYPE_NOSNIFF`, CSP fermée côté Tauri, React échappe par défaut, aucune concaténation SQL, portée des querysets filtrée par branche. |
| Journalisation | `AuditLog` + `AuditContextMiddleware` : connexions et échecs (`LoginLog`), rôles, annulations, remises, suppressions, ajustements de stock, mouvements de caisse, ouvertures/fermetures de caisse, retours. |
| Aucune suppression physique | statuts `archived` / `inactive` / `voided` / `cancelled` ; un `DELETE` de produit archive, un `DELETE` de vente annule avec motif. |
| Fichiers uploadés | import CSV en `dry_run` d'abord, validation stricte par ligne, aucune exécution de contenu. |

## État d'avancement

**Fonctionnel et testé** : authentification (mot de passe, PIN, changement de branche),
permissions et portée, catalogue (catégories, produits, variantes, attributs, scan, import),
stocks par branche, ajustements et inventaire initial, transferts inter-branches, fournisseurs
et bons de commande avec réception, clients / crédit / fidélité, ventes encaissement multi-
modes + paniers en attente + retours + ticket, caisse (ouverture, mouvements, dépenses,
clôture et écarts), rapports et tableau de bord, journal d'audit, multi-devise et TVA,
jeu de démonstration, **licences d'exploitation** (activation par poste, heartbeat,
révocation, grâce hors-ligne), **import Excel P-Connect**, **sauvegardes et restauration en un
clic**, **mise à jour de l'installateur en place** sans désinstallation, **catalogue de référence
pharmaceutique de 8 094 fiches** (désignations en majuscules, import idempotent avec aperçu) et
**dossier documentaire par produit** (pièces PDF/PNG/JPEG, fiche produit PDF A4). Interface : 14 écrans
câblés sur l'API, plus le hors-ligne (PWA + file d'attente) et l'**application desktop `.exe`**
(installateur NSIS, écran d'activation de licence).

**Restant** : tests Playwright de bout en bout navigateur et tâche Celery de sauvegarde
planifiée (cron documenté en attendant, voir `docs/PRODUCTION.md`), impression directe
ESC/POS sans boîte de dialogue Windows (l'impression 58/80 mm passe par le pilote
Windows). Les tests Vitest/RTL, l'export CSV, les écrans promotions/notifications,
le suivi `Customer.total_spent` et la TVA paramétrable sont livrés.

## Licence

Projet interne. Non publié.
