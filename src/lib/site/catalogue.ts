import {
  canonicalCategoryById,
  resolveCanonicalCategory,
  resolveProductCategoryOverride,
} from "./categories";
import type { CanonicalCategory } from "./categories";
import { isCategoryAllowed, isRegulatedCategory, slugify, uniqueSlug } from "./rules";
import { SEED_CATEGORY_PREFIX, SEED_PRODUCT_IDS } from "./seed";
import type {
  CatalogueMeta,
  CataloguePush,
  SiteCategory,
  SiteData,
  SiteProduct,
} from "./types";

export const DEFAULT_CATALOGUE_IMAGE = "/produits/visuel-pharma.svg";
export const NP_PRODUCT_PREFIX = "np-";
export const NP_CATEGORY_PREFIX = "np-cat-";
export const DIVERS_CATEGORY_ID = "np-cat-12";
export const DIVERS_CATEGORY_NAME = "Autres";

export interface CatalogueApplyStats {
  brancheCode: string;
  products: number;
  categories: number;
  published: number;
  created: number;
  updated: number;
  removed: number;
}

export interface CatalogueApplyResult {
  data: SiteData;
  stats: CatalogueApplyStats;
}

function refKey(ref: number | string): string {
  return String(ref);
}

function squish(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Tronque proprement (fin de mot si possible) avec une longueur garantie ≤ max. */
export function truncateText(value: string, max: number): string {
  const text = squish(value);
  if (text.length <= max) return text;
  const room = Math.max(1, max - 1);
  let cut = text.slice(0, room);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > Math.floor(room * 0.5)) cut = cut.slice(0, lastSpace);
  cut = cut.replace(/[\s,;:·.-]+$/u, "");
  return `${cut || text.slice(0, room)}…`;
}

export function buildCatalogueSummary(product: {
  dci?: string;
  dosage?: string;
  forme?: string;
  conditionnement?: string;
}): string {
  return truncateText(
    [product.dci, product.dosage, product.forme, product.conditionnement]
      .map((part) => squish(part ?? ""))
      .filter(Boolean)
      .join(" · "),
    180
  );
}

export function isCatalogueProduct(product: Pick<SiteProduct, "id">): boolean {
  return product.id.startsWith(NP_PRODUCT_PREFIX);
}

export function catalogueProductId(ref: number | string): string {
  return `${NP_PRODUCT_PREFIX}${refKey(ref)}`;
}

export function catalogueCategoryId(ref: number | string): string {
  return `${NP_CATEGORY_PREFIX}${refKey(ref)}`;
}

function categorySlugBase(name: string): string {
  return slugify(name).slice(0, 40).replace(/-+$/g, "") || "categorie";
}

function productSlugBase(name: string): string {
  return slugify(name).slice(0, 60).replace(/-+$/g, "") || "produit";
}

/**
 * Applique un catalogue poussé par NetPharma+ (une branche = un site).
 * Les produits saisis à la main dans l'admin ne sont jamais modifiés ni supprimés.
 * Au premier push réel, les produits d'exemple du seed (encore marqués demo) et
 * leurs catégories devenues orphelines sont retirés pour laisser place au vrai catalogue.
 * Les produits venant de NetPharma+ (préfixe np-) sont synchronisés à l'identique :
 * nom, accroche, conditionnement, catégorie. Le reste (publication, mise en avant,
 * ordonnance, visuel, description) appartient à l'admin du site.
 */
export function applyCataloguePush(
  data: SiteData,
  payload: CataloguePush,
  nowIso: string
): CatalogueApplyResult {
  const categories: SiteCategory[] = data.categories.map((category) => ({ ...category }));
  const pushedCategoryIds = new Map<string, string>();
  const incomingCategoryIds = new Set<string>();

  /** Enregistre (ou met à jour) un rayon canonique dans le catalogue du site. */
  const ensureCanonicalCategory = (canonical: CanonicalCategory): void => {
    incomingCategoryIds.add(canonical.id);
    const existing = categories.find((category) => category.id === canonical.id);
    const regulated = isRegulatedCategory({ slug: canonical.slug, name: canonical.name });
    const allowed = canonical.allowedOnSite && !regulated;
    // Les catégories d'exemple du seed sont purgées au premier push : elles ne
    // doivent pas réserver le slug d'un rayon canonique.
    const slugTaken = (excludeId?: string) =>
      categories.some(
        (category) =>
          category.id !== excludeId &&
          !category.id.startsWith(SEED_CATEGORY_PREFIX) &&
          category.slug === canonical.slug
      );
    if (!existing) {
      const slug = slugTaken()
        ? uniqueSlug(canonical.slug, categories.map((category) => category.slug))
        : canonical.slug;
      categories.push({
        id: canonical.id,
        slug,
        name: canonical.name,
        description: canonical.description,
        allowedOnSite: allowed,
      });
      return;
    }
    const slugTakenByOther = slugTaken(canonical.id);
    existing.name = canonical.name;
    if (!slugTakenByOther) existing.slug = canonical.slug;
    if (!existing.description) existing.description = canonical.description;
    existing.allowedOnSite = allowed ? existing.allowedOnSite : false;
  };

  for (const incoming of payload.categories) {
    const key = refKey(incoming.id);
    if (pushedCategoryIds.has(key)) continue;
    const name = truncateText(incoming.nom, 60);
    const canonical = resolveCanonicalCategory(name);
    if (canonical) {
      pushedCategoryIds.set(key, canonical.id);
      ensureCanonicalCategory(canonical);
      continue;
    }
    const id = catalogueCategoryId(incoming.id);
    pushedCategoryIds.set(key, id);
    incomingCategoryIds.add(id);
    const regulated = isRegulatedCategory({ slug: categorySlugBase(name), name });
    const existing = categories.find((category) => category.id === id);
    if (existing) {
      existing.name = name;
      if (regulated) existing.allowedOnSite = false;
    } else {
      const slug = uniqueSlug(
        categorySlugBase(name),
        categories.map((category) => category.slug)
      );
      categories.push({
        id,
        slug,
        name,
        description: "",
        allowedOnSite: !regulated,
      });
    }
  }

  interface PreparedProduct {
    id: string;
    name: string;
    summary: string;
    unit: string;
    categoryId: string;
  }
  const prepared: PreparedProduct[] = [];
  const seenProductIds = new Set<string>();

  for (const incoming of payload.produits) {
    const id = catalogueProductId(incoming.id);
    if (seenProductIds.has(id)) continue;
    seenProductIds.add(id);
    const name = truncateText(incoming.nom, 90);
    const categoryKey = incoming.categorieId == null ? null : refKey(incoming.categorieId);
    let categoryId = categoryKey !== null ? pushedCategoryIds.get(categoryKey) ?? null : null;
    // Un produit réglementé (antibiotique) ou un vermifuge pédiatrique est
    // toujours rangé dans son rayon dédié, quelle que soit la catégorie source.
    const override = resolveProductCategoryOverride(name);
    if (override) {
      ensureCanonicalCategory(override);
      categoryId = override.id;
    }
    if (!categoryId) {
      const autres = canonicalCategoryById(DIVERS_CATEGORY_ID);
      if (autres) ensureCanonicalCategory(autres);
      categoryId = DIVERS_CATEGORY_ID;
    }
    prepared.push({
      id,
      name,
      summary: buildCatalogueSummary(incoming),
      unit: truncateText(incoming.conditionnement ?? "", 60),
      categoryId,
    });
  }

  const keptCategories = categories.filter((category) => {
    if (category.id.startsWith(NP_CATEGORY_PREFIX) && !incomingCategoryIds.has(category.id)) return false;
    return true;
  });

  const categoryById = new Map(keptCategories.map((category) => [category.id, category]));
  const existingById = new Map(data.products.map((product) => [product.id, product]));
  const usedSlugs = data.products.map((product) => product.slug);

  const purgeDemo = prepared.length > 0;
  const manualProducts = data.products.filter(
    (product) =>
      !isCatalogueProduct(product) &&
      !(purgeDemo && product.demo && SEED_PRODUCT_IDS.has(product.id))
  );
  const syncedExisting: SiteProduct[] = [];
  const createdProducts: SiteProduct[] = [];
  let created = 0;
  let updated = 0;

  for (const item of prepared) {
    const existing = existingById.get(item.id);
    if (existing) {
      const keepCustomImage = existing.imageUrl && existing.imageUrl !== DEFAULT_CATALOGUE_IMAGE;
      const targetCategory = categoryById.get(item.categoryId);
      const categoryAllowed = isCategoryAllowed(targetCategory);
      syncedExisting.push({
        ...existing,
        name: item.name,
        summary: item.summary,
        unit: item.unit,
        categoryId: item.categoryId,
        published: categoryAllowed ? existing.published : false,
        imageUrl: keepCustomImage ? existing.imageUrl : DEFAULT_CATALOGUE_IMAGE,
      });
      updated += 1;
      continue;
    }
    const slug = uniqueSlug(productSlugBase(item.name), usedSlugs);
    usedSlugs.push(slug);
    const category = categoryById.get(item.categoryId);
    createdProducts.push({
      id: item.id,
      slug,
      name: item.name,
      categoryId: item.categoryId,
      summary: item.summary,
      description: "",
      unit: item.unit,
      imageUrl: DEFAULT_CATALOGUE_IMAGE,
      imageAlt: item.name,
      published: isCategoryAllowed(category) && !isRegulatedCategory(category ?? { slug: "", name: "" }),
      featured: false,
      prescriptionRequired: false,
      demo: false,
      createdAt: nowIso,
    });
    created += 1;
  }

  const products = [...manualProducts, ...syncedExisting, ...createdProducts];
  const removed = data.products.filter(
    (product) => isCatalogueProduct(product) && !seenProductIds.has(product.id)
  ).length;

  const referencedCategoryIds = new Set(products.map((product) => product.categoryId));
  const finalCategories = keptCategories.filter((category) => {
    if (!purgeDemo) return true;
    if (category.id.startsWith(SEED_CATEGORY_PREFIX) && !referencedCategoryIds.has(category.id)) {
      return false;
    }
    return true;
  });
  const finalCategoryById = new Map(finalCategories.map((category) => [category.id, category]));

  const pushedIds = new Set(prepared.map((item) => item.id));
  const npProducts = products.filter((product) => pushedIds.has(product.id));
  const published = npProducts.filter((product) => isCategoryAllowed(finalCategoryById.get(product.categoryId)) && product.published).length;
  const npCategories = finalCategories.filter(
    (category) => category.id.startsWith(NP_CATEGORY_PREFIX) || category.id === DIVERS_CATEGORY_ID
  ).length;

  const nextData: SiteData = {
    ...data,
    categories: finalCategories,
    products,
  };

  return {
    data: nextData,
    stats: {
      brancheCode: payload.branche.code,
      products: npProducts.length,
      categories: npCategories,
      published,
      created,
      updated,
      removed,
    },
  };
}

export function buildCatalogueMeta(
  payload: CataloguePush,
  stats: CatalogueApplyStats,
  syncedAt: string
): CatalogueMeta {
  return {
    brancheCode: stats.brancheCode,
    brancheNom: payload.branche.nom ?? "",
    syncedAt,
    productCount: stats.products,
    categoryCount: stats.categories,
    publishedCount: stats.published,
  };
}
