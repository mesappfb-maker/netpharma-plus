"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { usePathname } from "next/navigation";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { MobileMenu } from "@/components/MobileMenu";
import { MobileMenuPanel } from "@/components/MobileMenuPanel";
import { ProductCard } from "@/components/ProductCard";
import { contactFormSchema } from "@/lib/validation";
import type { ContactFormInput } from "@/lib/validation";

const SHOWCASE_PRODUCTS = [
  {
    slug: "trousse-premiers-secours",
    name: "Trousse de premiers secours",
    summary: "Trousse complète pour les petits soins du quotidien.",
    categoryLabel: "Premiers secours",
    imageUrl: "/produits/trousse-premiers-secours.jpg",
    imageAlt: "Trousse de premiers secours",
    prescriptionRequired: false,
  },
  {
    slug: "tensiometre-electronique",
    name: "Tensiomètre électronique",
    summary: "Mesure tensionnelle à domicile, brassard adulte.",
    categoryLabel: "Diagnostic",
    imageUrl: "/produits/tensiometre-electronique.jpg",
    imageAlt: "Tensiomètre électronique avec brassard",
    prescriptionRequired: false,
  },
  {
    slug: "compresses-steriles",
    name: "Compresses stériles",
    summary: "Compresses stériles à usage unique pour pansements.",
    categoryLabel: "Premiers secours",
    imageUrl: "/produits/compresses-steriles.jpg",
    imageAlt: "Compresses stériles",
    prescriptionRequired: true,
  },
] as const;

export function ProductShowcase() {
  const [wished, setWished] = useState<Record<string, boolean>>({
    "tensiometre-electronique": true,
  });
  const [feedback, setFeedback] = useState<string>("");

  return (
    <>
      <div className="grid-products">
        {SHOWCASE_PRODUCTS.map((product) => (
          <ProductCard
            key={product.slug}
            slug={product.slug}
            name={product.name}
            summary={product.summary}
            categoryLabel={product.categoryLabel}
            imageUrl={product.imageUrl}
            imageAlt={product.imageAlt}
            prescriptionRequired={product.prescriptionRequired}
            demo
            wishlisted={Boolean(wished[product.slug])}
            onToggleWishlist={(slug, next) => {
              const found = SHOWCASE_PRODUCTS.find((item) => item.slug === slug);
              setWished((prev) => ({ ...prev, [slug]: next }));
              setFeedback(
                next
                  ? `Favori ajouté : ${found?.name ?? slug}.`
                  : `Favori retiré : ${found?.name ?? slug}.`
              );
            }}
          />
        ))}
      </div>
      {feedback ? (
        <p className="status-box" role="status" aria-live="polite">
          {feedback}
        </p>
      ) : null}
    </>
  );
}

export function InteractiveFieldDemo() {
  const [values, setValues] = useState<ContactFormInput>({
    phone: "",
    topic: "commande",
    message: "",
  });
  const [errors, setErrors] = useState<Partial<Record<keyof ContactFormInput, string>>>({});
  const [status, setStatus] = useState<string>("");

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = contactFormSchema.safeParse(values);
    if (!parsed.success) {
      const nextErrors: Partial<Record<keyof ContactFormInput, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "phone" || key === "topic" || key === "message") {
          if (!nextErrors[key]) nextErrors[key] = issue.message;
        }
      }
      setErrors(nextErrors);
      setStatus("Le formulaire contient des erreurs à corriger.");
      return;
    }
    setErrors({});
    setStatus(`Formulaire valide par Zod. Numéro normalisé retenu : ${parsed.data.phone}.`);
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="sg-grid-3">
        <Field
          id="sg-phone"
          name="phone"
          label="Numéro de téléphone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="081 234 5678"
          hint="Obligatoire pour toute demande, même sans compte. Normalisé en +243."
          required
          value={values.phone}
          error={errors.phone}
          onChange={(event) => {
            setValues((prev) => ({ ...prev, phone: event.target.value }));
            if (errors.phone) setErrors((prev) => ({ ...prev, phone: undefined }));
          }}
        />
        <Field
          kind="select"
          id="sg-topic"
          name="topic"
          label="Motif de la demande"
          required
          value={values.topic}
          error={errors.topic}
          options={[
            { value: "commande", label: "Demande de prix" },
            { value: "ordonnance", label: "Ordonnance" },
            { value: "conseil", label: "Conseil parapharmacie" },
            { value: "autre", label: "Autre question" },
          ]}
          onChange={(event) =>
            setValues((prev) => ({
              ...prev,
              topic: event.target.value as ContactFormInput["topic"],
            }))
          }
        />
        <Field
          id="sg-phone-disabled"
          name="phone_disabled"
          label="Champ désactivé"
          value="+243 81 000 00 00 (lecture bloquée)"
          disabled
          readOnly
          hint="État disabled : non modifiable par l'utilisateur."
        />
      </div>
      <div style={{ marginTop: "1rem" }}>
        <Field
          kind="textarea"
          id="sg-message"
          name="message"
          label="Votre message"
          hint="Ne pas mentionner de détail de santé : le message sert uniquement à organiser le retrait ou la livraison."
          required
          value={values.message}
          error={errors.message}
          onChange={(event) => {
            setValues((prev) => ({ ...prev, message: event.target.value }));
            if (errors.message) setErrors((prev) => ({ ...prev, message: undefined }));
          }}
        />
      </div>
      <div className="sg-row" style={{ marginTop: "1rem" }}>
        <Button type="submit" variant="primary">
          Tester la validation Zod
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setValues({ phone: "081 234 5678", topic: "commande", message: "" });
            setErrors({});
            setStatus("Exemple pré-rempli : envoyez pour voir l'état d'erreur sur le message.");
          }}
        >
          Pré-remplir un numéro valide
        </Button>
      </div>
      {status ? (
        <p
          className={`status-box${Object.values(errors).some(Boolean) ? " status-box--error" : ""}`}
          role={Object.values(errors).some(Boolean) ? "alert" : "status"}
          aria-live="polite"
        >
          {status}
        </p>
      ) : null}
    </form>
  );
}

export function LoadingButtonDemo() {
  const [loading, setLoading] = useState(false);

  return (
    <Button
      variant="primary"
      loading={loading}
      loadingLabel="Envoi en cours…"
      onClick={() => {
        setLoading(true);
        window.setTimeout(() => setLoading(false), 2000);
      }}
    >
      Simuler l&apos;envoi (état loading)
    </Button>
  );
}

export function MobileMenuShowcase() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();

  return (
    <div className="sg-row" style={{ alignItems: "flex-start", gap: "2rem" }}>
      <div>
        <p style={{ marginTop: 0, color: "var(--muted)", maxWidth: "26rem" }}>
          Testez le tiroir modal accessible : ouverture au bouton, focus placé sur « Fermer », boucle
          de tabulation dans le panneau, fermeture avec la touche Échap ou le fond assombri, puis
          retour du focus au bouton.
        </p>
        <Button
          ref={triggerRef}
          variant="primary"
          aria-expanded={open}
          aria-controls="styleguide-mobile-menu-dialog"
          onClick={() => setOpen(true)}
        >
          Ouvrir le menu mobile modal
        </Button>
        <MobileMenu
          open={open}
          onClose={() => setOpen(false)}
          dialogId="styleguide-mobile-menu-dialog"
          returnFocusRef={triggerRef}
        />
      </div>

      <div className="device-frame" aria-label="Aperçu visuel du panneau de menu mobile à 340 pixels">
        <MobileMenuPanel pathname={pathname} />
      </div>
    </div>
  );
}
