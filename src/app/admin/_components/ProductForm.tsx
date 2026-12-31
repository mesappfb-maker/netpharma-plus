"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/Button";
import { ConfirmSubmit } from "@/app/admin/_components/ConfirmSubmit";
import { CheckIcon } from "@/components/icons";
import { deleteProductAction, saveProductAction } from "../actions";
import type { ActionState } from "../action-state";
import type { SiteCategory, SiteProduct } from "@/lib/site/types";

export function ProductForm({
  product,
  categories,
  created,
}: {
  product?: SiteProduct;
  categories: SiteCategory[];
  created?: boolean;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(saveProductAction, { ok: false });
  const [categoryId, setCategoryId] = useState(
    product?.categoryId ?? categories[0]?.id ?? ""
  );
  const [imagePreview, setImagePreview] = useState<string | null>(product?.imageUrl ?? null);
  const category = categories.find((item) => item.id === categoryId);
  const blocked = Boolean(category && !category.allowedOnSite);
  const errors = state.fieldErrors ?? {};

  return (
    <>
      {created ? (
        <p className="admin-flash admin-flash--ok" role="status">
          <CheckIcon width={16} height={16} />
          Produit créé. Complétez sa fiche puis enregistrez vos modifications.
        </p>
      ) : null}

      <form action={formAction} className="admin-form" noValidate>
        {product ? <input type="hidden" name="id" value={product.id} /> : null}

        <div className="admin-form-grid">
          <div className="field">
            <label htmlFor="product-name">
              Nom du produit
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="product-name"
              name="name"
              type="text"
              required
              maxLength={90}
              defaultValue={product?.name ?? ""}
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "product-name-error" : undefined}
            />
            {errors.name ? (
              <p className="field__error" id="product-name-error" role="alert">
                {errors.name}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="product-category">
              Catégorie
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <select
              id="product-category"
              name="categoryId"
              required
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
              aria-invalid={errors.categoryId ? true : undefined}
              aria-describedby="product-category-hint"
            >
              {categories.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.allowedOnSite ? "" : " — réglementée, jamais publiée"}
                </option>
              ))}
            </select>
            <p className="field__hint" id="product-category-hint">
              Les catégories réglementées (médicaments, antibiotiques, psychotropes) ne sont
              jamais publiées sur le site.
            </p>
            {errors.categoryId ? (
              <p className="field__error" role="alert">
                {errors.categoryId}
              </p>
            ) : null}
          </div>

          <div className="field admin-form-grid__full">
            <label htmlFor="product-summary">Accroche courte</label>
            <input
              id="product-summary"
              name="summary"
              type="text"
              maxLength={180}
              placeholder="Une phrase qui résume le produit (180 caractères maximum)."
              defaultValue={product?.summary ?? ""}
              aria-invalid={errors.summary ? true : undefined}
            />
            {errors.summary ? (
              <p className="field__error" role="alert">
                {errors.summary}
              </p>
            ) : null}
          </div>

          <div className="field admin-form-grid__full">
            <label htmlFor="product-description">Description</label>
            <textarea
              id="product-description"
              name="description"
              rows={5}
              maxLength={1200}
              placeholder="Description du produit : usage, conseils d'utilisation, précautions. Aucun prix, aucune mention de rupture."
              defaultValue={product?.description ?? ""}
              aria-invalid={errors.description ? true : undefined}
            />
            <p className="field__hint">
              Ne mentionnez jamais de prix ni de disponibilité. Les catégories réglementées ne sont
              pas publiées.
            </p>
            {errors.description ? (
              <p className="field__error" role="alert">
                {errors.description}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="product-unit">Conditionnement</label>
            <input
              id="product-unit"
              name="unit"
              type="text"
              maxLength={60}
              placeholder="Ex. : Boîte de 20 compresses"
              defaultValue={product?.unit ?? ""}
              aria-invalid={errors.unit ? true : undefined}
            />
            {errors.unit ? (
              <p className="field__error" role="alert">
                {errors.unit}
              </p>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="product-image-alt">
              Texte alternatif du visuel
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="product-image-alt"
              name="imageAlt"
              type="text"
              required
              maxLength={180}
              placeholder="Décrivez le visuel pour les lecteurs d'écran"
              defaultValue={product?.imageAlt ?? ""}
              aria-invalid={errors.imageAlt ? true : undefined}
            />
            {errors.imageAlt ? (
              <p className="field__error" role="alert">
                {errors.imageAlt}
              </p>
            ) : null}
          </div>

          <div className="field admin-form-grid__full">
            <label htmlFor="product-image-url">
              Adresse du visuel
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="product-image-url"
              name="imageUrl"
              type="text"
              required
              maxLength={500}
              placeholder="/produits/mon-visuel.jpg ou https://…"
              defaultValue={product?.imageUrl ?? "/produits/"}
              aria-invalid={errors.imageUrl ? true : undefined}
              aria-describedby="product-image-url-hint"
            />
            <p className="field__hint" id="product-image-url-hint">
              Chemin d&apos;un visuel du site (/produits/…), adresse https:// d&apos;une image, ou
              visuel envoyé depuis le champ ci-dessous. Les visuels existants se trouvent dans
              public/produits.
            </p>
            {errors.imageUrl ? (
              <p className="field__error" role="alert">
                {errors.imageUrl}
              </p>
            ) : null}
          </div>

          <div className="field admin-form-grid__full">
            <label htmlFor="product-image-file">Ajouter ou remplacer l&apos;image du produit</label>
            <div className="product-image-upload">
              <span className="product-image-upload__preview" aria-hidden="true">
                {imagePreview ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img src={imagePreview} alt="" />
                ) : (
                  <span>Pas d&apos;image</span>
                )}
              </span>
              <span className="product-image-upload__controls">
                <input
                  id="product-image-file"
                  name="imageFile"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  aria-invalid={errors.imageFile ? true : undefined}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) setImagePreview(URL.createObjectURL(file));
                  }}
                />
                <span className="field__hint">
                  JPEG, PNG ou WebP (3 Mo maximum). L&apos;image envoyée remplace l&apos;adresse
                  ci-dessus et s&apos;affiche tout de suite dans la boutique. Laissez vide pour
                  conserver l&apos;image actuelle.
                </span>
                {errors.imageFile ? (
                  <span className="field__error" role="alert">
                    {errors.imageFile}
                  </span>
                ) : null}
              </span>
            </div>
          </div>
        </div>

        {blocked ? (
          <p className="admin-flash admin-flash--warn" role="status">
            Catégorie réglementée : ce produit sera enregistré comme brouillon et ne pourra être ni
            publié ni mis en avant.
          </p>
        ) : null}

        <fieldset className="admin-checks">
          <legend>Publication</legend>
          <label className="check">
            <input
              type="checkbox"
              name="published"
              defaultChecked={Boolean(product?.published && category?.allowedOnSite)}
              disabled={blocked}
            />
            <span>
              <strong>Publier sur le site</strong>
              <span>Visible dans la boutique (uniquement si la catégorie est autorisée).</span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              name="featured"
              defaultChecked={Boolean(product?.featured && product?.published && category?.allowedOnSite)}
              disabled={blocked}
            />
            <span>
              <strong>Mettre en avant</strong>
              <span>Peut apparaître dans la sélection de la page d&apos;accueil.</span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              name="prescriptionRequired"
              defaultChecked={Boolean(product?.prescriptionRequired)}
            />
            <span>
              <strong>Ordonnance requise</strong>
              <span>Une photo lisible de l&apos;ordonnance sera exigée pour envoyer une demande.</span>
            </span>
          </label>
          <label className="check">
            <input type="checkbox" name="demo" defaultChecked={Boolean(product?.demo)} />
            <span>
              <strong>Visuel d&apos;exemple</strong>
              <span>Affiche la mention « Exemple » sur la fiche et la carte.</span>
            </span>
          </label>
        </fieldset>

        {errors.featured ? (
          <p className="form-error" role="alert">
            {errors.featured}
          </p>
        ) : null}

        {state.message ? (
          <p
            className={state.ok ? "form-success" : "form-error"}
            role={state.ok ? "status" : "alert"}
          >
            {state.ok ? <CheckIcon width={16} height={16} /> : null}
            {state.message}
          </p>
        ) : null}

        <div className="admin-form__actions">
          <Button type="submit" variant="primary" loading={pending} loadingLabel="Enregistrement…">
            {product ? "Enregistrer les modifications" : "Créer le produit"}
          </Button>
          {product ? (
            <span className="admin-form__meta">
              Identifiant : <span className="mono">{product.id}</span> · Adresse :{" "}
              <span className="mono">/produit/{product.slug}</span>
            </span>
          ) : null}
        </div>
      </form>

      {product ? (
        <section className="admin-panel admin-panel--danger" aria-labelledby="supprimer-titre">
          <div className="admin-panel__head">
            <h2 id="supprimer-titre">Supprimer ce produit</h2>
            <p className="admin-panel__hint">
              Le produit disparaît immédiatement de la boutique et de la page d&apos;accueil. Les
              demandes déjà envoyées par des clients ne sont pas modifiées.
            </p>
          </div>
          <form action={deleteProductAction}>
            <input type="hidden" name="id" value={product.id} />
            <ConfirmSubmit
              message={`Supprimer définitivement « ${product.name} » ? Cette action est irréversible.`}
              className="btn btn--ghost btn--sm admin-danger-btn"
            >
              Supprimer « {product.name} »
            </ConfirmSubmit>
          </form>
        </section>
      ) : null}
    </>
  );
}
