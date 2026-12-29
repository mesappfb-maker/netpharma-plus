import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { PlusIcon } from "@/components/icons";
import { categoryById, isCategoryAllowed } from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Produits" };

export default async function AdminProduitsPage({
  searchParams,
}: {
  searchParams: Promise<{ cree?: string; supprime?: string; introuvable?: string }>;
}) {
  const params = await searchParams;
  const data = await readSiteData();

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Boutique</p>
          <h1>Produits</h1>
          <p className="admin-head__text">
            Publiez ou masquez les produits du site. Aucun prix n&apos;est jamais demandé ni
            affiché : les clients font une demande et vous répondez en privé.
          </p>
        </div>
        <div className="admin-head__actions">
          <ButtonLink href="/admin/produits/nouveau" variant="primary" size="sm">
            <PlusIcon width={16} height={16} />
            Ajouter un produit
          </ButtonLink>
        </div>
      </header>

      {params.cree ? (
        <p className="admin-flash admin-flash--ok" role="status">
          Produit créé avec succès.
        </p>
      ) : null}
      {params.supprime ? (
        <p className="admin-flash admin-flash--ok" role="status">
          Produit supprimé.
        </p>
      ) : null}
      {params.introuvable ? (
        <p className="admin-flash admin-flash--warn" role="status">
          Produit introuvable : il a peut-être déjà été supprimé.
        </p>
      ) : null}

      <section className="admin-panel">
        {data.products.length > 0 ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Produit</th>
                  <th scope="col">Catégorie</th>
                  <th scope="col">Visibilité</th>
                  <th scope="col">Options</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.products.map((product) => {
                  const category = categoryById(data, product.categoryId);
                  const categoryAllowed = isCategoryAllowed(category);
                  const trulyPublished = product.published && categoryAllowed;
                  return (
                    <tr key={product.id}>
                      <td>
                        <span className="admin-product-cell">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={product.imageUrl}
                            alt=""
                            width={44}
                            height={44}
                            className="admin-thumb"
                          />
                          <span>
                            <strong>{product.name}</strong>
                            <span className="admin-table__sub mono">/produit/{product.slug}</span>
                          </span>
                        </span>
                      </td>
                      <td>
                        {category?.name ?? "Inconnue"}
                        {category && !categoryAllowed ? (
                          <span className="admin-table__sub">Réglementée — jamais publiée</span>
                        ) : null}
                      </td>
                      <td>
                        <span className={`pill ${trulyPublished ? "pill--ok" : "pill--wait"}`}>
                          {trulyPublished ? "Publié" : "Brouillon"}
                        </span>
                      </td>
                      <td>
                        <span className="admin-badges">
                          {product.featured && trulyPublished ? (
                            <span className="badge">Mis en avant</span>
                          ) : null}
                          {product.prescriptionRequired ? (
                            <span className="badge badge--rx">Ordonnance</span>
                          ) : null}
                          {product.demo ? <span className="badge badge--neutral">Exemple</span> : null}
                          {!product.featured && !product.prescriptionRequired && !product.demo ? (
                            <span className="admin-table__sub">—</span>
                          ) : null}
                        </span>
                      </td>
                      <td>
                        <Link href={`/admin/produits/${product.id}`} className="text-link">
                          Modifier
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state empty-state--compact">
            <h2>Aucun produit</h2>
            <p>Ajoutez votre premier produit pour l&apos;afficher dans la boutique.</p>
            <div className="empty-state__actions">
              <ButtonLink href="/admin/produits/nouveau" variant="primary">
                Ajouter un produit
              </ButtonLink>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
