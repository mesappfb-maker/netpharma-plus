/**
 * Référentiel des rayons du site.
 *
 * Le catalogue NetPharma+ contient des catégories en double ou mal nommées
 * (ANTALGIQUE / Douleur & Fièvre, SIROP / Toux & Rhume / ORL, etc.).
 * Ce module les rapproche de rayons canoniques lisibles, fusionne les doublons
 * et verrouille les catégories réglementées (antibiotiques).
 *
 * Module volontairement sans dépendance : il est utilisable côté serveur,
 * dans les tests et dans les scripts de maintenance du KV.
 */

export interface CanonicalCategory {
  id: string;
  slug: string;
  name: string;
  description: string;
  allowedOnSite: boolean;
  /** Noms sources reconnus (comparés sans casse, accents ni ponctuation). */
  aliases: readonly string[];
}

export interface CategoryRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  allowedOnSite: boolean;
}

export interface CategoryProductRecord {
  id: string;
  name: string;
  categoryId: string;
  published?: boolean;
}

const ANTIBIOTICS_ID = "np-cat-3";
const VERMIFUGES_ID = "np-cat-27";

/** Ordre d'affichage des rayons sur le site (rayons cachés en dernier). */
export const CANONICAL_CATEGORIES: readonly CanonicalCategory[] = [
  {
    id: "np-cat-1",
    slug: "douleur-fievre",
    name: "Douleur & Fièvre",
    description: "Antalgiques, antipyrétiques et anti-inflammatoires pour soulager la douleur et la fièvre.",
    allowedOnSite: true,
    aliases: ["douleur fievre", "douleur", "antalgique", "antalgiques", "anti inflammatoire", "anti inflammatoires"],
  },
  {
    id: "np-cat-6",
    slug: "toux-rhume-orl",
    name: "Toux, Rhume & ORL",
    description: "Sirops, pastilles, sprays nasaux et solutions contre la toux, le rhume et les maux de gorge.",
    allowedOnSite: true,
    aliases: ["toux rhume", "toux rhume orl", "sirop", "sirops", "orl", "pediatrie sirops", "pediatrie et sirops"],
  },
  {
    id: "np-cat-5",
    slug: "gastro-digestion",
    name: "Gastro & Digestion",
    description: "Anti-acides, antispasmodiques et confort digestif.",
    allowedOnSite: true,
    aliases: ["gastro digestion", "gastro", "antispasmodique", "antispasmodiques", "digestion"],
  },
  {
    id: "np-cat-2",
    slug: "antipaludeens",
    name: "Antipaludéens",
    description: "Traitements et essentielles contre le paludisme.",
    allowedOnSite: true,
    aliases: ["antipaludeens", "antipaludeen", "antipaludique", "antipaludiques", "paludisme"],
  },
  {
    id: "np-cat-7",
    slug: "vitamines-complements",
    name: "Vitamines & Compléments",
    description: "Vitamines, minéraux, fer et compléments alimentaires.",
    allowedOnSite: true,
    aliases: ["vitamines", "vitamine", "vitamines complements", "complement alimentaire", "complements alimentaires", "fer"],
  },
  {
    id: "np-cat-8",
    slug: "tension-diabete",
    name: "Tension & Diabète",
    description: "Traitements de l'hypertension, du diabète et santé cardiovasculaire.",
    allowedOnSite: true,
    aliases: ["tension diabete", "diabete", "cardio", "cardiologie", "cardiovasculaire"],
  },
  {
    id: "np-cat-46",
    slug: "contraception-sexualite",
    name: "Contraception & Sexualité",
    description: "Contraception, préservatifs et soins intimes.",
    allowedOnSite: true,
    aliases: ["contraception sexualite", "contraception", "sexualite"],
  },
  {
    id: "np-cat-39",
    slug: "gynecologie-maternite",
    name: "Gynécologie & Maternité",
    description: "Soins gynécologiques, grossesse et maternité.",
    allowedOnSite: true,
    aliases: ["gynecologie maternite", "gynecologie", "maternite hygiene", "maternite et hygiene", "maternite"],
  },
  {
    id: "np-cat-38",
    slug: "antifongiques-soins-intimes",
    name: "Antifongiques & Soins intimes",
    description: "Crèmes, poudres et soins contre les mycoses et les irritations intimes.",
    allowedOnSite: true,
    aliases: ["antifongiques soins intimes", "antifongique", "antifongiques", "gouttes pommades", "gouttes et pommades"],
  },
  {
    id: "np-cat-24",
    slug: "antihistaminiques",
    name: "Antihistaminiques",
    description: "Traitement des allergies et des démangeaisons.",
    allowedOnSite: true,
    aliases: ["antihistaminique", "antihistaminiques", "allergie", "allergies"],
  },
  {
    id: "np-cat-21",
    slug: "dermatologie",
    name: "Dermatologie",
    description: "Soins de la peau, crèmes et baumes.",
    allowedOnSite: true,
    aliases: ["dermatologie"],
  },
  {
    id: "np-cat-41",
    slug: "hygiene",
    name: "Hygiène",
    description: "Hygiène du corps et soins quotidiens.",
    allowedOnSite: true,
    aliases: ["hygiene"],
  },
  {
    id: "np-cat-9",
    slug: "soins-materiel",
    name: "Soins & Matériel",
    description: "Matériel de soin et accessoires du quotidien.",
    allowedOnSite: true,
    aliases: ["soins materiel", "soins et materiel", "materiel", "materiel de soin"],
  },
  {
    id: VERMIFUGES_ID,
    slug: "vermifuges",
    name: "Vermifuges",
    description: "Traitements contre les vers intestinaux.",
    allowedOnSite: true,
    aliases: ["vermifuge", "vermifuges", "antiparasitaire", "antiparasitaires"],
  },
  {
    id: "np-cat-33",
    slug: "neurologie",
    name: "Neurologie",
    description: "Douleurs neuropathiques et santé du système nerveux.",
    allowedOnSite: true,
    aliases: ["neurologie"],
  },
  {
    id: "np-cat-12",
    slug: "autres",
    name: "Autres",
    description: "Produits de santé qui ne rentrent pas dans les autres rayons.",
    allowedOnSite: true,
    aliases: ["autres", "autres produits", "divers"],
  },
  {
    id: ANTIBIOTICS_ID,
    slug: "antibiotiques",
    name: "Antibiotiques",
    description: "Médicaments réglementés : jamais publiés en ligne, délivrance au comptoir.",
    allowedOnSite: false,
    aliases: ["antibiotique", "antibiotiques"],
  },
] as const;

const CANONICAL_BY_SLUG = new Map(CANONICAL_CATEGORIES.map((category) => [category.slug, category]));
const CANONICAL_BY_ID = new Map(CANONICAL_CATEGORIES.map((category) => [category.id, category]));
const ALIAS_TO_SLUG = new Map<string, string>();
for (const category of CANONICAL_CATEGORIES) {
  ALIAS_TO_SLUG.set(foldCategoryName(category.name), category.slug);
  for (const alias of category.aliases) ALIAS_TO_SLUG.set(foldCategoryName(alias), category.slug);
}

/** Normalise un nom de catégorie : minuscules, sans accents ni ponctuation. */
export function foldCategoryName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function canonicalCategoryBySlug(slug: string): CanonicalCategory | null {
  return CANONICAL_BY_SLUG.get(slug) ?? null;
}

export function canonicalCategoryById(id: string): CanonicalCategory | null {
  return CANONICAL_BY_ID.get(id) ?? null;
}

/** Retrouve le rayon canonique correspondant à un nom source (ou null si inconnu). */
export function resolveCanonicalCategory(name: string): CanonicalCategory | null {
  const slug = ALIAS_TO_SLUG.get(foldCategoryName(name));
  return slug ? CANONICAL_BY_SLUG.get(slug) ?? null : null;
}

export function isCatalogueCategoryId(id: string): boolean {
  return id.startsWith("np-cat-") || id === "np-divers";
}

/**
 * Antibiotiques oraux / injectables : ne doivent jamais apparaître en ligne,
 * même si le catalogue source les a rangés dans un rayon public par erreur.
 */
const REGULATED_PRODUCT_PATTERN =
  /augmentin|bactrim|plazi|amoxicill|azithromyc|azythromyc|clavulan|ampicill|penicill|cefixim|cefpodoxim|cefuroxim|ceftriax|cefotaxim|ceftazidim|cephalospor|ciproflox|ofloxacin|levofloxacin|moxifloxacin|metronidaz|tinidazol|secnidazol|ornidazol|doxycycl|tetracycl|erythromyc|clarithromyc|spiramyc|josamyc|roxithromyc|gentamic|amikacin|vancomyc|clindamyc|sulfamethox|cotrimox|trimethoprim|chloramphenicol|fosfomyc|nitrofurantoin|colistin|rifampicin|isoniazid|ethambutol|pyrazinamid|linezolid|meropenem|imipenem|aztreonam|piperacill|tazobactam|pristinamyc/i;

/** Vermifuges parfois éparpillés dans « Autres » ou « Pédiatrie & Sirops ». */
const VERMIFUGE_PRODUCT_PATTERN = /vermox|zentel|helmintox|kida plus|albendazole|mebendazole|pyrantel/i;

/** Rayon imposé par le nom du produit (réglementation ou rangement), sinon null. */
export function resolveProductCategoryOverride(name: string): CanonicalCategory | null {
  if (REGULATED_PRODUCT_PATTERN.test(name)) {
    return CANONICAL_BY_ID.get(ANTIBIOTICS_ID) ?? null;
  }
  if (VERMIFUGE_PRODUCT_PATTERN.test(name)) {
    return CANONICAL_BY_ID.get(VERMIFUGES_ID) ?? null;
  }
  return null;
}

export interface NormalizedCatalogue<
  C extends CategoryRecord = CategoryRecord,
  P extends CategoryProductRecord = CategoryProductRecord,
> {
  categories: C[];
  products: P[];
  changed: boolean;
}

function canonicalToCategory<C extends CategoryRecord>(
  canonical: CanonicalCategory,
  slug: string,
  description: string
): C {
  return {
    id: canonical.id,
    slug,
    name: canonical.name,
    description: description || canonical.description,
    allowedOnSite: canonical.allowedOnSite,
  } as C;
}

/**
 * Applique le référentiel à un catalogue déjà stocké : fusionne les rayons en
 * double, renomme proprement, retire les rayons vides et redirige les produits
 * réglementés vers le rayon caché « Antibiotiques ».
 * Les catégories manuelles (hors préfixe np-) ne sont jamais modifiées.
 */
export function normalizeCatalogueCategories<
  C extends CategoryRecord,
  P extends CategoryProductRecord,
>(data: { categories: C[]; products: P[] }): NormalizedCatalogue<C, P> {
  const categoryById = new Map(data.categories.map((category) => [category.id, category]));
  const products: P[] = data.products.map((product) => {
    const current = categoryById.get(product.categoryId);
    const override = resolveProductCategoryOverride(product.name);
    let target: CanonicalCategory | null = null;
    if (override) {
      target = override;
    } else if (current && isCatalogueCategoryId(current.id)) {
      target = CANONICAL_BY_ID.get(current.id) ?? resolveCanonicalCategory(current.name);
    }
    if (!target) return product;

    const hidden = target.allowedOnSite === false;
    const nextCategoryId = target.id;
    const nextPublished = hidden && product.published === true ? false : product.published;
    if (nextCategoryId === product.categoryId && nextPublished === product.published) return product;
    const next: P = { ...product, categoryId: nextCategoryId };
    if (nextPublished !== undefined) next.published = nextPublished;
    return next;
  });

  const usedCategoryIds = new Set(products.map((product) => product.categoryId));
  const usedSlugs = new Set<string>();
  const categories: C[] = [];

  // 1. Catégories manuelles conservées telles quelles.
  for (const category of data.categories) {
    if (isCatalogueCategoryId(category.id)) continue;
    categories.push(category);
    usedSlugs.add(category.slug);
  }

  // 2. Rayons canoniques utilisés, dans l'ordre d'affichage défini.
  for (const canonical of CANONICAL_CATEGORIES) {
    if (!usedCategoryIds.has(canonical.id)) continue;
    let description = "";
    for (const category of data.categories) {
      if (
        category.id === canonical.id ||
        (isCatalogueCategoryId(category.id) && resolveCanonicalCategory(category.name)?.id === canonical.id)
      ) {
        if (category.description) {
          description = category.description;
          break;
        }
      }
    }
    let slug = canonical.slug;
    if (usedSlugs.has(slug)) {
      let suffix = 2;
      while (usedSlugs.has(`${canonical.slug}-${suffix}`)) suffix += 1;
      slug = `${canonical.slug}-${suffix}`;
    }
    usedSlugs.add(slug);
    categories.push(canonicalToCategory<C>(canonical, slug, description));
  }

  // 3. Catégories catalogue inconnues du référentiel mais encore utilisées.
  for (const category of data.categories) {
    if (!isCatalogueCategoryId(category.id)) continue;
    if (CANONICAL_BY_ID.has(category.id)) continue;
    if (!usedCategoryIds.has(category.id)) continue;
    if (categories.some((item) => item.id === category.id)) continue;
    categories.push(category);
  }

  const changed =
    JSON.stringify(categories) !== JSON.stringify(data.categories) ||
    JSON.stringify(products) !== JSON.stringify(data.products);

  return { categories, products, changed };
}
