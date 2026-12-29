import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { ProductCard } from "@/components/ProductCard";
import { SearchIcon } from "@/components/icons";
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
    "Parapharmacie, cosmétique, hygiène, bébé, compléments et matériel de soin. Aucun prix public : demandez le prix et recevez une réponse privée.",
};

export default async function BoutiquePage({
  searchParams,
}: {
  searchParams: Promise<{ categorie?: string; q?: string }>;
}) {
  const params = await searchParams;
  const data = await readSiteData();
  const categories = getPublicCategories(data);
  const counts = countPublicProductsByCategory(data);
  const categoryParam = typeof params.categorie === "string" ? params.categorie : "";
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const activeCategory = categories.find((category) => category.slug === categoryParam);
  const products = filterPublicProducts(data, {
    categorySlug: activeCategory ? categoryParam : undefined,
    query,
  });

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Boutique</p>
          <h1>Les produits de la pharmacie</h1>
          <p className="page-hero__text">
            Une sélection de parapharmacie, cosmétique, hygiène et matériel de soin. Aucun prix
            n&apos;est affiché : demandez le prix d&apos;un produit et la pharmacie vous répond en
            privé.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container">
          <div className="shop-toolbar">
            <nav className="chips" aria-label="Filtrer par catégorie">
              <Link
                href={query ? `/boutique?q=${encodeURIComponent(query)}` : "/boutique"}
                className={`chip${!activeCategory ? " chip--active" : ""}`}
                aria-current={!activeCategory ? "page" : undefined}
              >
                Tous
                <span className="chip__count">{Object.values(counts).reduce((sum, n) => sum + n, 0)}</span>
              </Link>
              {categories.map((category) => {
                const isActive = activeCategory?.id === category.id;
                const href = `/boutique?categorie=${category.slug}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
                return (
                  <Link
                    key={category.id}
                    href={href}
                    className={`chip${isActive ? " chip--active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                  >
                    {category.name}
                    <span className="chip__count">{counts[category.id] ?? 0}</span>
                  </Link>
                );
              })}
            </nav>

            <form method="get" action="/boutique" className="shop-search" role="search">
              {activeCategory ? (
                <input type="hidden" name="categorie" value={activeCategory.slug} />
              ) : null}
              <label htmlFor="boutique-recherche" className="visually-hidden">
                Rechercher un produit
              </label>
              <input
                id="boutique-recherche"
                type="search"
                name="q"
                defaultValue={query}
                placeholder="Rechercher un produit…"
                maxLength={80}
              />
              <button type="submit" className="shop-search__btn" aria-label="Rechercher">
                <SearchIcon width={18} height={18} />
              </button>
            </form>
          </div>

          {activeCategory ? (
            <div className="shop-context">
              <h2>{activeCategory.name}</h2>
              <p>{activeCategory.description}</p>
            </div>
          ) : null}

          <p className="shop-count" role="status">
            {products.length} produit{products.length > 1 ? "s" : ""}
            {query ? ` pour « ${query} »` : ""}
            {activeCategory ? ` dans « ${activeCategory.name} »` : ""}
          </p>

          {products.length > 0 ? (
            <div className="grid-products">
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
      </section>
    </>
  );
}
