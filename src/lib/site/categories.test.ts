// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  CANONICAL_CATEGORIES,
  foldCategoryName,
  normalizeCatalogueCategories,
  resolveCanonicalCategory,
  resolveProductCategoryOverride,
} from "./categories";

describe("référentiel des rayons", () => {
  it("normalise les noms (casse, accents, ponctuation)", () => {
    expect(foldCategoryName("Douleur & Fièvre")).toBe("douleur fievre");
    expect(foldCategoryName("ANTI-INFLAMMATOIRE")).toBe("anti inflammatoire");
    expect(foldCategoryName("Pédiatrie & Sirops")).toBe("pediatrie sirops");
    expect(foldCategoryName("  COMPLEMENT   ALIMENTAIRE ")).toBe("complement alimentaire");
  });

  it("rapproche les doublons du catalogue Bella des rayons canoniques", () => {
    const expectations: [string, string][] = [
      ["ANTALGIQUE", "douleur-fievre"],
      ["ANTI-INFLAMMATOIRE", "douleur-fievre"],
      ["Douleur & Fièvre", "douleur-fievre"],
      ["ANTIPALUDIQUE", "antipaludeens"],
      ["Antipaludéens", "antipaludeens"],
      ["GASTRO", "gastro-digestion"],
      ["ANTISPASMODIQUE", "gastro-digestion"],
      ["Gastro & Digestion", "gastro-digestion"],
      ["SIROP", "toux-rhume-orl"],
      ["Toux & Rhume", "toux-rhume-orl"],
      ["ORL", "toux-rhume-orl"],
      ["Pédiatrie & Sirops", "toux-rhume-orl"],
      ["VITAMINE", "vitamines-complements"],
      ["Vitamines", "vitamines-complements"],
      ["COMPLEMENT ALIMENTAIRE", "vitamines-complements"],
      ["FER", "vitamines-complements"],
      ["CONTRACEPTION", "contraception-sexualite"],
      ["SEXUALITE", "contraception-sexualite"],
      ["DIABETE", "tension-diabete"],
      ["Tension & Diabète", "tension-diabete"],
      ["CARDIO", "tension-diabete"],
      ["ANTIFONGIQUE", "antifongiques-soins-intimes"],
      ["Gouttes & Pommades", "antifongiques-soins-intimes"],
      ["GYNECOLOGIE", "gynecologie-maternite"],
      ["Maternité & Hygiène", "gynecologie-maternite"],
      ["VERMIFUGE", "vermifuges"],
      ["Autres", "autres"],
      ["Autres produits", "autres"],
      ["ANTIBIOTIQUE", "antibiotiques"],
      ["Antibiotiques", "antibiotiques"],
    ];
    for (const [source, slug] of expectations) {
      expect(resolveCanonicalCategory(source)?.slug, source).toBe(slug);
    }
    expect(resolveCanonicalCategory("Parapharmacie")).toBeNull();
    expect(resolveCanonicalCategory("Cosmétique")).toBeNull();
  });

  it("définit un rayon canonique unique par identifiant et par slug", () => {
    const ids = CANONICAL_CATEGORIES.map((category) => category.id);
    const slugs = CANONICAL_CATEGORIES.map((category) => category.slug);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("identifie les produits réglementés et les vermifuges pédiatriques", () => {
    expect(resolveProductCategoryOverride("AUGMENTIN SIROP ENFANT 100 MG/ML 60 ML")?.id).toBe("np-cat-3");
    expect(resolveProductCategoryOverride("BACTRIM SUSPENSION PÉDIATRIQUE 100 ML")?.id).toBe("np-cat-3");
    expect(resolveProductCategoryOverride("PLAZI SIROP (AZYTHROMYCINE) 200MG/5ML")?.id).toBe("np-cat-3");
    expect(resolveProductCategoryOverride("VERMOX (MEBENDAZOLE) SUSPENSION 30 ML")?.id).toBe("np-cat-27");
    expect(resolveProductCategoryOverride("ZENTEL (ALBENDAZOLE) SUSPENSION 400 MG 10 ML")?.id).toBe("np-cat-27");
    expect(resolveProductCategoryOverride("KIDA PLUS 200 MG/1.5MG (ALBENDAZOLE, IVERMECTINE) CPR")?.id).toBe(
      "np-cat-27"
    );
    expect(resolveProductCategoryOverride("PARACETAMOL 500MG CES")).toBeNull();
  });
});

describe("normalizeCatalogueCategories", () => {
  const category = (id: string, slug: string, name: string, allowedOnSite = true) => ({
    id,
    slug,
    name,
    description: "",
    allowedOnSite,
  });

  it("fusionne les catégories en double, verrouille les antibiotiques et déplace les produits", () => {
    const data = {
      categories: [
        category("np-cat-19", "antalgique", "ANTALGIQUE"),
        category("np-cat-1", "douleur-fievre", "Douleur & Fièvre"),
        category("np-cat-4", "pediatrie-sirops", "Pédiatrie & Sirops"),
        category("np-cat-3", "antibiotiques-2", "Antibiotiques", false),
        category("np-cat-17", "antibiotique", "ANTIBIOTIQUE", false),
        category("np-divers", "autres-produits", "Autres produits"),
        category("cat-manuelle", "cosmetique", "Cosmétique"),
      ],
      products: [
        { id: "p1", name: "PANADOL 500MG CES", categoryId: "np-cat-19", published: true },
        { id: "p2", name: "PARACETAMOL 500MG CES", categoryId: "np-cat-1", published: true },
        { id: "p3", name: "AUGMENTIN SIROP ENFANT 100 MG/ML 60 ML", categoryId: "np-cat-4", published: true },
        { id: "p4", name: "VERMOX (MEBENDAZOLE) SUSPENSION 30 ML", categoryId: "np-cat-4", published: true },
        { id: "p5", name: "AMOXICILLINE 500 MG", categoryId: "np-cat-17", published: false },
        { id: "p6", name: "PLAZI SIROP (AZYTHROMYCINE) 200MG/5ML", categoryId: "np-divers", published: true },
        { id: "p7", name: "Crème hydratante", categoryId: "cat-manuelle", published: true },
      ],
    };

    const result = normalizeCatalogueCategories(data);
    expect(result.changed).toBe(true);

    const ids = result.categories.map((item) => item.id);
    // np-divers ne contenait que PLAZI (déplacé vers Antibiotiques) : le rayon
    // « Autres produits » vide disparaît, le rayon canonique « Autres » n'est pas créé.
    expect(ids).toEqual(["cat-manuelle", "np-cat-1", "np-cat-27", "np-cat-3"]);

    const antibiotiques = result.categories.find((item) => item.id === "np-cat-3");
    expect(antibiotiques).toMatchObject({
      slug: "antibiotiques",
      name: "Antibiotiques",
      allowedOnSite: false,
    });
    const douleur = result.categories.find((item) => item.id === "np-cat-1");
    expect(douleur).toMatchObject({ slug: "douleur-fievre", name: "Douleur & Fièvre", allowedOnSite: true });
    expect(douleur?.description).not.toBe("");

    const byId = Object.fromEntries(result.products.map((product) => [product.id, product]));
    expect(byId.p1).toMatchObject({ categoryId: "np-cat-1" });
    expect(byId.p2).toMatchObject({ categoryId: "np-cat-1" });
    expect(byId.p3).toMatchObject({ categoryId: "np-cat-3", published: false });
    expect(byId.p4).toMatchObject({ categoryId: "np-cat-27", published: true });
    expect(byId.p5).toMatchObject({ categoryId: "np-cat-3", published: false });
    expect(byId.p6).toMatchObject({ categoryId: "np-cat-3", published: false });
    expect(byId.p7).toMatchObject({ categoryId: "cat-manuelle" });

    // Idempotent : une seconde passe ne change plus rien.
    const again = normalizeCatalogueCategories({
      categories: result.categories,
      products: result.products,
    });
    expect(again.changed).toBe(false);
    expect(again.categories).toEqual(result.categories);
    expect(again.products).toEqual(result.products);
  });

  it("ne touche pas à un catalogue déjà propre (catégories manuelles du seed)", () => {
    const data = {
      categories: [category("cat-diagnostic", "diagnostic", "Diagnostic & mesure")],
      products: [{ id: "prod-1", name: "Tensiomètre", categoryId: "cat-diagnostic", published: true }],
    };
    const result = normalizeCatalogueCategories(data);
    expect(result.changed).toBe(false);
    expect(result.categories).toEqual(data.categories);
    expect(result.products).toEqual(data.products);
  });
});
