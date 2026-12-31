// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  applyCataloguePush,
  buildCatalogueMeta,
  buildCatalogueSummary,
  catalogueCategoryId,
  catalogueProductId,
  DEFAULT_CATALOGUE_IMAGE,
  DIVERS_CATEGORY_ID,
  DIVERS_CATEGORY_NAME,
  isCatalogueProduct,
  truncateText,
} from "./catalogue";
import { createSeedData } from "./seed";
import { cataloguePushSchema } from "./types";
import type { CataloguePush } from "./types";
import { getPublicProducts } from "./rules";

const NOW = "2026-12-29T12:00:00.000Z";

interface PayloadInput {
  branche?: { code: string; nom?: string };
  categories?: { id: number | string; nom: string }[];
  produits?: {
    id: number | string;
    nom: string;
    categorieId?: number | string | null;
    dci?: string;
    dosage?: string;
    forme?: string;
    conditionnement?: string;
  }[];
}

function makePayload(overrides: PayloadInput = {}): CataloguePush {
  const branche = overrides.branche ?? { code: "BLF01", nom: "BELLA LAND & F PHARMA" };
  return {
    branche: { code: branche.code, nom: branche.nom ?? "" },
    categories: overrides.categories ?? [
      { id: 1, nom: "Parapharmacie" },
      { id: 2, nom: "Antibiotiques" },
    ],
    produits: (
      overrides.produits ?? [
        {
          id: 101,
          nom: "Crème hydratante 50 ml",
          categorieId: 1,
          dci: "",
          dosage: "",
          forme: "Crème",
          conditionnement: "Pot 50 ml",
        },
        {
          id: 102,
          nom: "Amoxicilline 500 mg",
          categorieId: 2,
          dci: "Amoxicilline",
          dosage: "500 mg",
          forme: "Gélule",
          conditionnement: "Boîte de 12",
        },
      ]
    ).map((product) => ({
      dci: "",
      dosage: "",
      forme: "",
      conditionnement: "",
      ...product,
    })),
  };
}

describe("applyCataloguePush — catalogue NetPharma+ vers boutique", () => {
  it("crée les catégories et produits poussés et remplace les exemples du seed sans toucher aux produits manuels", () => {
    const seed = createSeedData();
    const manualCount = seed.products.length;
    const manual = {
      id: "prod-a1b2c3",
      slug: "coussin-lombaire",
      name: "Coussin lombaire",
      categoryId: "cat-orthopedie",
      summary: "Soutien du bas du dos.",
      description: "",
      unit: "Taille unique",
      imageUrl: DEFAULT_CATALOGUE_IMAGE,
      imageAlt: "Coussin lombaire",
      published: true,
      featured: false,
      prescriptionRequired: false,
      demo: false,
      createdAt: NOW,
    };
    const withManual = { ...seed, products: [...seed.products, manual] };
    const { data, stats } = applyCataloguePush(withManual, makePayload(), NOW);

    expect(stats).toMatchObject({
      brancheCode: "BLF01",
      products: 2,
      categories: 2,
      published: 1,
      created: 2,
      updated: 0,
      removed: 0,
    });

    const creme = data.products.find((product) => product.id === "np-101");
    expect(creme).toBeDefined();
    expect(creme).toMatchObject({
      id: catalogueProductId(101),
      name: "Crème hydratante 50 ml",
      categoryId: catalogueCategoryId(1),
      summary: "Crème · Pot 50 ml",
      unit: "Pot 50 ml",
      imageUrl: DEFAULT_CATALOGUE_IMAGE,
      imageAlt: "Crème hydratante 50 ml",
      description: "",
      published: true,
      featured: false,
      prescriptionRequired: false,
      demo: false,
      createdAt: NOW,
    });
    expect(creme?.slug).toMatch(/^[a-z0-9-]+$/);

    const antibiotique = data.products.find((product) => product.id === "np-102");
    expect(antibiotique).toMatchObject({ categoryId: "np-cat-3", published: false });
    const regulated = data.categories.find((category) => category.id === "np-cat-3");
    expect(regulated).toMatchObject({
      slug: "antibiotiques",
      name: "Antibiotiques",
      allowedOnSite: false,
    });
    const allowed = data.categories.find((category) => category.id === catalogueCategoryId(1));
    expect(allowed).toMatchObject({ name: "Parapharmacie", allowedOnSite: true });

    const manuals = data.products.filter((product) => !isCatalogueProduct(product));
    expect(manuals.map((product) => product.id)).toEqual(["prod-a1b2c3"]);
    expect(data.products.some((product) => product.demo)).toBe(false);
    expect(seed.products).toHaveLength(manualCount);
    expect(data.categories.map((category) => category.id).sort()).toEqual(
      ["cat-orthopedie", catalogueCategoryId(1), "np-cat-3"].sort()
    );
    expect(seed.categories.some((category) => category.id === catalogueCategoryId(1))).toBe(false);
    expect(getPublicProducts(data).some((product) => product.id === "np-102")).toBe(false);
    expect(getPublicProducts(data).some((product) => product.id === "np-101")).toBe(true);
  });

  it("garde les exemples du seed si le push est vide ou si l'admin a décoché « Exemple »", () => {
    const seed = createSeedData();
    const empty = applyCataloguePush(seed, makePayload({ categories: [], produits: [] }), NOW);
    expect(empty.data.products.filter((product) => !isCatalogueProduct(product))).toHaveLength(
      seed.products.length
    );
    expect(empty.data.categories.filter((category) => category.id.startsWith("cat-"))).toHaveLength(
      seed.categories.length
    );

    const validated = {
      ...seed,
      products: seed.products.map((product) =>
        product.id === "prod-tensiometre-electronique" ? { ...product, demo: false } : product
      ),
    };
    const pushed = applyCataloguePush(
      validated,
      makePayload({
        categories: [{ id: 1, nom: "Parapharmacie" }],
        produits: [{ id: 101, nom: "Crème hydratante", categorieId: 1 }],
      }),
      NOW
    );
    expect(
      pushed.data.products.filter((product) => !isCatalogueProduct(product)).map((product) => product.id)
    ).toEqual(["prod-tensiometre-electronique"]);
    expect(pushed.data.categories.some((category) => category.id === "cat-diagnostic")).toBe(true);
    expect(pushed.data.categories.some((category) => category.id === "cat-cosmetique")).toBe(false);
  });

  it("verrouille une catégorie devenue réglementée et retire ses produits de la boutique publique", () => {
    const first = applyCataloguePush(createSeedData(), makePayload(), NOW);
    expect(getPublicProducts(first.data).some((p) => p.id === "np-101")).toBe(true);

    const second = applyCataloguePush(
      first.data,
      makePayload({
        categories: [
          { id: 1, nom: "Antibiotiques" },
          { id: 2, nom: "Antibiotiques" },
        ],
      }),
      NOW
    );
    const category = second.data.categories.find((item) => item.id === "np-cat-3");
    expect(category).toMatchObject({
      slug: "antibiotiques",
      name: "Antibiotiques",
      allowedOnSite: false,
    });
    expect(second.data.products.every((p) => p.categoryId === "np-cat-3")).toBe(true);
    expect(getPublicProducts(second.data).some((p) => p.id === "np-101")).toBe(false);
    expect(second.stats.published).toBe(0);
  });

  it("range les produits sans catégorie connue dans Autres produits", () => {
    const { data, stats } = applyCataloguePush(
      createSeedData(),
      makePayload({
        categories: [{ id: 1, nom: "Parapharmacie" }],
        produits: [
          { id: 101, nom: "Sans catégorie", categorieId: null },
          { id: 102, nom: "Catégorie inconnue", categorieId: 999 },
          { id: 103, nom: "Sérum visage", categorieId: 1, conditionnement: "Flacon 30 ml" },
        ],
      }),
      NOW
    );
    const divers = data.categories.find((category) => category.id === DIVERS_CATEGORY_ID);
    expect(divers).toMatchObject({ name: DIVERS_CATEGORY_NAME, allowedOnSite: true });
    expect(stats.categories).toBe(2);
    expect(stats.created).toBe(3);
    expect(stats.published).toBe(3);
    expect(data.products.find((p) => p.id === "np-101")?.categoryId).toBe(DIVERS_CATEGORY_ID);
    expect(data.products.find((p) => p.id === "np-102")?.categoryId).toBe(DIVERS_CATEGORY_ID);
    expect(data.products.find((p) => p.id === "np-103")?.categoryId).toBe(catalogueCategoryId(1));
  });

  it("supprime les produits et catégories np- absents du nouveau push", () => {
    const first = applyCataloguePush(createSeedData(), makePayload(), NOW);
    const second = applyCataloguePush(
      first.data,
      makePayload({
        categories: [{ id: 1, nom: "Parapharmacie" }],
        produits: [
          {
            id: 101,
            nom: "Crème hydratante 50 ml",
            categorieId: 1,
            forme: "Crème",
            conditionnement: "Pot 50 ml",
          },
        ],
      }),
      NOW
    );
    expect(second.stats).toMatchObject({ products: 1, categories: 1, removed: 1, created: 0, updated: 1 });
    expect(second.data.products.some((p) => p.id === "np-102")).toBe(false);
    expect(second.data.categories.some((c) => c.id === catalogueCategoryId(2))).toBe(false);
    expect(second.data.categories.some((c) => c.id === DIVERS_CATEGORY_ID)).toBe(false);
    expect(second.data.products.filter((p) => !isCatalogueProduct(p))).toHaveLength(0);
    expect(second.data.categories.map((category) => category.id)).toEqual([catalogueCategoryId(1)]);
  });

  it("conserve les réglages admin d'un produit synchronisé", () => {
    const first = applyCataloguePush(createSeedData(), makePayload(), NOW);
    const customized = {
      ...first.data,
      products: first.data.products.map((product) =>
        product.id === "np-101"
          ? {
              ...product,
              slug: "creme-maison",
              description: "Texte rédigé par la pharmacie.",
              imageUrl: "/produits/creme-perso.jpg",
              imageAlt: "Crème en pot",
              published: false,
              featured: true,
              prescriptionRequired: true,
              demo: true,
            }
          : product
      ),
    };
    const second = applyCataloguePush(
      customized,
      makePayload({
        produits: [
          {
            id: 101,
            nom: "Crème hydratante intense 50 ml",
            categorieId: 1,
            dci: "",
            dosage: "",
            forme: "Crème",
            conditionnement: "Pot 50 ml",
          },
          {
            id: 102,
            nom: "Amoxicilline 500 mg",
            categorieId: 2,
            dci: "Amoxicilline",
            dosage: "500 mg",
            forme: "Gélule",
            conditionnement: "Boîte de 12",
          },
        ],
      }),
      NOW
    );
    const creme = second.data.products.find((product) => product.id === "np-101");
    expect(creme).toMatchObject({
      name: "Crème hydratante intense 50 ml",
      slug: "creme-maison",
      description: "Texte rédigé par la pharmacie.",
      imageUrl: "/produits/creme-perso.jpg",
      imageAlt: "Crème en pot",
      published: false,
      featured: true,
      prescriptionRequired: true,
      demo: true,
      createdAt: NOW,
    });
    expect(second.stats).toMatchObject({ created: 0, updated: 2, removed: 0 });
  });

  it("dédoublonne les identifiants répétés dans un même push", () => {
    const { data, stats } = applyCataloguePush(
      createSeedData(),
      makePayload({
        categories: [
          { id: 1, nom: "Parapharmacie" },
          { id: 1, nom: "Parapharmacie bis" },
        ],
        produits: [
          { id: 101, nom: "Crème hydratante", categorieId: 1 },
          { id: 101, nom: "Crème en double", categorieId: 1 },
        ],
      }),
      NOW
    );
    expect(stats.products).toBe(1);
    expect(stats.categories).toBe(1);
    expect(data.products.find((p) => p.id === "np-101")?.name).toBe("Crème hydratante");
  });
});

describe("résumé, troncature et validation du catalogue", () => {
  it("tronque proprement sans dépasser la limite", () => {
    expect(truncateText("  Crème   hydratante  ", 40)).toBe("Crème hydratante");
    const long = truncateText("Paracétamol comprimé pelliculé sécable boîte de 100", 30);
    expect(long.length).toBeLessThanOrEqual(30);
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/ …$/);
    expect(truncateText("a".repeat(50), 12)).toHaveLength(12);
  });

  it("compose un résumé DCI · dosage · forme · conditionnement", () => {
    expect(
      buildCatalogueSummary({
        dci: "Amoxicilline",
        dosage: "500 mg",
        forme: "Gélule",
        conditionnement: "Boîte de 12",
      })
    ).toBe("Amoxicilline · 500 mg · Gélule · Boîte de 12");
    expect(buildCatalogueSummary({})).toBe("");
    expect(buildCatalogueSummary({ forme: "  Crème ", dosage: "  " })).toBe("Crème");
  });

  it("accepte un payload valide et rejette tout champ prix ou inconnu", () => {
    const valid = cataloguePushSchema.safeParse(makePayload());
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.produits[0]).toMatchObject({
        id: 101,
        nom: "Crème hydratante 50 ml",
        categorieId: 1,
        dci: "",
        dosage: "",
        forme: "Crème",
        conditionnement: "Pot 50 ml",
      });
    }
    const withPrice = makePayload();
    expect(
      cataloguePushSchema.safeParse({
        ...withPrice,
        produits: [{ ...withPrice.produits[0], prix: 5000 }],
      }).success
    ).toBe(false);
    expect(
      cataloguePushSchema.safeParse({
        ...withPrice,
        produits: [{ ...withPrice.produits[0], categorieId: undefined, stock: 3 }],
      }).success
    ).toBe(false);
    expect(cataloguePushSchema.safeParse({ ...withPrice, branche: { code: "  " } }).success).toBe(false);
    expect(cataloguePushSchema.safeParse({ ...withPrice, produits: [] , extra: true }).success).toBe(false);
  });

  it("construit les métadonnées de synchronisation", () => {
    const push = makePayload();
    const { stats } = applyCataloguePush(createSeedData(), push, NOW);
    expect(buildCatalogueMeta(push, stats, NOW)).toEqual({
      brancheCode: "BLF01",
      brancheNom: "BELLA LAND & F PHARMA",
      syncedAt: NOW,
      productCount: 2,
      categoryCount: 2,
      publishedCount: 1,
    });
  });
});
