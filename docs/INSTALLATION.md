# Installation chez un client — NetPharma+ 1.0.6

Un seul fichier à apporter sur place : **`NetPharmaPlus-Setup-1.0.6.exe`**. Il contient la
caisse, le serveur local, la base de données et le moteur d'affichage Microsoft WebView2. Rien
d'autre n'est nécessaire : ni Python, ni Node, ni terminal, ni connexion Internet.

| Programme | Qui l'installe | Rôle |
| --- | --- | --- |
| `NetPharmaPlus-Setup-1.0.6.exe` | Chaque poste de caisse | Caisse + gestion + serveur local |
| `Keygen NetPharma+` | Vous uniquement | Créer les clés de licence — **ne jamais le laisser chez un client** |

Aucune donnée de démonstration n'est livrée : la base du client naît vide, avec son établissement.

---

## 1 · Prérequis du poste

- Windows 10 ou 11 **64 bits** (Poste 1909 et plus récents).
- Environ 1,5 Go d'espace disque libre, 4 Go de RAM.
- Installation **par utilisateur courant** : les droits administrateur ne sont pas demandés.
- Internet utile uniquement pour le premier téléchargement éventuel des mises à jour Windows ;
  la caisse fonctionne entièrement hors connexion.

## 2 · Installation (5 minutes)

1. Copier `NetPharmaPlus-Setup-1.0.6.exe` sur la clé USB, double-cliquer dessus.
   Windows SmartScreen peut afficher « l'éditeur est inconnu » : le programme n'est pas
   signé numériquement. Cliquer sur **Plus d'informations → Exécuter quand même**.
2. Laisser le dossier proposé (`…\AppData\Local\Programs\NetPharmaPlus`) et poursuivre.
   L'installeur ne touche le moteur d'affichage WebView2 que si le poste ne l'a pas déjà ;
   sur un compte standard, Windows peut alors demander un compte administrateur pour l'installer.
3. Cocher **Ouvrir la caisse** sur la dernière page.

Le premier démarrage prépare le poste : création du dossier de données, de la clé secrète, des
tables et des fichiers de l'interface. **La fenêtre de connexion s'affiche immédiatement** ; le
moteur local se joint en arrière-plan, et l'assistant « Première configuration » s'ouvre dès qu'il
est prêt. Au tout premier démarrage, comptez **30 à 90 secondes** pour cette préparation, sans
écran bloquant : la caisse reste utilisable dès que le moteur répond.

## 2 bis · Mettre à jour un poste déjà installé

Fermer la caisse, double-cliquer sur le nouvel installeur, laisser le même dossier : **rien n'est
effacé**. Les ventes, le stock, les clients, les photos, la file hors-ligne, les sauvegardes
quotidiennes et la clé secrète vivent dans `C:\ProgramData\NetPharmaPlus`, hors du programme.

- Par-dessus une version 1.0.x, y compris l'ancienne marque **MultiCommerce POS 1.0.3** : mise à
  jour directe, la licence du poste est retrouvée automatiquement — **aucune clé à ressaisir**.
- Au premier démarrage, si la base n'existe pas encore dans `C:\ProgramData\NetPharmaPlus` et
  qu'une installation **MultiCommerce POS** est présente dans `C:\ProgramData\MultiCommercePOS`,
  la caisse **reprend automatiquement** la base, les photos, la file hors-ligne, les sauvegardes
  et la clé secrète. L'ancien dossier reste intact.
- Les nouvelles tables et colonnes se créent au premier démarrage du serveur, avec une sauvegarde
  automatique de la base avant migration.
- Après mise à jour : vérifier **Paramètres → Système**, où l'écran affiche la version attendue
  (« 1.0.6 »).

## 3 · Assistant « Première configuration »

La caisse s'ouvre sur l'assistant, en trois écrans, sans terminal :

1. **L’établissement** — type d’activité (pharmacie, supermarché, boutique…), nom, ville, pays et devise de caisse (FC ou $).
2. **Le compte du gérant** — nom, téléphone ou e-mail, mot de passe (10 caractères minimum) et PIN de caisse.
3. **Les postes de caisse** — nombre de caisses activables et durée de la licence.

Le profil **Pharmacie** active d’emblée les lots, la péremption, les retours et le suivi de stock. L’assistant ne se ferme qu’une fois l’établissement créé. Tout reste modifiable ensuite dans **Paramètres** (logo, TVA, monnaie, imprimante, caisses).

## 4 · Le port du serveur local

Le serveur congelé écoute sur `127.0.0.1`. Il demande le port **8000**, et si ce port est déjà
occupé par un autre logiciel du poste, il prend le premier libre (8001, 8002… jusqu'à 8019) et
l'écrit dans `C:\ProgramData\NetPharmaPlus\server.json`. La caisse lit ce fichier et retrouve
seule le bon port : le bandeau doit afficher **« Moteur local prêt — port 8001 »**.

- Le port peut changer à chaque redémarrage : c'est voulu, rien n'est à reconfigurer.
- Si aucun port libre n'existe entre 8000 et 8019, le serveur le dit et ne prend rien de force.

## 5 · Plusieurs caisses dans la même boutique

1. Choisir **un poste (ou un mini-PC) qui reste allumé** : c'est lui qui porte la base.
2. Sur ce poste : **Paramètres → Réseau & sauvegardes** → activer **Partager avec les autres
   caisses**, puis fermer et rouvrir la caisse. L'adresse du réseau s'affiche, par exemple
   `http://192.168.43.214:8001/api/v1`. Windows peut demander d'autoriser
   « netpharma-serveur » dans le Pare-feu : accepter.
3. Sur chaque autre poste : **Paramètres → Réseau & sauvegardes** → saisir cette adresse →
   **Tester la connexion** (la caisse vérifie sur `/health/` que le serveur joint est bien
   NetPharma+) → **Utiliser cette adresse**.

Une adresse qui ne répond pas, ou qui répond au nom d'un autre logiciel, n'est **jamais**
appliquée : la caisse refuse et l'écrit en rouge. Les postes gardent alors leur serveur local,
et aucune vente ne part vers un logiciel tiers.

Le centre commercial à plusieurs boutiques, lui, attendra : la base se centralisera plus tard
sur un serveur loué (PostgreSQL, HTTPS), pas une base par boutique.

## 5 bis · Le gérant consulte dans un navigateur (optionnel)

La caisse peut aussi servir une page de consultation pour un téléphone ou un autre ordinateur.

1. Sur le poste serveur : **Paramètres → Réseau & sauvegardes**, activer le partage, puis
   redémarrer la caisse. L'adresse de consultation s'affiche, par exemple `http://192.168.1.20:8000`.
2. Sur le **même Wi-Fi**, ouvrir cette adresse dans le navigateur du gérant.
3. Créer pour lui un compte au rôle **lecture seule** s'il ne doit que consulter.

À distance, ne jamais ouvrir le port sur Internet : passer par un réseau privé **Tailscale** ou un
**tunnel TLS**. Cette option n'est pas nécessaire au fonctionnement de la caisse.

## 6 · En cas de coupure

- **Pendant une coupure, on ne ferme pas la caisse.** Elle continue : catalogue, prix, séance de
  caisse, tickets en file.
- Les ventes s'écrivent dans une file locale, puis repartent seules au retour du serveur ;
  le bouton **Synchroniser** du bandeau du bas force l'envoi.
- Une vente n'est considérée comme enregistrée qu'après acceptation du serveur ; la date du
  ticket reste l'heure réelle de la vente, pas l'heure de la synchronisation.
- Tant que le poste a été ouvert une fois en ligne, il reste utilisable 30 jours hors connexion
  (grâce de licence).

Détails techniques dans `HORS_LIGNE_ET_DESKTOP.md`.

## 7 · Sauvegardes

Le serveur crée **une archive par jour** au démarrage, dans
`C:\ProgramData\NetPharmaPlus\backups`, et le gérant peut en forcer une
(**Paramètres → Réseau & sauvegardes** → **Sauvegarder maintenant**). Chaque archive contient la base et
les images produits.

- **Restaurer** se fait en un clic sur l'archive voulue ; l'état d'avant est automatiquement
  gardé sous `…-avant-restauration.zip`. Redémarrer la caisse après une restauration.
- Par précaution, copier le dossier `backups` une fois par semaine sur une clé USB.
- Une désinstallation **ne supprime pas** les ventes : tout reste dans `C:\ProgramData\NetPharmaPlus`.

## 8 · Licence et activation

**Sur le premier poste, aucune clé à chercher** : c'est l'assistant « Première configuration »
(§3) qui crée la licence de l’établissement, active le poste serveur avec, et affiche la
**clé `NPHA-…`** à la dernière écran. Notez-la hors du poste (papier, coffre) : c'est elle qui
servira aux autres caisses, et elle n'est plus affichée une fois l'écran passé.

Sur les postes suivants, la caisse s'ouvre sur l'écran **Activation de la licence** : saisir cette
clé et le nom du poste. La clé est liée à la machine (empreinte matérielle Windows) : réinstaller
l'application ne consomme pas un nouveau siège, et le nombre de sièges est celui choisi lors de la
création de la licence. Une clé expirée ou révoquée se voit à la reconnexion, avec un message
clair ; le poste n'efface aucune donnée.

Poste supplémentaire ou renouvellement : créer une clé avec le **Keygen** (votre outil d'éditeur, qui
ne se laisse jamais chez le client) ou depuis l'administration, puis la saisir sur
le poste. Augmenter le nombre de caisses se fait sur la licence elle-même.

## 9 · Mise à jour d'un poste

La caisse se met à jour **toute seule** depuis le bouton **MAJ** de Pilotage (voir 9.2), à partir
d'une adresse de manifeste réglée une fois. La méthode historique reste valable et sert de secours
hors-ligne : relancer `NetPharmaPlus-Setup-<version>.exe` par-dessus l'installation existante,
caisse fermée. Les ventes, produits, réglages, activation et file locale sont conservés :
l'installeur ne remplace que les programmes. Il n'existe aucune commande à taper, et il ne faut
**jamais** effacer le dossier de données.

Le serveur local archive automatiquement la base avant d'appliquer les migrations de la nouvelle
version (`C:\ProgramData\NetPharmaPlus\backups`). Une mise à jour ne demande donc ni désinstallation,
ni export préalable, ni connexion Internet.

### 9.1 · Distribuer une mise à jour (GitHub Releases ou Google Drive)

Le même fichier `NetPharmaPlus-Setup-<version>.exe` sert à la première installation **et** aux
mises à jour. Le dépôt de distribution est `mesappfb-maker/netpharma-plus`. Pour le publier :

1. Construire l'installeur et vérifier sa somme SHA-256 (voir `packaging/README.md`).
2. **Voie automatique (GitHub Releases)** : avec un jeton personnel placé uniquement dans
   `GITHUB_TOKEN`, lancer
   `python packaging\publier-release.py --version <version> --notes "..."`. Le script crée la
   release `v<version>` et y joint l'installeur, `manifest.json` et `INSTALLEUR-SHA256.txt`.
3. **Voie manuelle** : déposer **le `.exe`, le fichier `.sha256` et `LIVRAISON.md`** dans un même
   dossier de release :
   - **GitHub Releases** : créer un tag `v<version>`, joindre les fichiers, puis copier le
     lien direct de la release dans le message envoyé au client ;
   - **Google Drive** : déposer les trois fichiers dans un dossier partagé en lecture, puis
     partager le lien du dossier (pas un lien qui expire).
4. Ne jamais renommer l'installeur : le nom porte la version et permet au client de vérifier
   qu'il a bien reçu la nouvelle.
5. Communiquer au client : « Fermez la caisse, lancez le nouveau setup, rouvrez la caisse. »
   Aucune autre manipulation n'est nécessaire ; la base et les sauvegardes restent en place.

Vérification côté client (facultative mais recommandée sous PowerShell) :

```powershell
Get-FileHash .\NetPharmaPlus-Setup-1.0.6.exe -Algorithm SHA256
# Comparer avec la valeur du fichier .sha256 joint
```

### 9.2 · Mise à jour silencieuse depuis Pilotage (manifeste JSON)

Le gérant ou l'administrateur (permission `update.manage`) ouvre **Pilotage** puis le bouton
**MAJ** : la caisse vérifie le manifeste, télécharge l'installeur en arrière-plan avec barre de
progression, contrôle son SHA-256, puis propose **Redémarrer et installer**. La caisse se ferme,
l'installeur s'exécute en mode silencieux (`/S`) et relance NetPharma+ ; depuis le téléphone, le
script attend la fermeture de la caisse sur le poste serveur (30 minutes au maximum).

**Publier le manifeste** à côté de l'installeur (même dossier d'une release GitHub, d'un espace
web ou d'un Drive partagé en lecture). Avec le dépôt `mesappfb-maker/netpharma-plus`, le script
`packaging\publier-release.py` le fait automatiquement ; l'adresse stable à régler sur les postes
est :

```
https://github.com/mesappfb-maker/netpharma-plus/releases/latest/download/manifest.json
```

Format du manifeste :

```json
{
  "version": "1.0.7",
  "installer_url": "https://exemple.tld/NetPharmaPlus-Setup-1.0.7.exe",
  "sha256": "<empreinte SHA-256 64 caractères du .exe>",
  "size": 261332512,
  "notes": "Ce qui change dans cette version, en quelques lignes."
}
```

- `installer_url` peut être relatif au manifeste ; seuls `http://` et `https://` sont acceptés.
- `sha256` et `size` sont ceux de l'installeur construit (voir `INSTALLEUR-SHA256.txt`) ; toute
  différence de taille ou d'empreinte abandonne la mise à jour.
- `notes` s'affiche dans le panneau MAJ avant le téléchargement (4 000 caractères au plus).
- La version doit être strictement supérieure à celle de la caisse pour être proposée.

**Régler l'adresse sur le poste** : **Paramètres → Réseau & sauvegardes → Mise à jour de
l'application** (réservé à `settings.manage`), ou variable d'environnement
`NETPHARMA_UPDATE_MANIFEST_URL` (prioritaire, pratique pour un poste de test). L'adresse est
stockée dans `C:\ProgramData\NetPharmaPlus\updates\config.json` ; les téléchargements vont dans
`updates\telechargements\` et le journal du script d'installation dans `updates\apply.log`. Seules
des requêtes sortantes HTTPS sont émises : aucun port n'est ouvert sur le poste.

Chaque vérification, téléchargement, changement de source et redémarrage est inscrit au journal
d'audit (`app_update`). Sans source réglée, le bouton MAJ renvoie vers ce réglage.

## 10 · Vérifications après installation

- [ ] Bandeau « Moteur local prêt — port … », pas de bandeau rouge en haut.
- [ ] Une vente d'un article en espèces sort un ticket lisible, date et heure réelles ; l'aperçu
  d'impression propose **A4**, **ticket 58 mm** et **ticket 80 mm**.
- [ ] Le logo de la pharmacie (**Paramètres → Général & branches** → Entreprise) apparaît sur la
  facture A4 et sur le ticket, y compris après redémarrage du serveur local.
- [ ] Après une mise à jour : le nom de la pharmacie, les produits et la dernière vente sont
  toujours là, et **Paramètres → Système** affiche la nouvelle version. Le bouton **MAJ** de
  Pilotage vérifie le manifeste et installe la version suivante ; la carte **Mise à jour de
  l'application** de **Réseau & sauvegardes** porte l'adresse du manifeste.
- [ ] Mise à jour silencieuse : avec un manifeste publié, le bouton MAJ télécharge (progression
  jusqu'à 100 %), affiche « Prête à installer », puis **Redémarrer et installer** ferme la caisse,
  réinstalle sans fenêtre et rouvre sur la nouvelle version ; `updates\apply.log` note les étapes.
- [ ] Produits → **Importer** : le modèle Excel P-Connect se télécharge, un petit fichier `.xlsx`
  de deux lignes crée les fiches sans doublon ; même essai sur Clients et Fournisseurs. Les deux
  listes P-Connect s'importent ensuite l'une après l'autre, et l'aperçu signale les prix provisoires
  PA = 0 / PV = 1 000 FC.
- [ ] **Paramètres → Réseau & sauvegardes** : « Aucune opération en attente d’enregistrement ».
- [ ] Une sauvegarde du jour est présente dans `backups`.
- [ ] Coupe le réseau (enlever le câble / désactiver le Wi-Fi) : la caisse continue d'encaisser,
  le bandeau du bas annonce « N vente(s) en file », puis tout part au rebranchement.
- [ ] Redémarrer le poste : la caisse se relance seule (démarrage automatique) et le serveur
  local la suit, puisqu'il est porté par elle.
- [ ] Rapports → Rapport mensuel : les boutons **PDF** et **Excel** téléchargent une pièce qui porte
  le même total que l'écran, et l'impression du rapport de séance n'est pas une page blanche.

---

*Ce qui change dans cette version : `NOUVEAUTES.md`. Comportement sans réseau et rôle du serveur
local : `HORS_LIGNE_ET_DESKTOP.md`. Les trois guides sont dans le dossier `documentation` de la caisse.*
