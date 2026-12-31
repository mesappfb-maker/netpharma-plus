import { z } from "zod";
import { parseCoordinate } from "./geo";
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

const optionalCoordinateSchema = (limit: number, label: string) =>
  z
    .string()
    .trim()
    .max(20, "Coordonnée trop longue.")
    .refine((value) => value === "" || parseCoordinate(value, limit) !== null, {
      error: `${label} invalide : indiquez un nombre entre -${limit} et ${limit}.`,
    })
    .transform((value) => (value === "" ? "" : value.trim().replace(",", ".")))
    .default("");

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
  /** Mode publicité : le bandeau n'affiche que l'image en fond, sans texte ni boutons. */
  heroImageOnly: z.boolean().default(false),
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
  latitude: optionalCoordinateSchema(90, "Latitude"),
  longitude: optionalCoordinateSchema(180, "Longitude"),
});

export type SiteCta = z.infer<typeof siteCtaSchema>;
export type SiteSettings = z.infer<typeof siteSettingsSchema>;

export const siteCategorySchema = z.strictObject({
  id: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240),
  allowedOnSite: z.boolean(),
  /** Catégorie autorisée mais retirée des menus et listes : ses produits restent trouvables par la recherche. */
  hidden: z.boolean().optional(),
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

export const requestItemSchema = z.strictObject({
  productId: z.string().min(1),
  productSlug: z.string().min(1),
  productName: z.string().min(1).max(160),
  quantity: z.number().int().min(1).max(99),
  requiresPrescription: z.boolean(),
  /** Article décrit librement par le client (« je ne trouve pas mon produit »). */
  free: z.boolean().optional(),
});

export type RequestItem = z.infer<typeof requestItemSchema>;

export const MAX_REQUEST_ITEMS = 20;
export const MAX_FREE_ITEMS = 5;

export const requestLocationSchema = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100000).optional(),
});

export type RequestLocation = z.infer<typeof requestLocationSchema>;

export const requestRecordSchema = z.strictObject({
  id: z.string().min(1),
  pickupNo: z.string().min(1),
  createdAt: z.string().min(1),
  name: z.string(),
  phone: z.string(),
  email: z.string().max(120).optional(),
  note: z.string(),
  items: z.array(requestItemSchema).min(1).max(MAX_REQUEST_ITEMS),
  requiresPrescription: z.boolean(),
  hasPrescriptionPhoto: z.boolean(),
  status: requestStatusSchema,
  accessKey: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  location: requestLocationSchema.optional(),
  reply: z.string().max(2000).optional(),
  repliedAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

export type RequestRecord = z.infer<typeof requestRecordSchema>;

export interface PublicTrackingItem {
  name: string;
  quantity: number;
  free: boolean;
  requiresPrescription: boolean;
}

export interface PublicTrackingView {
  id: string;
  pickupNo: string;
  items: PublicTrackingItem[];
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

const productSlugSchema = z
  .string({ error: "Choisissez un produit." })
  .trim()
  .regex(/^[a-z0-9-]+$/, "Choisissez un produit.");

export const demandeInputSchema = z
  .strictObject({
    items: z
      .array(
        z.strictObject({
          productSlug: productSlugSchema,
          quantity: z.coerce
            .number({ error: "Quantité invalide." })
            .int("Quantité invalide.")
            .min(1, "Quantité invalide.")
            .max(99, "Quantité maximale : 99."),
        }),
        { error: "Choisissez au moins un produit." }
      )
      .max(MAX_REQUEST_ITEMS, `Sélectionnez au plus ${MAX_REQUEST_ITEMS} produits.`)
      .optional()
      .default([]),
    freeItems: z
      .array(
        z
          .string({ error: "Précisez le produit recherché." })
          .trim()
          .min(2, "Précisez le produit recherché (2 caractères minimum).")
          .max(120, "120 caractères maximum.")
      )
      .max(MAX_FREE_ITEMS, `Décrivez au plus ${MAX_FREE_ITEMS} produits introuvables.`)
      .optional()
      .default([]),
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
    location: requestLocationSchema.optional().nullable(),
    website: z.string().max(0, "Demande invalide.").optional().default(""),
  })
  .superRefine((value, ctx) => {
    const total = value.items.length + value.freeItems.length;
    if (total === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: "Choisissez au moins un produit ou décrivez celui que vous recherchez.",
      });
    }
    if (total > MAX_REQUEST_ITEMS) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: `Sélectionnez au plus ${MAX_REQUEST_ITEMS} produits par demande.`,
      });
    }
  });

export type DemandeInput = z.input<typeof demandeInputSchema>;
export type DemandeParsed = z.output<typeof demandeInputSchema>;

export const CLIENT_ID_PATTERN = /^[a-f0-9]{16}$/;
export const CLIENT_PHONE_PATTERN = /^\+243\d{9}$/;

/** Compte client facultatif : fiche publique stockée dans le KV (sans mot de passe). */
export const clientAccountSchema = z.strictObject({
  id: z.string().regex(CLIENT_ID_PATTERN),
  name: z.string().trim().min(2).max(80),
  phone: z.string().regex(CLIENT_PHONE_PATTERN),
  email: z.string().max(120),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type ClientAccount = z.infer<typeof clientAccountSchema>;

const accountNameSchema = z
  .string({ error: "Indiquez votre nom." })
  .trim()
  .min(2, "Indiquez votre nom (2 caractères minimum).")
  .max(80, "Nom trop long (80 caractères maximum).");

const accountPhoneSchema = z
  .string({ error: "Le numéro de téléphone est obligatoire." })
  .trim()
  .min(1, "Le numéro de téléphone est obligatoire.")
  .refine((value) => normalizePhoneCd(value) !== null, {
    error: "Saisissez un numéro congolais valide, par exemple 081 234 5678 ou +243 81 234 5678.",
  })
  .transform((value) => normalizePhoneCd(value) as string);

const accountPasswordSchema = z
  .string({ error: "Choisissez un mot de passe." })
  .min(8, "Choisissez au moins 8 caractères.")
  .max(128, "Mot de passe trop long (128 caractères maximum).");

const accountEmailSchema = z
  .string()
  .trim()
  .max(120, "Adresse e-mail trop longue (120 caractères maximum).")
  .refine((value) => value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), {
    error: "Saisissez une adresse e-mail valide (ex. nom@gmail.com) ou laissez vide.",
  })
  .transform((value) => value.toLowerCase());

export const clientRegisterSchema = z
  .strictObject({
    name: accountNameSchema,
    phone: accountPhoneSchema,
    email: accountEmailSchema.optional().default(""),
    password: accountPasswordSchema,
    confirm: z
      .string({ error: "Confirmez votre mot de passe." })
      .min(1, "Confirmez votre mot de passe.")
      .max(128, "Mot de passe trop long."),
  })
  .superRefine((value, ctx) => {
    if (value.password !== value.confirm) {
      ctx.addIssue({
        code: "custom",
        path: ["confirm"],
        message: "Les deux mots de passe ne correspondent pas.",
      });
    }
  });

export const clientLoginSchema = z.strictObject({
  phone: accountPhoneSchema,
  password: z
    .string({ error: "Saisissez votre mot de passe." })
    .min(1, "Saisissez votre mot de passe.")
    .max(128, "Mot de passe trop long."),
});

export const clientProfileSchema = z.strictObject({
  name: accountNameSchema,
  email: accountEmailSchema,
});

/** Catalogue poussé par NetPharma+ : aucune notion de prix n'est acceptée. */
const catalogueRefSchema = z.union([
  z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  z.string().trim().min(1).max(60),
]);

export const cataloguePushSchema = z.strictObject({
  branche: z.strictObject({
    code: z.string().trim().min(1, "Code de branche obligatoire.").max(20),
    nom: z.string().trim().max(120).optional().default(""),
  }),
  categories: z
    .array(
      z.strictObject({
        id: catalogueRefSchema,
        nom: z.string().trim().min(1).max(120),
      })
    )
    .max(500),
  produits: z
    .array(
      z.strictObject({
        id: catalogueRefSchema,
        nom: z.string().trim().min(1).max(200),
        categorieId: catalogueRefSchema.nullable().optional(),
        dci: z.string().trim().max(160).optional().default(""),
        dosage: z.string().trim().max(80).optional().default(""),
        forme: z.string().trim().max(80).optional().default(""),
        conditionnement: z.string().trim().max(120).optional().default(""),
      })
    )
    .max(5000),
});

export type CataloguePush = z.output<typeof cataloguePushSchema>;

export const catalogueMetaSchema = z.strictObject({
  brancheCode: z.string().min(1),
  brancheNom: z.string(),
  syncedAt: z.string().min(1),
  productCount: z.number().int().min(0),
  categoryCount: z.number().int().min(0),
  publishedCount: z.number().int().min(0),
});

export type CatalogueMeta = z.infer<typeof catalogueMetaSchema>;

export function isValidPrescriptionDataUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && PRESCRIPTION_DATA_URL.test(value);
}
