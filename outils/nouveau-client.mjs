#!/usr/bin/env node
/**
 * Prépare une copie du site pour un nouveau client (white-label).
 *
 * Modifie uniquement la configuration : marque (src/site.config.json), worker + KV
 * (wrangler.jsonc), nom du package (package.json), service worker (public/sw.js) et
 * page hors-ligne (public/offline.html). Le mécanisme (boutique, sélection, demande,
 * suivi, admin, liaison NetPharma+, notifications) reste identique.
 *
 * Usage :
 *   node outils/nouveau-client.mjs --nom "PHARMACIE X" --slug pharmacie-x --branche BLF02 --kv-id <32 hex>
 *                                  [--court "X PHARMA"] [--domaine https://...] [--slogan "..."] [--forcer]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE_SLUG = "bellalandpharma";
const DEFAULT_DOMAIN_SUFFIX = ".mesappfb.workers.dev";

const HELP = `Prépare ce site (template) pour un nouveau client.

Usage :
  node outils/nouveau-client.mjs --nom "<NOM COMPLET>" --slug <slug> --branche <CODE> --kv-id <id> [options]

Obligatoires :
  --nom "<NOM>"        Nom complet de la pharmacie (ex. "PHARMACIE DU LAC")
  --slug <slug>        Identifiant technique du worker : minuscules, chiffres, tirets (ex. pharmacie-du-lac)
  --branche <CODE>     Code de la branche NetPharma+ du client (ex. BLF01, BLF02)
  --kv-id <id>         Identifiant du namespace KV Cloudflare dédié au client
                       (créé avec : npx wrangler kv namespace create SITE_DATA)

Optionnels :
  --court "<NOM>"      Nom court PWA (défaut : dérivé du nom, ex. "BELLA PHARMA")
  --domaine <url>      URL publique https (défaut : https://<slug>${DEFAULT_DOMAIN_SUFFIX})
  --slogan "<texte>"   Slogan sous le nom (défaut : slogan actuel du template)
  --forcer             Autorise l'écrasement d'un dossier déjà configuré
  --help               Affiche cette aide
`;

function parseArgs(argv) {
  const args = { forcer: false, help: false };
  const valued = new Set(["nom", "court", "slug", "domaine", "branche", "slogan", "kv-id"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--forcer") args.forcer = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg.startsWith("--") && valued.has(arg.slice(2))) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`Option ${arg} : valeur manquante.`);
      args[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`Option inconnue : ${arg} (essayez --help).`);
    }
  }
  return args;
}

function squish(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function htmlEscape(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function deriveShortName(nom) {
  const words = nom.split(/\s+/).filter((word) => word && word !== "&");
  if (words.length === 0) return nom.slice(0, 16);
  if (words.length === 1) return words[0].slice(0, 20);
  return `${words[0]} ${words[words.length - 1]}`.toUpperCase().slice(0, 20);
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function resolveOptions(args) {
  const configPath = path.join(ROOT, "src", "site.config.json");
  if (!existsSync(configPath)) throw new Error(`Fichier introuvable : ${configPath}`);
  const current = JSON.parse(readFileSync(configPath, "utf8"));
  const missing = [];
  const nom = squish(args.nom);
  const slug = squish(args.slug).toLowerCase();
  const branche = squish(args.branche).toUpperCase();
  const kvId = squish(args["kv-id"]);
  if (nom.length < 2) missing.push('--nom "<NOM COMPLET>"');
  if (!slug) missing.push("--slug <slug>");
  if (!branche) missing.push("--branche <CODE>");
  if (!kvId) {
    missing.push("--kv-id <id> (créez-le avec : npx wrangler kv namespace create SITE_DATA)");
  }
  if (missing.length > 0) {
    throw new Error(`Options manquantes :\n  - ${missing.join("\n  - ")}\n\nAide : node outils/nouveau-client.mjs --help`);
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) {
    throw new Error(
      "--slug invalide : uniquement minuscules, chiffres et tirets (ex. pharmacie-du-lac), 2 à 63 caractères."
    );
  }
  if (!/^[a-f0-9]{32}$/i.test(kvId)) {
    throw new Error("--kv-id invalide : un identifiant de namespace KV Cloudflare fait 32 caractères hexadécimaux.");
  }
  if (current.slug !== TEMPLATE_SLUG && !args.forcer) {
    throw new Error(
      `Ce dossier est déjà configuré pour « ${current.pharmacyName} » (${current.slug}).\n` +
        "Pour créer un site client, copiez d'abord ce dossier template (sans node_modules, .next, .open-next, .wrangler) puis relancez la commande dans la copie. Utilisez --forcer pour modifier ce dossier quand même."
    );
  }
  if (slug === current.slug && !args.forcer) {
    throw new Error(
      "Le slug est identique au site actuel : rien à faire. Pour un nouveau client, choisissez un autre --slug dans une copie du template."
    );
  }
  const court = squish(args.court) || deriveShortName(nom);
  const domaine = squish(args.domaine || `https://${slug}${DEFAULT_DOMAIN_SUFFIX}`).replace(/\/+$/, "");
  if (!/^https:\/\/[^\s/]+/i.test(domaine)) {
    throw new Error("--domaine invalide : indiquez une adresse https complète (ex. https://pharmacie-x.mesappfb.workers.dev).");
  }
  const slogan = squish(args.slogan) || current.baseline;
  return { current, nom, slug, court, domaine, branche, kvId: kvId.toLowerCase(), slogan };
}

function applyBrand({ current, nom, slug, court, domaine, branche, kvId, slogan }) {
  const updated = [];

  const configPath = path.join(ROOT, "src", "site.config.json");
  writeJson(configPath, {
    slug,
    siteUrl: domaine,
    pharmacyName: nom,
    shortName: court,
    baseline: slogan,
    netpharmaBranch: branche,
    themeColor: current.themeColor ?? "#082B52",
  });
  updated.push("src/site.config.json");

  const wranglerPath = path.join(ROOT, "wrangler.jsonc");
  if (existsSync(wranglerPath)) {
    const wrangler = JSON.parse(readFileSync(wranglerPath, "utf8"));
    wrangler.name = slug;
    if (Array.isArray(wrangler.kv_namespaces)) {
      const kv = wrangler.kv_namespaces.find((item) => item && item.binding === "SITE_DATA");
      if (kv) kv.id = kvId;
    }
    if (Array.isArray(wrangler.services)) {
      for (const service of wrangler.services) {
        if (service && service.binding === "WORKER_SELF_REFERENCE") service.service = slug;
      }
    }
    writeJson(wranglerPath, wrangler);
    updated.push("wrangler.jsonc");
  }

  const packagePath = path.join(ROOT, "package.json");
  if (existsSync(packagePath)) {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
    pkg.name = slug;
    writeJson(packagePath, pkg);
    updated.push("package.json");
  }

  const swPath = path.join(ROOT, "public", "sw.js");
  if (existsSync(swPath)) {
    const oldName = current.pharmacyName;
    let sw = readFileSync(swPath, "utf8");
    sw = sw.replace(/^\/\* Service worker .*? —/u, `/* Service worker ${nom.replace(/\*\//g, "* /")} —`);
    if (oldName) sw = sw.replaceAll(`"${oldName}"`, JSON.stringify(nom));
    sw = sw.replace(/const CACHE_NAME = "[^"]+";/, `const CACHE_NAME = ${JSON.stringify(`${slug}-static-v2`)};`);
    writeFileSync(swPath, sw, "utf8");
    updated.push("public/sw.js");
  }

  const offlinePath = path.join(ROOT, "public", "offline.html");
  if (existsSync(offlinePath)) {
    const oldName = current.pharmacyName;
    let html = readFileSync(offlinePath, "utf8");
    if (oldName) {
      const oldEscaped = htmlEscape(oldName);
      html = html.replaceAll(oldEscaped, htmlEscape(nom));
      html = html.replaceAll(oldName, htmlEscape(nom));
    }
    writeFileSync(offlinePath, html, "utf8");
    updated.push("public/offline.html");
  }

  return updated;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  const options = resolveOptions(args);
  const updated = applyBrand(options);
  console.log(`Site « ${options.nom} » configuré (${options.slug}).\n`);
  console.log("Fichiers mis à jour :");
  for (const file of updated) console.log(`  - ${file}`);
  console.log(`
À faire maintenant :
  1. Visuels du client — remplacez ces fichiers par les vrais (gardez les mêmes noms) :
       public/brand/embleme.png          logo / emblème de la pharmacie
       public/icons/icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon.png
       src/app/icon.png                  favicon
       public/ambiances/accueil.jpg, comptoir.jpg
       public/produits/visuel-pharma.svg visuel par défaut des produits du catalogue
     Les photos public/produits/*.jpg (produits d'exemple) peuvent être supprimées :
     le catalogue NetPharma+ utilise visuel-pharma.svg.
  2. Vérifiez le déploiement :
       npm install
       npm run test && npm run typecheck
       npm run deploy
     Le site répond sur ${options.domaine}
  3. Ouvrez ${options.domaine}/admin/connexion : créez le mot de passe administrateur
     (première visite, aucun compte par défaut).
  4. Dans ${options.domaine}/admin/liaison : cliquez sur « Générer la clé de liaison »
     puis copiez la clé affichée.
  5. Reliez NetPharma+ : Commandes en ligne → réglages de liaison (adresse du site + clé),
     ou publiez le catalogue en ligne de commande :
       copiez outils/publier-catalogue/config.example.json vers outils/publier-catalogue/config.json
       renseignez siteUrl, cle, branche "${options.branche}", dbPath
       node outils/publier-catalogue.mjs
  6. Dans ${options.domaine}/admin : réglez coordonnées, horaires, numéro WhatsApp,
     Hero, produits mis en avant et catégories autorisées.

Guide complet : docs/SITE-CLIENT-PROCESSUS.md`);
}

try {
  main();
} catch (error) {
  console.error(`\nErreur : ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
