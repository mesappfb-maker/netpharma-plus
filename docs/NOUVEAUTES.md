# Nouveautés de la caisse — version 1.1.3.1

Ce guide se lit en cinq minutes et répond à une seule question : **qu'est-ce qui change pour vous
depuis la version 1.0.3 ?** Rien dans vos ventes, vos produits ou vos réglages n'a été déplacé : les
écrans que vous connaissez gardent la même place.

## Correctifs de finition 1.1.3.1

- **Rapports** : alerte claire « Stock négatif détecté » avec la liste des références, leur quantité et leur valeur au coût ; bouton **Corriger** direct pour régulariser le stock depuis le rapport jour ou mois.
- **Ventes** : aucune vente ne peut plus rendre un stock négatif ; la caisse et le serveur refusent le dépassement du stock disponible.
- **QR des tickets** : le QR pointe vers l'adresse réseau de la pharmacie (Wi-Fi ou Tailscale) et la vérification publique reste accessible sans jeton de licence.
- **Sécurité (red team)** : protection contre le verrouillage des gérants par mauvais code PIN de remise, réinitialisation propriétaire par PIN limitée au poste local, médias privés protégés contre les chemins `..`, mot de passe retiré des URL, limitation des actions sensibles.
- **Prix** : saisie protégée contre les lettres et les formats invalides, sans bloquer ni corrompre l'écran.

## Ce qui change en 1.1.3 (affichage FC/$, montants façon Excel, garde-fous sur les prix)

- **Voir les montants en FC ou en $** : un bouton FC / $ dans la barre du haut change l'affichage des
  montants à l'écran (le petit équivalent dans l'autre devise reste visible), y compris en caisse,
  dans les ventes, la caisse, les clients, les rayons, les promotions, les commandes en ligne, les
  achats, la réquisition et le stock. Le choix est mémorisé sur le poste ; les prix et les ventes
  restent enregistrés en francs, et les saisies, paiements, rendus de monnaie, tickets et documents
  imprimés gardent leur devise réelle. Un gestionnaire autorisé peut régler le taux du jour
  (1 $ = … FC) depuis ce même bouton, avec 8 décimales conservées.
- **Des montants écrits comme sur les factures Excel** : milliers par virgule et décimales par point
  (« 1,000 », « 26,016,728 », « 8,554.00 »), à l'écran, sur les tickets et factures, dans les bons
  et les exports du rapport mensuel (PDF et XLSX). Les quantités s'écrivent avec le point décimal
  et jusqu'à 3 décimales (« 0.500 ») ; les taux du jour gardent jusqu'à 8 décimales.
- **Une saisie sans piège** : les champs de montants et de quantités acceptent « 13,800 » (13 800),
  « 13800 » ou « 8,554.00 », mais refusent une écriture ambiguë comme « 1 500,000 » au lieu de
  l'interpréter au hasard ; « 0,500 » vaut toujours 0,5 et jamais 500. Le nombre de postes, la durée
  de licence, l'ordre des rayons, les points de fidélité et les copies d'étiquettes sont contrôlés
  avant envoi.
- **Aide à la conversion $ → FC** : dans les entrées, les commandes fournisseur et les fiches
  produit, une petite zone permet de taper un montant en dollars ; rien n'est modifié dans la case
  de prix en francs tant que vous n'avez pas cliqué sur « Mettre dans la case ».
- **Alerte avant d'enregistrer un prix anormal** : un prix d'achat ou un prix de vente forcé qui
  dépasse 3 fois le prix habituel (ou descend sous son tiers) demande une confirmation explicite.
- **Commandes en ligne (aperçu)** : nouvel écran « Commandes en ligne » pour visualiser le parcours
  d'une commande passée depuis le site client (téléphone de démonstration, exemples et ordonnances
  fictives). Cet aperçu reste local au poste et n'écrit rien dans la base ni dans le stock ; le
  bandeau « Aperçu démo — prochaine mise à jour 1.1.4 » rappelle que le module synchronisé arrive
  dans la prochaine version.
- **Rapport mensuel et valorisation du stock** : phrases d'analyse réécrites avec la devise
  d'affichage, valorisation du stock limitée à la branche active dans Stock, résumé des produits
  des bons de commande.
- **Rapport journalier du gérant** : nouvel écran qui résume une journée dans le fuseau du magasin —
  ventes de la caisse hors tickets annulés, stock au coût du début à la fin, bénéfice brut et net,
  dépenses, détail par caissier, produit et ticket, avec une analyse prête à recopier. Il demande
  les permissions « Voir le chiffre d'affaires global, les marges et les rapports financiers » ET
  « Voir les prix d'achat, coûts et marges » ; aucun export PDF/XLSX journalier n'est proposé.
- **Coûts et finances mieux cloisonnés** : un compte sans « Voir les prix d'achat, coûts et marges »
  ne voit ni coût, ni marge, ni prix d'achat dans les produits, le stock, les achats, la réquisition
  ou les entrées ; un compte sans « Voir le chiffre d'affaires global, les marges et les rapports
  financiers » ne voit ni chiffre d'affaires, ni encaissements, ni dépenses, ni graphiques
  financiers. Les écrans et le serveur appliquent les mêmes règles.
- **Catalogue de la caisse sans les ruptures** : les produits dont le stock est à zéro (ou négatif)
  n'apparaissent plus au comptoir ; la dernière unité et les produits sans suivi de stock restent
  disponibles. Les paniers mis en attente ne sont pas perdus.
- **Cloisonnement et confidentialité renforcés** : les filtres de marge, la marge en lot, le tri des
  archives au coût et les derniers prix d'achat fournisseurs respectent strictement la permission
  « Voir les prix d'achat, coûts et marges ». Les justificatifs de dépense ne sont lisibles que par
  l'API authentifiée, plus par une adresse publique. Le code PIN reste réservé au poste de caisse
  local (mot de passe à distance). Le rapport journalier déduit les retours remboursés et neutralise
  les annulations différées.
## Ce qui change en 1.1.1 (correctifs de sécurité et de performance)

Cette mise à jour ne change aucun écran ni aucune donnée. Elle referme les points relevés par
l'audit de sécurité de la 1.1.0 et accélère les listes du catalogue et des entrées.

- **Médias protégés** : les logos et photos produits servis par `/media/` exigent désormais le jeton
  de licence du poste, comme le reste de l'API ; la caisse l'ajoute automatiquement aux images.
- **Cloisonnement renforcé** : rôles, utilisateurs, réglages, taux de change, valorisation du stock
  et journal d'audit respectent strictement le périmètre entreprise/branche ; une vue qui n'a pas
  déclaré de permission est refusée par défaut.
- **File hors-ligne plus sûre** : le cache de lecture est séparé par compte et par branche ; la
  copie sur disque des écritures en attente exige une permission de caisse ou de stock et est
  plafonnée (2 000 écritures / 100 Mio). Une panne réseau, un 429 ou une erreur 5xx ne consomme plus
  un essai de quarantaine.
- **Comptes et connexion** : le gérant peut déverrouiller un compte bloqué (mot de passe ou PIN) ;
  une réinitialisation de mot de passe par un gestionnaire impose le changement à la prochaine
  connexion ; sans transport d'e-mail réel, aucun lien de réinitialisation n'est journalisé ; une
  double soumission de l'assistant d'installation ne crée plus deux sociétés.
- **Réseau et exploitation** : en-tête `Retry-After` sur les réponses 429 ; résolution DNS épinglée
  sur l'adresse validée pour les mises à jour et webhooks ; journaux locaux avec rotation ; scripts
  de sauvegarde PostgreSQL durcis ; générateur de clés à l'abri des injections HTML.
- **Performances** : les listes des entrées et du catalogue sont paginées côté serveur et le
  catalogue se charge plus vite.
- **Lisibilité** : onglets des Paramètres qui reviennent à la ligne, modale de vente lisible sur
  mobile, filtres de la caisse lisibles, colonne entreprise pour la TVA multi-sociétés, prix et SKU
  non tronqués.

Le détail des changements est dans `CHANGELOG.md`.

## Ce qui change en 1.1.0

### Une caisse plus rapide à l'ouverture

Le catalogue de la caisse arrive désormais en **une seule requête allégée** (références, prix,
stock de la branche et drapeau de lots, sans les fiches imbriquées), et les réponses du serveur
sont **compressées** quand le navigateur le permet. L'ouverture de la caisse et la recherche de
produits au comptoir sont nettement plus rapides, surtout avec un catalogue de plusieurs milliers
de références. Rien ne change à l'écran : mêmes produits, mêmes prix, mêmes codes-barres.

### La recherche et les filtres répondent immédiatement

La liste de produits de la caisse ne bloque plus la saisie : taper un nom, un SKU ou un
code-barres — comme effacer sa recherche — réagit **tout de suite**, même avec plusieurs milliers
de références. Les filtres de colonnes (code, produit, catégorie, stock, prix) et le choix du rayon
suivent de la même façon. Seules les lignes visibles sont redessinées, les autres sont préparées
en arrière-plan puis affichées par paliers au défilement. Le panier, les totaux et les fenêtres
d'encaissement ne sont plus recalculés à chaque frappe.

### Des libellés courts sur les factures

Les formes galéniques sont **abrégées** dans le catalogue de référence et à l'import
(**Poudre pour solution injectable → PDR INJ**, **Comprimé pelliculé → CPR PELL**, **Sirop**,
**Gélule → GELU**, etc.). Les désignations imprimées sur les tickets, factures, bons de livraison
et reçus d'avoir restent ainsi lisibles sur une seule ligne, y compris pour les produits déjà
importés avec une forme longue : l'impression abrège automatiquement les formes connues.

Les **numéros de facture proforma et d'avoir** suivent le même format court que la facture de
vente : initiales de la pharmacie + lettre du document + jour/mois + séquence du jour
(**FAP1912001** pour un proforma, **FAA1912001** pour un avoir). Les documents déjà enregistrés
au format long sont renumérotés automatiquement au premier démarrage.

### Des promotions automatiques appliquées par la caisse

Un nouvel écran **Promotions** (menu Catalogue) permet au gérant de créer des règles sans calcul
au comptoir :

- **Pourcentage** ou **montant fixe** ;
- sur **tout le panier**, **une catégorie**, **un produit** ou **une seule variante** (SKU) ;
- avec un **minimum d'achat** facultatif et une **période** de début et de fin facultative ;
- activation et désactivation immédiates.

Une vente ne reçoit qu'**une seule promotion à la fois** : c'est la plus avantageuse pour le
panier qui s'applique. La promotion ne rend jamais une ligne négative et ne dépasse pas ce qui
reste après la remise manuelle du caissier. Le **serveur reste seul juge** du montant : la caisse
affiche l'estimation en direct (« Promotion · nom ») et le total, mais n'envoie jamais de montant
de promotion. La part de promotion est enregistrée **séparément** de la remise manuelle sur la
vente et sur chaque ligne, pour des rapports justes.

### Des messages internes pour toute l'équipe

Un nouvel écran **Notifications** permet au gérant (permission `notification.manage`) de publier
un message court — **Information**, **Bonne nouvelle** ou **Avertissement** — à l'attention de
**toute l'entreprise** ou d'**une seule branche**, avec une date d'expiration facultative.
Chaque utilisateur a sa propre lecture : la cloche d'alertes signale les messages non lus, la
page Notifications permet de marquer un message ou tout marquer comme lu. Les notifications lues
disparaissent de la cloche ; les publications et retraits sont inscrits au journal d'audit.

### La TVA se règle dans la caisse

Dans **Paramètres → TVA**, le gérant crée, modifie ou supprime les taux de TVA : libellé, code,
taux (%), type (**standard**, **réduit**, **zéro**, **exonéré**), taux par défaut et actif. Un
seul taux par défaut peut être actif à la fois par société ; l'écran est réservé à la permission
`settings.manage`.

### Les lots et la péremption sous contrôle

L'onglet **Stock → Lots & péremption** liste les lots par branche avec recherche par code de lot,
SKU ou désignation et filtre **périmé**, **péremption sous 30 jours**, **péremption lointaine**
ou **sans date**. Chaque lot affiche sa quantité restante, sa date et son statut ; la quantité et
la valeur du stock sont rappelées en tête. Les lots périmés et proches de la péremption remontent
aussi dans les **alertes**.

### Transferts : réception partielle motivée

Lorsqu'un transfert entre branches arrive incomplet, la réception peut saisir la **quantité
réellement reçue** ligne par ligne. Un **motif est obligatoire** dès que la quantité reçue
diffère de la quantité expédiée ; il est conservé sur la ligne et repris dans le journal d'audit
avec le détail des écarts (expédié, reçu, manquant, motif). Les lignes laissées à leur quantité
expédiée sont réputées reçues intégralement, comme avant.

### Bon de livraison, reçu d'avoir et export CSV

- Depuis **Ventes**, chaque vente ouvre un **Bon de livraison** imprimable (texte, impression ou
  fichier ESC/POS), et chaque retour un **Reçu d'avoir** dans les mêmes formats.
- L'**export CSV** des ventes est produit par le serveur avec **exactement les mêmes filtres**
  que l'écran, dans le périmètre de l'utilisateur, et neutralise les formules Excel : le fichier
  s'ouvre proprement dans Excel français (séparateur `;`, accents compris).
- Les **totaux clients** (total dépensé et date du dernier achat) sont recalculés à partir des
  ventes réelles à chaque vente, annulation ou retour.

### L'imprimante thermique branchée en direct

Le bouton **Imprimante thermique** apparaît dans la fenêtre du ticket (caisse et ventes), du bon
de livraison et du reçu d'avoir lorsque le poste expose un port série (Chrome, Edge ou la caisse
desktop). Le premier envoi demande de choisir l'imprimante USB ; les suivants la retrouvent.
Le ticket part directement en **ESC/POS** (9600 bauds), sans boîte de dialogue Windows. Si aucun
port n'est accessible, la caisse enregistre le fichier **ESC/POS (`.bin`)** à imprimer par un
autre moyen ; l'impression classique Windows reste disponible.

### Des tests frontend automatisés

Le frontend dispose désormais de **41 tests Vitest + Testing Library** (`npm test`, 8 fichiers)
couvrant le formatage monétaire, le calcul des promotions, la session et les permissions, le
client d'API, l'impression ESC/POS, les composants de confirmation, l'écran de démarrage et le
catalogue de caisse (paliers, recherche, filtres de colonnes, sélection, rayons et actions). La
validation manuelle sur poste réel reste la référence pour l'affichage.

## Ce qui change en 1.0.7

### Un catalogue pharmaceutique de référence, prêt à importer

La caisse embarque désormais un **catalogue de référence pharmaceutique** de **8 094 références**
(issues de 8 167 lignes sources, **73 doublons fusionnés**), disponible dans le menu
**Catalogue → Catalogue de référence**. Chaque référence rassemble ce que la source permet de
savoir : désignation en majuscules, catégorie, DCI, dosage, forme galénique, marque,
conditionnement, code-barres, mode de vente, taille de colis, numéro et document d'AMM, ainsi que
la provenance (document, article, page, note) et le niveau de vérification (**6 983 vérifiées**,
**1 111 à confirmer**).

**Aucun prix, aucune posologie et aucune indication ne sont inventés.** Le catalogue livré ne
contient aucun prix : les produits importés sont créés à **0 FC**, à vous de fixer vos prix avant
la première vente. Les mentions cliniques restent à joindre au dossier documentaire à partir de
vos documents validés. Les champs que la source ne fournit pas restent marqués « À compléter ».

L'écran permet de chercher par nom, DCI, dosage, marque, code-barres ou AMM et de filtrer par
catégorie, vérification, statut d'import ou présence d'AMM. Vous pouvez **importer tout le filtre,
une sélection de références ou une seule fiche** :

1. un **aperçu sans écriture** affiche ce qui sera créé, mis à jour, ignoré ou refusé ;
2. après vérification, l'**import définitif** crée les produits manquants et enrichit les fiches
   existantes sans jamais écraser vos prix.

Les doublons sont évités : une référence déjà rattachée, un produit déjà à jour ou un code-barres
déjà utilisé est reconnu et ignoré. Le rattachement contrôle le dosage, la forme et le
conditionnement avant d'associer un produit existant. Chaque import est inscrit au journal
d'audit et demande la permission « product.import ».

### Un dossier documentaire par produit

La fiche de chaque produit gagne un onglet **Documents** : vous pouvez y ajouter, consulter,
télécharger et supprimer des pièces **PDF, PNG ou JPEG** (10 Mo maximum par fichier) — notice,
AMM, certificat d'analyse, photo d'emballage, liste fournisseur ou autre pièce. Chaque document
porte un titre, un type, une référence source et des notes internes. Les fichiers sont enregistrés
sur le serveur de la boutique et restent disponibles sur le réseau local ; l'ajout et la
suppression demandent la permission « product.manage » et sont tracés au journal d'audit.

Un bouton **Fiche produit PDF** produit une fiche A4 imprimable avec l'identification enrichie
(DCI, dosage, forme, conditionnement, marque, AMM, mode de vente, vérification), la traçabilité de
la source et le sommaire du dossier documentaire.

### Des désignations en majuscules et sans doublons

Les noms de produits sont désormais enregistrés, importés et affichés **en majuscules** ; les
produits déjà présents sont mis à niveau au premier démarrage. Les imports CSV/Excel acceptent
les nouvelles colonnes (DCI, dosage, forme, conditionnement, marque, AMM, vérification) et
reconnaissent les doublons par SKU, code-barres ou nom normalisé pour enrichir la fiche existante
au lieu d'en créer une seconde. Un produit actif portant déjà le même nom ne peut pas être créé
une deuxième fois.

### Tout le reste de la 1.0.6 reste là

L'accès mobile et distant par Wi-Fi ou Tailscale, la mise à jour silencieuse **MAJ**, la
vérification publique des tickets par QR code, l'inventaire tournant mobile, le multi-devises
USD/CDF avec rendu mixte, la synchronisation e-commerce signée, la caisse POS et le journal
d'audit immuable continuent de fonctionner comme avant.

## Ce qui change en 1.0.6

### Toute la pharmacie se pilote depuis le téléphone

Le poste qui porte la caisse sert désormais l'**application de gestion complète** à un téléphone
ou à un autre ordinateur, avec les mêmes rôles et les mêmes permissions que sur le poste. Un nouvel
écran **Pilotage**, pensé pour le téléphone, ouvre la journée : chiffres du jour, ventes sur 7 jours,
alertes de stock et de péremption, dernières opérations et raccourcis vers la caisse, les stocks,
les produits, les achats et les rapports.

**Paramètres → Réseau & sauvegardes → Accès depuis un téléphone** guide l'activation en trois étapes :

1. **Même Wi-Fi (boutique)** : activez le partage réseau. L'adresse locale et son **QR code**
   s'affichent ; les autres caisses et téléphones du magasin rejoignent le poste en un scan.
2. **À distance (Tailscale)** : installez Tailscale sur le poste et sur le téléphone avec le même
   compte, puis activez **Tailscale Serve**. Le téléphone ouvre l'application en HTTPS sur le nom
   privé du poste (`https://<poste>.<votre-réseau>.ts.net`), également via un QR code.
3. **Installer sur le téléphone** : Android « Ajouter à l'écran d'accueil », iPhone « Sur l'écran
   d'accueil ». L'adresse HTTPS Tailscale donne une vraie application installable (PWA) qui garde
   son écran d'accueil et fonctionne aussi hors-ligne.

Aucun port n'est ouvert sur la box ni sur Internet : Tailscale crée un réseau privé chiffré entre
vos appareils, et la base de données n'est jamais exposée. Le bouton **Tester** vérifie qu'une
adresse répond bien avec NetPharma+, et **Désactiver l'accès distant** coupe la publication HTTPS
en un clic. Chaque activation ou coupure est inscrite au journal d'audit.

> Cette possibilité est **optionnelle** : sans second appareil, la caisse fonctionne exactement
> comme avant, en local. L'installation de Tailscale et la connexion du téléphone restent des
> gestes manuels, détaillés dans `INSTALLATION.md`.

### La caisse se met à jour toute seule

Plus besoin de faire circuler un fichier d'installation à chaque version. L'écran **Pilotage**
porte un bouton **MAJ** (visible pour le gérant et l'administrateur) :

1. il lit le **manifeste** de mise à jour réglé une fois dans **Paramètres → Réseau &
   sauvegardes → Mise à jour de l'application** (l'adresse d'un petit fichier `manifest.json`
   fourni par votre prestataire) ;
2. s'il existe une version plus récente, il affiche son numéro, sa taille et ses notes de version,
   puis télécharge l'installeur **en silence** avec une barre de progression ;
3. à 100 %, il vérifie que le fichier correspond bien à l'empreinte **SHA-256** du manifeste — un
   fichier modifié ou tronqué est refusé ;
4. **Redémarrer et installer** : la caisse se ferme, un script Windows installe la nouvelle version
   sans aucune fenêtre, puis rouvre NetPharma+. Depuis le téléphone, la commande est lancée à
   distance : l'installation démarre dès que la caisse du poste serveur est fermée.

Vos ventes, produits, photos et sauvegardes restent dans `C:\ProgramData\NetPharmaPlus` : aucune
donnée n'est touchée. La carte **Paramètres → Système** continue de rappeler la version installée
et garde le fichier `NetPharmaPlus-Setup-x.y.z.exe` comme solution de secours hors-ligne.

### Une nouvelle identité visuelle NetPharma+

La caisse, l'installeur et l'application de téléphone portent la nouvelle marque **NetPharma+** :

- un **logo horizontal** bleu nuit et turquoise, décliné en version claire et en version renversée
  pour les fonds sombres ;
- une **icône carrée** bleu nuit (N turquoise et croix de pharmacie) reprise par Windows, le
  navigateur, le téléphone (PWA) et l'installeur ;
- la palette **bleu nuit `#082B52`, turquoise `#10B8C4`, vert menthe `#67DDA4`** appliquée à
  l'écran de connexion, à l'écran de démarrage, au verrouillage par code PIN et aux bannières de
  l'installeur.

### La sécurité se renforce sans changer vos gestes

- Après **5 mots de passe erronés**, le compte attend **15 minutes** avant une nouvelle tentative ;
  une connexion réussie remet le compteur à zéro.
- Les pages d'administration et la documentation technique du serveur sont **fermées par défaut**.
- Les réponses du serveur interdisent l'affichage dans un cadre étranger et le reniflage de type ;
  l'API ne laisse aucun cache navigateur.
- Les fichiers de la pharmacie (base, clé, photos) sont protégés par les droits Windows du poste.
- Une sauvegarde restaurée est contrôlée : archive incohérente, chemin piégé ou faux fichier de base
  sont refusés avant de toucher aux données.
- Une image produit est réellement relue et ré-encodée : un fichier qui imite une image est écarté.
- Les mots de passe choisis à la **réinitialisation** ou dans **Paramètres → Utilisateurs** exigent
  désormais **10 caractères**, comme à la création du compte.

### Le ticket 58/80 mm est corrigé

La largeur du rouleau est de nouveau appliquée à chaque ligne : les libellés, quantités et montants
restent alignés sur 58 mm comme sur 80 mm. La facture A4 n'est pas concernée.

### Six gestes du quotidien corrigés

- **Rouvrir la caisse redemande le mot de passe.** Fermer la fenêtre puis la rouvrir ne reprend plus
  la session du gérant ; un simple rechargement dans la même fenêtre la conserve.
- **Le formulaire produit se referme après « Enregistrer »**, sans laisser la fiche détail ouverte
  sur d'anciens prix. La croix et le clic hors de la fenêtre ferment aussi.
- **Renommer une branche se voit tout de suite** dans l'en-tête, sans se déconnecter.
- **Entrée passe au champ suivant**, comme Tab, dans les formulaires de gestion. Les champs de scan
  de la caisse et les recherches de code-barres gardent leur Entrée.
- **La péremption s'écrit en mois/année** : `1/27`, `01/27`, `1/2027` ou `01/2027`. Plus besoin de
  choisir un jour qui n'existe pas sur la boîte.
- **Le logo de la pharmacie apparaît sur la facture et les tickets**, y compris sur le PDF exporté
  et après un redémarrage du moteur local sur un autre port.

### Le téléphone devient un vrai poste d'inventaire

Le menu **Achats & stock → Inventaire tournant** ouvre un écran pensé pour le téléphone :

1. **Nouvel inventaire** : nommez le rayon ou la zone (facultatif) ; la boutique continue de vendre
   et les caisses restent ouvertes pendant tout le comptage.
2. **Compter** : scannez ou saisissez le **code-barres ou le SKU**, indiquez la quantité réellement
   comptée, validez. Un même produit recompté remplace simplement le comptage précédent ; une ligne
   peut être retirée tant que l'inventaire est en cours.
3. **Validation définitive** : réservée au propriétaire (ou à un compte autorisé). Le stock réel du
   moment devient la quantité comptée ; les écarts sont enregistrés en **gains ou pertes
   d'inventaire** et inscrits au journal d'audit. Le gérant peut préparer et suivre l'inventaire,
   mais ne valide pas les écarts définitifs.

Pour un caissier ou un magasinier non autorisé, le comptage est **à l'aveugle** : le stock théorique
et l'écart ne sont jamais affichés, seule la quantité comptée apparaît. Un inventaire peut être
**abandonné** à tout moment sans toucher au stock.

### Deux devises dans la même caisse (USD et FC)

- Le taux du jour **USD → FC** se saisit dans **Paramètres → Devises** ; chaque taux porte sa date
  d'effet et la caisse utilise le taux valable à la date de l'opération.
- À l'encaissement, une vente libellée en FC peut être payée en **espèces USD** (ou l'inverse) : la
  caisse convertit au taux du jour, calcule le rendu dans la devise de la vente et permet de le
  remettre **dans l'autre devise** (rendu mixte).
- Les **rapports** (écran, PDF, Excel) consolident ventes, paiements, retours, dépenses et coûts
  dans la **devise de référence** de l'entreprise au taux de la date de chaque opération. Si un taux
  manque pour une date, le rapport s'arrête avec un message clair indiquant les devises et la date à
  corriger au lieu d'afficher un total faux.

### Le ticket 80 mm se vérifie en scannant son QR code

Chaque ticket porte maintenant un **QR code anti-faux**. Un client, un contrôleur ou un associé le
scanne avec son téléphone : la page de vérification (sans connexion) affiche le numéro de la vente,
sa date, son total, sa devise, la pharmacie, la branche et le statut **validée** ou **annulée**.
Aucune donnée client n'y figure. La page est limitée en débit (60 vérifications par minute) et un
code inconnu répond simplement « introuvable ».

### La caisse parle à votre boutique en ligne ou à votre livreur

Dans **Paramètres → Réseau & sauvegardes → Synchronisation e-commerce & livraison** :

- renseignez l'**URL HTTPS** du webhook de votre boutique ou de votre plateforme de livraison ;
- cliquez sur **Générer** pour créer un secret partagé (16 caractères minimum), puis
  **Enregistrer** et activez l'interrupteur ;
- chaque **vente**, **annulation** et **retour** part vers votre boutique avec une signature
  **HMAC-SHA256** vérifiable (`X-NetPharma-Signature`, `X-NetPharma-Event`,
  `X-NetPharma-Delivery`, `X-NetPharma-Timestamp`) ;
- les coupures réseau sont réessayées automatiquement avec un délai progressif (30 secondes à
  12 heures, 8 tentatives). Un refus 4xx de votre serveur (sauf 408, 425, 429) est définitif ;
- **Envoyer un test** vérifie la liaison, **Relancer la file** force l’envoi et **Réessayer les
  échecs** remet en file les événements refusés. Le secret n'est plus jamais relu en clair après
  enregistrement (seuls ses 4 derniers caractères sont affichés).

Les adresses sortantes doivent être en **HTTPS** (sauf `localhost` pour un essai local), ne peuvent
pas viser le réseau interne ou les métadonnées cloud, et aucune redirection n'est suivie.

### Ce que chaque rôle peut faire (et ne peut plus faire)

- **Caissier** : encaisse, remet une monnaie juste, compte l'inventaire **à l'aveugle**, clôture sa
  caisse **à l'aveugle** (l'écart et le fond attendu ne s'affichent pas ; le motif par défaut est
  « Écart constaté à la clôture à l'aveugle »). Il ne voit ni quantités exactes, ni coûts, ni
  marges, et ne modifie pas les prix.
- **Gérant** : gère le catalogue, les achats, les stocks, les clients, les ventes et les rapports de
  ses branches. Il **ne modifie pas les prix de vente** (permission `product.price` réservée) et
  **ne valide pas** les entrées ou écarts définitifs de stock (`stock.validate`). Il ne peut plus
  télécharger les sauvegardes sans `backup.manage`.
- **Propriétaire (super-admin)** : tous les droits, y compris les prix, la validation définitive des
  inventaires, les sauvegardes, l'accès distant et les réglages sensibles.
- Une **vente annulée** exige la connexion au serveur ; une annulation hors-ligne n'est plus
  acceptée silencieusement. Chaque action sensible (écart d'inventaire, sauvegarde, mise à jour,
  configuration e-commerce, changement de rôle…) est inscrite dans un journal d'audit **immuable**
  avec l'utilisateur, la date, l'ancienne et la nouvelle valeur.

### Une mise à jour MAJ encore plus sûre

Le bouton **MAJ** de Pilotage et la synchronisation e-commerce partagent les mêmes garde-fous
réseau : **HTTPS obligatoire** (sauf boucle locale), refus des identifiants dans l'URL, des adresses
internes et des redirections vers une cible interdite. Lors du redémarrage pour installer une mise
à jour, le script attend la fermeture effective de la caisse pendant **30 minutes maximum** ; passé
ce délai, il **abandonne sans rien installer** et l'écrit dans `updates\apply.log`. L'installeur
téléchargé est vérifié par son **SHA-256**, son nom et son emplacement dans le dossier de
téléchargement de l'application. La 1.0.6 prépare ainsi l'installation silencieuse de la version
**1.1.0** dès que son manifeste sera publié.

---

*Les sections suivantes décrivent les nouveautés arrivées avec la 1.0.4 ; elles restent
d'actualité.*

## La caisse s'appelle NetPharma+

L'icône, l'écran de connexion, les fenêtres et l'installateur portent désormais la marque
**NetPharma+ — Gestion de la pharmacie au quotidien pour un contrôle total et transparent**.
Depuis la 1.0.6, cette marque prend les couleurs et le logo définitifs décrits plus haut (bleu nuit
et turquoise, icône carrée).
Sur ce poste unique, les écrans du quotidien parlent simplement de **la caisse** : tout vit dans
l'application, sans adresse à saisir ni réseau à entretenir.

Le crédit de l'éditeur est visible dans l'application et dans la documentation :
**by fabricefb +243 999 071 754 pour tout contact**.

## Vos listes Excel s'importent sans les ressaisir

Les écrans **Produits**, **Clients** et **Fournisseurs** proposent un bouton **Importer**. Le
catalogue accepte directement un classeur **.xlsx**, sans le convertir en CSV, ainsi que les CSV
français (point-virgule) ou anglais (virgule).

- **Produits** : le **modèle P-Connect** est reconnu tel quel. La feuille **« Référentiel »** garde
  ses colonnes **Code, Libellé, Dosage, Forme, Catégorie, PA, PV, TVA, Lot, Péremption, Stock mini**.
  Le nom affiché assemble *Libellé + Dosage + Forme* (« ACLAV 1G/125MG SACH »), le Code devient le
  SKU, la catégorie est créée si elle manque et le produit est suivi par lot et péremption. Les
  deux listes P-Connect successives s'importent l'une après l'autre, sans doublon.
- **Clients** : nom, téléphone, e-mail, adresse, plafond de crédit.
- **Fournisseurs** : raison sociale, contact, téléphone, e-mail, adresse.

Les listes P-Connect livrées utilisent **PA = 0 FC** et **PV = 1 000 FC** comme prix provisoires.
L'aperçu le rappelle en orange : corrigez ces prix dans Excel ou dans le catalogue avant la première
vente réelle. L'aperçu signale aussi chaque ligne fautive avec son numéro Excel ; relancer le même
fichier met à jour les fiches existantes au lieu de créer des doublons.

Le modèle est téléchargeable depuis **Catalogue → Importer** et fourni avec l'installateur :
`Modele-Import-Produits-P-Connect.xlsx`.

## Ticket 58 mm, ticket 80 mm ou facture A4

L'aperçu d'impression propose maintenant trois formats : **facture A4**, **ticket 58 mm** et
**ticket 80 mm**. Le choix est mémorisé sur le poste et la mise en page du ticket reste lisible sur
un rouleau étroit : une seule colonne, les montants alignés, le total et la monnaie rendue en bas.
L'impression directe ESC/POS sans boîte de dialogue Windows arrivera dans une prochaine version ;
en attendant, le ticket sort par le pilote d'impression du poste.

## La première configuration demande le type d'activité

L'assistant ne suppose plus que tout commerce est un supermarché. Le premier écran propose le
**type d'activité** : pharmacie, supermarché, boutique générale, prêt-à-porter, quincaillerie ou
restaurant. Le choix fixe le profil de la société et de la branche, donc les modules réellement
activés.

Pour une **pharmacie**, la caisse active notamment les **lots et la péremption**, les achats, les
retours, le suivi de stock, la caisse, les rapports, l'impression des tickets et le mode hors-ligne.
Le nom demandé devient « Nom de la pharmacie » et le reste de la configuration ne change pas.

## Le rapport du mois sort maintenant en PDF et en Excel

L'écran **Rapports → Rapport mensuel** a deux nouveaux boutons : **PDF** et **Excel**.

- Le **PDF** tient sur des pages A4 françaises : compte de résultat, ventes par rayon, produits,
  achats, dépenses, stock, comparaison avec le mois précédent, alertes et analyse. Chaque page porte
  la mention « Page 1 sur 6 ». C'est la feuille à imprimer pour la banque, le comptable ou un
  associé.
- Le **classeur Excel** reprend exactement les mêmes chiffres sur neuf onglets, en vrais nombres :
  votre comptable peut trier, sommer et contester une ligne. Une ligne de tableau ne se coupe plus
  entre deux pages imprimées.
- **Le fichier est le même que l'écran, au centime près** : les deux boutons n'inventent rien et ne
  recalculent rien, ils mettent en page ce que vous voyez.
- Un mois sans aucune vente s'imprime quand même, et c'est voulu : c'est une pièce à montrer.
- Les droits sont ceux de l'écran : un caissier qui n'a pas le droit de voir les rapports ne peut pas
  les emporter en PDF non plus.

Une période libre (du 2 au 15 d'un mois) porte un nom de fichier explicite :
`rapport-2026-09-02_au_2026-09-15.xlsx`.

## Le compte de résultat dit enfin vrai sur ce qui est entré en rayon

Un commerçant qui ouvre un mois avec un **stock de départ saisi dans la caisse** — sans bon d'achat
correspondant — voyait le rapport afficher un **coût des marchandises vendues négatif** et une marge
dépassant 100 %. C'était une erreur de lecture du rapport, pas de vos écritures : il ne comptait
comme « entrée » que les réceptions d'achat.

Le compte de résultat présente maintenant trois lignes au lieu d'une :

- **Achats du mois** : ce qui est entré sur bon d'achat.
- **+ Autres entrées de marchandise** : stock saisi à l'ouverture, gains de comptage, transferts
  reçus — et, en moins, les transferts expédiés, retours fournisseur et casses.
- **= Total des entrées**, qui sert au calcul du coût des marchandises vendues.

La règle devient celle d'un comptable : *stock du début + total des entrées − stock de la fin*. Le
coût ne peut plus passer en dessous de zéro, et la marge reste dans le domaine du possible. Les mêmes
lignes apparaissent à l'écran, dans le PDF et dans le classeur Excel, et le mois de comparaison les
utilise aussi. **Les chiffres d'un mois déjà consulté peuvent donc changer** — c'est la correction,
pas une nouvelle erreur : vérifiez le mois en cours avant de le transmettre.

## Le rapport de séance de la caisse s'imprime enfin

À la fermeture d'une séance de caisse, le **rapport de séance** (fond initial, ventes espèces,
dépenses, fond attendu, total compté, écart, motif) s'affiche dans une fenêtre prête à imprimer.
Avant cette version, le bouton « Imprimer / PDF » sortait une page blanche : le document était caché
par la feuille de style d'impression. Il passe désormais par la même voie que les factures.

## La connexion s'affiche tout de suite

L'ouverture de la caisse montre **immédiatement le formulaire de connexion**, sans écran d'attente
bloquant : la fenêtre est remplie dès le premier instant, puis le moteur local rejoint l'application
en arrière-plan. La vérification est bornée à deux secondes et les ports déjà connus sont essayés en
parallèle ; si le moteur a besoin d'un instant de plus, la connexion aboutit dès qu'il est prêt, sans
redémarrer la caisse.

L'écran de connexion lui-même ne fait plus votre publicité : le grand panneau bleu de présentation a
été retiré. La fenêtre montre le logo, le nom du produit et le formulaire de connexion, centrés.

## La caisse ne peut plus se brancher sur un autre logiciel

Sur beaucoup de postes, le port 8000 est déjà pris par un autre programme. La caisse et son moteur
testent maintenant les ports 8000 à 8019 et **ne retiennent que celui qui se reconnaît comme étant
le nôtre**. Une réponse d'un logiciel tiers n'est jamais prise pour la vôtre : l'écran n'affiche
plus une page d'erreur brute à la place de vos chiffres.

## Les messages sont en français commerçant

Les textes destinés au gérant et au caissier ne parlent plus en langage de programme : plus
d'adresses d'API, plus de ports, plus de noms de droits techniques, plus d'anglais. Le détail
technique reste disponible pour un dépanneur, dans un encart séparé.

Le panneau qui affichait le contenu brut d'un ticket derrière « Ce que la caisse a enregistré » a
été retiré : un commerçant n'a que faire d'un bloc de données, la facture imprimable lui suffit.

## Installer cette version sur un poste déjà en service

Rien de particulier : installez par-dessus. `C:\ProgramData\NetPharmaPlus` garde votre base, vos
photos, vos sauvegardes, votre file de ventes hors-ligne et votre clé secrète. Si vous venez de
**MultiCommerce POS 1.0.3**, la caisse reprend automatiquement le dossier
`C:\ProgramData\MultiCommercePOS` au premier démarrage, sans rien supprimer : l'ancienne base reste
consultable si besoin. La licence du poste est retrouvée par l'empreinte de la machine, sans
redemander la clé. Les tables se mettent à jour seules au premier démarrage, **après** avoir été
archivées dans `backups\` sous le nom `sauvegarde-…-avant-mise-a-jour.zip`. La désinstallation ne
touche pas non plus au dossier de données.

Le mode opératoire complet est dans **`INSTALLATION.md`** ; le comportement sans réseau et le rôle du
serveur local sont dans **`HORS_LIGNE_ET_DESKTOP.md`**.

## Ce qui est prévu ensuite

La vente au poids et les services sans stock, les frais annexes (transport, douane) intégrés au prix
de revient, les catégories de dépenses prédéfinies, et un catalogue de rapports complet.
