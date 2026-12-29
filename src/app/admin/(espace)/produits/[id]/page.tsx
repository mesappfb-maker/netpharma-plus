import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProductForm } from "@/app/admin/_components/ProductForm";
import { ArrowRightIcon } from "@/components/icons";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Modifier un produit" };

export default async function AdminProduitEditPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cree?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const data = await readSiteData();
  const product = data.products.find((item) => item.id === id);
  if (!product) {
    notFound();
  }

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="admin-back">
            <Link href="/admin/produits">
              <ArrowRightIcon width={15} height={15} className="icon-flip" />
              Tous les produits
            </Link>
          </p>
          <h1>Modifier « {product.name} »</h1>
          <p className="admin-head__text">
            Les modifications sont visibles immédiatement sur le site lorsque le produit est publié.
          </p>
        </div>
      </header>

      <section className="admin-panel">
        <ProductForm product={product} categories={data.categories} created={Boolean(query.cree)} />
      </section>
    </>
  );
}
