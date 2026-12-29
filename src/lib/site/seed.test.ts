// @vitest-environment node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  countPublicProductsByCategory,
  getFeaturedProducts,
  getPublicCategories,
  getPublicProducts,
  isRegulatedCategory,
} from "./rules";
import { createSeedData, SEED_CATEGORIES, SEED_PRODUCT_COUNT } from "./seed";
import { siteDataSchema } from "./types";

const PUBLIC_DIR = resolve(process.cwd(), "public");

describe("seed — cohérence et garde-fous", () => {
  const data = createSeedData();

  it("est valide selon le schéma strict", () => {
    const parsed = siteDataSchema.safeParse(data);
    expect(parsed.success).toBe(true);
  });

  it("contient 23 produits publiés et 7 catégories autorisées", () => {
    expect(SEED_PRODUCT_COUNT).toBe(23);
    expect(data.products).toHaveLength(23);
    expect(getPublicProducts(data)).toHaveLength(23);
    expect(getPublicCategories(data)).toHaveLength(7);
  });

  it("répartit au moins 2 produits par catégorie autorisée", () => {
    const counts = countPublicProductsByCategory(data);
    for (const category of data.categories.filter((item) => item.allowedOnSite)) {
      expect(counts[category.id] ?? 0).toBeGreaterThanOrEqual(2);
    }
  });

  it("verrouille les trois catégories réglementées", () => {
    const locked = SEED_CATEGORIES.filter((category) => !category.allowedOnSite);
    expect(locked.map((category) => category.slug).sort()).toEqual([
      "antibiotiques",
      "medicaments",
      "psychotropes",
    ]);
    for (const category of locked) {
      expect(isRegulatedCategory(category)).toBe(true);
    }
  });

  it("aucun produit du seed ne se trouve dans une catégorie réglementée", () => {
    const regulatedIds = new Set(
      SEED_CATEGORIES.filter((category) => isRegulatedCategory(category)).map((category) => category.id)
    );
    for (const item of data.products) {
      expect(regulatedIds.has(item.categoryId)).toBe(false);
    }
  });

  it("ne comporte ni prix, ni devise, ni mention de rupture ou d'indisponibilité", () => {
    for (const item of data.products) {
      expect(Object.keys(item)).not.toContain("price");
      const text = `${item.name} ${item.summary} ${item.description} ${item.unit} ${item.imageAlt}`;
      expect(text).not.toMatch(/(FC|CDF|USD|\$|€|£)/);
      expect(text).not.toMatch(/rupture|indisponible|en stock/i);
    }
    expect(data.settings.heroText).not.toMatch(/(FC|CDF|USD|\$|€|£)/);
    expect(data.settings.heroText).toMatch(/en privé/i);
  });

  it("signale l'ordonnance requise sur au moins un produit", () => {
    const rx = data.products.filter((item) => item.prescriptionRequired);
    expect(rx.length).toBeGreaterThanOrEqual(1);
    expect(rx.map((item) => item.slug)).toContain("attelle-poignet");
  });

  it("la sélection mise en avant est limitée à six produits", () => {
    const featured = getFeaturedProducts(data, 6);
    expect(featured).toHaveLength(6);
    expect(featured.every((item) => item.featured && item.published)).toBe(true);
  });

  it("tous les visuels référencés existent dans public/", () => {
    const files = [
      ...data.products.map((item) => item.imageUrl),
      "/ambiances/accueil.jpg",
      "/ambiances/comptoir.jpg",
      "/brand/embleme.svg",
      "/brand/embleme-clair.svg",
      "/icons/icon-192.png",
      "/icons/icon-512.png",
      "/icons/apple-touch-icon.png",
      "/sounds/alerte.wav",
      "/offline.html",
    ];
    const missing = files.filter((file) => !existsSync(resolve(PUBLIC_DIR, `.${file}`)));
    expect(missing).toEqual([]);
  });

  it("chaque produit a un slug unique et un identifiant unique", () => {
    const slugs = new Set(data.products.map((item) => item.slug));
    const ids = new Set(data.products.map((item) => item.id));
    expect(slugs.size).toBe(data.products.length);
    expect(ids.size).toBe(data.products.length);
  });

  it("createSeedData renvoie des copies indépendantes", () => {
    const first = createSeedData();
    const second = createSeedData();
    expect(first).not.toBe(second);
    expect(first.categories[0]).not.toBe(second.categories[0]);
    expect(first.products[0]).not.toBe(second.products[0]);
  });
});
