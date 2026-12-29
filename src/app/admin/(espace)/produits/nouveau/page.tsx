import type { Metadata } from "next";
import Link from "next/link";
import { ProductForm } from "@/app/admin/_components/ProductForm";
import { ArrowRightIcon } from "@/components/icons";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Nouveau produit" };

export default async function AdminProduitNouveauPage() {
  const data = await readSiteData();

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
          <h1>Ajouter un produit</h1>
          <p className="admin-head__text">
            Le produit n&apos;apparaît sur le site qu&apos;une fois publié dans une catégorie
            autorisée.
          </p>
        </div>
      </header>

      <section className="admin-panel">
        <ProductForm categories={data.categories} />
      </section>
    </>
  );
}
