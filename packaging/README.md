# Construire et distribuer l'installeur NetPharma+

Le dossier `livraison\NetPharmaPlus-<version>\` est le seul contenu à remettre au client.

## 1. Construire

Depuis la racine du dépôt, dans PowerShell :

```powershell
powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1
```

Le script :

1. gèle le serveur Django avec PyInstaller (`netpharma-serveur\`) ;
2. compile la caisse Tauri (`NetPharmaPlus.exe`) ;
3. compile l'interface web du gérant (`dist-web`, API relative) ;
4. assemble `packaging\staging`, en supprimant toute base, clé, sauvegarde ou média de ce poste ;
5. produit `NetPharmaPlus-Setup-<version>.exe` et `INSTALLEUR-SHA256.txt` dans
   `livraison\NetPharmaPlus-<version>\`.

La charte de l'installeur (icône, bannière d'accueil 164×314, bannière d'en-tête 150×57) vit dans
`packaging\brand\` et se transmet au compilateur NSIS par `-DWELCOME_BITMAP` / `-DHEADER_BITMAP`.

Pour un poste sans Internet, déposer
`MicrosoftEdgeWebView2RuntimeInstallerX64.exe` dans `packaging\webview2\` avant la construction :
le moteur d'affichage sera embarqué.

## 2. Vérifier

```powershell
Get-FileHash livraison\NetPharmaPlus-1.1.3\NetPharmaPlus-Setup-1.1.3.exe -Algorithm SHA256
Get-Content  livraison\NetPharmaPlus-1.1.3\INSTALLEUR-SHA256.txt
```

Les deux empreintes doivent être identiques. Contrôler aussi que `packaging\staging` ne contient
aucun `*.db`, `secret.key`, `server.json`, `.env`, journal ou dossier `media` / `backups`.

## 3. Tester une mise à jour en place

Sur un poste qui a déjà l'application et des données :

```powershell
Start-Process .\NetPharmaPlus-Setup-1.1.3.exe -ArgumentList '/S' -Wait
```

Le code de sortie doit être `0`. En mode `/S`, aucune boîte de dialogue n'apparaît : si
`NetPharmaPlus.exe` ou `netpharma-serveur.exe` tourne encore, l'installeur sort avec le code `1`
sans rien installer (c'est ce que vérifie le script `appliquer-mise-a-jour.cmd` de la mise à jour
silencieuse). Rouvrir la caisse : la société, les produits et la dernière vente
sont toujours là ; `Paramètres → Système` affiche la version installée. Le serveur local archive la
base avant migration dans `C:\ProgramData\NetPharmaPlus\backups`.

Ne jamais installer par-dessus une caisse ouverte : l'installeur refuse de remplacer un `.exe`
en cours d'exécution.

## 4. Publier sur GitHub Releases (mise à jour automatique)

Le dépôt de distribution est `mesappfb-maker/netpharma-plus` (public). Chaque version publiée
porte le tag `v<version>` et trois actifs : l'installeur, `manifest.json` et `INSTALLEUR-SHA256.txt`.
Le manifeste est servi automatiquement à l'adresse stable :

```
https://github.com/mesappfb-maker/netpharma-plus/releases/latest/download/manifest.json
```

Après avoir construit l'installeur, publier avec un jeton GitHub placé uniquement dans
l'environnement de la commande (jamais dans un fichier du projet) :

```powershell
$env:GITHUB_TOKEN = "<jeton personnel GitHub>"
python packaging\publier-release.py --version 1.1.3 --notes "Ce qui change dans cette version."
Remove-Item Env:GITHUB_TOKEN
```

Le script vérifie l'installeur, calcule son SHA-256, écrit `livraison\NetPharmaPlus-<version>\manifest.json`,
crée la release `v<version>` et y téléverse les trois fichiers. Une relance de la commande remplace
proprement les actifs de la même version.

**Clé de signature et rotation** : la clé privée RSA de signature reste hors du dépôt
(`~/.netpharma/update-signing-key.pem`, `NETPHARMA_UPDATE_SIGNING_KEY` ou `--private-key`) et la
clé publique est embarquée dans `backend/core/update_signing.py`. La procédure de rotation par
version de transition (T signée avec l'ancienne clé et embarquant la nouvelle clé publique, puis
signature des versions suivantes avec la nouvelle clé) est décrite dans
`docs/PRODUCTION.md` §7 « Rotation de la clé de signature des mises à jour ».

Dans l'application, l'adresse du manifeste se règle dans **Paramètres → Réseau & sauvegardes →
Mise à jour de l'application** (ou variable `NETPHARMA_UPDATE_MANIFEST_URL`). Dès qu'une release
plus récente est marquée « latest », le bouton **MAJ** de Pilotage la détecte et l'installe en
silence au prochain redémarrage.

Autres fichiers utiles à joindre si le client en a besoin (hors MAJ automatique) :
`LIVRAISON.md`, `Modele-Import-Produits-P-Connect.xlsx` et `listes-p-connect\`.

**Google Drive** : dossier partagé en lecture, lien stable (éviter les liens à expiration).

Le nom du fichier porte la version : ne jamais le renommer, le client doit pouvoir vérifier qu'il a
reçu la bonne mise à jour. Rappeler au client : « Fermez la caisse, lancez le nouveau setup,
rouvrez la caisse. » Aucune désinstallation n'est nécessaire.
