#!/usr/bin/env node
/**
 * Publie le catalogue d'une branche NetPharma+ vers le site client (boutique).
 *
 * Lit la base NetPharma+ via une COPIE temporaire (jamais la base live : aucune écriture,
 * aucun verrou posé sur l'application) et envoie uniquement noms, catégories, DCI, dosage,
 * forme et conditionnement — jamais de prix, jamais de stock.
 *
 * Usage :
 *   node outils/publier-catalogue.mjs [--config <fichier>] [--db <chemin>] [--branch <code>]
 *                                     [--dry-run] [--json <fichier>] [--help]
 *
 * Prérequis : Node.js 24 (module natif node:sqlite).
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG_PATH = path.join(SCRIPT_DIR, "publier-catalogue", "config.json");
const EXAMPLE_CONFIG_PATH = path.join(SCRIPT_DIR, "publier-catalogue", "config.example.json");
const DEFAULT_DB_PATH = "C:\\ProgramData\\NetPharmaPlus\\netpharma.db";
const CLE_PLACEHOLDER = "collez-ici-la-cle-generee-dans-admin-liaison";

const HELP = `Publie le catalogue d'une branche NetPharma+ vers le site de la pharmacie.

Usage :
  node outils/publier-catalogue.mjs [options]

Options :
  --config <fichier>   Config JSON (défaut : outils/publier-catalogue/config.json)
  --db <chemin>        Base NetPharma+ (défaut : config.dbPath, sinon ${DEFAULT_DB_PATH})
  --branch <code>      Code de la branche NetPharma+ (défaut : config.branche)
  --dry-run            Prépare le catalogue et affiche les compteurs, sans rien envoyer
  --json <fichier>     Écrit aussi le catalogue préparé dans un fichier JSON
  --help               Affiche cette aide

Le site ne reçoit que les noms, catégories et informations produit (DCI, dosage, forme,
conditionnement) : aucun prix, aucun stock. Les catégories réglementées restent verrouillées.
`;

const SQL_PRODUITS = `
  SELECT p.id AS id,
         p.name AS name,
         p.category_id AS category_id,
         c.name AS category_name,
         p.dci AS dci,
         p.dosage AS dosage,
         p.form AS form,
         p.packaging AS packaging
  FROM inventory_stock s
  JOIN branches_branch b ON b.id = s.branch_id
  JOIN products_productvariant v ON v.id = s.variant_id
  JOIN products_product p ON p.id = v.product_id
  LEFT JOIN products_category c ON c.id = p.category_id
  WHERE b.code = ?
    AND s.quantity > 0
    AND p.status = 'active'
    AND p.archived_at IS NULL
  ORDER BY COALESCE(c.name, '') COLLATE NOCASE, p.name COLLATE NOCASE, p.id
`;

function parseArgs(argv) {
  const args = { dryRun: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--config" || arg === "--db" || arg === "--branch" || arg === "--json") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`Option ${arg} : valeur manquante.`);
      args[arg.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`Option inconnue : ${arg} (essayez --help).`);
    }
  }
  return args;
}

function readConfig(configPath) {
  if (!existsSync(configPath)) return null;
  try {
    return JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Fichier de configuration illisible : ${configPath}\n${error.message}`);
  }
}

function squish(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function cut(value, max) {
  return squish(value).slice(0, max).trim();
}

function buildPayload({ dbPath, branchCode }) {
  if (!existsSync(dbPath)) {
    throw new Error(
      `Base NetPharma+ introuvable : ${dbPath}\n` +
        "Vérifiez que NetPharma+ est installé sur ce poste, ou indiquez le bon chemin avec --db ou « dbPath » dans config.json."
    );
  }
  const tempDir = mkdtempSync(path.join(tmpdir(), "publier-catalogue-"));
  const copyPath = path.join(tempDir, "netpharma.db");
  let db = null;
  try {
    copyFileSync(dbPath, copyPath);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${dbPath}${suffix}`)) copyFileSync(`${dbPath}${suffix}`, `${copyPath}${suffix}`);
    }
    db = new DatabaseSync(copyPath);
    const branch = db.prepare("SELECT id, code, name FROM branches_branch WHERE code = ?").get(branchCode);
    if (!branch) {
      const codes = db
        .prepare("SELECT code FROM branches_branch ORDER BY code")
        .all()
        .map((row) => row.code);
      throw new Error(
        `Branche « ${branchCode} » introuvable dans NetPharma+. Branches disponibles : ${codes.join(", ") || "aucune"}.`
      );
    }
    const rows = db.prepare(SQL_PRODUITS).all(branchCode);
    const categories = new Map();
    const seenProducts = new Set();
    const produits = [];
    for (const row of rows) {
      const id = Number(row.id);
      if (seenProducts.has(id)) continue;
      seenProducts.add(id);
      const categoryId = row.category_id == null ? null : Number(row.category_id);
      const categoryName = cut(row.category_name, 120);
      if (categoryId !== null && categoryName && !categories.has(categoryId)) {
        categories.set(categoryId, categoryName);
      }
      produits.push({
        id,
        nom: cut(row.name, 200),
        categorieId: categoryId,
        dci: cut(row.dci, 160),
        dosage: cut(row.dosage, 80),
        forme: cut(row.form, 80),
        conditionnement: cut(row.packaging, 120),
      });
    }
    if (produits.length === 0) {
      throw new Error(
        `Aucun produit en stock pour la branche « ${branchCode} ». Vérifiez le code de branche et ses quantités dans NetPharma+.`
      );
    }
    return {
      branche: { code: String(branch.code), nom: cut(branch.name, 120) },
      categories: [...categories.entries()]
        .map(([id, nom]) => ({ id, nom }))
        .sort((a, b) => a.nom.localeCompare(b.nom, "fr")),
      produits,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // base temporaire déjà libérée
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function resolveSettings(args, configPath) {
  const config = readConfig(configPath);
  if (!config && !args.dryRun) {
    throw new Error(
      [
        `Fichier de configuration introuvable : ${configPath}`,
        "",
        "Pour publier le catalogue vers le site :",
        "  1. Ouvrez https://<votre-site>/admin/liaison puis cliquez sur « Générer la clé de liaison ».",
        "     Copiez la clé affichée (elle ne sera plus jamais montrée en entier).",
        `  2. Copiez ${EXAMPLE_CONFIG_PATH}`,
        `     vers ${configPath}`,
        "  3. Renseignez siteUrl (ex. https://bellalandpharma.mesappfb.workers.dev), cle, branche (ex. BLF01)",
        "     et dbPath si NetPharma+ n'est pas installé au chemin par défaut.",
        "  4. Relancez : node outils/publier-catalogue.mjs",
        "",
        "Astuce : « --dry-run --db <chemin> --branch <code> » prépare le catalogue sans clé ni envoi.",
      ].join("\n")
    );
  }
  const settings = config ?? {};
  const branchCode = squish(args.branch ?? settings.branche);
  if (!branchCode) {
    throw new Error(
      "Code de branche manquant : ajoutez « branche » dans config.json (ex. \"BLF01\") ou passez --branch BLF01."
    );
  }
  const dbPath = path.resolve(args.db ?? settings.dbPath ?? DEFAULT_DB_PATH);
  const siteUrl = squish(args.siteUrl ?? settings.siteUrl).replace(/\/+$/, "");
  const cle = typeof settings.cle === "string" ? settings.cle.trim() : "";
  if (!args.dryRun) {
    if (!siteUrl || !/^https:\/\//i.test(siteUrl)) {
      throw new Error(
        `« siteUrl » manquant ou invalide dans ${configPath} : indiquez l'adresse https du site (ex. https://bellalandpharma.mesappfb.workers.dev).`
      );
    }
    if (!cle || cle === CLE_PLACEHOLDER) {
      throw new Error(
        [
          `Clé de liaison manquante dans ${configPath}.`,
          `Générez-la sur ${siteUrl}/admin/liaison (« Générer la clé de liaison »), copiez-la, puis collez-la dans « cle ».`,
        ].join("\n")
      );
    }
  }
  return { branchCode, dbPath, siteUrl, cle };
}

async function pushPayload(siteUrl, cle, payload) {
  let response;
  try {
    response = await fetch(`${siteUrl}/api/liaison/catalogue`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-liaison-cle": cle },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    throw new Error(
      `Impossible de joindre le site ${siteUrl} : ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!response.ok) {
    if (response.status === 401) {
      throw new Error(
        "Clé de liaison refusée (401). Vérifiez « cle » dans config.json ou générez une nouvelle clé dans /admin/liaison (l'ancienne est alors remplacée)."
      );
    }
    if (response.status === 413) throw new Error("Catalogue trop volumineux pour le site (413).");
    if (response.status === 429) throw new Error("Trop de synchronisations en peu de temps (429). Réessayez dans quelques minutes.");
    if (response.status === 400) {
      const fields = body?.fields ? ` (${Object.keys(body.fields).join(", ")})` : "";
      throw new Error(`Catalogue refusé par le site (400) : ${body?.error ?? text.slice(0, 200)}${fields}`);
    }
    throw new Error(`Le site a répondu ${response.status} : ${body?.error ?? text.slice(0, 200)}`);
  }
  return body;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  const configPath = path.resolve(args.config ?? DEFAULT_CONFIG_PATH);
  const settings = resolveSettings(args, configPath);
  const payload = buildPayload({ dbPath: settings.dbPath, branchCode: settings.branchCode });
  console.log(
    `Branche ${payload.branche.code} — ${payload.branche.nom || "(sans nom)"} : ${payload.produits.length} produits, ${payload.categories.length} catégories.`
  );
  if (args.json) {
    const jsonPath = path.resolve(args.json);
    writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    console.log(`Catalogue écrit : ${jsonPath}`);
  }
  if (args.dryRun) {
    console.log("Simulation (--dry-run) : rien n'a été envoyé au site.");
    return;
  }
  const result = await pushPayload(settings.siteUrl, settings.cle, payload);
  const stats = result?.stats;
  console.log(`Catalogue publié sur ${settings.siteUrl}.`);
  if (stats) {
    console.log(`  Produits : ${stats.products} | Catégories : ${stats.categories} | Publiés : ${stats.published}`);
    console.log(`  Créés : ${stats.created} | Mis à jour : ${stats.updated} | Retirés : ${stats.removed}`);
  }
  console.log(
    "  Les produits des catégories réglementées (antibiotiques, psychotropes…) restent en brouillon sur le site."
  );
}

main().catch((error) => {
  console.error(`\nErreur : ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
