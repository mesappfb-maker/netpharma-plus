import type { SiteCategory, SiteData, SiteProduct } from "./types";

export function isCategoryAllowed(category: SiteCategory | undefined): boolean {
  return Boolean(category && category.allowedOnSite === true);
}

export function categoryById(data: SiteData, categoryId: string): SiteCategory | undefined {
  return data.categories.find((category) => category.id === categoryId);
}

export function isPublicProduct(
  product: SiteProduct,
  categories: readonly SiteCategory[]
): boolean {
  if (!product.published) return false;
  const category = categories.find((item) => item.id === product.categoryId);
  return isCategoryAllowed(category);
}

export function getPublicProducts(data: SiteData): SiteProduct[] {
  return data.products.filter((product) => isPublicProduct(product, data.categories));
}

export function getFeaturedProducts(data: SiteData, limit = 6): SiteProduct[] {
  return getPublicProducts(data)
    .filter((product) => {
      if (!product.featured) return false;
      const category = data.categories.find((item) => item.id === product.categoryId);
      return category?.hidden !== true;
    })
    .slice(0, limit);
}

export function getPublicProductBySlug(data: SiteData, slug: string): SiteProduct | null {
  return getPublicProducts(data).find((product) => product.slug === slug) ?? null;
}

export function getRelatedProducts(data: SiteData, product: SiteProduct, limit = 3): SiteProduct[] {
  return getPublicProducts(data)
    .filter((item) => item.categoryId === product.categoryId && item.id !== product.id)
    .slice(0, limit);
}

/** Catégorie visible dans les menus, rayons et listes (hors catégories « recherche uniquement »). */
export function isCategoryInMenu(category: SiteCategory | undefined): boolean {
  return isCategoryAllowed(category) && category?.hidden !== true;
}

export function getPublicCategories(data: SiteData): SiteCategory[] {
  const products = getPublicProducts(data);
  return data.categories.filter(
    (category) =>
      isCategoryInMenu(category) && products.some((product) => product.categoryId === category.id)
  );
}

export function countPublicProductsByCategory(data: SiteData): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const product of getPublicProducts(data)) {
    const category = data.categories.find((item) => item.id === product.categoryId);
    if (!isCategoryInMenu(category)) continue;
    counts[product.categoryId] = (counts[product.categoryId] ?? 0) + 1;
  }
  return counts;
}

export function filterPublicProducts(
  data: SiteData,
  options: { categorySlug?: string; query?: string }
): SiteProduct[] {
  const category = options.categorySlug
    ? data.categories.find((item) => item.slug === options.categorySlug && isCategoryAllowed(item))
    : undefined;
  const query = options.query?.trim().toLocaleLowerCase("fr") ?? "";

  return getPublicProducts(data).filter((product) => {
    if (options.categorySlug && (!category || product.categoryId !== category.id)) return false;
    if (!query && !options.categorySlug) {
      // Catégorie masquée des menus : ses produits ne s'affichent que via la recherche
      // ou un lien direct vers son rayon.
      const productCategory = data.categories.find((item) => item.id === product.categoryId);
      if (productCategory?.hidden === true) return false;
    }
    if (!query) return true;
    const haystack = `${product.name} ${product.summary} ${product.description}`.toLocaleLowerCase("fr");
    return haystack.includes(query);
  });
}

const REGULATED_CATEGORY_PATTERN = /medicament|antibioti|psychotrop|psycotrop|pychotrop|stupefiant|opio[iï]de/;

function foldText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Catégories réglementées : jamais publiables sur le site, verrouillage non contournable. */
export function isRegulatedCategory(category: Pick<SiteCategory, "slug" | "name">): boolean {
  return REGULATED_CATEGORY_PATTERN.test(foldText(`${category.slug} ${category.name}`));
}

export function slugify(input: string): string {
  const base = input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "produit";
}

export function uniqueSlug(base: string, existing: readonly string[]): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}
