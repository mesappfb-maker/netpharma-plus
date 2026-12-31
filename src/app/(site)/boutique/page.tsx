import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { MobileCategoryMenu } from "@/components/MobileCategoryMenu";
import { ProductCard } from "@/components/ProductCard";
import { SortSelect } from "@/components/SortSelect";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/icons";
import {
  categoryById,
  countPublicProductsByCategory,
  filterPublicProducts,
  getPublicCategories,
} from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Boutique",
  description:
    "Parapharmacie, cosmétique, hygiène, bébé, compléments et matériel de soin. Aucun prix public : sélectionnez vos produits et recevez une réponse privée.",
};

const PAGE_SIZE = 24;

const SORT_OPTIONS = [
  { value: "pertinence", label: "Pertinence" },
  { value: "nom-asc", label: "Nom (A → Z)" },
  { value: "nom-desc", label: "Nom (Z → A)" },
] as const;

function pageItems(current: number, total: number): (number | "gap")[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const wanted = new Set<number>([1, total, current - 1, current, current + 1]);
  const pages = [...wanted].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
  const items: (number | "gap")[] = [];
  let previous = 0;
  for (const page of pages) {
    if (page - previous > 1) items.push("gap");
    items.push(page);
    previous = page;
  }
  return items;
}

export default async function BoutiquePage({
  searchParams,
}: {
  searchParams: Promise<{ categorie?: string; q?: string; page?: string; tri?: string }>;
}) {
  const params = await searchParams;
  const data = await readSiteData();
  const categories = getPublicCategories(data);
  const counts = countPublicProductsByCategory(data);
  const categoryParam = typeof params.categorie === "string" ? params.categorie : "";
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const activeCategory = categories.find((category) => category.slug === categoryParam);
  const sortParam = SORT_OPTIONS.some((option) => option.value === params.tri)
    ? (params.tri as string)
    : "pertinence";

  let all = filterPublicProducts(data, {
    categorySlug: activeCategory ? categoryParam : undefined,
    query,
  });
  if (sortParam === "nom-asc") {
    all = [...all].sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
  } else if (sortParam === "nom-desc") {
    all = [...all].sort((a, b) => b.name.localeCompare(a.name, "fr", { sensitivity: "base" }));
  }

  const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const requestedPage = Number.parseInt(typeof params.page === "string" ? params.page : "1", 10);
  const currentPage = Math.min(
    totalPages,
    Math.max(1, Number.isFinite(requestedPage) ? requestedPage : 1)
  );
  const start = (currentPage - 1) * PAGE_SIZE;
  const products = all.slice(start, start + PAGE_SIZE);
  const totalPublic = Object.values(counts).reduce((sum, n) => sum + n, 0);

  const buildHref = (options: {
    category?: string;
    page?: number;
    tri?: string;
  }): string => {
    const queryParts: string[] = [];
    if (options.category) queryParts.push(`categorie=${encodeURIComponent(options.category)}`);
    if (query) queryParts.push(`q=${encodeURIComponent(query)}`);
    if (options.tri && options.tri !== "pertinence") {
      queryParts.push(`tri=${encodeURIComponent(options.tri)}`);
    }
    if (options.page && options.page > 1) queryParts.push(`page=${options.page}`);
    return queryParts.length > 0 ? `/boutique?${queryParts.join("&")}` : "/boutique";
  };

  const allHref = buildHref({ tri: sortParam });
  const categoryHref = (slug: string) => buildHref({ category: slug, tri: sortParam });
  const pageHref = (pageNumber: number) =>
    buildHref({ category: activeCategory?.slug, page: pageNumber, tri: sortParam });

  const heading = activeCategory ? activeCategory.name : "Boutique";
  const intro = activeCategory
    ? activeCategory.description ||
      "Les produits de ce rayon, à demander en privé auprès de la pharmacie."
    : "Tous les produits de la pharmacie. Aucun prix n'est affiché : ajoutez vos produits à votre sélection, la pharmacie vous répond en privé.";

  return (
    <>
      <header className="dc-page-head">
        <div className="container">
          <nav className="breadcrumb dc-breadcrumb" aria-label="Fil d’Ariane">
            <ol>
              <li>
                <Link href="/">Accueil</Link>
              </li>
              <li>
                {activeCategory ? <Link href="/boutique">Boutique</Link> : <span aria-current="page">Boutique</span>}
              </li>
              {activeCategory ? <li aria-current="page">{activeCategory.name}</li> : null}
            </ol>
          </nav>
          <h1>{heading}</h1>
          <p className="dc-page-head__sub">{intro}</p>
        </div>
      </header>

      <section className="dc-shop">
        <div className="container dc-shop__layout">
          <aside className="dc-shop__side" aria-label="Filtrer par catégorie">
            <nav className="dc-cats">
              <p className="dc-cats__title">Catégories</p>
              <ul className="dc-cats__list">
                <li>
                  <Link
                    href={allHref}
                    className={`dc-cats__link${!activeCategory ? " dc-cats__link--active" : ""}`}
                    aria-current={!activeCategory ? "page" : undefined}
                  >
                    <span>Tous les produits</span>
                    <span className="dc-cats__count">{totalPublic}</span>
                  </Link>
                </li>
                {categories.map((category) => {
                  const isActive = activeCategory?.id === category.id;
                  return (
                    <li key={category.id}>
                      <Link
                        href={categoryHref(category.slug)}
                        className={`dc-cats__link${isActive ? " dc-cats__link--active" : ""}`}
                        aria-current={isActive ? "page" : undefined}
                      >
                        <span>{category.name}</span>
                        <span className="dc-cats__count">{counts[category.id] ?? 0}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
            <div className="dc-shop__help">
              <p className="dc-shop__help-title">Vous ne trouvez pas votre produit ?</p>
              <p className="dc-shop__help-text">
                Décrivez-le en quelques mots : la pharmacie vérifie la disponibilité et vous répond
                en privé.
              </p>
              <ButtonLink href="/demande" variant="ghost" size="sm" fullWidth>
                Demande libre
              </ButtonLink>
            </div>
          </aside>

          <div className="dc-shop__main">
            <MobileCategoryMenu
              activeCategoryId={activeCategory?.id}
              activeCategoryName={activeCategory?.name}
              activeCount={activeCategory ? (counts[activeCategory.id] ?? 0) : totalPublic}
              allHref={allHref}
              allCount={totalPublic}
              categories={categories.map((category) => ({
                id: category.id,
                name: category.name,
                href: categoryHref(category.slug),
                count: counts[category.id] ?? 0,
              }))}
            />

            <div className="dc-shop__bar">
              <p className="dc-shop__count" role="status">
                <strong>{all.length}</strong> produit{all.length > 1 ? "s" : ""}
                {query ? ` pour « ${query} »` : ""}
                {activeCategory ? ` dans « ${activeCategory.name} »` : ""}
                <span className="dc-shop__range">
                  {all.length > PAGE_SIZE
                    ? ` · ${start + 1}–${Math.min(start + PAGE_SIZE, all.length)} affichés`
                    : ""}
                </span>
              </p>
              <SortSelect
                value={sortParam}
                options={SORT_OPTIONS}
                params={{ categorie: activeCategory?.slug, q: query }}
              />
            </div>

            {products.length > 0 ? (
              <>
                <div className="grid-products dc-shop__grid">
                  {products.map((product, index) => (
                    <ProductCard
                      key={product.id}
                      slug={product.slug}
                      name={product.name}
                      summary={product.summary}
                      categoryLabel={categoryById(data, product.categoryId)?.name ?? "Boutique"}
                      imageUrl={product.imageUrl}
                      imageAlt={product.imageAlt}
                      prescriptionRequired={product.prescriptionRequired}
                      demo={product.demo}
                      priority={index < 4}
                    />
                  ))}
                </div>

                {totalPages > 1 ? (
                  <nav className="dc-pagination" aria-label="Pagination de la boutique">
                    {currentPage > 1 ? (
                      <Link
                        href={pageHref(currentPage - 1)}
                        className="dc-pagination__arrow"
                        rel="prev"
                        aria-label="Page précédente"
                      >
                        <ChevronLeftIcon width={18} height={18} />
                      </Link>
                    ) : (
                      <span
                        className="dc-pagination__arrow dc-pagination__arrow--off"
                        aria-disabled="true"
                      >
                        <ChevronLeftIcon width={18} height={18} />
                      </span>
                    )}
                    <ol className="dc-pagination__pages">
                      {pageItems(currentPage, totalPages).map((item, index) =>
                        item === "gap" ? (
                          <li key={`gap-${index}`} className="dc-pagination__gap" aria-hidden="true">
                            …
                          </li>
                        ) : (
                          <li key={item}>
                            {item === currentPage ? (
                              <span className="dc-pagination__page dc-pagination__page--active" aria-current="page">
                                {item}
                              </span>
                            ) : (
                              <Link href={pageHref(item)} className="dc-pagination__page">
                                {item}
                              </Link>
                            )}
                          </li>
                        )
                      )}
                    </ol>
                    {currentPage < totalPages ? (
                      <Link
                        href={pageHref(currentPage + 1)}
                        className="dc-pagination__arrow"
                        rel="next"
                        aria-label="Page suivante"
                      >
                        <ChevronRightIcon width={18} height={18} />
                      </Link>
                    ) : (
                      <span
                        className="dc-pagination__arrow dc-pagination__arrow--off"
                        aria-disabled="true"
                      >
                        <ChevronRightIcon width={18} height={18} />
                      </span>
                    )}
                  </nav>
                ) : null}
              </>
            ) : (
              <div className="empty-state">
                <h2>Aucun produit ne correspond à votre recherche</h2>
                <p>
                  Essayez un autre mot-clé ou parcourez toutes les catégories. Vous pouvez aussi
                  envoyer une demande libre pour un produit que vous ne trouvez pas.
                </p>
                <div className="empty-state__actions">
                  <ButtonLink href="/boutique" variant="primary">
                    Voir toute la boutique
                  </ButtonLink>
                  <ButtonLink href="/demande" variant="ghost">
                    Faire une demande
                  </ButtonLink>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
