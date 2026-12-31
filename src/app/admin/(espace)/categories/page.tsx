import type { Metadata } from "next";
import { AddCategoryForm } from "@/app/admin/_components/CategoryForms";
import { ConfirmSubmit } from "@/app/admin/_components/ConfirmSubmit";
import { toggleCategoryAction, toggleCategoryMenuAction } from "@/app/admin/actions";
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
    menu?: string;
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
            Trois états pour chaque catégorie : <strong>affichée</strong> partout,{" "}
            <strong>recherche uniquement</strong> (retirée des menus, rayons et listes pour
            alléger le site, mais ses produits restent trouvables par la recherche), ou{" "}
            <strong>dépubliée</strong> (produits retirés de la boutique et de la recherche). Les
            catégories réglementées (médicaments, antibiotiques, psychotropes) restent
            verrouillées : elles ne sont jamais publiées sur le site.
          </p>
        </div>
      </header>

      {params.autorisee ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Catégorie affichée sur le site : les produits du catalogue NetPharma+ sont republiés
          automatiquement. Les produits ajoutés à la main restent en brouillon jusqu&apos;à leur
          publication.
        </p>
      ) : null}
      {params.bloquee ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Catégorie masquée du site : ses produits ont été dépubliés et n&apos;apparaissent plus dans
          la boutique ni dans la recherche.
        </p>
      ) : null}
      {params.reglementee ? (
        <p className="admin-flash admin-flash--warn" role="status">
          <LockIcon width={16} height={16} />
          Cette catégorie est réglementée : son affichage sur le site reste verrouillé. Pour un
          produit sur ordonnance, placez-le dans une catégorie autorisée et cochez « Ordonnance
          requise » sur sa fiche.
        </p>
      ) : null}
      {params.menu === "masque" ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Catégorie retirée des menus, rayons et listes. Ses produits restent publiés et
          trouvables par la recherche.
        </p>
      ) : null}
      {params.menu === "affiche" ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Catégorie de nouveau affichée dans les menus, rayons et listes du site.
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
                const menuHidden = category.allowedOnSite && category.hidden === true;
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
                      {regulated && !category.allowedOnSite ? (
                        <span className="pill pill--wait">
                          <LockIcon width={13} height={13} />
                          Réglementée — verrouillée
                        </span>
                      ) : !category.allowedOnSite ? (
                        <span className="pill pill--wait">
                          <LockIcon width={13} height={13} />
                          Dépubliée du site
                        </span>
                      ) : menuHidden ? (
                        <span className="pill pill--wait">Recherche uniquement</span>
                      ) : (
                        <span className="pill pill--ok">Affichée sur le site</span>
                      )}
                    </td>
                    <td>
                      {regulated ? (
                        <span
                          className="admin-table__sub"
                          title="Les catégories évoquant un médicament réglementé ne peuvent pas être publiées sur le site."
                        >
                          Affichage verrouillé
                        </span>
                      ) : !category.allowedOnSite ? (
                        <div className="admin-cat-actions">
                          <form action={toggleCategoryAction}>
                            <input type="hidden" name="id" value={category.id} />
                            <ConfirmSubmit
                              className="link-btn"
                              message={`Afficher « ${category.name} » sur le site ? Les produits du catalogue seront republiés automatiquement ; les produits ajoutés à la main restent en brouillon jusqu'à leur publication.`}
                            >
                              Afficher sur le site
                            </ConfirmSubmit>
                          </form>
                        </div>
                      ) : (
                        <div className="admin-cat-actions">
                          <form action={toggleCategoryMenuAction}>
                            <input type="hidden" name="id" value={category.id} />
                            <ConfirmSubmit
                              className="link-btn"
                              message={
                                menuHidden
                                  ? `Afficher de nouveau « ${category.name} » dans les menus et rayons ?`
                                  : `Masquer « ${category.name} » des menus, rayons et listes ? Ses produits restent publiés et trouvables par la recherche.`
                              }
                            >
                              {menuHidden ? "Afficher dans le menu" : "Masquer du menu"}
                            </ConfirmSubmit>
                          </form>
                          <form action={toggleCategoryAction}>
                            <input type="hidden" name="id" value={category.id} />
                            <ConfirmSubmit
                              message={`Dépublier « ${category.name} » ? Tous ses produits seront dépubliés et retirés de la boutique et de la recherche.`}
                            >
                              Dépublier
                            </ConfirmSubmit>
                          </form>
                        </div>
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
