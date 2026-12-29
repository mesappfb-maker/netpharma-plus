import type { Metadata } from "next";
import { ContenuForm } from "@/app/admin/_components/ContenuForm";
import type { FeaturedOption } from "@/app/admin/_components/ContenuForm";
import { categoryById, getPublicProducts } from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Page d'accueil" };

export default async function AdminContenuPage() {
  const data = await readSiteData();
  const products: FeaturedOption[] = getPublicProducts(data).map((product) => ({
    id: product.id,
    name: product.name,
    categoryLabel: categoryById(data, product.categoryId)?.name ?? "Boutique",
    featured: product.featured,
  }));

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Contenu du site</p>
          <h1>Page d&apos;accueil</h1>
          <p className="admin-head__text">
            Modifiez les textes du bandeau, les boutons principaux et les produits mis en avant.
            Les changements sont visibles immédiatement sur le site.
          </p>
        </div>
      </header>

      <section className="admin-panel">
        <ContenuForm settings={data.settings} products={products} />
      </section>
    </>
  );
}
