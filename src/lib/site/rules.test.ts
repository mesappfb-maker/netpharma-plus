// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createSeedData } from "./seed";
import {
  countPublicProductsByCategory,
  filterPublicProducts,
  getFeaturedProducts,
  getPublicCategories,
  getPublicProductBySlug,
  getPublicProducts,
  getRelatedProducts,
  isCategoryAllowed,
  isPublicProduct,
  isRegulatedCategory,
  slugify,
  uniqueSlug,
} from "./rules";
import type { SiteData, SiteProduct } from "./types";

function product(overrides: Partial<SiteProduct> & { id: string; slug: string }): SiteProduct {
  return {
    name: overrides.slug,
    categoryId: "cat-cosmetique",
    summary: "",
    description: "",
    unit: "",
    imageUrl: `/produits/${overrides.slug}.jpg`,
    imageAlt: overrides.slug,
    published: true,
    featured: false,
    prescriptionRequired: false,
    demo: false,
    createdAt: "2026-12-29T00:00:00.000Z",
    ...overrides,
  };
}

describe("isPublicProduct — barrière des catégories bloquées", () => {
  const data = createSeedData();

  it("refuse un produit publié dont la catégorie est bloquée", () => {
    const locked = data.categories.find((category) => category.id === "cat-medicaments");
    expect(locked?.allowedOnSite).toBe(false);
    const banned = product({ id: "p-banned", slug: "produit-banni", categoryId: "cat-medicaments" });
    expect(isPublicProduct(banned, data.categories)).toBe(false);
  });

  it("refuse un produit non publié même dans une catégorie autorisée", () => {
    const draft = product({ id: "p-draft", slug: "brouillon", published: false });
    expect(isPublicProduct(draft, data.categories)).toBe(false);
  });

  it("refuse un produit dont la catégorie est inconnue", () => {
    const orphan = product({ id: "p-orphan", slug: "orphelin", categoryId: "cat-inexistante" });
    expect(isPublicProduct(orphan, data.categories)).toBe(false);
  });

  it("n'expose jamais un produit d'une catégorie bloquée via aucune fonction publique", () => {
    const augmented: SiteData = {
      ...data,
      products: [
        ...data.products,
        product({
          id: "p-psy",
          slug: "produit-psy",
          name: "Produit psy",
          categoryId: "cat-psychotropes",
          featured: true,
        }),
        product({
          id: "p-abx",
          slug: "produit-abx",
          name: "Produit abx",
          categoryId: "cat-antibiotiques",
          featured: true,
        }),
      ],
    };
    const publicIds = new Set(getPublicProducts(augmented).map((item) => item.id));
    expect(publicIds.has("p-psy")).toBe(false);
    expect(publicIds.has("p-abx")).toBe(false);
    expect(getPublicProductBySlug(augmented, "produit-psy")).toBeNull();
    expect(getPublicProductBySlug(augmented, "produit-abx")).toBeNull();
    expect(getFeaturedProducts(augmented, 50).some((item) => item.id === "p-psy")).toBe(false);
    expect(filterPublicProducts(augmented, { query: "Produit psy" })).toEqual([]);
    expect(filterPublicProducts(augmented, { categorySlug: "psychotropes" })).toEqual([]);
    expect(getPublicCategories(augmented).some((category) => category.id === "cat-psychotropes")).toBe(
      false
    );
  });

  it("isCategoryAllowed est faux pour undefined et pour allowedOnSite false", () => {
    expect(isCategoryAllowed(undefined)).toBe(false);
    expect(
      isCategoryAllowed({
        id: "c",
        slug: "c",
        name: "C",
        description: "",
        allowedOnSite: false,
      })
    ).toBe(false);
    expect(
      isCategoryAllowed({ id: "c", slug: "c", name: "C", description: "", allowedOnSite: true })
    ).toBe(true);
  });
});

describe("sélection, catégories et filtres", () => {
  const data = createSeedData();

  it("les produits mis en avant sont publics et limités", () => {
    const featured = getFeaturedProducts(data, 3);
    expect(featured.length).toBeLessThanOrEqual(3);
    const publicIds = new Set(getPublicProducts(data).map((item) => item.id));
    for (const item of getFeaturedProducts(data, 100)) {
      expect(item.featured).toBe(true);
      expect(publicIds.has(item.id)).toBe(true);
    }
  });

  it("les catégories publiques sont autorisées et non vides", () => {
    const categories = getPublicCategories(data);
    expect(categories).toHaveLength(7);
    for (const category of categories) {
      expect(category.allowedOnSite).toBe(true);
    }
    const counts = countPublicProductsByCategory(data);
    expect(Object.keys(counts).sort()).toEqual(categories.map((category) => category.id).sort());
  });

  it("getRelatedProducts exclut le produit lui-même et reste dans sa catégorie", () => {
    const source = getPublicProductBySlug(data, "creme-hydratante");
    expect(source).not.toBeNull();
    if (!source) return;
    const related = getRelatedProducts(data, source, 3);
    expect(related.length).toBeGreaterThan(0);
    expect(related.length).toBeLessThanOrEqual(3);
    expect(related.some((item) => item.id === source.id)).toBe(false);
    for (const item of related) {
      expect(item.categoryId).toBe(source.categoryId);
    }
  });

  it("filtre par catégorie autorisée et par recherche insensible à la casse", () => {
    const cosmetics = filterPublicProducts(data, { categorySlug: "cosmetique" });
    expect(cosmetics.length).toBeGreaterThanOrEqual(2);
    expect(cosmetics.every((item) => item.categoryId === "cat-cosmetique")).toBe(true);

    const search = filterPublicProducts(data, { query: "  CRÈME SOLAIRE " });
    expect(search.map((item) => item.slug)).toContain("creme-solaire");

    const none = filterPublicProducts(data, { categorySlug: "medicaments" });
    expect(none).toEqual([]);

    const combined = filterPublicProducts(data, { categorySlug: "cosmetique", query: "solaire" });
    expect(combined.map((item) => item.slug)).toEqual(["creme-solaire"]);
  });
});

describe("isRegulatedCategory — verrouillage réglementaire", () => {
  it.each([
    ["medicaments", "Médicaments"],
    ["antibiotiques", "Antibiotiques"],
    ["psychotropes", "Psychotropes"],
    ["soins", "Médicaments génériques"],
    ["divers", "Antibiotiques oraux"],
    ["divers", "Stupéfiants"],
    ["divers", "Opioïdes"],
    ["divers", "OPIOÏDES"],
    ["divers", "Pychotropes"],
    ["divers", "Psychotrope"],
  ])("reconnaît %s / %s", (slug, name) => {
    expect(isRegulatedCategory({ slug, name })).toBe(true);
  });

  it.each([
    ["cosmetique", "Cosmétique"],
    ["bebe", "Bébé & maternité"],
    ["complements", "Compléments & bien-être"],
    ["orthopedie", "Orthopédie & mobilité"],
    ["hygiene", "Hygiène & protection"],
    ["divers", "Matériel médical"],
  ])("n'inclut pas %s / %s", (slug, name) => {
    expect(isRegulatedCategory({ slug, name })).toBe(false);
  });
});

describe("slugify et uniqueSlug", () => {
  it("produit un slug propre", () => {
    expect(slugify("Crème hydratante visage")).toBe("creme-hydratante-visage");
    expect(slugify("Élixir & Co.")).toBe("elixir-co");
    expect(slugify("   ")).toBe("produit");
    expect(slugify("Tensiomètre 100% digital")).toBe("tensiometre-100-digital");
  });

  it("ajoute un suffixe unique", () => {
    expect(uniqueSlug("creme", [])).toBe("creme");
    expect(uniqueSlug("creme", ["creme"])).toBe("creme-2");
    expect(uniqueSlug("creme", ["creme", "creme-2"])).toBe("creme-3");
    expect(uniqueSlug("creme", ["autre"])).toBe("creme");
  });
});

describe("catégorie masquée des menus mais trouvable par la recherche", () => {
  const data = createSeedData();
  const target = data.categories.find((category) => category.id === "cat-cosmetique");
  const sample = getPublicProducts(data).find((item) => item.categoryId === "cat-cosmetique");

  it("dispose d'une catégorie et d'un produit d'exemple", () => {
    expect(target).toBeTruthy();
    expect(sample).toBeTruthy();
  });

  it("retire la catégorie des menus, compteurs et listes, mais pas de la recherche", () => {
    if (!target || !sample) throw new Error("Données de test manquantes");
    const hiddenData: SiteData = {
      ...data,
      categories: data.categories.map((category) =>
        category.id === target.id ? { ...category, hidden: true } : category
      ),
    };
    expect(getPublicCategories(hiddenData).some((category) => category.id === target.id)).toBe(false);
    expect(countPublicProductsByCategory(hiddenData)[target.id]).toBeUndefined();
    expect(filterPublicProducts(hiddenData, {}).some((item) => item.id === sample.id)).toBe(false);
    expect(
      filterPublicProducts(hiddenData, { query: sample.name }).some((item) => item.id === sample.id)
    ).toBe(true);
    expect(
      filterPublicProducts(hiddenData, { categorySlug: target.slug }).some(
        (item) => item.id === sample.id
      )
    ).toBe(true);
    expect(getPublicProductBySlug(hiddenData, sample.slug)?.id).toBe(sample.id);
  });
});
