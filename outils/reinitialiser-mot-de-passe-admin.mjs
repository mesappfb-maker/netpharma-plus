#!/usr/bin/env node
/**
 * Réinitialise le mot de passe administrateur du site Bella (KV SITE_DATA).
 *
 * Usage :
 *   node outils/reinitialiser-mot-de-passe-admin.mjs            → génère un mot de passe temporaire
 *   node outils/reinitialiser-mot-de-passe-admin.mjs "MonMdp!" → impose le mot de passe fourni (8 caractères min.)
 *
 * Effets :
 *   - écrit l'empreinte PBKDF2-SHA256 (100 000 itérations) dans la clé KV « admin:identifiants » ;
 *   - supprime toutes les sessions « admin:session:* » (déconnexion de tous les appareils).
 *
 * À exécuter depuis le dossier du projet, avec Wrangler connecté au compte mesappfb@gmail.com.
 */
import { pbkdf2Sync, randomBytes, randomInt } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = JSON.parse(fs.readFileSync(path.join(projectDir, "wrangler.jsonc"), "utf8"));
const namespaceId = wrangler.kv_namespaces?.find((item) => item.binding === "SITE_DATA")?.id;
if (!namespaceId) {
  console.error("Namespace KV SITE_DATA introuvable dans wrangler.jsonc.");
  process.exit(1);
}

const ITERATIONS = 100_000;

function generatePassword() {
  const groups = [
    "ABCDEFGHJKLMNPQRSTUVWXYZ",
    "abcdefghijkmnopqrstuvwxyz",
    "23456789",
    "!@#$%*-_+?",
  ];
  const all = groups.join("");
  const chars = groups.map((group) => group[randomInt(group.length)]);
  while (chars.length < 16) chars.push(all[randomInt(all.length)]);
  // Mélange aléatoire (Fisher-Yates)
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [chars[index], chars[swap]] = [chars[swap], chars[index]];
  }
  return chars.join("");
}

function runWrangler(args) {
  const result = spawnSync("npx", ["wrangler", ...args], {
    cwd: projectDir,
    encoding: "utf8",
    shell: true,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    console.error((result.stderr || result.stdout || "").slice(0, 1500));
    throw new Error(`wrangler ${args[0]} ${args[1]} a échoué`);
  }
  return result.stdout || "";
}

const supplied = process.argv[2];
const password = supplied ?? generatePassword();

if (password.length < 8) {
  console.error("Le mot de passe doit contenir au moins 8 caractères.");
  process.exit(1);
}

const salt = randomBytes(16);
const hash = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
const stored = {
  algorithm: "PBKDF2-SHA256",
  iterations: ITERATIONS,
  salt: salt.toString("base64"),
  hash: hash.toString("base64"),
};

const tempFile = path.join(os.tmpdir(), `bella-admin-credential-${Date.now()}.json`);
fs.writeFileSync(tempFile, JSON.stringify(stored), "utf8");
try {
  runWrangler([
    "kv",
    "key",
    "put",
    "admin:identifiants",
    "--path",
    tempFile,
    `--namespace-id=${namespaceId}`,
    "--remote",
  ]);
} finally {
  fs.rmSync(tempFile, { force: true });
}

// Déconnexion de toutes les sessions administrateur existantes.
let deleted = 0;
const listing = runWrangler([
  "kv",
  "key",
  "list",
  "--prefix",
  "admin:session:",
  `--namespace-id=${namespaceId}`,
  "--remote",
]);
const start = listing.indexOf("[");
if (start >= 0) {
  try {
    const keys = JSON.parse(listing.slice(start, listing.lastIndexOf("]") + 1));
    for (const key of keys) {
      runWrangler(["kv", "key", "delete", key.name, `--namespace-id=${namespaceId}`, "--remote"]);
      deleted += 1;
    }
  } catch {
    // Liste illisible : aucune session à supprimer ou format inattendu.
  }
}

console.log("Mot de passe administrateur réinitialisé.");
console.log(`Sessions déconnectées : ${deleted}`);
if (!supplied) {
  console.log("");
  console.log("Mot de passe temporaire (affiché une seule fois, à noter maintenant) :");
  console.log(`  ${password}`);
  console.log("");
  console.log("Connectez-vous sur /admin/connexion puis changez-le dans Admin → Mot de passe.");
}
