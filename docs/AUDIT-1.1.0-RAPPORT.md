# Audit de sécurité, red team et revue produit — NetPharma+ 1.1.0

**Date :** 20–21 décembre 2026  
**Périmètre :** `C:\Users\Administrateur\Documents\Qoder\2026-10-13\e044809e` (branche `main`, commit `9bb9e11`)  
**Méthode :** revue statique du backend, du frontend, de la configuration Tauri/PyInstaller et des scripts d'installeur ; red team dynamique sur copies isolées (`np-audit`, `np-redteam`, `np-setup`, `np-audit21`, `np-audit-final`, ports 8037–8045) ; revue visuelle sur captures 1366/1920/390 px en clair et sombre.  
**Hors périmètre matériel :** téléphone réel + Tailscale, imprimante ESC/POS physique, VPS/PostgreSQL/Docker, certificat Authenticode, build Windows réel de l'installeur.

> Le rapport produit dans un autre répertoire (13 fichiers, 508 tests) ne décrit pas cet arbre. Les 13 fichiers déjà modifiés avant cette passe (comptes, audit, caisse, ventes, clients, stock, licensing) ont été préservés ; les corrections de cette passe s'y ajoutent.

---

## 1. Résumé avant / après et scores

### Scorecard pondérée

| Domaine | Poids | Avant | Après | Confiance | Justification |
|---|---:|---:|---:|---|---|
| Sécurité API & authentification | 25 % | 5,5 | 7,5 | Élevée | RBAC/IDOR, verrouillages et révocation solides ; prise de contrôle à l'initialisation et fuite de reprise corrigées ; forgerie locale reste possible via la licence (voir Licences). |
| Licences & intégrité commerciale | 15 % | 3,0 | 3,5 | Élevée | Jeton lié à `SECRET_KEY`, licence auto-attribuée, pas de signature Ed25519. Seule la reprise a été durcie. |
| Données & sauvegardes | 15 % | 5,0 | 6,5 | Élevée | Téléchargement réparé ; archives toujours non chiffrées et sans gestion de clé. |
| Mises à jour & chaîne logistique | 10 % | 6,5 | 8,0 | Élevée | Manifeste RSA-3072 vérifié, SSRF bloqué, 0 vulnérabilité npm après mise à jour ; pas d'Authenticode ni de rotation de clé. |
| Frontend & expérience | 15 % | 6,0 | 7,5 | Moyenne | Onglets, modale mobile, filtres POS, TVA multi-entreprises et prix corrigés ; POS mobile encore dense, accessibilité partielle. |
| Qualité & tests | 10 % | 8,0 | 8,5 | Élevée | 510 tests backend, 42 tests frontend, typecheck et build OK, 0 erreur lint ; 24 avertissements lint. |
| Exploitation & documentation | 10 % | 6,5 | 7,0 | Moyenne | Documentation 1.1.0 présente et ce rapport ; pas de validation réelle VPS/Tailscale/imprimante ni d'installeur signé. |
| **Score pondéré** | **100 %** | **5,6 / 10** | **6,9 / 10** | **Moyenne-élevée** | |

### Décompte des vulnérabilités

| Sévérité | Constatées | Corrigées | Ouvertes / acceptées / bloquées |
|---|---:|---:|---:|
| Critique | 3 | 1 | 2 |
| Élevée | 5 | 4 | 1 |
| Moyenne | 9 | 5 | 4 |
| Basse | 5 | 2 | 3 |
| **Total** | **22** | **12** | **10** |

### Ce que le red team a confirmé (avant correction)

- `POST /api/v1/setup/` sans authentification depuis la boucle locale : `201`, création du super-admin, clé de licence, `months=60`, `devices=50` ; un simple formulaire `application/x-www-form-urlencoded` avec `Origin: https://evil.example` réussissait aussi (CSRF).
- `POST /api/v1/licensing/resume/` renvoyait la clé de licence complète et un jeton valide à tout appel local connaissant l'empreinte.
- Jeton forgé avec `secret.key` + lecture SQLite : `200` sur `/api/v1/products/` ; jeton signé avec une mauvaise clé : `403`.
- `GET /api/v1/backups/<nom>/` : `500` (`TypeError: 'WindowsPath' object is not iterable`, Django 6 n'ouvre plus un `Path` seul) ; archive ZIP non chiffrée contenant `netpharma.db`.
- Gate désactivable en posant `LICENSE_GATE_ENABLED=0` (avant durcissement).
- `npm audit` : 3 vulnérabilités (Vite critique, react-router élevé ×2).
- Throttling et verrouillages efficaces (403/429, verrou mot de passe 5 échecs → 15 min, PIN 5 essais → 5 min) ; révocation immédiate par désactivation, archivage ou expiration ; `Retry-After` absent.
- Périmètres branche/entreprise, accès croisés 404, permissions sensibles refusées aux caissiers : conformes.
- Mises à jour : manifeste non signé ou mauvaise signature refusé sans téléchargement ; sources loopback HTTP acceptée, IP privées/métadonnées/FTP/HTTP externe refusées ; 11 tests dédiés verts.

### Vérifications après correction (instance neuve, code courant)

- Formulaire tiers vers `/setup/` → `415` ; JSON avec origine tierce → `403` ; JSON via en-tête de relais → `403` ; JSON loopback légitime → `201`.
- `resume` → `200` avec clé masquée (`NPHA-••••-••••-9DC5`), clé complète absente de la réponse.
- Sauvegarde créée `201`, téléchargée `200 application/zip` (contenu `PK`, ~72 Ko).
- Serveur lancé avec `LICENSE_GATE_ENABLED=0` sans `NETPHARMA_DEV` : gate toujours actif (`license_gate: true`, `/products/` sans jeton → `403`).
- `pytest` backend : 510 tests verts ; frontend : 42 tests verts ; `typecheck` OK ; `build:web` OK ; `lint` 0 erreur, 24 avertissements ; `npm audit` 0 vulnérabilité ; `manage.py check` 0 problème.

---

## 2. Failles corrigées et failles restantes

### Corrigées pendant cette passe

| ID | Sévérité | Faille | Correction | Preuve |
|---|---|---|---|---|
| C-01 | Critique | Initialisation publique + CSRF permettant la prise de contrôle d'une installation vierge | `SetupView` exige boucle locale sans en-tête de relais, `Content-Type: application/json`, origine autorisée (hôte ou origines CORS déclarées) et refuse `Sec-Fetch-Site: cross-site`. `backend/core/views.py` | Tests `test_l_initialisation_refuse_un_appel_distant_ou_un_formulaire_tiers` ; vérifié sur port 8045 |
| E-01 | Élevée | `resume` renvoyait la clé de licence complète | `activation_payload(..., reveal_key=False)` sur la reprise : clé masquée, jeton inchangé. `backend/licensing/services.py`, `views.py` | Test mis à jour ; réponse 8045 sans clé complète |
| E-03 | Élevée | Téléchargement de sauvegarde en erreur 500 | `FileResponse(path.open("rb"), ...)` au lieu d'un `Path`. `backend/core/views.py` | Test `test_une_sauvegarde_se_telecharge_en_zip` ; 200 + ZIP valide |
| E-04 | Élevée | Gate désactivable par variable d'environnement | `LICENSE_GATE_ENABLED=0` ignoré sauf `NETPHARMA_DEV=1`. `backend/config/settings/local.py` | Vérifié : gate actif avec `LICENSE_GATE_ENABLED=0` |
| E-05 | Élevée | Vulnérabilités npm (Vite critique, react-router élevé) | `npm audit fix` : `vite` 8.4.4, `react-router`/`react-router-dom` 7.18.8. `frontend/package-lock.json` | `npm audit` : 0 vulnérabilité |
| M-03 | Moyenne | Modale détail vente illisible sur mobile 390 px (pied débordant, tableau coupé) | Pied de modale `flex-wrap`, tableaux en `overflow-x-auto`. `frontend/src/components/ui.tsx`, `pages/Sales.tsx` | Revue de code ; build/typecheck OK |
| M-04 | Moyenne | Onglets Paramètres masqués à 1366 px (scrollbar cachée) | `flex flex-wrap` au lieu du défilement horizontal masqué. `frontend/src/pages/Settings.tsx` | Revue de code |
| M-05 | Moyenne | TVA multi-entreprises : doublons apparents sans colonne entreprise | Colonne « Entreprise » ajoutée quand plusieurs sociétés sont présentes. `frontend/src/pages/Settings.tsx` | Revue de code |
| M-06 | Moyenne | Filtres POS écrasés (hauteur 24 px, placeholders tronqués), recherche tronquée | Table `min-w-[760px]` avec défilement, filtres `h-8`, placeholders courts, recherche `min-w-[240px]`, `aria-label`/`aria-pressed` sur la bascule grille/liste. `frontend/src/pages/PosCatalog.tsx` | Tests frontend mis à jour ; build OK |
| B-01 | Basse | Prix coupés sur deux lignes dans le tableau Produits | `whitespace-nowrap` sur les cellules prix/coût. `frontend/src/pages/Products.tsx` | Revue de code |
| B-02 | Basse | SKU tronqués dans les cartes POS | `break-all` + `title` sur le SKU. `frontend/src/pages/PosCatalog.tsx` | Revue de code |
| M-02 | Moyenne | Journal d'audit faisait confiance à `X-Forwarded-For` | Déjà corrigé dans l'arbre courant (`backend/audit/services.py`) : XFF accepté seulement si `REMOTE_ADDR` est loopback (relais local). Vérifié et conservé. | Revue + tests |

### Restantes, acceptées ou bloquées

| ID | Sévérité | Faille | Statut / raison | Recommandation |
|---|---|---|---|---|
| C-02 | Critique | Jeton de licence forgeable avec `secret.key` + accès SQLite | **Ouvert** — nécessite une clé de signature que le poste client ne possède pas (Ed25519 côté éditeur). | Voir §3 : licence signée Ed25519, clé privée hors dépôt, clé publique embarquée. |
| C-03 | Critique | Licence auto-attribuée : mois/postes choisis dans l'assistant ; `LicenseAdminView` permet au super-admin local de créer des licences | **Ouvert** — décision commerciale et de migration. | Supprimer la saisie des mois/postes côté client (essai fixe), réserver l'émission au générateur éditeur signé, migration des licences existantes. |
| E-02 | Élevée | Sauvegardes non chiffrées (hashes Argon2/PIN, toute la base) | **Ouvert** — gestion de clé à trancher (phrase secrète, clé de licence, DPAPI). | Voir §3 ; en attendant, stocker les archives sur support chiffré et sauvegarder `secret.key` séparément. |
| M-01 | Moyenne | Jetons JWT et jeton de licence dans `localStorage` | **Accepté** — atténué par CSP `script-src 'self'` et purge au nouveau lancement ; un XSS pendant la session resterait exploitable. | Envisager cookies `HttpOnly` + CSRF, ou stockage Tauri sécurisé. |
| M-07 | Moyenne | CSP `style-src 'self' 'unsafe-inline'` | **Accepté** — requis par les attributs `style` React (largeurs de colonnes, etc.) ; `script-src` reste strict. | Réduire les styles inline puis retirer `'unsafe-inline'` en production. |
| M-08 | Moyenne | JWT d'accès encore valide après déconnexion jusqu'à expiration | **Accepté** — le refresh est bien blacklisté (vérifié : refresh → 401). | Réduire la durée de vie de l'access token ou maintenir une liste de révocation. |
| M-09 | Moyenne | Pas d'en-tête `Retry-After` sur 429 ; 5 mauvais PIN verrouillent un caissier (déni de service ciblé) | **Ouvert** | Ajouter `Retry-After`, journaliser/alerter, permettre au gérant de déverrouiller. |
| B-03 | Basse | 24 avertissements lint React (purity/set-state-in-effect, export mixte) | **Ouvert** | Nettoyage progressif, sans bloquer la livraison. |
| B-04 | Basse | Installeur sans signature Authenticode | **Bloqué** — certificat absent. | Fournir le certificat avant publication publique. |
| B-05 | Basse | Pas de procédure de rotation de la clé de signature des mises à jour | **Ouvert** | Documenter la rotation (nouvelle clé publique dans une version, chevauchement). |

---

## 3. Décisions architecturales

### Design A — identité actuelle harmonisée

Retenu. Les corrections UI vont dans ce sens : on rend les composants existants accessibles et lisibles (onglets qui reviennent à la ligne, pied de modale qui s'adapte, filtres POS lisibles, colonne entreprise pour la TVA) sans changer l'identité visuelle.

### Protection A — état réel

| Mesure Protection A | État | Détail |
|---|---|---|
| Licence hors-ligne signée (Ed25519) | **Non implémentée** | Aujourd'hui la licence est une ligne locale (`License.key`, `expires_at`, `max_devices`) attribuée par l'assistant ou l'API super-admin, et le jeton est signé par Django `signing` avec `SECRET_KEY`. |
| Manifeste de mise à jour signé | **Implémentée** | RSA-3072 PKCS#1 v1.5 / SHA-256 en Python pur, clé publique embarquée dans `backend/core/update_signing.py`, clé privée hors dépôt (`~/.netpharma/update-signing-key.pem`). Tests dédiés verts. |
| Sauvegardes chiffrées | **Non implémentée** | ZIP en clair dans le dossier de données. Le téléchargement est désormais fonctionnel. |
| Jeton protégé | **Partiel** | Gate toujours actif, vérification serveur à chaque requête (révocation immédiate), reprise masquée, plus de désactivation par variable d'environnement. Restent la forgerie locale possible via `secret.key` et le stockage `localStorage`. |

### Architecture recommandée pour la licence Ed25519 (à valider)

1. **Format de clé signée :** `NPHA1.<payload_base64url>.<signature_base64url>` ; payload canonique JSON (entreprise, identifiant, expiration, nombre de postes, émission). La clé privée Ed25519 reste chez l'éditeur, hors dépôt et hors poste client ; la clé publique est embarquée dans le serveur.
2. **Émission :** outil éditeur `packaging/emettre-licence.py` (équivalent du script de publication des mises à jour) ; l'assistant local ne peut créer qu'un essai à durée et sièges fixes, ou exiger une clé signée fournie par l'éditeur.
3. **Vérification :** à l'activation, la signature et la date d'expiration sont vérifiées avant toute écriture ; `License` conserve le payload signé pour audit. Les licences existantes peuvent être signées lors d'une migration ou conservées avec une date de fin de grâce.
4. **Retrait de l'auto-émission :** en édition locale, `POST /api/v1/licensing/admin/` ne doit plus créer de licence au profit du super-admin client.
5. **Portée honnête :** un attaquant avec accès administrateur local peut toujours copier une activation valide ou modifier le code ; Ed25519 empêche de fabriquer de nouvelles licences et de prolonger la sienne, pas de contourner un poste déjà activé.

### Sauvegardes chiffrées — options à trancher

- **Option 1 (recommandée) :** phrase secrète fournie par le gérant à la création/restauration ; clé dérivée par `scrypt` (stdlib) et chiffrement authentifié AES-GCM/Fernet (`cryptography`). Une archive volée sur clé USB est inutilisable ; la phrase doit être conservée séparément.
- **Option 2 :** clé dérivée de la clé de licence (déjà connue du propriétaire) ; restauration sur un poste neuf possible en ressaisissant la clé de licence.
- **Option 3 :** clé liée à la machine (DPAPI Windows) ; simple mais archive perdue si le poste meurt.

Aucune option ne doit stocker la clé à côté des archives. Tant que la décision n'est pas prise, les archives actuelles doivent être considérées comme des données sensibles en clair.

### Autres décisions

- **Restauration destructive :** conservée (super-admin uniquement, archive témoin « avant-restauration » créée systématiquement). Une double confirmation ou une ressaisie du mot de passe est recommandée avant écrasement.
- **Stockage des jetons :** `localStorage` reste un risque résiduel accepté pour l'instant ; le passage en cookies `HttpOnly` est un chantier séparé (CORS Tauri, CSRF).
- **Mise à jour :** la vérification RSA et les protections SSRF sont conformes ; ajouter la rotation de clé et la signature Authenticode de l'installeur.

---

## 4. Points de validation humaine et décision d'installeur

### Points à valider

1. **Arbre de travail :** 13 fichiers étaient déjà modifiés avant cette passe (comptes, audit, caisse, ventes, clients, stock, licensing). Les relire et décider de les committer avec les présents correctifs ; aucun commit n'a été créé.
2. **Modèle de licence :** approuver le passage à Ed25519 (gestion de la clé privée éditeur, format, outil d'émission), les termes de l'essai initial et la migration des licences existantes.
3. **Chiffrement des sauvegardes :** choisir l'option de gestion de clé (phrase secrète, clé de licence ou DPAPI) et tester une restauration sur un second poste.
4. **Certificat Authenticode :** le fournir avant toute publication publique de l'installeur.
5. **Validation matérielle :** téléphone réel + Tailscale, imprimante ESC/POS, VPS/PostgreSQL/Docker, installation propre Windows 10/11.
6. **Risques acceptés :** confirmer `localStorage`, CSP `style-src 'unsafe-inline'`, JWT d'accès valide après déconnexion, absence de `Retry-After`/déverrouillage gérant, 24 avertissements lint.
7. **UI :** valider le retour à la ligne des onglets Paramètres, la colonne Entreprise TVA, le pied de modale mobile et le défilement horizontal du tableau POS sur mobile.

### Décision sur `NetPharmaPlus-Setup-1.1.0.exe`

**Recommandation : pas de publication publique en l'état.** Un build interne de test est possible après relecture/commit des modifications, mais la version publique devrait attendre :

- la décision et l'implémentation de la licence signée Ed25519 (C-02, C-03) ;
- la décision et l'implémentation du chiffrement des sauvegardes (E-02) ;
- le certificat Authenticode et la validation sur un poste Windows propre (B-04).

Si ces points sont reportés et acceptés explicitement comme risques résiduels, l'installeur peut être construit pour test, avec la mention « non signé — usage interne ».

---

### Traçabilité des tests et instances

- Copies isolées utilisées : `np-audit`, `np-redteam`, `np-setup`, `np-audit21`, `np-audit-final` sous `C:\Users\Administrateur\AppData\Local\Temp\opencode` ; serveurs de test arrêtés en fin de mission (ports 8037–8045 libérés).
- Aucun processus `NetPharmaPlus`/`netpharma-serveur` de l'utilisateur ni aucune donnée réelle n'a été touché.
- Fichiers modifiés par cette passe : `backend/core/views.py`, `backend/core/tests.py`, `backend/licensing/services.py`, `backend/licensing/views.py`, `backend/licensing/tests.py`, `backend/config/settings/local.py`, `frontend/package-lock.json`, `frontend/src/components/ui.tsx`, `frontend/src/pages/Sales.tsx`, `frontend/src/pages/Settings.tsx`, `frontend/src/pages/PosCatalog.tsx`, `frontend/src/pages/PosCatalog.test.tsx`, `frontend/src/pages/Products.tsx`, ainsi que ce rapport.
