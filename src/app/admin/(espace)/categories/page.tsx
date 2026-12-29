import type { Metadata } from "next";
import { AddCategoryForm } from "@/app/admin/_components/CategoryForms";
import { ConfirmSubmit } from "@/app/admin/_components/ConfirmSubmit";
import { toggleCategoryAction } from "@/app/admin/actions";
import { CheckIcon, LockIcon } from "@/components/icons";
import { isRegulatedCategory } from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Catégories" };

export default async function AdminCategoriesPage({
  searchParams,
}: {
  searchParams: Promise<{
    autorisee?: string;
    bloquee?: string;
    reglementee?: string;
    introuvable?: string;
  }>;
}) {
  const params = await searchParams;
  const data = await readSiteData();
  const counts = new Map<string, number>();
  for (const product of data.products) {
    counts.set(product.categoryId, (counts.get(product.categoryId) ?? 0) + 1);
  }

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Rayons du site</p>
          <h1>Catégories</h1>
          <p className="admin-head__text">
            Les catégories réglementées (médicaments, antibiotiques, psychotropes) sont verrouillées
            : elles ne sont jamais publiées sur le site. Bloquer une catégorie retire aussi ses
            produits de la boutique.
          </p>
        </div>
      </header>

      {params.autorisee ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Catégorie autorisée sur le site. Republiez les produits souhaités depuis la page Produits.
        </p>
      ) : null}
      {params.bloquee ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Catégorie bloquée : ses produits ont été dépubliés et ne sont plus visibles.
        </p>
      ) : null}
      {params.reglementee ? (
        <p className="admin-flash admin-flash--warn" role="status">
          <LockIcon width={16} height={16} />
          Cette catégorie est réglementée : elle ne peut pas être publiée sur le site.
        </p>
      ) : null}
      {params.introuvable ? (
        <p className="admin-flash admin-flash--warn" role="status">
          Catégorie introuvable.
        </p>
      ) : null}

      <section className="admin-panel" aria-labelledby="cat-liste-titre">
        <div className="admin-panel__head">
          <h2 id="cat-liste-titre">Catégories existantes</h2>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Catégorie</th>
                <th scope="col">Produits</th>
                <th scope="col">Statut sur le site</th>
                <th scope="col">
                  <span className="visually-hidden">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.categories.map((category) => {
                const regulated = isRegulatedCategory(category);
                return (
                  <tr key={category.id}>
                    <td>
                      <strong>{category.name}</strong>
                      <span className="admin-table__sub">
                        {category.description || <span className="mono">/boutique?categorie={category.slug}</span>}
                      </span>
                    </td>
                    <td>{counts.get(category.id) ?? 0}</td>
                    <td>
                      {category.allowedOnSite ? (
                        <span className="pill pill--ok">Autorisée sur le site</span>
                      ) : (
                        <span className="pill pill--wait">
                          <LockIcon width={13} height={13} />
                          {regulated ? "Réglementée — verrouillée" : "Bloquée"}
                        </span>
                      )}
                    </td>
                    <td>
                      {regulated ? (
                        <span className="admin-table__sub">Non modifiable</span>
                      ) : category.allowedOnSite ? (
                        <form action={toggleCategoryAction}>
                          <input type="hidden" name="id" value={category.id} />
                          <ConfirmSubmit
                            message={`Bloquer « ${category.name} » ? Tous ses produits seront dépubliés et retirés du site.`}
                          >
                            Bloquer cette catégorie
                          </ConfirmSubmit>
                        </form>
                      ) : (
                        <form action={toggleCategoryAction}>
                          <input type="hidden" name="id" value={category.id} />
                          <ConfirmSubmit
                            className="link-btn"
                            message={`Autoriser « ${category.name} » sur le site ? Les produits restent en brouillon jusqu'à leur publication.`}
                          >
                            Autoriser sur le site
                          </ConfirmSubmit>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="admin-panel" aria-labelledby="cat-add-titre">
        <div className="admin-panel__head">
          <h2 id="cat-add-titre">Ajouter une catégorie</h2>
          <p className="admin-panel__hint">
            Une catégorie sans produit publié n&apos;apparaît pas sur le site. Les noms évoquant un
            médicament réglementé sont automatiquement verrouillés.
          </p>
        </div>
        <AddCategoryForm />
      </section>
    </>
  );
}
