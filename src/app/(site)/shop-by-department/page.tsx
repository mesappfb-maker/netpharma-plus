import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { ArrowRightIcon, SearchIcon } from "@/components/icons";
import { categoryMonogram } from "@/lib/site/monogram";
import {
  countPublicProductsByCategory,
  getPublicCategories,
  getPublicProducts,
} from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Acheter par département",
  description:
    "Parcourez la boutique par département : antalgiques, ORL, vitamines, hygiène, matériel de soin… Aucun prix public : la pharmacie vous répond en privé.",
};

export default async function ShopByDepartmentPage() {
  const data = await readSiteData();
  const categories = getPublicCategories(data);
  const counts = countPublicProductsByCategory(data);
  const total = getPublicProducts(data).length;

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
                <Link href="/boutique">Boutique</Link>
              </li>
              <li aria-current="page">Départements</li>
            </ol>
          </nav>
          <h1>Acheter par département</h1>
          <p className="dc-page-head__sub">
            Choisissez un département pour découvrir les produits disponibles. Aucun prix
            n&apos;est affiché en ligne : ajoutez vos produits à votre sélection et la pharmacie
            vous répond en privé.
          </p>
        </div>
      </header>

      <section className="dc-dir" aria-label="Départements de la pharmacie">
        <div className="container">
          <div className="dc-dir__toolbar">
            <form method="get" action="/boutique" className="dc-search dc-dir__search" role="search">
              <label htmlFor="dept-recherche" className="visually-hidden">
                Rechercher un produit
              </label>
              <input
                id="dept-recherche"
                type="search"
                name="q"
                placeholder="Rechercher un produit, une marque…"
                maxLength={80}
                autoComplete="off"
              />
              <button type="submit" className="dc-search__btn" aria-label="Rechercher">
                <SearchIcon width={19} height={19} />
              </button>
            </form>
            <ButtonLink href="/boutique" variant="ghost" size="sm" className="dc-dir__all">
              Tous les produits
              <span className="dc-cats__count">{total}</span>
            </ButtonLink>
          </div>

          {categories.length > 0 ? (
            <ul className="dc-dir__grid">
              {categories.map((category, index) => {
                const count = counts[category.id] ?? 0;
                return (
                  <li key={category.id}>
                    <Link href={`/boutique?categorie=${category.slug}`} className="dc-dir__card">
                      <span
                        className={`dc-dept__circle dc-dept__circle--${index % 4}`}
                        aria-hidden="true"
                      >
                        {categoryMonogram(category.name)}
                      </span>
                      <span className="dc-dir__body">
                        <span className="dc-dir__name">{category.name}</span>
                        {category.description ? (
                          <span className="dc-dir__desc">{category.description}</span>
                        ) : null}
                        <span className="dc-dir__meta">
                          {count} produit{count > 1 ? "s" : ""}
                        </span>
                      </span>
                      <ArrowRightIcon className="dc-dir__arrow" width={18} height={18} />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="empty-state">
              <h2>Les départements se préparent</h2>
              <p>Parcourez toute la boutique ou envoyez une demande libre à la pharmacie.</p>
              <div className="empty-state__actions">
                <ButtonLink href="/boutique" variant="primary">
                  Voir la boutique
                </ButtonLink>
                <ButtonLink href="/demande" variant="ghost">
                  Faire une demande
                </ButtonLink>
              </div>
            </div>
          )}

          <p className="dc-dir__footnote">
            Vous ne trouvez pas votre produit ?{" "}
            <Link href="/demande">Envoyez une demande libre</Link> : la pharmacie vous répond en
            privé.
          </p>
        </div>
      </section>
    </>
  );
}
