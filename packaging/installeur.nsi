; Installeur unique de NetPharma+ : caisse, serveur local congelé et moteur d'affichage.
;
; Construit par packaging\construire-installeur.ps1, qui rassemble d'abord le contenu de
; packaging\staging. Une seule élévation de privilèges, aucune connexion Internet requise :
; le poste du client n'a ni Python, ni Node, ni terminal à ouvrir.

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "StrFunc.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!ifndef STAGING
  !define STAGING "packaging\staging"
!endif
; makensis est lancé depuis la racine du dépôt par construire-installeur.ps1, qui passe des
; chemins absolus : un chemin relatif dépendrait du répertoire courant de la compilation.
!ifndef ICON
  !define ICON "frontend\src-tauri\icons\icon.ico"
!endif
; Bannières de la charte 1.0.6 (accueil 164x314, en-tête 150x57).
!ifndef WELCOME_BITMAP
  !define WELCOME_BITMAP "packaging\brand\nsis-welcome.bmp"
!endif
!ifndef HEADER_BITMAP
  !define HEADER_BITMAP "packaging\brand\nsis-header.bmp"
!endif

${Using:StrFunc} StrStr
; StrFunc doit être instancié une deuxième fois sous le nom « Un… » pour la section de
; désinstallation : un `Call` y exige une fonction préfixée `un.`, sinon NSIS refuse de compiler.
${Using:StrFunc} UnStrStr

!define PRODUCT "NetPharma+"
; L'éditeur déclaré dans « Applications et fonctionnalités » de Windows : le créateur du produit.
!define PUBLISHER "fabricefb"
!define CONTACT "fabricefb · +243 999 071 754"
!define APP_EXE "NetPharmaPlus.exe"
!define DATA_DIR "NetPharmaPlus"
!define SERVER_DIR "netpharma-serveur"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\NetPharmaPlus"
!define WEBVIEW_KEY "Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!ifndef FILEVERSION
  !define FILEVERSION "${VERSION}.0"
!endif
VIProductVersion "${FILEVERSION}"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "LegalCopyright" "© 2026 fabricefb · +243 999 071 754"
VIAddVersionKey "FileDescription" "NetPharma+ — Gestion de la pharmacie au quotidien"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "Contact" "${CONTACT}"

Name "${PRODUCT}"
OutFile "NetPharmaPlus-Setup-${VERSION}.exe"
Unicode True
InstallDir "$LOCALAPPDATA\Programs\${DATA_DIR}"
InstallDirRegKey HKCU "${KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!define MUI_ABORTWARNING
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${WELCOME_BITMAP}"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${HEADER_BITMAP}"
!define MUI_WELCOMEPAGE_TITLE "Bienvenue dans l'installation de ${PRODUCT} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Cette installation dépose sur ce poste :$\r$\n$\r$\n  • l'application de caisse NetPharma+ ;$\r$\n  • le serveur local, qui gère la base de données sans que vous ayez rien à installer ;$\r$\n  • le moteur d'affichage Microsoft WebView2 si ce poste ne l'a pas déjà.$\r$\n$\r$\nVos ventes et vos réglages sont écrits dans C:\ProgramData\${DATA_DIR}. Ils survivent à une désinstallation et à une mise à jour.$\r$\n$\r$\nCréé par fabricefb · +243 999 071 754"
!define MUI_DIRECTORYPAGE_TEXT_TOP "Le dossier de l'application. Ne l'installez pas sur un lecteur amovible ; la base de données reste dans C:\ProgramData, quel que soit ce choix."
!define MUI_finished_HEADLINE "Installation terminée"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Ouvrir maintenant la caisse ${PRODUCT}"
!define MUI_FINISHPAGE_TEXT "L'application s'est ouverte sur l'assistant « Première configuration » : type d'activité (Pharmacie par défaut), nom de l'établissement, devise, compte du gérant et code PIN. Aucun terminal n'est nécessaire."
!define MUI_UNWELCOMEPAGE_TEXT "Cette désinstallation retire l'application et le serveur local. Elle laisse intact le dossier C:\ProgramData\${DATA_DIR}, qui contient vos ventes, vos images et vos sauvegardes quotidiennes."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "French"

; Nettoyeur des anciennes copies de secours laissées par les déploiements/mises à jour
; précédents (dossiers netpharma-serveur.prev-*, .old-*, .mixte-* et exécutables de secours).
; Sans lui, chaque mise à jour pouvait laisser ~128 Mo derrière elle chez le client.
!macro NettoyerAnciennesSauvegardes
  FindFirst $0 $1 "$INSTDIR\${SERVER_DIR}.prev-*"
  ${Do}
    ${If} $0 == ""
      ${Break}
    ${EndIf}
    RMDir /r "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0

  FindFirst $0 $1 "$INSTDIR\${SERVER_DIR}.old-*"
  ${Do}
    ${If} $0 == ""
      ${Break}
    ${EndIf}
    RMDir /r "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0

  FindFirst $0 $1 "$INSTDIR\${SERVER_DIR}.mixte-*"
  ${Do}
    ${If} $0 == ""
      ${Break}
    ${EndIf}
    RMDir /r "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0

  FindFirst $0 $1 "$INSTDIR\${APP_EXE}.prev-*"
  ${Do}
    ${If} $0 == ""
      ${Break}
    ${EndIf}
    Delete "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0

  FindFirst $0 $1 "$INSTDIR\${APP_EXE}.old-*"
  ${Do}
    ${If} $0 == ""
      ${Break}
    ${EndIf}
    Delete "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0

  FindFirst $0 $1 "$INSTDIR\${APP_EXE}.mixte-*"
  ${Do}
    ${If} $0 == ""
      ${Break}
    ${EndIf}
    Delete "$INSTDIR\$1"
    FindNext $0 $1
  ${Loop}
  FindClose $0
!macroend

Section "Caisse et serveur local" InstallMain
  ; En silencieux, laisser l'OS finir de libérer les handles juste après l'arrêt des processus.
  ${If} ${Silent}
    Sleep 1500
  ${EndIf}
  ; Remplacer un .exe en cours d'exécution laisserait une installation à moitié écrite.
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq ${APP_EXE}" /NH'
  Pop $0
  Pop $1
  ${StrStr} $2 "$1" "${APP_EXE}"
  ${If} $2 != ""
    ; En mode silencieux (/S), une boîte de dialogue bloquerait la mise à jour automatique.
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONSTOP "La caisse ${PRODUCT} est encore ouverte sur ce poste.$\r$\n$\r$\nFermez-la, puis relancez cette installation."
    ${EndIf}
    SetErrorLevel 1
    Abort
  ${EndIf}

  ; Le serveur local tourne dans un processus séparé. S'il restait après un arrêt brutal de la
  ; caisse, ses DLL empêcheraient le remplacement propre du dossier serveur : on refuse la mise à
  ; jour plutôt que de laisser une installation à moitié écrite.
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq netpharma-serveur.exe" /NH'
  Pop $0
  Pop $1
  ${StrStr} $2 "$1" "netpharma-serveur.exe"
  ${If} $2 != ""
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONSTOP "Le serveur local ${PRODUCT} est encore actif sur ce poste.$\r$\n$\r$\nFermez la caisse et attendez quelques secondes, ou redémarrez le poste, puis relancez cette installation."
    ${EndIf}
    SetErrorLevel 1
    Abort
  ${EndIf}

  ; Nettoyage des copies de secours des versions précédentes avant de réécrire les programmes.
  !insertmacro NettoyerAnciennesSauvegardes

  ; MultiCommerce POS 1.0.0 à 1.0.3 étalaient le contenu du serveur congelé à la racine : la caisse,
  ; qui le cherchait dans « multicommerce-serveur\ », ne le trouvait pas et restait sans moteur.
  ; On purge les traces de cette ancienne disposition avant d'écrire la bonne.
  Delete "$INSTDIR\multicommerce-serveur.exe"
  RMDir /r "$INSTDIR\_internal"
  RMDir /r "$INSTDIR\multicommerce-serveur"

  ; Une installation MultiCommerce POS laissait sa caisse au démarrage de Windows. Sans ce
  ; nettoyage, l'ancienne et la nouvelle caisse se disputeraient le poste après la mise à jour.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MultiCommerce POS"
  Delete "$DESKTOP\MultiCommerce POS.lnk"
  Delete "$SMPROGRAMS\MultiCommerce POS.lnk"
  Delete "$SMPROGRAMS\MultiCommerce POS\MultiCommerce POS.lnk"
  Delete "$SMPROGRAMS\MultiCommerce POS\Désinstaller MultiCommerce POS.lnk"
  RMDir "$SMPROGRAMS\MultiCommerce POS"

  SetOutPath "$INSTDIR"
  File "${STAGING}\${APP_EXE}"

  ; Mise à jour en place : les programmes sont remplacés, les données de C:\ProgramData ne sont
  ; jamais touchées. Repartir d'un dossier serveur vide évite qu'une bibliothèque retirée d'une
  ; version précédente ne reste et ne casse le démarrage du nouveau serveur.
  StrCpy $4 0
  InstallServerRmdirRetry:
    RMDir /r "$INSTDIR\${SERVER_DIR}"
    ${If} ${FileExists} "$INSTDIR\${SERVER_DIR}"
      IntOp $4 $4 + 1
      ${If} $4 < 5
        Sleep 1000
        Goto InstallServerRmdirRetry
      ${EndIf}
    ${EndIf}
  RMDir /r "$INSTDIR\documentation"
  SetOutPath "$INSTDIR\${SERVER_DIR}"
  File /r "${STAGING}\${SERVER_DIR}\*.*"

  SetOutPath "$INSTDIR\documentation"
  File /r "${STAGING}\documentation\*.*"

  ; Le moteur d'affichage : 99 % des Windows 10 et 11 l'ont déjà, grâce à Microsoft Edge.
  ReadRegStr $3 HKLM "SOFTWARE\WOW6432Node\${WEBVIEW_KEY}" "pv"
  ${If} $3 == ""
    ReadRegStr $3 HKLM "SOFTWARE\${WEBVIEW_KEY}" "pv"
  ${EndIf}
  ${If} $3 == ""
    ReadRegStr $3 HKCU "Software\${WEBVIEW_KEY}" "pv"
  ${EndIf}
  ${If} $3 == ""
    !if /FILEEXISTS "${STAGING}\webview2\MicrosoftEdgeWebView2RuntimeInstallerX64.exe"
      SetDetailsPrint textonly
      DetailPrint "Moteur d'affichage absent : installation hors-ligne de Microsoft WebView2…"
      SetDetailsPrint both
      File "/oname=$TEMP\netpharma-webview2.exe" "${STAGING}\webview2\MicrosoftEdgeWebView2RuntimeInstallerX64.exe"
      nsExec::ExecToStack '"$TEMP\netpharma-webview2.exe" /silent /install'
      Pop $0
      Delete "$TEMP\netpharma-webview2.exe"
      ReadRegStr $3 HKLM "SOFTWARE\WOW6432Node\${WEBVIEW_KEY}" "pv"
      ${If} $3 == ""
        MessageBox MB_OK|MB_ICONEXCLAMATION "Le moteur d'affichage Microsoft WebView2 n'a pas pu s'installer sur ce poste (Windows a peut-être demandé un compte administrateur).$\r$\n$\r$\nInstallez-le depuis microsoft.com/edge/webview-2, puis ouvrez la caisse."
      ${EndIf}
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "Ce poste n'a pas le moteur d'affichage Microsoft WebView2, nécessaire à l'application de caisse.$\r$\n$\r$\nLe fichier MicrosoftEdgeWebView2RuntimeInstallerX64.exe n'était pas joint à cette installation : placez-le dans packaging\webview2 puis régénérez l'installeur, ou installez-le depuis microsoft.com/edge/webview-2 sur ce poste."
    !endif
  ${EndIf}

  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${PRODUCT}"
  ; Ordre des arguments de CreateShortCut : cible, paramètres, icône, index, mode d'affichage,
  ; touche de raccourci, commentaire. Sauter le mode d'affichage ferait passer le commentaire pour
  ; un showmode et NSIS refuserait de compiler.
  CreateShortCut "$SMPROGRAMS\${PRODUCT}\${PRODUCT}.lnk" "$INSTDIR\${APP_EXE}" "" "" 0 SW_SHOWNORMAL "" "Ouvrir la caisse ${PRODUCT}"
  CreateShortCut "$SMPROGRAMS\${PRODUCT}\Désinstaller ${PRODUCT}.lnk" "$INSTDIR\uninstall.exe"
  CreateShortCut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${APP_EXE}" "" "" 0 SW_SHOWNORMAL "" "Ouvrir la caisse ${PRODUCT}"

  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${KEY}" "Contact" "${CONTACT}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $4 $5 $6
  IntFmt $4 "0x%08X" $4
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" "$4"
SectionEnd

Section "Uninstall"
  nsExec::ExecToStack 'tasklist /FI "IMAGENAME eq ${APP_EXE}" /NH'
  Pop $0
  Pop $1
  ${UnStrStr} $2 "$1" "${APP_EXE}"
  ${If} $2 != ""
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONSTOP "Fermez la caisse ${PRODUCT} avant de la désinstaller."
    ${EndIf}
    SetErrorLevel 1
    Abort
  ${EndIf}

  !insertmacro NettoyerAnciennesSauvegardes
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR\${SERVER_DIR}"
  RMDir /r "$INSTDIR\documentation"
  RMDir "$INSTDIR"

  Delete "$DESKTOP\${PRODUCT}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT}\${PRODUCT}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT}\Désinstaller ${PRODUCT}.lnk"
  RMDir "$SMPROGRAMS\${PRODUCT}"
  ; La caisse s'inscrit elle-même au démarrage de Windows à sa première ouverture : sans cette
  ; ligne, Windows garderait une entrée pointant vers un exécutable supprimé.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT}"
  DeleteRegKey HKCU "${KEY}"

  IfSilent +2
  MessageBox MB_OK|MB_ICONINFORMATION "Vos données ne sont pas supprimées : la base, les images, les sauvegardes quotidiennes et le journal des ventes en attente restent dans C:\ProgramData\${DATA_DIR}.$\r$\n$\r$\nPour archiver la boutique, copiez ce dossier sur une clé USB. Pour le supprimer définitivement, faites-le à la main une fois certain que plus aucun poste n'en a besoin."
SectionEnd
