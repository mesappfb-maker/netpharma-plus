import { z } from "zod";
import { normalizePhoneCd } from "@/lib/validation";

export const ctaStyleSchema = z.enum(["primary", "ghost"]);

export function isSafeInternalOrHttps(value: string): boolean {
  return (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) || value.startsWith("https://");
}

export const safeHrefSchema = z
  .string()
  .trim()
  .min(1, "Le lien est obligatoire.")
  .max(200, "Le lien est trop long.")
  .refine(isSafeInternalOrHttps, {
    error: "Utilisez un lien interne (/boutique…) ou une adresse https://.",
  });

export const siteCtaSchema = z.strictObject({
  label: z.string().trim().min(1, "Le texte du bouton est obligatoire.").max(40, "40 caractères maximum."),
  href: safeHrefSchema,
  style: ctaStyleSchema,
});

const optionalPhoneSchema = z
  .string()
  .trim()
  .max(30, "Numéro trop long.")
  .refine((value) => value === "" || normalizePhoneCd(value) !== null, {
    error: "Saisissez un numéro congolais valide, par exemple 081 234 5678 ou +243 81 234 5678.",
  })
  .transform((value) => (value === "" ? "" : (normalizePhoneCd(value) as string)));

const optionalEmailSchema = z
  .string()
  .trim()
  .max(120, "Adresse e-mail trop longue.")
  .refine((value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), {
    error: "Saisissez une adresse e-mail valide ou laissez vide.",
  });

const optionalItinerarySchema = z
  .string()
  .trim()
  .max(500, "Lien d'itinéraire trop long.")
  .refine((value) => value === "" || value.startsWith("https://"), {
    error: "Le lien d'itinéraire doit commencer par https:// (ex. lien Google Maps).",
  });

export const DEFAULT_HERO_IMAGE = "/ambiances/accueil.jpg";

const heroImageUrlSchema = z
  .string()
  .trim()
  .min(1, "Le visuel de la bannière est obligatoire.")
  .max(500, "Adresse de visuel trop longue.")
  .refine(isSafeInternalOrHttps, {
    error: "Indiquez un chemin interne (/ambiances/…) ou une adresse https://.",
  })
  .default(DEFAULT_HERO_IMAGE);

export const siteSettingsSchema = z.strictObject({
  pharmacyName: z.string().trim().min(1, "Le nom est obligatoire.").max(80, "80 caractères maximum."),
  baseline: z.string().trim().max(120, "Slogan trop long."),
  heroEyebrow: z.string().trim().max(80, "Accroche trop longue."),
  heroTitle: z.string().trim().min(1, "Le titre est obligatoire.").max(140, "140 caractères maximum."),
  heroText: z.string().trim().max(500, "Texte trop long (500 caractères maximum)."),
  heroImageUrl: heroImageUrlSchema,
  ctaPrimary: siteCtaSchema,
  ctaSecondary: siteCtaSchema,
  featuredTitle: z.string().trim().max(80, "Titre trop long."),
  featuredIntro: z.string().trim().max(260, "Introduction trop longue."),
  phone: optionalPhoneSchema,
  whatsapp: optionalPhoneSchema,
  email: optionalEmailSchema,
  address: z.string().trim().max(240, "Adresse trop longue."),
  openingHours: z.string().trim().max(300, "Horaires trop longs."),
  itineraryUrl: optionalItinerarySchema,
});

export type SiteCta = z.infer<typeof siteCtaSchema>;
export type SiteSettings = z.infer<typeof siteSettingsSchema>;

export const siteCategorySchema = z.strictObject({
  id: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240),
  allowedOnSite: z.boolean(),
});

export type SiteCategory = z.infer<typeof siteCategorySchema>;

const imageUrlSchema = z
  .string()
  .trim()
  .min(1, "Le visuel est obligatoire.")
  .max(500, "Adresse de visuel trop longue.")
  .refine(isSafeInternalOrHttps, {
    error: "Indiquez un chemin interne (/produits/…) ou une adresse https://.",
  });

/**
 * Fiche produit publique : le schéma est strict et ne comporte volontairement
 * aucun champ de prix. Toute tentative d'ajouter un prix est rejetée.
 */
export const siteProductSchema = z.strictObject({
  id: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1, "Le nom est obligatoire.").max(90, "90 caractères maximum."),
  categoryId: z.string().min(1, "Choisissez une catégorie."),
  summary: z.string().trim().max(180, "Accroche trop longue (180 caractères maximum)."),
  description: z.string().trim().max(1200, "Description trop longue (1 200 caractères maximum)."),
  unit: z.string().trim().max(60, "Conditionnement trop long."),
  imageUrl: imageUrlSchema,
  imageAlt: z.string().trim().min(1, "Le texte alternatif est obligatoire.").max(180),
  published: z.boolean(),
  featured: z.boolean(),
  prescriptionRequired: z.boolean(),
  demo: z.boolean(),
  createdAt: z.string().min(1),
});

export type SiteProduct = z.infer<typeof siteProductSchema>;

export const siteDataSchema = z.strictObject({
  version: z.literal(1),
  settings: siteSettingsSchema,
  categories: z.array(siteCategorySchema),
  products: z.array(siteProductSchema),
});

export type SiteData = z.infer<typeof siteDataSchema>;

export const requestStatusSchema = z.enum(["nouvelle", "repondue", "traitee"]);
export type RequestStatus = z.infer<typeof requestStatusSchema>;

export const requestRecordSchema = z.strictObject({
  id: z.string().min(1),
  pickupNo: z.string().min(1),
  createdAt: z.string().min(1),
  name: z.string(),
  phone: z.string(),
  email: z.string().max(120).optional(),
  note: z.string(),
  productId: z.string(),
  productSlug: z.string(),
  productName: z.string(),
  quantity: z.number().int().min(1),
  requiresPrescription: z.boolean(),
  hasPrescriptionPhoto: z.boolean(),
  status: requestStatusSchema,
  accessKey: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  reply: z.string().max(2000).optional(),
  repliedAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export type RequestRecord = z.infer<typeof requestRecordSchema>;

export interface PublicTrackingView {
  id: string;
  pickupNo: string;
  productName: string;
  quantity: number;
  createdAt: string;
  requiresPrescription: boolean;
  status: RequestStatus;
  reply: string;
  repliedAt: string;
}

export const adminReplySchema = z
  .string({ error: "Écrivez une réponse." })
  .trim()
  .min(2, "Écrivez une réponse (2 caractères minimum).")
  .max(2000, "Réponse trop longue (2 000 caractères maximum).")
  .refine((value) => !/[<>]/.test(value), {
    error: "Les caractères < et > ne sont pas autorisés dans une réponse.",
  });

const PRESCRIPTION_DATA_URL = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export const MAX_PRESCRIPTION_DATA_URL_LENGTH = 3_500_000;

export const demandeInputSchema = z.strictObject({
  productSlug: z
    .string({ error: "Choisissez un produit." })
    .trim()
    .regex(/^[a-z0-9-]+$/, "Choisissez un produit."),
  quantity: z.coerce
    .number({ error: "Quantité invalide." })
    .int("Quantité invalide.")
    .min(1, "Quantité invalide.")
    .max(99, "Quantité maximale : 99."),
  name: z
    .string({ error: "Indiquez votre nom." })
    .trim()
    .min(2, "Indiquez votre nom (2 caractères minimum).")
    .max(80, "Nom trop long (80 caractères maximum)."),
  phone: z
    .string({ error: "Le numéro de téléphone est obligatoire." })
    .trim()
    .min(1, "Le numéro de téléphone est obligatoire.")
    .refine((value) => normalizePhoneCd(value) !== null, {
      error: "Saisissez un numéro congolais valide, par exemple 081 234 5678 ou +243 81 234 5678.",
    })
    .transform((value) => normalizePhoneCd(value) as string),
  email: z
    .string()
    .trim()
    .max(120, "Adresse e-mail trop longue (120 caractères maximum).")
    .refine((value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), {
      error: "Saisissez une adresse e-mail valide (ex. nom@gmail.com) ou laissez vide.",
    })
    .transform((value) => value.toLowerCase())
    .optional()
    .default(""),
  note: z
    .string()
    .trim()
    .max(500, "Message trop long (500 caractères maximum).")
    .optional()
    .default(""),
  consent: z
    .boolean({ error: "Merci d'accepter d'être contacté au sujet de votre demande." })
    .refine((value) => value === true, {
      error: "Merci d'accepter d'être contacté au sujet de votre demande.",
    }),
  prescriptionPhoto: z
    .string()
    .max(MAX_PRESCRIPTION_DATA_URL_LENGTH, "La photo est trop lourde (2,5 Mo maximum).")
    .refine((value) => value === "" || PRESCRIPTION_DATA_URL.test(value), {
      error: "La photo doit être une image JPEG, PNG ou WebP.",
    })
    .optional()
    .nullable(),
  website: z.string().max(0, "Demande invalide.").optional().default(""),
});

export type DemandeInput = z.input<typeof demandeInputSchema>;
export type DemandeParsed = z.output<typeof demandeInputSchema>;

export function isValidPrescriptionDataUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && PRESCRIPTION_DATA_URL.test(value);
}
