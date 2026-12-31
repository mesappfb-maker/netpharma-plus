"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import Link from "next/link";
import { compressImageFile } from "@/lib/image";
import { saveSuiviEntry } from "@/lib/pwa";
import { formatDistanceKm, haversineKm } from "@/lib/site/geo";
import type { GeoPoint, SharedLocation } from "@/lib/site/geo";
import {
  addToSelection,
  clearSelection,
  ensureInSelection,
  removeFromSelection,
  setSelectionQuantity,
} from "@/lib/selection";
import { Button, ButtonLink } from "./Button";
import { Field } from "./Field";
import { ArrowRightIcon, MapPinIcon, PhotoIcon, PlusIcon, ShieldCheckIcon, TrashIcon } from "./icons";
import { useSelection } from "./useSelection";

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
  defaultName?: string;
  defaultPhone?: string;
  defaultEmail?: string;
  whatsapp: string;
  pharmacyName: string;
  pharmacyCoords?: GeoPoint | null;
}

interface DemandeResultLine {
  name: string;
  quantity: number;
  free: boolean;
}

interface DemandeResult {
  pickupNo: string;
  whatsappUrl: string | null;
  summary: string;
  lines: DemandeResultLine[];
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

interface FreeItem {
  id: number;
  value: string;
}

const MAX_FREE = 5;
const MAX_LINES = 20;

function summarizeLines(lines: DemandeResultLine[]): string {
  const first = lines[0];
  if (!first) return "Demande";
  const others = lines.length - 1;
  return others > 0 ? `${first.name} +${others} autre${others > 1 ? "s" : ""}` : first.name;
}

export function DemandeForm({
  products,
  defaultSlug = "",
  defaultName = "",
  defaultPhone = "",
  defaultEmail = "",
  whatsapp,
  pharmacyName,
  pharmacyCoords = null,
}: DemandeFormProps) {
  const selection = useSelection();
  const productBySlug = useMemo(
    () => new Map(products.map((product) => [product.slug, product])),
    [products]
  );
  const groups = useMemo(() => {
    const map = new Map<string, DemandeProductOption[]>();
    for (const product of products) {
      const list = map.get(product.categoryLabel);
      if (list) list.push(product);
      else map.set(product.categoryLabel, [product]);
    }
    return Array.from(map.entries());
  }, [products]);

  const [picker, setPicker] = useState("");
  const [freeItems, setFreeItems] = useState<FreeItem[]>([]);
  const freeIdRef = useRef(1);
  const [name, setName] = useState(defaultName);
  const [phone, setPhone] = useState(defaultPhone);
  const [email, setEmail] = useState(defaultEmail);
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState("");
  const [photo, setPhoto] = useState("");
  const [photoName, setPhotoName] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [position, setPosition] = useState<SharedLocation | null>(null);
  const [positionStatus, setPositionStatus] = useState<"idle" | "locating" | "error">("idle");
  const [positionError, setPositionError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<DemandeResult | null>(null);

  useEffect(() => {
    if (!defaultSlug) return;
    const product = products.find((item) => item.slug === defaultSlug);
    if (product) ensureInSelection({ slug: product.slug, name: product.name });
  }, [defaultSlug, products]);

  const lines = selection.map((line) => ({
    ...line,
    product: productBySlug.get(line.slug),
  }));
  const activeLines = lines.filter((line) => line.product !== undefined);
  const prescriptionRequired = activeLines.some((line) => line.product?.prescriptionRequired);
  const totalLines = activeLines.length + freeItems.filter((item) => item.value.trim().length > 0).length;
  const distanceKm = position && pharmacyCoords ? haversineKm(position, pharmacyCoords) : null;

  const clearError = (key: string) => {
    setErrors((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setFormError("");
  };

  const handlePick = (slug: string) => {
    setPicker("");
    if (!slug) return;
    const product = productBySlug.get(slug);
    if (!product) return;
    addToSelection({ slug: product.slug, name: product.name }, 1);
    clearError("items");
  };

  const addFreeItem = () => {
    if (freeItems.length >= MAX_FREE) return;
    const id = freeIdRef.current;
    freeIdRef.current += 1;
    setFreeItems((previous) => [...previous, { id, value: "" }]);
    clearError("items");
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

  const sharePosition = () => {
    if (!pharmacyCoords) return;
    if (typeof navigator === "undefined" || !("geolocation" in navigator) || !navigator.geolocation) {
      setPositionStatus("error");
      setPositionError(
        "La localisation n'est pas disponible sur cet appareil. Vous pouvez envoyer votre demande sans partager votre position."
      );
      return;
    }
    setPositionStatus("locating");
    setPositionError("");
    navigator.geolocation.getCurrentPosition(
      (result) => {
        const accuracy = Number(result.coords.accuracy);
        setPosition({
          latitude: Number(result.coords.latitude.toFixed(6)),
          longitude: Number(result.coords.longitude.toFixed(6)),
          ...(Number.isFinite(accuracy) && accuracy > 0
            ? { accuracy: Math.min(100000, Math.round(accuracy)) }
            : {}),
        });
        setPositionStatus("idle");
      },
      (error) => {
        setPositionStatus("error");
        if (error.code === 1) {
          setPositionError(
            "Localisation refusée. Vous pouvez envoyer votre demande sans partager votre position."
          );
        } else if (error.code === 3) {
          setPositionError(
            "La localisation a pris trop de temps. Réessayez ou envoyez sans partager votre position."
          );
        } else {
          setPositionError(
            "Position indisponible pour le moment. Réessayez ou envoyez sans partager votre position."
          );
        }
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 }
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const freeLabels = freeItems.map((item) => item.value.trim()).filter((value) => value.length > 0);
    const clientErrors: Record<string, string> = {};
    if (activeLines.length === 0 && freeLabels.length === 0) {
      clientErrors.items = "Choisissez au moins un produit ou décrivez celui que vous recherchez.";
    }
    if (freeLabels.some((label) => label.length < 2)) {
      clientErrors.freeItems = "Précisez le produit recherché (2 caractères minimum).";
    }
    if (activeLines.length + freeLabels.length > MAX_LINES) {
      clientErrors.items = `Sélectionnez au plus ${MAX_LINES} produits par demande.`;
    }
    if (name.trim().length < 2) clientErrors.name = "Indiquez votre nom (2 caractères minimum).";
    if (!phone.trim()) clientErrors.phone = "Le numéro de téléphone est obligatoire.";
    else if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      clientErrors.email = "Saisissez une adresse e-mail valide (ex. nom@gmail.com) ou laissez vide.";
    }
    if (prescriptionRequired && !photo) {
      clientErrors.prescriptionPhoto = "Un des produits sélectionnés exige une photo lisible de votre ordonnance.";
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
          items: activeLines.map((line) => ({ productSlug: line.slug, quantity: line.quantity })),
          freeItems: freeLabels,
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim(),
          note: note.trim(),
          consent,
          prescriptionPhoto: prescriptionRequired && photo ? photo : "",
          ...(position ? { location: position } : {}),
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
      const resultLines: DemandeResultLine[] = [
        ...activeLines.map((line) => ({
          name: line.product?.name ?? line.name,
          quantity: line.quantity,
          free: false,
        })),
        ...freeLabels.map((label) => ({ name: label, quantity: 1, free: true })),
      ];
      const summary = summarizeLines(resultLines);
      saveSuiviEntry({
        id: payload.id,
        key: payload.key,
        pickupNo: payload.pickupNo,
        productName: summary.slice(0, 120),
      });
      clearSelection();
      setResult({
        pickupNo: payload.pickupNo,
        whatsappUrl: payload.whatsappUrl ?? null,
        summary,
        lines: resultLines,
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
          Votre demande pour <strong>{result.summary}</strong> est bien arrivée. La pharmacie
          vous répondra en privé : le prix et les instructions de retrait ou de livraison
          s&apos;afficheront sur votre suivi.
        </p>
        <ul className="confirmation__lines" aria-label="Produits demandés">
          {result.lines.map((line, index) => (
            <li key={`${line.name}-${index}`}>
              <span>
                {line.name}
                {line.free ? <span className="badge">Demande libre</span> : null}
              </span>
              <span className="confirmation__line-qty">× {line.quantity}</span>
            </li>
          ))}
        </ul>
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
            setFreeItems([]);
            setNote("");
            setConsent(false);
            setPhoto("");
            setPhotoName("");
            setPosition(null);
            setPositionStatus("idle");
            setPositionError("");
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
          <strong>Sans inscription ni compte</strong> : composez votre sélection de produits,
          indiquez vos coordonnées et envoyez. Le numéro de téléphone est obligatoire ;
          l&apos;e-mail Gmail est facultatif. Un{" "}
          <Link href="/inscription">compte facultatif</Link> permet de retrouver toutes vos
          demandes au même endroit.
        </span>
      </p>

      <section className="selection" aria-labelledby="selection-titre">
        <div className="selection__head">
          <h2 id="selection-titre" className="selection__title">
            Ma sélection
          </h2>
          {totalLines > 0 ? (
            <span className="selection__count">
              {totalLines} produit{totalLines > 1 ? "s" : ""}
            </span>
          ) : null}
        </div>

        {products.length > 0 ? (
          <div className="selection__add">
            <label htmlFor="demande-ajouter" className="selection__label">
              Ajouter un produit de la boutique
            </label>
            <select
              id="demande-ajouter"
              name="addProduct"
              className="selection__select"
              value={picker}
              onChange={(event) => handlePick(event.target.value)}
            >
              <option value="">Choisir un produit…</option>
              {groups.map(([label, items]) => (
                <optgroup key={label} label={label}>
                  {items.map((product) => (
                    <option key={product.slug} value={product.slug}>
                      {product.name}
                      {product.prescriptionRequired ? " — ordonnance requise" : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
        ) : null}

        {lines.length === 0 ? (
          <p className="selection__empty">
            Votre sélection est vide. Ajoutez un produit depuis la liste ci-dessus ou décrivez
            ci-dessous le produit que vous recherchez.
          </p>
        ) : (
          <ul className="selection__list">
            {lines.map((line) => {
              const label = line.product?.name ?? line.name;
              return (
                <li key={line.slug} className={`selection__row${line.product ? "" : " selection__row--gone"}`}>
                  <div className="selection__info">
                    <p className="selection__name">{label}</p>
                    {line.product ? (
                      <p className="selection__meta">
                        {line.product.categoryLabel}
                        {line.product.unit ? ` · ${line.product.unit}` : ""}
                      </p>
                    ) : (
                      <p className="selection__meta selection__meta--warn">
                        Ce produit n&apos;est plus proposé — retirez-le de votre sélection.
                      </p>
                    )}
                    {line.product?.prescriptionRequired ? (
                      <span className="badge badge--rx">Ordonnance requise</span>
                    ) : null}
                  </div>
                  <div className="selection__qty" role="group" aria-label={`Quantité pour ${label}`}>
                    <button
                      type="button"
                      className="qty-btn"
                      aria-label={`Diminuer la quantité de ${label}`}
                      disabled={line.quantity <= 1}
                      onClick={() => setSelectionQuantity(line.slug, line.quantity - 1)}
                    >
                      −
                    </button>
                    <span className="qty-value" aria-live="polite">
                      {line.quantity}
                    </span>
                    <button
                      type="button"
                      className="qty-btn"
                      aria-label={`Augmenter la quantité de ${label}`}
                      disabled={line.quantity >= 99}
                      onClick={() => setSelectionQuantity(line.slug, line.quantity + 1)}
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className="link-btn link-btn--danger selection__remove"
                    aria-label={`Retirer ${label} de ma sélection`}
                    onClick={() => removeFromSelection(line.slug)}
                  >
                    <TrashIcon width={15} height={15} />
                    Retirer
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {errors.items ? (
          <p className="field__error" role="alert">
            {errors.items}
          </p>
        ) : null}
      </section>

      <fieldset className="demande-free">
        <legend>Vous ne trouvez pas votre produit ?</legend>
        <p className="demande-free__text">
          Décrivez-le (nom, dosage, marque…) : la pharmacie vous répondra même s&apos;il ne figure
          pas dans la boutique.
        </p>
        {freeItems.map((item, index) => (
          <div key={item.id} className="demande-free__row">
            <Field
              id={`demande-libre-${item.id}`}
              name={`freeItem-${item.id}`}
              label={`Produit recherché ${index + 1}`}
              placeholder="Ex. : Doliprane 1000 mg, boîte de 8"
              maxLength={120}
              value={item.value}
              error={index === 0 ? errors.freeItems : undefined}
              onChange={(event) => {
                const value = event.target.value;
                setFreeItems((previous) =>
                  previous.map((entry) => (entry.id === item.id ? { ...entry, value } : entry))
                );
                clearError("freeItems");
              }}
            />
            <button
              type="button"
              className="link-btn link-btn--danger demande-free__remove"
              aria-label={`Retirer le produit recherché ${index + 1}`}
              onClick={() => {
                setFreeItems((previous) => previous.filter((entry) => entry.id !== item.id));
                clearError("freeItems");
              }}
            >
              <TrashIcon width={15} height={15} />
              Retirer
            </button>
          </div>
        ))}
        {freeItems.length < MAX_FREE ? (
          <Button type="button" variant="ghost" size="sm" onClick={addFreeItem}>
            <PlusIcon width={15} height={15} />
            Ajouter un produit introuvable
          </Button>
        ) : null}
      </fieldset>

      <div className="form-grid">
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

      {pharmacyCoords ? (
        <fieldset className="demande-free demande-geo">
          <legend>Livraison : partager ma position (facultatif)</legend>
          <p className="demande-free__text">
            Pour une livraison, laissez la pharmacie estimer la distance qui la sépare de vous.
            Votre position n&apos;est demandée qu&apos;après votre autorisation et n&apos;est
            jamais affichée publiquement.
          </p>
          {position ? (
            <div className="demande-geo__ready">
              <p className="demande-geo__ok">
                <MapPinIcon width={16} height={16} />
                <span>
                  Position partagée
                  {distanceKm !== null
                    ? ` · à environ ${formatDistanceKm(distanceKm)} de la pharmacie`
                    : ""}
                  {position.accuracy ? ` (précision ± ${position.accuracy} m)` : ""}.
                </span>
              </p>
              <button
                type="button"
                className="link-btn link-btn--danger"
                onClick={() => {
                  setPosition(null);
                  setPositionStatus("idle");
                  setPositionError("");
                }}
              >
                <TrashIcon width={15} height={15} />
                Retirer ma position
              </button>
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              loading={positionStatus === "locating"}
              loadingLabel="Recherche de la position…"
              onClick={sharePosition}
            >
              <MapPinIcon width={16} height={16} />
              Partager ma position
            </Button>
          )}
          {positionStatus === "locating" ? (
            <p className="form-note" role="status">
              Recherche de votre position…
            </p>
          ) : null}
          {positionError ? (
            <p className="field__error" role="alert">
              {positionError}
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {prescriptionRequired ? (
        <div className="rx-upload">
          <div className="rx-upload__head">
            <PhotoIcon width={20} height={20} />
            <div>
              <p className="rx-upload__title">Photo de l&apos;ordonnance obligatoire</p>
              <p className="rx-upload__text">
                Un des produits sélectionnés nécessite une ordonnance. Prenez une photo nette de
                l&apos;ordonnance complète (nom, cachet et signature visibles). Elle n&apos;est
                consultée que par le pharmacien et jamais publiée.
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
          Aucun paiement en ligne. Prix communiqué en privé. Retrait au comptoir ou livraison.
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
