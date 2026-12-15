# NetPharma+ — interface

Application Web / PWA / caisse : React 19 + TypeScript + Vite + Tailwind CSS v4.
Elle parle à l'API Django `/api/v1/` et peut fonctionner hors-ligne (service worker +
file d'attente IndexedDB).

## Lancer l'interface

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173, proxy /api vers 127.0.0.1:8000
```

`npm run build` génère `dist/` (vérification TypeScript incluse).

## Écrans

| Route | Écran |
| --- | --- |
| `/#/login` | Connexion (e-mail/mot de passe, mot de passe oublié, accès PIN) |
| `/#/pin` | Connexion rapide tactile de caisse |
| `/#/branches` | Sélection de branche après connexion |
| `/#/app/dashboard` | KPI, ventes/jour, moyens de paiement, alertes, top ventes |
| `/#/app/pos` | Caisse tactile : recherche/scan, panier, remises, encaissement, ticket 58/80 mm |
| `/#/app/produits` | Catalogue, lots/péremption, import CSV avec modèle téléchargeable |
| `/#/app/stocks` | Stock par branche, mouvements, ajustements, transferts |
| `/#/app/caisse` | Ouverture, mouvements, dépenses, clôture, rapport de séance |
| `/#/app/clients` | Clients, plafond, dette, historique, fidélité, import CSV |
| `/#/app/achats` | Fournisseurs, bons de commande, réception, import CSV |
| `/#/app/rapports` | Rapports, graphiques, exports CSV/Excel/PDF |
| `/#/app/parametres` | Entreprise, modules métier, TVA, devises, impression, sauvegardes |

L'impression propose **A4**, **ticket 58 mm** et **ticket 80 mm** depuis l'aperçu.
Le choix est mémorisé sur le poste (`netpharma.print_format`).

## Organisation

- Design system maison dans `src/components/ui.tsx`, graphiques SVG dans `src/components/Charts.tsx`.
- Client API et découverte du serveur local : `src/api/client.ts`.
- Hors-ligne : `src/api/offline.ts` et `public/sw.js`.
- Coquille desktop Tauri 2 : `src-tauri/`.
