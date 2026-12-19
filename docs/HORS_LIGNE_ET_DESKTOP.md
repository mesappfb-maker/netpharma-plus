# Hors-ligne et poste desktop — NetPharma+ 1.0.7

Ce document couvre « le réseau coupe, la caisse continue », le serveur local congelé et la
livraison `.exe`. Le mode opératoire client (ce que fait l'installateur sur place) est dans
`INSTALLATION.md`.

## 1. Ce qui a changé depuis la version 0.2

| Avant | Maintenant |
| --- | --- |
| Le client installait Python, `pip install`, `migrate`, `runserver` | Un seul `NetPharmaPlus-Setup-1.0.7.exe` ; le serveur est un binaire congelé |
| Le shell desktop pointait sur une API du réseau définie à la compilation | La caisse découvre le serveur local et son port tout seule (`server.json`) |
| L'installateur Tauri téléchargeait WebView2 au premier lancement | Le moteur d'affichage est embarqué dans l'installeur NSIS unique |
| Le hors-ligne servait le dernier catalogue via le service worker | Le catalogue est aussi resservi depuis IndexedDB dans l'application `.exe` |
| La file IndexedDB était le seul endroit où une vente non envoyée existait | Chaque écriture en attente est dupliquée sur le disque du serveur (`outbox/`) |

## 2. Les quatre couches du hors-ligne

| Couche | Rôle | Fichier |
| --- | --- | --- |
| File d'écriture (outbox) | Les POST de vente sont persistés en IndexedDB et rejoués dans l'ordre au retour du serveur | `frontend/src/api/offline.ts` |
| Cache de lecture | Le dernier catalogue, les prix, les clients et la séance de caisse restent utilisables quand le serveur ne répond pas | `readCache` dans `frontend/src/api/offline.ts` |
| Journal disque du serveur | Copie de sécurité des écritures en attente dans `C:\ProgramData\NetPharmaPlus\outbox\` | `mirror()` / `unmirror()` / `catchUpJournal()` dans `frontend/src/api/client.ts` |
| Clés d'idempotence | Un rejouement ne crée jamais deux fois la même vente, le même paiement, le même mouvement de stock | `idempotency_key` côté `sales/services.py` |

### Pourquoi un cache de lecture côté application

`frontend/public/sw.js` ne met en cache que les GET **de sa propre origine**. Dans le `.exe`,
la caisse est servie par `tauri://localhost` et parle à `http://127.0.0.1:8001` : le service
worker ne voyait jamais ces réponses, et une coupure laissait le caissier devant un panier vide.
`client.ts` garde donc une copie des lectures du socle d'encaissement (`/products/`,
`/categories/`, `/variants/`, `/stocks/`, `/customers/`, `/cash-sessions/`, `/settings/`) dans
l'objet store `reads` d'IndexedDB, et les ressert quand le serveur ne répond pas. `purgeApiCache()`
vide ce cache à la déconnexion : sur un poste partagé, les données commerciales ne restent pas
lisibles.

### Cycle d'une vente hors-ligne

1. Le caissier encaisse ; `client.ts` tente `POST /api/v1/sales/` avec une clé `crypto.randomUUID()`.
   **En l'absence de connexion, seuls les espèces sont acceptés** : le mobile, la carte et le
   crédit ne peuvent pas être vérifiés, et le prix comme la TVA ne sont jamais recalculés côté client.
2. Le `fetch` échoue : la requête est écrite dans l'outbox avec son en-tête de branche, puis
   copiée sur le disque du serveur dès que celui-ci est joignable. L'interface dit
   « vente mise en file », jamais « vente enregistrée ».
3. Au retour du serveur (`online`, réveil périodique, ou bouton **Synchroniser**), `sync()` rejoue
   les entrées **dans l'ordre d'entrée**, une par une.
4. Une vente n'est définitive qu'après `201 Created`. Le backend qui revoit la même
   `idempotency_key` renvoie la vente existante au lieu d'en recréer une.
5. Une écriture refusée (rupture survenue entre-temps, plafond de crédit dépassé) est marquée en
   échec avec le message du serveur, et **la file continue** ; après `MAX_ATTEMPTS` essais
   l'entrée passe en quarantaine et relève du gérant (**Paramètres → Réseau & sauvegardes**).

La date du ticket est `occurred_at`, l'instant réel de la vente ; `created_at` reste l'heure
d'arrivée au serveur. Les deux heures sont conservées à travers la synchronisation.

## 3. Ce que voit le caissier (bandeaux)

Les bandeaux de statut sont **en bas** de la fenêtre, jamais en haut sauf blocage réel :

| Situation | Emplacement | Forme |
| --- | --- | --- |
| Ventes en file, serveur joint correctement | bas | neutre : `[ ● Hors-ligne ] 3 ventes en attente · Dernière synchronisation : 12:41 [Synchroniser]` |
| Serveur injoignable avec des écritures en attente | bas | orange doux, même texte, bouton « Ouvrir la file » |
| Synchronisation terminée | bas | vert/bleu, « 3 ventes envoyées avec succès », disparaît après 12 s |
| Écriture en quarantaine | bas + badge dans Paramètres | orange, avec lien vers la file |
| Erreur bloquante d'une vente (stock, PIN, remise) | **dans** la fenêtre de vente | rouge |
| Le serveur joint n'est pas NetPharma+ | **haut** | rouge bloquant — voir §5 |

## 4. Serveur local congelé et port dynamique

`backend/netpharma-serveur.spec` (PyInstaller, **onedir** et non onefile : le démarrage doit
rester rapide et les journaux lisibles) produit `netpharma-serveur.exe`. `desktop_server.py` :

1. crée le dossier de données (`C:\ProgramData\NetPharmaPlus`, ou `NETPHARMA_DATA_DIR`),
2. écrit `secret.key` si absent, migre la base SQLite, collecte les fichiers statiques,
3. entretient la sauvegarde quotidienne (`core/backup.py`),
4. choisit un port : **8000 demandé, sinon le premier libre jusqu'à 8019** — une écoute déjà
   prise par un autre logiciel du poste n'est jamais écrasée (`SO_EXCLUSIVEADDRUSE`),
5. publie `server.json` (`product`, `version`, `host`, `port`, `api_base`, `shared`, `lan_url`,
   `pid`, `migrated`),
6. sert avec waitress sur `127.0.0.1` — l'écoute réseau n'est ouverte que si le gérant active
   « Partager avec les autres caisses » (réglage mémorisé dans `partage-reseau.json`, appliqué au
   redémarrage, Pare-feu Windows compris).

Le shell Tauri (`frontend/src-tauri/src-tauri`, commande `start_server`) lance ce binaire au
démarrage de la caisse, **réutilise un serveur déjà vivant** plutôt que d'en ouvrir un second, et
le coupe à la fermeture. `seedAutostart()` enregistre la caisse dans `HKCU\...\Run` pour que le
poste soit prêt à l'ouverture de Windows.

La caisse, de son côté, balaye `8000…8019`, garde le port dont la réponse vient bien de
NetPharma+, et affiche « Moteur local prêt — port 8001 ».

## 5. Contrôle d'identité du serveur

Avant toute écriture — et avant même la connexion — la caisse appelle `/health/` et exige
`product == "netpharma"`. Trois issues, trois comportements
(`ensureServer()` et `probe()` dans `frontend/src/api/client.ts`) :

- **Le serveur joint est NetPharma+** → tout fonctionne ; si une adresse avait été enregistrée
  sur un port mort, la caisse adopte le serveur retrouvé et réécrit l'adresse en conséquence.
- **Rien ne répond** → mode hors-ligne : les ventes s'empilent dans la file, le bandeau du bas
  l'annonce, rien n'est perdu.
- **Un autre logiciel répond** (port 8000 repris par un ERP tiers, adresse mal saisie) → la caisse
  **se bloque** : bandeau rouge en haut, encaissement refusé dans la fenêtre de vente, file de
  synchronisation gelée. Un `200 OK` menteur ne peut donc pas faire croire à un ticket qu'il est
  enregistré ailleurs. Saisir une adresse pareille dans Paramètres est refusé avant application.

## 6. Sauvegarde et restauration

`backend/core/backup.py` écrit `sauvegarde-AAAA-MM-JJ-HhMM.zip` (base + `media/` + `manifest.json`)
dans le dossier `backups`. L'heure du nom est **celle de la machine**, pour correspondre à la date
affichée à l'écran ; deux sauvegardes dans la même minute gardent chacune leur archive.

- Une archive est créée au démarrage si le jour n'a pas la sienne (`maintain()`).
- Forçage manuel et restauration depuis **Paramètres → Réseau & sauvegardes**.
- Avant d'écraser, l'état courant est archivé sous `…-avant-restauration.zip`.
- Sur Windows, le serveur garde ses annexes `-wal`/`-shm` ouvertes : la restauration passe par
  `sqlite3.backup()` et remplace le contenu **sans jamais déplacer le fichier en cours d'usage**.
- Après une restauration, redémarrer la caisse ; si l'archive est antérieure à la création de la
  boutique, l'assistant « Première configuration » reprend la main.

## 7. Mise à jour silencieuse

`backend/core/updates.py` et `GET/POST /api/v1/updates/`. Le **manifeste** JSON publié par
l'éditeur décrit la version suivante (`version`, `installer_url`, `sha256`, `size`, `notes`) ; son
adresse se règle dans **Paramètres → Réseau & sauvegardes** (`updates\config.json`) ou par la
variable `NETPHARMA_UPDATE_MANIFEST_URL`. Le bouton **MAJ** de Pilotage (permission
`update.manage`, `source` réservé à `settings.manage`) :

- vérifie le manifeste (URL `http(s)` uniquement, version strictement supérieure à celle du poste) ;
- télécharge dans `updates\telechargements\NetPharmaPlus-Setup-<version>.exe.part` par blocs de
  1 Mio, publie la progression, compare taille et SHA-256 puis renomme en `.exe` (statut `ready`) ;
- sur « Redémarrer et installer », écrit `appliquer-mise-a-jour.cmd`, le lance détaché sans
  fenêtre et pose `restart.flag` ; la caisse desktop appelle la commande Tauri `quit_for_update`
  qui arrête le serveur local (sidecar) et quitte. Le script attend la disparition de
  `NetPharmaPlus.exe` et de `netpharma-serveur.exe` (30 minutes au maximum), lance
  `NetPharmaPlus-Setup-<version>.exe /S` puis rouvre la caisse depuis le chemin inscrit dans
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPharmaPlus` (`InstallLocation`).
  Depuis un téléphone ou un navigateur, rien ne se ferme tout seul : le même script attend que la
  caisse soit fermée sur le poste serveur ;
- au redémarrage suivant, une version courante supérieure ou égale à la version proposée remet
  l'état à zéro et efface l'ancien installeur.

L'installeur NSIS en mode `/S` n'affiche aucune boîte de dialogue : si la caisse ou le serveur
tourne encore, il sort avec le code 1 sans rien installer. Journaux : `updates\state.json`,
`updates\helper.log`, `updates\apply.log`. Tests : `backend/core/test_updates.py`.

## 8. Installation en PWA (navigateur ou tablette)

`frontend/public/manifest.webmanifest` + `index.html`. Le service worker n'est enregistré qu'en
build de production (`src/pwa.ts`) : en `npm run dev` il casserait le rechargement à chaud de Vite.
Attention : en PWA, le hors-ligne ne marche **que** si le serveur est resté joignable — l'app
elle-même est servie par le réseau local, contrairement au `.exe`.

## 9. Construire le livrable

```powershell
# Deps : Python + PyInstaller, Node, Rust (cargo), NSIS déjà en place ; cargo dans PATH.
powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1
```

L'script assemble : serveur congelé (PyInstaller onedir) → caisse (`npm run tauri build -- --no-bundle`)
→ `packaging\staging` → installeur NSIS unique, avec le moteur d'affichage embarqué si
`packaging\webview2\MicrosoftEdgeWebView2RuntimeInstallerX64.exe` est présent (sinon l'installeur
prévient au lieu de télécharger). Sortie : `livraison\NetPharmaPlus-1.0.7\NetPharmaPlus-Setup-1.0.7.exe`
et son empreinte SHA-256 dans `INSTALLEUR-SHA256.txt`.

L'installeur refuse de remplacer une caisse ouverte, n'installe WebView2 que si le poste ne l'a
pas, écrit « Programmes et fonctionnalités » (HKCU), et laisse `C:\ProgramData\NetPharmaPlus`
intact à la désinstallation.

## 10. Vérification manuelle (déroulé fait sur ce poste)

1. Serveur arrêté caisse ouverte : bandeau du bas, catalogue et séance relus depuis IndexedDB,
   encaissement espèces accepté, ticket mis en file avec `idempotency_key`.
2. Serveur relancé : la file part seule, `netpharma.last_sync` consigne `sent: 1`, la file IndexedDB
   et `outbox/` se vident, la base porte `source = 'offline'` avec `occurred_at` (16:25) distinct
   de `created_at` (16:31).
3. Port 8000 pris par un autre logiciel : le serveur publie 8001, la caisse retrouve seule ce port.
4. Adresse d'un serveur tiers saisie dans Paramètres : test refusé, application refusée ; l'adresse
   forcée dans le stockage produit le bandeau rouge en haut et l'encaissement suspendu.
5. Sauvegarde du jour au démarrage, forçage manuel, restauration d'une archive puis de l'archive
   `…-avant-restauration.zip` : les ventes reviennent à l'identique.
6. `pytest` backend et `npx tsc -b` frontend passent ; l'installeur s'est monté sans accès Internet.
