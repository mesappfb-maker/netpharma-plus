"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { CheckIcon } from "@/components/icons";
import { saveSettingsAction } from "../actions";
import type { ActionState } from "../action-state";
import type { SiteSettings } from "@/lib/site/types";

export interface FeaturedOption {
  id: string;
  name: string;
  categoryLabel: string;
  featured: boolean;
}

export function ContenuForm({
  settings,
  products,
}: {
  settings: SiteSettings;
  products: FeaturedOption[];
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(saveSettingsAction, { ok: false });
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="admin-form" noValidate>
      <fieldset className="admin-fieldset">
        <legend>Bandeau d&apos;accueil</legend>
        <div className="admin-form-grid">
          <div className="field admin-form-grid__full">
            <label htmlFor="hero-eyebrow">Accroche (petit texte au-dessus du titre)</label>
            <input
              id="hero-eyebrow"
              name="heroEyebrow"
              type="text"
              maxLength={80}
              defaultValue={settings.heroEyebrow}
              aria-invalid={errors.heroEyebrow ? true : undefined}
            />
            {errors.heroEyebrow ? (
              <p className="field__error" role="alert">
                {errors.heroEyebrow}
              </p>
            ) : null}
          </div>
          <div className="field admin-form-grid__full">
            <label htmlFor="hero-title">
              Titre principal
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="hero-title"
              name="heroTitle"
              type="text"
              required
              maxLength={140}
              defaultValue={settings.heroTitle}
              aria-invalid={errors.heroTitle ? true : undefined}
            />
            {errors.heroTitle ? (
              <p className="field__error" role="alert">
                {errors.heroTitle}
              </p>
            ) : null}
          </div>
          <div className="field admin-form-grid__full">
            <label htmlFor="hero-text">Texte d&apos;introduction</label>
            <textarea
              id="hero-text"
              name="heroText"
              rows={4}
              maxLength={500}
              defaultValue={settings.heroText}
              aria-invalid={errors.heroText ? true : undefined}
            />
            {errors.heroText ? (
              <p className="field__error" role="alert">
                {errors.heroText}
              </p>
            ) : null}
          </div>
        </div>
      </fieldset>

      <fieldset className="admin-fieldset">
        <legend>Image de la bannière (Hero)</legend>
        <p className="field__hint">
          Cette image s&apos;affiche en grand derrière le titre de la page d&apos;accueil, avec un
          léger effet de parallaxe. Formats acceptés : JPEG, PNG ou WebP (3 Mo maximum).
        </p>
        <label className="check hero-admin__mode">
          <input
            type="checkbox"
            name="heroImageOnly"
            defaultChecked={settings.heroImageOnly}
          />
          <span>
            <strong>Mode publicité : image seule en fond</strong>
            <span>
              Masque le texte, les boutons et la présentation du bandeau pour afficher uniquement
              l&apos;image en fond, sur toute la largeur. Idéal pour une affiche ou une bannière
              publicitaire.
            </span>
          </span>
        </label>
        <div className="hero-admin">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={settings.heroImageUrl}
            alt="Aperçu de l'image de la bannière"
            className="hero-admin__preview"
          />
          <div className="hero-admin__fields">
            <div className="field">
              <label htmlFor="hero-image-file">Remplacer par une nouvelle image</label>
              <input
                id="hero-image-file"
                name="heroImageFile"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-invalid={errors.heroImageFile ? true : undefined}
              />
              {errors.heroImageFile ? (
                <p className="field__error" role="alert">
                  {errors.heroImageFile}
                </p>
              ) : null}
              <p className="field__hint">
                L&apos;image envoyée remplace immédiatement celle du site, sans toucher au code.
              </p>
            </div>
            <div className="field">
              <label htmlFor="hero-image-choice">Ou choisir un visuel de la pharmacie</label>
              <select id="hero-image-choice" name="heroImageChoice" defaultValue="keep">
                <option value="keep">Conserver l&apos;image actuelle</option>
                <option value="default">Façade / accueil (visuel de départ)</option>
                <option value="comptoir">Comptoir et équipe</option>
              </select>
              <p className="field__hint">
                Si vous envoyez un fichier ci-dessus, il est prioritaire sur ce choix.
              </p>
            </div>
          </div>
        </div>
      </fieldset>

      <fieldset className="admin-fieldset">
        <legend>Boutons d&apos;appel à l&apos;action</legend>
        <div className="admin-form-grid">
          <div className="field">
            <label htmlFor="cta-primary-label">
              Bouton principal — texte
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="cta-primary-label"
              name="ctaPrimaryLabel"
              type="text"
              required
              maxLength={40}
              defaultValue={settings.ctaPrimary.label}
              aria-invalid={errors["ctaPrimary.label"] ? true : undefined}
            />
            {errors["ctaPrimary.label"] ? (
              <p className="field__error" role="alert">
                {errors["ctaPrimary.label"]}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="cta-primary-href">
              Bouton principal — lien
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="cta-primary-href"
              name="ctaPrimaryHref"
              type="text"
              required
              maxLength={200}
              defaultValue={settings.ctaPrimary.href}
              aria-invalid={errors["ctaPrimary.href"] ? true : undefined}
              aria-describedby="cta-href-hint"
            />
            {errors["ctaPrimary.href"] ? (
              <p className="field__error" role="alert">
                {errors["ctaPrimary.href"]}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="cta-primary-style">Bouton principal — style</label>
            <select
              id="cta-primary-style"
              name="ctaPrimaryStyle"
              defaultValue={settings.ctaPrimary.style}
            >
              <option value="primary">Plein (mise en avant)</option>
              <option value="ghost">Contour (secondaire)</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="cta-secondary-label">
              Bouton secondaire — texte
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="cta-secondary-label"
              name="ctaSecondaryLabel"
              type="text"
              required
              maxLength={40}
              defaultValue={settings.ctaSecondary.label}
              aria-invalid={errors["ctaSecondary.label"] ? true : undefined}
            />
            {errors["ctaSecondary.label"] ? (
              <p className="field__error" role="alert">
                {errors["ctaSecondary.label"]}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="cta-secondary-href">
              Bouton secondaire — lien
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="cta-secondary-href"
              name="ctaSecondaryHref"
              type="text"
              required
              maxLength={200}
              defaultValue={settings.ctaSecondary.href}
              aria-invalid={errors["ctaSecondary.href"] ? true : undefined}
            />
            {errors["ctaSecondary.href"] ? (
              <p className="field__error" role="alert">
                {errors["ctaSecondary.href"]}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="cta-secondary-style">Bouton secondaire — style</label>
            <select
              id="cta-secondary-style"
              name="ctaSecondaryStyle"
              defaultValue={settings.ctaSecondary.style}
            >
              <option value="ghost">Contour (secondaire)</option>
              <option value="primary">Plein (mise en avant)</option>
            </select>
          </div>
        </div>
        <p className="field__hint" id="cta-href-hint">
          Lien interne (/boutique, /demande, /contact, /suivi…) ou adresse complète https://. Les
          liens vers un produit se font depuis sa fiche.
        </p>
      </fieldset>

      <fieldset className="admin-fieldset">
        <legend>Sélection mise en avant</legend>
        <div className="admin-form-grid">
          <div className="field">
            <label htmlFor="featured-title">Titre de la sélection</label>
            <input
              id="featured-title"
              name="featuredTitle"
              type="text"
              maxLength={80}
              defaultValue={settings.featuredTitle}
              aria-invalid={errors.featuredTitle ? true : undefined}
            />
            {errors.featuredTitle ? (
              <p className="field__error" role="alert">
                {errors.featuredTitle}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="featured-intro">Introduction de la sélection</label>
            <input
              id="featured-intro"
              name="featuredIntro"
              type="text"
              maxLength={260}
              defaultValue={settings.featuredIntro}
              aria-invalid={errors.featuredIntro ? true : undefined}
            />
            {errors.featuredIntro ? (
              <p className="field__error" role="alert">
                {errors.featuredIntro}
              </p>
            ) : null}
          </div>
        </div>
        <p className="field__hint">
          Cochez les produits à afficher dans la sélection (8 maximum ; la page d&apos;accueil en
          montre 6). Seuls les produits publiés dans une catégorie autorisée sont proposés.
        </p>
        {errors.featured ? (
          <p className="field__error" role="alert">
            {errors.featured}
          </p>
        ) : null}
        {products.length > 0 ? (
          <div className="admin-picklist">
            {products.map((product) => (
              <label className="check" key={product.id}>
                <input
                  type="checkbox"
                  name="featured"
                  value={product.id}
                  defaultChecked={product.featured}
                />
                <span>
                  <strong>{product.name}</strong>
                  <span>{product.categoryLabel}</span>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <p className="empty-note">
            Aucun produit publié pour le moment. Publiez d&apos;abord des produits dans la
            boutique.
          </p>
        )}
      </fieldset>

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
          Enregistrer la page d&apos;accueil
        </Button>
      </div>
    </form>
  );
}
