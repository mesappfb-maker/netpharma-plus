# Construit l'installeur unique de NetPharma+ : serveur congelé, caisse, documentation.
#
#   powershell -ExecutionPolicy Bypass -File packaging\construire-installeur.ps1
#
# Tout se fait sur ce poste, sans connexion Internet : PyInstaller et Tauri sont déjà installés,
# et NSIS est celui que Tauri a téléchargé une fois. Pour un installeur vraiment hors-ligne,
# déposez MicrosoftEdgeWebView2RuntimeInstallerX64.exe dans packaging\webview2 avant de lancer.

$ErrorActionPreference = "Stop"

$Racine = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
# La version vient de backend\core\product.py : un seul endroit fait foi, aucun « 1.1.3 » oublié
# dans ce script ne peut produire un installeur mal nommé.
$Version = (
    Select-String -Path (Join-Path $Racine "backend\core\product.py") -Pattern '^VERSION\s*=\s*"([^"]+)"'
).Matches[0].Groups[1].Value.Trim()
if (-not $Version) { throw "Version introuvable dans backend\core\product.py." }
# VIProductVersion de NSIS attend exactement quatre champs numériques (x.x.x.x).
$FileVersion = if ($Version -match '^\d+\.\d+\.\d+\.\d+$') { $Version } elseif ($Version -match '^\d+\.\d+\.\d+$') { "$Version.0" } else { throw "Version non compatible avec l'installeur Windows : $Version" }
$Staging = Join-Path $Racine "packaging\staging"
$Livraison = Join-Path $Racine "livraison\NetPharmaPlus-$Version"
$Installeur = "NetPharmaPlus-Setup-$Version.exe"

function Etape($texte) { Write-Host "`n=== $texte ===" -ForegroundColor Cyan }

Etape "Serveur local congelé (PyInstaller, mode onedir)"
Push-Location (Join-Path $Racine "backend")
try {
    $env:DJANGO_SETTINGS_MODULE = "config.settings.local"
    python -m PyInstaller --noconfirm --clean `
        --distpath (Join-Path $env:TEMP "netpharma-emballage-dist") `
        --workpath (Join-Path $env:TEMP "netpharma-emballage-build") `
        netpharma-serveur.spec
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller a échoué ($LASTEXITCODE)." }
}
finally { Pop-Location }

Etape "Application de caisse (Tauri, sans bundler)"
Push-Location (Join-Path $Racine "frontend")
try {
    npm run tauri build -- --no-bundle
    if ($LASTEXITCODE -ne 0) { throw "Tauri a échoué ($LASTEXITCODE)." }
}
finally { Pop-Location }

Etape "Interface gérant pour navigateur (Vite, API relative)"
Push-Location (Join-Path $Racine "frontend")
try {
    npm run build:web
    if ($LASTEXITCODE -ne 0) { throw "Le build web a échoué ($LASTEXITCODE)." }
}
finally { Pop-Location }
$Web = Join-Path $Racine "frontend\dist-web"
if (-not (Test-Path (Join-Path $Web "index.html"))) {
    throw "Le build web est incomplet : frontend\dist-web\index.html est introuvable."
}

$Caisse = Get-Item (Join-Path $Racine "frontend\src-tauri\target\release\NetPharmaPlus.exe") -ErrorAction SilentlyContinue
if (-not $Caisse) {
    $Caisse = Get-ChildItem -Path (Join-Path $Racine "frontend\src-tauri\target\release") -Filter "*.exe" -File |
        Where-Object { $_.Name -notin @("multicommerce-pos.exe", "MultiCommercePOS.exe", "netpharma-pos.exe", "keygen.exe", "netpharma-serveur.exe") } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
}
if (-not $Caisse) { throw "Aucun exécutable de caisse produit par Tauri." }
Write-Host "Caisse : $($Caisse.Name)"

Etape "Rassemblement du contenu"
if (Test-Path $Staging) { Remove-Item $Staging -Recurse -Force }
New-Item -ItemType Directory -Path $Staging | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Staging "documentation") | Out-Null
Copy-Item $Caisse.FullName (Join-Path $Staging "NetPharmaPlus.exe")
Copy-Item (Join-Path $env:TEMP "netpharma-emballage-dist\netpharma-serveur") (Join-Path $Staging "netpharma-serveur") -Recurse
# L'interface web est servie par le serveur local lui-même (accès gérant au réseau / VPN).
Copy-Item $Web (Join-Path $Staging "netpharma-serveur\web") -Recurse

# L'installeur part VIERGE : un poste client doit ouvrir sur l'assistant « Première configuration »,
# jamais sur la boutique de démonstration de ce poste. Le serveur congelé s'est déjà servi de son
# propre dossier de données pendant la construction (base SQLite, médias, clé secrète, server.json) :
# rien de tout cela ne doit suivre le paquet.
$Interne = Join-Path $Staging "netpharma-serveur\_internal"
$ASupprimer = @()
$ASupprimer += Get-ChildItem -Path $Interne -File -Include "*.db", "*.db-wal", "*.db-shm", "*.sqlite3", "*.bak" -Recurse -ErrorAction SilentlyContinue
$ASupprimer += Get-ChildItem -Path $Interne -File -Include "secret.key", "server.json", ".env", ".env.*" -Recurse -Force -ErrorAction SilentlyContinue
# Uniquement à la racine du dossier de données : les bibliothèques embarquent leurs propres
# sous-dossiers « static » ( ceux de rest_framework sont nécessaires à l'admin Django).
$ASupprimer += Get-ChildItem -Path $Interne -Directory -Include "media", "backups", "outbox", "logs", "static" -ErrorAction SilentlyContinue
foreach ($indésirable in $ASupprimer) { Remove-Item $indésirable.FullName -Recurse -Force }
Write-Host "Épuré $($ASupprimer.Count) élément(s) de données du serveur congelé."

# Documentation client : trois guides, rien d'autre. README.md et TESTS_LOCAUX.md donnent les comptes
# et le mot de passe du jeu de démonstration ; PRODUCTION.md est le runbook d'un déploiement Docker sur
# VPS ; CHANGELOG.md est l'historique technique du dépôt, avec des chemins de fichiers. Aucun de ces
# quatre documents n'a sa place sur le poste d'un commerçant qui n'a ni terminal ni serveur distant.
foreach ($doc in @("INSTALLATION.md", "HORS_LIGNE_ET_DESKTOP.md", "NOUVEAUTES.md")) {
    $source = Join-Path (Join-Path $Racine "docs") $doc
    if (-not (Test-Path $source)) { $source = Join-Path $Racine $doc }
    if (-not (Test-Path $source)) { throw "Le guide client « $doc » est introuvable : l'installeur partirait sans documentation." }
    Copy-Item $source (Join-Path $Staging "documentation")
}
# Une documentation restée à l'ancienne version ne doit jamais partir dans l'installeur.
foreach ($doc in @("INSTALLATION.md", "NOUVEAUTES.md")) {
    $stagedDoc = Join-Path $Staging "documentation\$doc"
    if (-not (Select-String -Path $stagedDoc -Pattern ([regex]::Escape($Version)) -Quiet -ErrorAction SilentlyContinue)) {
        throw "Le guide embarqué $doc ne porte pas la version $Version : mettez la documentation à jour avant de construire."
    }
}
$Webview = Get-ChildItem -Path (Join-Path $Racine "packaging\webview2") -Filter "*.exe" -ErrorAction SilentlyContinue |
    Select-Object -First 1
if ($Webview) {
    New-Item -ItemType Directory -Path (Join-Path $Staging "webview2") | Out-Null
    Copy-Item $Webview.FullName (Join-Path $Staging "webview2")
    Write-Host "WebView2 hors-ligne embarqué : $($Webview.Name)"
} else {
    Write-Warning "packaging\webview2 est vide : l'installeur vérifiera le moteur d'affichage du poste au lieu de l'embarquer."
}

Etape "Contrôle : rien d'une boutique ne doit voyager dans l'installeur"
# Ce contrôle est la garantie demandée : un client qui ouvre la caisse pour la première fois doit
# trouver l'assistant de configuration, pas les ventes de démonstration du poste de développement.
$Trace = Get-ChildItem -Path $Staging -Recurse -File -Force -Include @(
    "*.db", "*.db-wal", "*.db-shm", "*.sqlite3", "db.sqlite3", "secret.key", "server.json",
    ".env", ".env.*", "*.log"
) -ErrorAction SilentlyContinue
if ($Trace) {
    $Trace | ForEach-Object { Write-Host "  INTERDIT : $($_.FullName)" -ForegroundColor Red }
    throw "$($Trace.Count) fichier(s) de données ou de configuration resteraient dans l'installeur."
}
foreach ($dossier in @("media", "backups", "outbox", "logs")) {
    $soupçonné = Get-ChildItem -Path (Join-Path $Staging "netpharma-serveur") -Recurse -Directory -Filter $dossier -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch "\\(django|rest_framework|drf_spectacular)\\" }
    if ($soupçonné) { throw "Un dossier « $dossier » de données client est encore emballé : $($soupçonné[0].FullName)" }
}
# Les guides joints ne doivent pas souffler au client les comptes du poste de développement.
$Comptes = Select-String -Path (Join-Path $Staging "documentation\*.md") -Pattern "soleil|Soleil#|seed_demo|@soleil" -ErrorAction SilentlyContinue
if ($Comptes) {
    $Comptes | Select-Object -First 5 | ForEach-Object { Write-Host "  INTERDIT : $(Split-Path $_.Path -Leaf):$($_.LineNumber)" -ForegroundColor Red }
    throw "La documentation embarquée parle encore de la boutique de démonstration."
}
Write-Host "Installeur vierge : aucune base, aucun média, aucune clé, aucune trace de démo."

Etape "Fabrication de l'installeur NSIS"
$Makensis = Join-Path $env:LOCALAPPDATA "tauri\NSIS\makensis.exe"
if (-not (Test-Path $Makensis)) { throw "NSIS introuvable : $Makensis" }
$Ico = Join-Path $Racine "frontend\src-tauri\icons\icon.ico"
if (-not (Test-Path $Ico)) { throw "Icône introuvable : $Ico" }
$WelcomeBmp = Join-Path $Racine "packaging\brand\nsis-welcome.bmp"
$HeaderBmp = Join-Path $Racine "packaging\brand\nsis-header.bmp"
if (-not (Test-Path $WelcomeBmp)) { throw "Bannière d'accueil introuvable : $WelcomeBmp" }
if (-not (Test-Path $HeaderBmp)) { throw "Bannière d'en-tête introuvable : $HeaderBmp" }
if (-not (Test-Path $Livraison)) { New-Item -ItemType Directory -Path $Livraison -Force | Out-Null }
Push-Location $Racine
try {
    # Chemins absolus : makensis ne doit rien résoudre par rapport au répertoire courant.
    & $Makensis "-DVERSION=$Version" "-DFILEVERSION=$FileVersion" "-DSTAGING=$Staging" "-DICON=$Ico" "-DWELCOME_BITMAP=$WelcomeBmp" "-DHEADER_BITMAP=$HeaderBmp" "packaging\installeur.nsi"
    if ($LASTEXITCODE -ne 0) { throw "makensis a échoué ($LASTEXITCODE)." }
}
finally { Pop-Location }

# OutFile est relatif au script .nsi, pas au répertoire courant : l'installeur tombe dans packaging\.
$Scene = Join-Path $Racine "packaging\$Installeur"
Move-Item $Scene (Join-Path $Livraison $Installeur) -Force
$empreinte = (Get-FileHash (Join-Path $Livraison $Installeur) -Algorithm SHA256).Hash.ToLower()
$taille = [math]::Round((Get-Item (Join-Path $Livraison $Installeur)).Length / 1MB, 1)
@"
NetPharmaPlus-Setup-$Version.exe  -  $taille Mo
SHA-256 : $empreinte
"@ | Set-Content -Path (Join-Path $Livraison "INSTALLEUR-SHA256.txt") -Encoding UTF8

Etape "Terminé"
Write-Host "$Livraison\$Installeur ($taille Mo)"
Write-Host "SHA-256 : $empreinte"
