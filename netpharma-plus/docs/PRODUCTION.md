# Mise en production — serveur, caisses et licences

Mode opératoire complet pour mettre NetPharma+ en service. Trois chantiers,
dans cet ordre : **le serveur**, **l'installateur `.exe`**, **les licences client**.

> **Deux livraisons, pas une.** Ce qui est livré aujourd'hui (1.1.3) est le **paquet local** :
> `NetPharmaPlus-Setup-1.1.3.exe` contient la caisse **et** le serveur congelé, la base SQLite
> reste dans `C:\ProgramData\NetPharmaPlus` sur le poste qui la porte. Rien, dans ce mode, ne
> dépend d'un hébergement Internet — c'est délibéré : une caisse ne doit pas s'arrêter parce qu'un
> louage tombe. Le §1 à §3 (VPS, Docker, PostgreSQL) décrivent l'étape **d'après**, quand les
> boutiques seront plusieurs et leurs écritures simultanées ; les caisses pointeront alors sur
> cette adresse unique au lieu d'un serveur de boutique. Voir `INSTALLATION.md` pour le déroulé
> sur place et §4 pour les deux commandes de build.

```
VPS (Linux + Docker)                          Caisse Windows (boutique)
┌──────────────────────────────┐              ┌───────────────────────────────┐
│ Reverse proxy TLS :443       │              │ NetPharmaPlus.exe (Tauri)  │
│   └─► web:8080 (nginx)       │ ◄── HTTPS ── │   activation par clé NPHA-…  │
│         ├─ bundle React      │              │   grâce hors-ligne 30 jours   │
│         └─ /api ─► api:8000  │              │   file d'attente IndexedDB    │
│ db (PostgreSQL) · redis · worker            └───────────────────────────────┘
└──────────────────────────────┘
```

---

## 1. Le serveur

### 1.1 Prérequis

- Un VPS Linux (2 vCPU / 4 Go suffisent pour démarrer), **Docker + `docker compose`**.
- Un nom de domaine pointant sur le VPS (ex. `pos.soleil.ci`).
- Les ports **80 et 443** ouverts.

### 1.2 Fichier `.env`

À la racine du dépôt, sur le serveur : `cp .env.example .env`, puis renseigner —
**ces quatre valeurs sont obligatoires, `docker compose` refuse de démarrer sans elles** :

```ini
# Générer : python3 -c "import secrets; print(secrets.token_urlsafe(50))"
DJANGO_SECRET_KEY=<une valeur unique de 50+ caractères>
POSTGRES_PASSWORD=<mot de passe fort, jamais celui de l'exemple>
DJANGO_ALLOWED_HOSTS=pos.soleil.ci
DJANGO_CSRF_TRUSTED_ORIGINS=https://pos.soleil.ci

# Recommandés
FRONTEND_BASE_URL=https://pos.soleil.ci          # liens des e-mails de réinitialisation
EMAIL_BACKEND=django.core.mail.backends.smtp.EmailBackend
DEFAULT_FROM_EMAIL=noreply@soleil.ci
SECURE_SSL_REDIRECT=true

# Surfaces sensibles : fermées par défaut. Pour une intervention ponctuelle seulement :
NETPHARMA_ENABLE_ADMIN=false
NETPHARMA_ENABLE_API_DOCS=false
NETPHARMA_ADMIN_PATH=admin                       # choisir un chemin non devinable si activé
```

`CORS_ALLOWED_ORIGINS` **n'est pas nécessaire** : le web et l'API sont sur le même origin
(nginx fait le relai), et les origines de l'application desktop (`tauri.localhost`) sont
toujours autorisées par `settings/base.py`, quoi qu'il arrive.

### 1.3 Lancer

```bash
docker compose up -d --build          # db, redis, api, worker, web
docker compose ps                     # api doit finir « healthy »
curl -s http://127.0.0.1:8080/api/v1/health/
```

Le conteneur `api` exécute `migrate` et `collectstatic` à chaque démarrage : rien à faire
à la main. Vérifier le premier coup d'œil : `docker compose logs api | tail -20`.

### 1.4 Premiers comptes

- **Client réel** : `docker compose exec api python manage.py createsuperuser`, puis créer
  entreprise, branches, rôles, utilisateurs et produits depuis l'interface.
  L'admin Django est **fermé par défaut** : pour l'ouvrir le temps de la mise en place, ajouter
  `NETPHARMA_ENABLE_ADMIN=true` et un `NETPHARMA_ADMIN_PATH` non devinable dans `.env`, puis
  `docker compose up -d api`. Le refermer aussitôt après.
- **Démo** : `docker compose exec api python manage.py seed_demo` (crée aussi la licence de
  démonstration `NPHA-DEMO-SOLEIL-2026` — à ne jamais faire sur une base client).

## 2. HTTPS (obligatoire)

Le compose expose le web en clair sur `8080:80` : c'est le **reverse proxy de l'hôte** qui
termine le TLS et pose `X-Forwarded-Proto: https`. Django est déjà configuré pour lui faire
confiance (`SECURE_PROXY_SSL_HEADER`) et pour rediriger tout HTTP vers HTTPS.

Avec **Caddy** (certificat Let's Encrypt automatique), `/etc/caddy/Caddyfile` :

```
pos.soleil.ci {
    reverse_proxy 127.0.0.1:8080
}
```

Avec nginx ou Traefik, l'équivalent : `proxy_pass http://127.0.0.1:8080;` +
`proxy_set_header X-Forwarded-Proto $scheme;` (et `X-Forwarded-For`). Vérifier ensuite :

- `https://pos.soleil.ci` affiche l'application, `http://…` redirige vers `https://…` ;
- l'en-tête `Strict-Transport-Security` est présent (HSTS 31536000 s, posé par Django).

> Ne pas exposer `8080` publiquement : le firewall du VPS n'ouvre que 80/443.

## 2 bis. Le gérant consulte depuis un navigateur (optionnel)

La caisse installée sur le poste de la pharmacie embarque aussi l'interface web. Aucune
configuration n'est nécessaire pour le fonctionnement quotidien : le gérant ouvre simplement un
navigateur quand il veut consulter ventes, stocks et rapports.

### Même boutique, même Wi-Fi

1. Sur le poste serveur : **Paramètres → Réseau & sauvegardes**, activer le partage, puis
   redémarrer la caisse. L'écran affiche une adresse du type `http://192.168.1.20:8000`.
2. Depuis le téléphone ou l'ordinateur du gérant, connecté au **même Wi-Fi**, ouvrir cette adresse.
3. Se connecter avec un compte dédié. Pour une consultation seule, créer un utilisateur au rôle
   **lecture seule** (`viewer`) : il voit les écrans et les rapports, sans pouvoir encaisser ni
   modifier.

### À distance, plus tard

Aucun réglage n'est à faire aujourd'hui, et aucun second appareil n'est requis pour livrer. Le jour
où le gérant veut consulter depuis l'extérieur, deux options propres, sans jamais ouvrir le port
8000 sur Internet :

- **Réseau privé Tailscale** (gratuit, le plus simple) : installer Tailscale sur le poste serveur
  et sur le téléphone du gérant, les connecter au même réseau, puis ouvrir l'adresse Tailscale du
  serveur (`http://100.x.x.x:8000`). Si un nom MagicDNS est utilisé, l'ajouter à
  `NETPHARMA_EXTRA_HOSTS` dans le fichier de configuration du serveur local.
- **Tunnel TLS ou VPS** : terminer le HTTPS devant le serveur (Caddy, nginx, Tailscale Funnel) et
  pointer l'interface sur ce domaine. C'est le mode décrit aux §1-§3.

> Dans les deux cas, garder `NETPHARMA_ENABLE_ADMIN=false` et `NETPHARMA_ENABLE_API_DOCS=false`.
> Un accès distant sans TLS ni réseau privé est refusé : la base SQLite ne doit jamais être exposée
> en clair.

## 3. Sauvegarde quotidienne

`ops/pg-backup.sh` (monté dans le conteneur `db`) : dump gzip horodaté, intégrité vérifiée,
rétention 14 jours, écrit dans `/var/lib/postgresql/backups` (volume `pgdata`).

```bash
# À la main
docker compose exec db /usr/local/bin/pg-backup

# Automatique (crontab du serveur) — 02 h 30 chaque nuit
30 2 * * * cd /opt/netpharma-pos && docker compose exec -T db /usr/local/bin/pg-backup >> /var/log/netpharma-backup.log 2>&1
```

Copier régulièrement ces dumps **hors du VPS** (rsync, stockage objet) : une sauvegarde sur
la même machine ne protège pas d'une panne disque.

### Restauration — la base en place est écrasée

```bash
docker compose stop api worker
docker compose exec db /usr/local/bin/pg-restore /var/lib/postgresql/backups/netpharma-<horodatage>.sql.gz
docker compose start api worker
```

Le script `pg-restore.sh` vérifie le dump puis le nombre de migrations rejouées. **Tester
cette procédure au moins une fois** sur une copie avant d'en avoir besoin un vrai jour.

## 4. Construire l'installateur `.exe`

### 4.1 Mode livré aujourd'hui — tout embarqué, sans Internet

Un seul fichier, testé de bout en bout sur ce poste :

```powershell
# Deps : Python + PyInstaller, Node, Rust (cargo) dans le PATH, NSIS. Aucune connexion Internet requise.
$env:PATH += ";$HOME\.cargo\bin"
powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1
```

Le script monte dans `packaging\staging` le serveur congelé (PyInstaller **onedir**, pas onefile :
démarrage rapide, journaux lisibles), la caisse Tauri (`npm run tauri build -- --no-bundle`), la
documentation, puis le moteur d'affichage `packaging\webview2\MicrosoftEdgeWebView2RuntimeInstallerX64.exe`
si présent — sinon l'installeur **prévient** au lieu de télécharger. Sortie :

```
livraison\NetPharmaPlus-1.1.3\NetPharmaPlus-Setup-1.1.3.exe
livraison\NetPharmaPlus-1.1.3\INSTALLEUR-SHA256.txt
```

Aucune URL d'API n'est compilée dans ce paquet : la caisse découvre son serveur local, son port et
son identité à l'exécution (`server.json` + `/health/`, voir `HORS_LIGNE_ET_DESKTOP.md` §4-5). C'est
ce qui permet de livrer le même `.exe` à tous les clients.

### 4.2 Mode serveur loué — la caisse pointe sur une adresse HTTPS

Pour un déploiement centralisé (§1-§3), **deux modifications avant le build**, puis le paquet se
construit avec le même script en remplaçant la base cible :

1. **`frontend/.env.production`** (à créer) — l'URL HTTPS du serveur, inlinée dans le bundle :

   ```ini
   VITE_API_BASE=https://pos.soleil.ci/api/v1
   ```

2. **`frontend/src-tauri/tauri.conf.json`** — la CSP autorise l'API distante. Ajouter le
   domaine à `connect-src` **et** à `img-src` (photos produits) :

   ```json
   "csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://pos.soleil.ci; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost https://pos.soleil.ci; manifest-src 'self'"
   ```

   Et incrémenter `"version"` à chaque livraison (ex. `"1.1.3"`).

```bash
cd frontend
npm ci
npm run desktop:build
# → src-tauri/target/release/bundle/nsis/NetPharma+_<version>_x64-setup.exe
```

Dans ce mode, le serveur local congelé n'est pas installé sur les postes-caisses : l'adresse
saisie dans Paramètres est celle du VPS, et le contrôle d'identité s'applique de la même façon
(une adresse qui ne répond pas `product == "netpharma-pos"` bloque l'encaissement).

Dans les deux modes : installation par utilisateur, **sans droits administrateur**, `C:\ProgramData`
conservé à la désinstallation. Prévoir un **certificat de signature de code** avant une diffusion
large : un `.exe` non signé déclenche SmartScreen chez le client.

## 5. Créer les licences client

Une licence = une entreprise, N caisses activables, une échéance.

```bash
# Trouver l'identifiant de l'entreprise
docker compose exec api python manage.py shell -c \
  "from companies.models import Company; print(list(Company.objects.values_list('id','name')))"

# Créer la licence — la clé NPHA-XXXX-XXXX-XXXX s'affiche en clair, une seule fois
docker compose exec api python manage.py create_license \
  --company 1 --months 12 --max-devices 3 --label "Standard annuelle"
```

La même chose est possible depuis l'admin Django, si vous l'avez ouvert temporairement
(`NETPHARMA_ENABLE_ADMIN=true`, cf. §1.4) → *Licences* (clé générée automatiquement).
Comportement côté caisses :

| Côté serveur | Effet sur la caisse |
| --- | --- |
| Licence **active**, échéance future | Activation acceptée dans la limite des postes. |
| `max_devices` atteint | « Tous les postes de cette licence sont déjà activés (N). » — désactiver un ancien poste dans l'admin libère un siège. |
| Licence **suspendue** (`inactive`) | Heartbeat refusé → la caisse se reverrouille sur l'écran d'activation. |
| Licence **révoquée** (`archived`) ou entreprise inactive | Idem — rien n'est supprimé, l'historique reste consultable. |
| Échéance dépassée | Refus avec la date ; prolonger = éditer `expires_at` dans l'admin. |

Chaque activation, renouvellement et refus est journalisé (`AuditLog`, actions `LICENSE`
et `LICENSE_REFUSED`). En cas de coupure réseau, la caisse fonctionne en **grâce
hors-ligne de 30 jours** ; une révocation ne l'atteint donc qu'au retour du réseau, au
plus tard 30 jours après. Endpoints publics throttlés à `THROTTLE_LICENSING` (10/min).

## 6. Installer une caisse chez le client

Le déroulé complet sur place — poste serveur, caisses du réseau, sauvegarde, liste de contrôle —
est dans `INSTALLATION.md`. Les points qui relèvent de ce document :

1. Copier `NetPharmaPlus-Setup-<version>.exe` (livraison §4.1) sur le poste, double-clic :
   installation par utilisateur courant, **aucun droit administrateur**, aucun Python ni Node à
   installer. Le `.exe` n'étant pas signé, SmartScreen demande « Informations complémentaires →
   Exécuter quand même » (cf. §9).
2. Écran **Activation de la licence** → clé `NPHA-…` et nom du poste. Le poste est identifié par
   l'empreinte matérielle Windows (MachineGuid) : réinstaller l'application **ne consomme pas** un
   nouveau siège.
3. Assistant **Première configuration** (nom de la boutique, devise, compte du gérant, PIN de
   caisse) — il ne s'affiche que si la base est vide ; sur un poste qui rejoint une boutique déjà
   ouverte, il est absent et l'écran de connexion vient directement.
4. Vérifier que le bandeau bas confirme « Serveur local prêt — port 8001 » (ou 8000 si libre) et
   que l'en-tête affiche **En ligne**.

## 7. Mises à jour

**Serveur loué** — `git pull` puis `docker compose up -d --build` : le conteneur `api` rejoue
les migrations au démarrage. Prévenir d'une coupure de quelques secondes aux heures creuses.

**Poste local embarqué** — remplacer le dossier `netpharma-serveur` et relancer
`python manage.py migrate` n'existe plus chez le client : on relance simplement le nouvel
installeur par-dessus. Les migrations SQLite sont rejouées au démarrage du moteur congelé, et
`C:\ProgramData\NetPharmaPlus` n'est jamais touché par l'installation ni par la désinstallation.

**Caisses** — reconstruire le setup (version incrémentée, §4), le relancer sur chaque poste :
l'installation par-dessus conserve l'activation (même empreinte), le compte et la file locale.
Déployer le soir ou entre deux services, **jamais pendant une coupure** — un poste qui a des
ventes en file doit les voir partir avant qu'on le redémarre.

### Rotation de la clé de signature des mises à jour

Le manifeste de MAJ est signé en RSA-3072 (PKCS#1 v1.5 / SHA-256) avec la clé privée de
l'éditeur (`~/.netpharma/update-signing-key.pem`, ou `NETPHARMA_UPDATE_SIGNING_KEY` /
`--private-key` pour `packaging/publier-release.py`). Chaque poste embarque **une seule** clé
publique dans `backend/core/update_signing.py` : la rotation se fait donc par palier, jamais en
changeant la clé privée d'un coup.

1. **Préparer la nouvelle clé** hors du dépôt et des postes clients (RSA 3072 bits, clé privée
   PKCS#1 protégée et sauvegardée séparément — sa perte empêche toute MAJ future). Extraire la
   clé publique au format PEM `SubjectPublicKeyInfo`.
2. **Version de transition T** : remplacer `UPDATE_PUBLIC_KEY_PEM` par la nouvelle clé publique,
   incrémenter la version et construire l'installeur T. Publier le manifeste de T
   **signé avec l'ancienne clé privée** : les postes existants (qui connaissent encore l'ancienne
   clé) acceptent T et installent le nouveau binaire, lequel embarque désormais la nouvelle clé.
3. **Vérifier T** sur un poste de test puis déployer T sur le parc **avant** toute publication
   suivante. Tant que des postes restent en T-1, ils refuseront un manifeste signé avec la
   nouvelle clé : conserver T comme dernière version publiée (ou leur installer T manuellement
   depuis la clé USB) avant de basculer.
4. **Basculer la signature** : à partir de T+1, signer les manifestes avec la **nouvelle** clé
   privée. Le script `publier-release.py` continue de lire la clé privée par défaut ; mettre à
   jour le fichier ou la variable `NETPHARMA_UPDATE_SIGNING_KEY` sur le poste de publication.
5. **Retirer l'ancienne clé** une fois le parc passé sur T (ne plus l'utiliser pour signer et
   l'archiver hors ligne si nécessaire).

**En cas de compromission de la clé privée** : la rotation d'urgence suit les mêmes étapes, mais
la version de transition T (signée avec la clé compromise) doit être remise **physiquement** sur
les postes (clé USB / installation directe) sans passer par le canal de MAJ automatique ; une
fois T installée, les manifestes suivants signés avec la nouvelle clé sont les seuls acceptés.
Les postes non encore passés sur T restent vulnérables à un manifeste forgé avec l'ancienne clé :
les traiter en priorité.

## 8. Conformité à la spécification

| Exigence | Mise en œuvre | Où |
| --- | --- | --- |
| HTTPS obligatoire | Reverse proxy TLS + `SECURE_SSL_REDIRECT`, HSTS 31536000 s, `SECURE_PROXY_SSL_HEADER` | `production.py`, §2 |
| Mots de passe Argon2/bcrypt | Argon2 en premier hasheur, BCrypt/PBKDF2 en repli | `base.py` |
| JWT courts + refresh sécurisé | Access 15 min, refresh 7 j rotatif, blacklist | `base.py` |
| Rate limiting login/PIN/reset/API | Throttles dédiés + `throttle_licensing` | `.env`, DRF |
| Permissions backend par endpoint | `RolePermission` + `ScopedDataAccess` | chaque viewset |
| Validation des uploads | Import CSV en `dry_run`, validation stricte par ligne | `products/` |
| XSS / CSRF / injection / IDOR | CSP Tauri fermée, OR paramétré, scope par branche, `X_FRAME_OPTIONS=DENY` | transverse |
| Journalisation (connexions, échecs, rôles, annulations, remises, suppressions, ajustements + licences) | `AuditLog` + `AuditContextMiddleware` | `audit/` |
| Sauvegarde quotidienne automatique | Poste local : archive ZIP (base + `media/`) créée au démarrage si le jour n'a pas la sienne, plus forçage manuel. Serveur loué : `pg-backup` + cron (§3) — la tâche Celery `beat` reste à écrire | `core/backup.py`, `ops/`, §3 |
| Restauration documentée | Poste local : **Paramètres → Réseau & sauvegardes** → restaurer en un clic, l'état d'avant est archivé sous `…-avant-restauration.zip`. Serveur loué : `pg-restore.sh` + procédure §3 | `core/backup.py`, `ops/pg-restore.sh` |
| Aucune suppression physique | Statuts `archived` / `inactive` / `voided` / `cancelled` partout, y compris licences | modèles |
| Le poste reste exploitable sans Internet | Moteur congelé local, file d'écriture IndexedDB dupliquée sur disque, cache de lecture du catalogue, aucune URL compilée dans le paquet | `HORS_LIGNE_ET_DESKTOP.md` §2-4 |
| Une vente jamais créditée deux fois | Clé d'idempotence par écriture, `201 Created` seul valable, quarantaine après `MAX_ATTEMPTS` | `sales/services.py`, `api/client.ts` |
| Un ticket ne peut pas atterrir ailleurs | Contrôle `/health/` sur `product == "netpharma-pos"` avant login, avant encaissement et avant synchronisation | `api/client.ts` §5 |

## 9. Ce qui reste manuel (assumé)

- **Signature du `.exe`** : certificat à acheter avant diffusion large (SmartScreen). Le livrable
  1.1.3 est volontairement distribué non signé, avec l'empreinte SHA-256 jointe
  (`INSTALLEUR-SHA256.txt`) pour que le client puisse contrôler le fichier reçu.
- **Sauvegarde sur serveur loué** : cron (§3) ; la tâche Celery `beat` est prévue mais pas écrite.
  Le mode local, lui, sauvegarde seul au démarrage.
- **Supervision** : pas encore de monitoring (Uptime Kuma, Sentry…) — le healthcheck
  `/api/v1/health/` est le point d'appui pour en brancher un.
- **Impression thermique native** : le backend fournit les octets ESC/POS
  (`escpos_base64`) et l'UI les envoie au port série (Web Serial, 9600 bauds) depuis la caisse,
  les ventes, le bon de livraison et le reçu d'avoir ; sans port sélectionné ou accessible, le
  fichier `.bin` ESC/POS est téléchargé. Reste à valider sur une imprimante thermique physique.
- **Tests frontend** : `npm test` (Vitest + Testing Library) couvre le formatage monétaire, les
  promotions, la session, le client d'API, l'impression ESC/POS et deux composants ; les
  parcours navigateur Playwright restent au backlog, voir `ARCHITECTURE.md` §11.
