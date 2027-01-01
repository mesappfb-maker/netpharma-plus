# Installation chez un client — NetPharma+ 1.1.3.1

Un seul fichier à apporter sur place : **`NetPharmaPlus-Setup-1.1.3.1.exe`**. Il contient la
caisse, le serveur local, la base de données et le moteur d'affichage Microsoft WebView2. Rien
d'autre n'est nécessaire : ni Python, ni Node, ni terminal, ni connexion Internet.

| Programme | Qui l'installe | Rôle |
| --- | --- | --- |
| `NetPharmaPlus-Setup-1.1.3.1.exe` | Chaque poste de caisse | Caisse + gestion + serveur local |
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

1. Copier `NetPharmaPlus-Setup-1.1.3.1.exe` sur la clé USB, double-cliquer dessus.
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
  (« 1.1.3.1 »).

## 3 · Assistant « Première configuration »

La caisse s'ouvre sur l'assistant, en trois écrans, sans terminal :

1. **L’établissement** — type d’activité (pharmacie, supermarché, boutique…), nom, ville, pays et devise de caisse (FC ou $).
2. **Le compte du gérant** — nom, téléphone ou e-mail, mot de passe (10 caractères minimum) et PIN de caisse.
3. **Les postes de caisse** — nombre de caisses activables et durée de la licence.

Le profil **Pharmacie** active d’emblée les lots, la péremption, les retours et le suivi de stock. L’assistant ne se ferme qu’une fois l’établissement créé. Tout reste modifiable ensuite dans **Paramètres** (logo, TVA, monnaie, imprimante, caisses).

## 3 bis · Catalogue de référence et dossier documentaire

La caisse embarque un **catalogue pharmaceutique de référence** de 8 094 fiches (désignations en
majuscules, DCI, dosage, forme, conditionnement, marque, code-barres, AMM quand la source le
fournit, provenance et niveau de vérification), accessible dans **Catalogue → Catalogue de
référence**. Aucun prix ni contenu clinique n’y sont inventés : les produits importés sont créés à
**0 FC** et les champs absents restent « À compléter ».

1. Rechercher ou filtrer par catégorie, vérification, statut d’import ou présence d’AMM.
2. Cliquer sur **Importer tout le filtre** (ou sélectionner des références puis **Importer la
   sélection**) : un **aperçu sans écriture** liste les créations, enrichissements, ignorés et
   erreurs.
3. Après vérification, cliquer sur **Importer définitivement**. Les doublons déjà présents sont
   reconnus par référence, code-barres ou nom normalisé (avec contrôle du dosage, de la forme et du
   conditionnement) et ne sont jamais dupliqués ; les prix déjà saisis ne sont pas écrasés.
4. Renseigner les prix avant la première vente. La feuille Excel
   `Catalogue-reference-NetPharmaPlus-1.1.3.xlsx` livrée à côté de l’installeur reprend le même
   référentiel pour consultation.

Sur la fiche d’un produit, l’onglet **Documents** permet d’ajouter une notice, une AMM, un
certificat, une photo d’emballage ou une liste fournisseur (PDF, PNG ou JPEG, 10 Mo maximum par
fichier), de les télécharger ou de les supprimer. Le bouton **Fiche produit PDF** produit une fiche
A4 imprimable avec l’identification enrichie et le sommaire du dossier. Les ajouts et suppressions
de pièces sont inscrits au journal d’audit.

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

## 5 bis · Le gérant consulte dans un navigateur et sur téléphone (optionnel)

La caisse peut aussi servir la même application (gestion complète, rôles et permissions compris) à
un téléphone ou à un autre ordinateur.

1. **Même Wi-Fi (boutique)** : sur le poste serveur, **Paramètres → Réseau & sauvegardes →
   Accès depuis un téléphone**, activez le partage réseau. L'adresse locale et son **QR code**
   s'affichent ; les autres postes et téléphones du magasin se connectent en les scannant.
2. **À distance (Tailscale Serve)** : installez **Tailscale sur le poste et sur le téléphone** avec
   le même compte, connectez-les à votre réseau privé, puis activez **Tailscale Serve** dans la
   même carte. Le téléphone ouvre l'application en HTTPS sur le nom privé du poste
   (`https://<poste>.<reseau>.ts.net`), également par QR code. Aucun port n'est ouvert sur la box ni
   sur Internet, et la base SQLite n'est jamais exposée.
3. **Installer sur le téléphone** : Android « Ajouter à l'écran d'accueil », iPhone « Sur l'écran
   d'accueil » (PWA installable, avec verrouillage par PIN et fonctionnement hors-ligne).

Créez un compte dédié par personne (rôle **caissier** pour encaisser/compter à l'aveugle, **gérant**
pour piloter, **lecture seule** pour consulter). La connexion Tailscale elle-même reste un geste
manuel sur le poste et sur le téléphone ; sans compte Tailscale, l'application fonctionne en local
et sur le Wi-Fi de la boutique comme avant. Chaque activation ou coupure de l'accès distant est
inscrite au journal d'audit.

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
- La liste, le déclenchement et le téléchargement des archives exigent la permission
  **`backup.manage`** (réservée au propriétaire par défaut) : l'archive contient toute la base, y
  compris les empreintes de mots de passe et de PIN. La restauration reste réservée au
  super-admin.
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
Get-FileHash .\NetPharmaPlus-Setup-1.1.3.1.exe -Algorithm SHA256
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
  "version": "1.1.3.1",
  "installer_url": "https://exemple.tld/NetPharmaPlus-Setup-1.1.3.1.exe",
  "sha256": "<empreinte SHA-256 64 caractères du .exe>",
  "size": 261332512,
  "notes": "Ce qui change dans cette version, en quelques lignes."
}
```

- `installer_url` peut être relatif au manifeste ; **HTTPS obligatoire** (seul `http://localhost`,
  `127.0.0.1` ou `::1` est toléré pour un test local), sans identifiants dans l'URL, sans adresse
  interne et sans redirection vers une cible interdite — comme pour les webhooks e-commerce.
- `sha256` et `size` sont ceux de l'installeur construit (voir `INSTALLEUR-SHA256.txt`) ; toute
  différence de taille ou d'empreinte abandonne la mise à jour. Le fichier doit rester dans
  `updates\telechargements\` et son nom commencer par `NetPharmaPlus-Setup-`.
- `notes` s'affiche dans le panneau MAJ avant le téléchargement (4 000 caractères au plus).
- La version doit être strictement supérieure à celle de la caisse pour être proposée.
- Si la caisse ne se ferme pas dans les **30 minutes**, le script d'installation abandonne sans
  rien installer et l'écrit dans `updates\apply.log`.
- La synchronisation e-commerce se règle dans **Paramètres → Réseau & sauvegardes →
  Synchronisation e-commerce & livraison** (URL HTTPS, secret de 16 caractères minimum jamais relu
  en clair, test, file de reprise, réessai des échecs). Chaque configuration ou relance est inscrite
  à l'audit.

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
- [ ] Ticket **80 mm** : le QR code est lisible et ouvre la page de vérification (numéro, date,
  total, statut) sans connexion ; une vente annulée y apparaît « annulée » ; aucune donnée client.
- [ ] **Caisse (POS)** : liste unique longue des produits et menu déroulant des catégories
  (plus de pastilles) ; encaissement en espèces USD et FC avec aperçu du rendu mixte.
- [ ] **Devises** : taux du jour USD → FC saisi ; une vente payée dans l'autre devise calcule le
  rendu ; le rapport mensuel et les rapports consolident en devise de référence ; retirer le taux
  d'une date affiche un message clair au lieu d'un total faux.
- [ ] **Inventaire tournant** (`Achats & stock`) : création, scan/saisie code-barres ou SKU,
  comptage, retrait d'une ligne, abandon ; le caissier ne voit ni stock théorique ni écart ; le
  propriétaire valide et les mouvements gain/perte + l'audit apparaissent. Le gérant ne peut pas
  valider.
- [ ] **Droits** : le caissier ne voit pas quantités exactes/coûts et ne modifie pas les prix ; le
  gérant ne modifie pas les prix et ne valide pas les écarts ; clôture aveugle sans écart ni fond
  attendu pour un non-responsable ; sauvegardes visibles seulement avec `backup.manage`.
- [ ] **Synchronisation e-commerce** : URL HTTPS + secret généré, activée ; **Envoyer un test**
  livre un événement signé (en-têtes `X-NetPharma-*`) ; le secret reste masqué après enregistrement.
- [ ] **Sécurité réseau** : une URL de manifeste ou de webhook en `http://` non locale est refusée ;
  une empreinte SHA-256 erronée abandonne la mise à jour.
- [ ] Après une mise à jour : le nom de la pharmacie, les produits et la dernière vente sont
  toujours là, et **Paramètres → Système** affiche la nouvelle version. Le bouton **MAJ** de
  Pilotage vérifie le manifeste et installe la version suivante ; la carte **Mise à jour de
  l'application** de **Réseau & sauvegardes** porte l'adresse du manifeste.
- [ ] Mise à jour silencieuse : avec un manifeste publié, le bouton MAJ télécharge (progression
  jusqu'à 100 %), affiche « Prête à installer », puis **Redémarrer et installer** ferme la caisse,
  réinstalle sans fenêtre et rouvre sur la nouvelle version ; `updates\apply.log` note les étapes.
- [ ] **Catalogue de référence** (`Catalogue → Catalogue de référence`) : la recherche et les filtres
  répondent, les compteurs affichent 8 094 références, l’aperçu n’écrit rien, puis l’import
  définitif crée les fiches à 0 FC sans doublon ; relancer le même import les classe « Déjà à
  jour ». Les désignations créées sont en majuscules.
- [ ] **Fiche produit → Documents** : ajouter un PDF, un PNG et un JPEG, les télécharger puis en
  supprimer un ; le compteur de documents et le journal d’audit suivent. Un fichier d’un autre type
  ou de plus de 10 Mo est refusé. **Fiche produit PDF** se télécharge et s’imprime.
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

## 11 · À valider manuellement sur site (accès distant et version 1.1.3.1)

Ces gestes dépendent d'un compte tiers ou d'une publication et ne peuvent pas être validés sur le
poste de construction :

- [ ] **Tailscale** : installer Tailscale sur le poste serveur et sur le téléphone, connecter les
  deux au même compte, puis activer **Tailscale Serve** dans **Paramètres → Réseau & sauvegardes →
  Accès depuis un téléphone**. Vérifier que le nom MagicDNS et le QR HTTPS s'affichent.
- [ ] **Téléphone** : ouvrir l'adresse HTTPS Tailscale (ou scanner le QR), se connecter avec un
  compte dédié, installer la PWA sur l'écran d'accueil, vérifier le fonctionnement hors-ligne et
  **Désactiver l'accès distant** (l'adresse HTTPS doit alors être fermée, tracée à l'audit).
- [ ] **Réseau boutique** : depuis un autre appareil du même Wi-Fi, ouvrir l'adresse LAN et son QR ;
  ne jamais exposer le port 8000 sur Internet ni publier SQLite.
- [ ] **Mise à jour 1.1.3.1** : publier le manifeste HTTPS (GitHub Releases ou autre hébergement HTTPS)
  avec l'installeur 1.1.3.1, son SHA-256 et sa taille ; régler l'adresse dans **Mise à jour de
  l'application**, cliquer sur **MAJ** dans Pilotage, vérifier la progression jusqu'à 100 %, le
  redémarrage silencieux, `updates\apply.log`, puis l'intégrité de `C:\ProgramData\NetPharmaPlus`
  (base, médias, sauvegardes, clé secrète inchangés).

---

*Ce qui change dans cette version : `NOUVEAUTES.md`. Comportement sans réseau et rôle du serveur
local : `HORS_LIGNE_ET_DESKTOP.md`. Les trois guides sont dans le dossier `documentation` de la caisse.*
