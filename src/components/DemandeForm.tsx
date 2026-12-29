"use client";

import { useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { compressImageFile } from "@/lib/image";
import { saveSuiviEntry } from "@/lib/pwa";
import { Button, ButtonLink } from "./Button";
import { Field } from "./Field";
import { ArrowRightIcon, PhotoIcon, ShieldCheckIcon, TrashIcon } from "./icons";

export interface DemandeProductOption {
  slug: string;
  name: string;
  categoryLabel: string;
  unit: string;
  prescriptionRequired: boolean;
}

export interface DemandeFormProps {
  products: DemandeProductOption[];
  defaultSlug?: string;
  whatsapp: string;
  pharmacyName: string;
}

interface DemandeResult {
  pickupNo: string;
  whatsappUrl: string | null;
  productName: string;
}

interface DemandeResponse {
  ok?: boolean;
  id?: string;
  key?: string;
  pickupNo?: string;
  whatsappUrl?: string | null;
  error?: string;
  fields?: Record<string, string>;
}

export function DemandeForm({ products, defaultSlug = "", whatsapp, pharmacyName }: DemandeFormProps) {
  const initialSlug = products.some((product) => product.slug === defaultSlug) ? defaultSlug : "";
  const [slug, setSlug] = useState(initialSlug);
  const [quantity, setQuantity] = useState("1");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const [photo, setPhoto] = useState("");
  const [photoName, setPhotoName] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<DemandeResult | null>(null);

  const selected = products.find((product) => product.slug === slug);
  const prescriptionRequired = selected?.prescriptionRequired ?? false;

  const clearError = (key: string) => {
    setErrors((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setFormError("");
  };

  const handleSlugChange = (value: string) => {
    setSlug(value);
    clearError("productSlug");
    const nextProduct = products.find((product) => product.slug === value);
    if (!nextProduct?.prescriptionRequired) {
      setPhoto("");
      setPhotoName("");
      clearError("prescriptionPhoto");
    }
  };

  const handlePhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPhotoBusy(true);
    clearError("prescriptionPhoto");
    try {
      const dataUrl = await compressImageFile(file);
      setPhoto(dataUrl);
      setPhotoName(file.name.slice(0, 80));
    } catch (error) {
      setErrors((previous) => ({
        ...previous,
        prescriptionPhoto:
          error instanceof Error ? error.message : "Impossible de préparer la photo. Réessayez.",
      }));
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const clientErrors: Record<string, string> = {};
    if (!slug) clientErrors.productSlug = "Choisissez un produit.";
    if (name.trim().length < 2) clientErrors.name = "Indiquez votre nom (2 caractères minimum).";
    if (!phone.trim()) clientErrors.phone = "Le numéro de téléphone est obligatoire.";
    else if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      clientErrors.email = "Saisissez une adresse e-mail valide (ex. nom@gmail.com) ou laissez vide.";
    }
    if (prescriptionRequired && !photo) {
      clientErrors.prescriptionPhoto = "Ce produit exige une photo lisible de votre ordonnance.";
    }
    if (!consent) clientErrors.consent = "Merci d'accepter d'être contacté au sujet de votre demande.";
    if (Object.keys(clientErrors).length > 0) {
      setErrors(clientErrors);
      setFormError("Merci de corriger les champs signalés.");
      return;
    }

    setSubmitting(true);
    setErrors({});
    setFormError("");
    try {
      const response = await fetch("/api/demandes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productSlug: slug,
          quantity: Number.parseInt(quantity, 10) || 1,
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim(),
          note: note.trim(),
          consent,
          prescriptionPhoto: prescriptionRequired && photo ? photo : "",
          website,
        }),
      });
      let payload: DemandeResponse = {};
      try {
        payload = (await response.json()) as DemandeResponse;
      } catch {
        payload = {};
      }
      if (!response.ok || !payload.ok || !payload.id || !payload.key || !payload.pickupNo) {
        if (payload.fields) setErrors(payload.fields);
        setFormError(
          payload.error ??
            "Impossible d'enregistrer votre demande pour le moment. Réessayez dans quelques instants."
        );
        return;
      }
      const productName = selected?.name ?? "Produit";
      saveSuiviEntry({
        id: payload.id,
        key: payload.key,
        pickupNo: payload.pickupNo,
        productName,
      });
      setResult({
        pickupNo: payload.pickupNo,
        whatsappUrl: payload.whatsappUrl ?? null,
        productName,
      });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch {
      setFormError("Connexion interrompue. Vérifiez votre réseau puis réessayez.");
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <div className="confirmation" role="status" aria-live="polite">
        <p className="eyebrow">Demande enregistrée</p>
        <p className="confirmation__label">Votre numéro de suivi</p>
        <p className="confirmation__no">{result.pickupNo}</p>
        <p className="confirmation__text">
          Votre demande pour <strong>{result.productName}</strong> est bien arrivée. La pharmacie
          vous répondra en privé : le prix et les instructions de retrait s&apos;afficheront sur
          votre suivi.
        </p>
        <div className="confirmation__actions">
          <ButtonLink href="/suivi" variant="primary">
            Suivre ma demande et activer les alertes
            <ArrowRightIcon width={17} height={17} />
          </ButtonLink>
          {result.whatsappUrl ? (
            <ButtonLink
              href={result.whatsappUrl}
              variant="ghost"
              target="_blank"
              rel="noopener noreferrer"
            >
              Prévenir la pharmacie sur WhatsApp
            </ButtonLink>
          ) : null}
        </div>
        <p className="confirmation__hint">
          <ShieldCheckIcon width={16} height={16} />
          <span>
            Conservez ce numéro. La demande et la réponse sont supprimées automatiquement après 15
            jours.
          </span>
        </p>
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            setResult(null);
            setSlug("");
            setQuantity("1");
            setNote("");
            setConsent(false);
            setPhoto("");
            setPhotoName("");
          }}
        >
          Faire une autre demande
        </button>
      </div>
    );
  }

  return (
    <form className="form-card" onSubmit={handleSubmit} noValidate>
      <p className="form-intro">
        <ShieldCheckIcon width={17} height={17} />
        <span>
          <strong>Sans inscription ni compte</strong> : remplissez simplement ce formulaire. Le
          numéro de téléphone est obligatoire ; l&apos;e-mail Gmail est facultatif.
        </span>
      </p>
      <div className="form-grid">
        <Field
          kind="select"
          id="demande-produit"
          name="productSlug"
          label="Produit souhaité"
          required
          placeholder="Choisissez un produit"
          value={slug}
          error={errors.productSlug}
          onChange={(event) => handleSlugChange(event.target.value)}
          options={products.map((product) => ({
            value: product.slug,
            label: `${product.name}${product.prescriptionRequired ? " — ordonnance requise" : ""}`,
          }))}
        />
        <Field
          id="demande-quantite"
          name="quantity"
          label="Quantité"
          type="number"
          inputMode="numeric"
          min={1}
          max={99}
          required
          value={quantity}
          error={errors.quantity}
          onChange={(event) => {
            setQuantity(event.target.value);
            clearError("quantity");
          }}
        />
        <Field
          id="demande-nom"
          name="name"
          label="Votre nom"
          autoComplete="name"
          placeholder="Ex. : Grâce Mbala"
          required
          value={name}
          error={errors.name}
          onChange={(event) => {
            setName(event.target.value);
            clearError("name");
          }}
        />
        <Field
          id="demande-telephone"
          name="phone"
          label="Votre téléphone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="081 234 5678"
          hint="Obligatoire. Format accepté : 081 234 5678 ou +243 81 234 5678. Sert uniquement à vous répondre en privé."
          required
          value={phone}
          error={errors.phone}
          onChange={(event) => {
            setPhone(event.target.value);
            clearError("phone");
          }}
        />
        <Field
          id="demande-email"
          name="email"
          label="Votre e-mail / Gmail (facultatif)"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="nom@gmail.com"
          hint="Facultatif : la pharmacie peut aussi vous répondre par Gmail. Le téléphone reste obligatoire."
          value={email}
          error={errors.email}
          onChange={(event) => {
            setEmail(event.target.value);
            clearError("email");
          }}
        />
      </div>

      {prescriptionRequired ? (
        <div className="rx-upload">
          <div className="rx-upload__head">
            <PhotoIcon width={20} height={20} />
            <div>
              <p className="rx-upload__title">Photo de l&apos;ordonnance obligatoire</p>
              <p className="rx-upload__text">
                Prenez une photo nette de l&apos;ordonnance complète (nom, cachet et signature
                visibles). Elle n&apos;est consultée que par le pharmacien et jamais publiée.
              </p>
            </div>
          </div>
          <input
            id="demande-photo"
            type="file"
            accept="image/*"
            capture="environment"
            className="visually-hidden"
            onChange={handlePhoto}
          />
          {photo ? (
            <div className="rx-upload__preview-row">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo} alt="Aperçu de l'ordonnance" className="rx-upload__preview" />
              <div className="rx-upload__preview-meta">
                <p>{photoName || "Ordonnance jointe"}</p>
                <p className="rx-upload__ok">Photo prête à être envoyée.</p>
                <div className="rx-upload__preview-actions">
                  <label htmlFor="demande-photo" className="link-btn">
                    Remplacer
                  </label>
                  <button
                    type="button"
                    className="link-btn link-btn--danger"
                    onClick={() => {
                      setPhoto("");
                      setPhotoName("");
                    }}
                  >
                    <TrashIcon width={15} height={15} />
                    Retirer
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <label htmlFor="demande-photo" className="rx-upload__btn" aria-disabled={photoBusy}>
              <PhotoIcon width={18} height={18} />
              {photoBusy ? "Préparation de la photo…" : "Prendre ou choisir la photo"}
            </label>
          )}
          {errors.prescriptionPhoto ? (
            <p className="field__error" role="alert">
              {errors.prescriptionPhoto}
            </p>
          ) : null}
        </div>
      ) : null}

      <Field
        kind="textarea"
        id="demande-note"
        name="note"
        label="Message (facultatif)"
        rows={3}
        maxLength={500}
        placeholder="Ex. : passage souhaité en fin de journée"
        hint="Ne décrivez pas de symptômes ni de détails de santé : ce message sert seulement à organiser votre demande."
        value={note}
        error={errors.note}
        onChange={(event) => {
          setNote(event.target.value);
          clearError("note");
        }}
      />

      <label className="check">
        <input
          type="checkbox"
          name="consent"
          checked={consent}
          onChange={(event) => {
            setConsent(event.target.checked);
            clearError("consent");
          }}
        />
        <span>
          J&apos;accepte que {pharmacyName} me contacte en privé au sujet de cette demande. Ma
          demande est conservée 15 jours, puis supprimée.
        </span>
      </label>
      {errors.consent ? (
        <p className="field__error" role="alert">
          {errors.consent}
        </p>
      ) : null}

      <div className="hp-field" aria-hidden="true">
        <label htmlFor="demande-website">Ne pas remplir</label>
        <input
          id="demande-website"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(event) => setWebsite(event.target.value)}
        />
      </div>

      {formError ? (
        <p className="form-error" role="alert">
          {formError}
        </p>
      ) : null}

      <div className="form-card__submit">
        <Button type="submit" variant="primary" loading={submitting} loadingLabel="Envoi en cours…" fullWidth>
          Envoyer ma demande
          <ArrowRightIcon width={17} height={17} />
        </Button>
        <p className="form-note">
          Aucun paiement en ligne. Prix communiqué en privé et retrait au comptoir.
        </p>
      </div>
      {whatsapp ? (
        <p className="form-note form-note--center">
          Vous préférez WhatsApp ? Écrivez-nous après l&apos;envoi avec votre numéro de suivi.
        </p>
      ) : null}
    </form>
  );
}
