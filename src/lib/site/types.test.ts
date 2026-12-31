// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createSeedData, DEFAULT_SETTINGS } from "./seed";
import {
  adminReplySchema,
  demandeInputSchema,
  isValidPrescriptionDataUrl,
  MAX_PRESCRIPTION_DATA_URL_LENGTH,
  requestRecordSchema,
  safeHrefSchema,
  siteDataSchema,
  siteProductSchema,
  siteSettingsSchema,
} from "./types";
import type { SiteProduct } from "./types";

function sampleProduct(): SiteProduct {
  const product = createSeedData().products[0];
  if (!product) throw new Error("Seed vide");
  return product;
}

const PNG_DATA_URL = `data:image/png;base64,${btoa("\x89PNG\r\n\x1a\n")}`;

describe("siteProductSchema — aucun prix possible", () => {
  it("accepte un produit valide du seed", () => {
    expect(siteProductSchema.safeParse(sampleProduct()).success).toBe(true);
  });

  it("rejette un champ price inconnu", () => {
    const withPrice = { ...sampleProduct(), price: 12 };
    const result = siteProductSchema.safeParse(withPrice);
    expect(result.success).toBe(false);
  });

  it("rejette un champ devise ou stock inconnu", () => {
    expect(siteProductSchema.safeParse({ ...sampleProduct(), currency: "CDF" }).success).toBe(false);
    expect(siteProductSchema.safeParse({ ...sampleProduct(), stock: 4 }).success).toBe(false);
  });

  it("rejette un slug avec majuscules ou espaces", () => {
    expect(siteProductSchema.safeParse({ ...sampleProduct(), slug: "Gel Main" }).success).toBe(false);
  });

  it("rejette une image en javascript:", () => {
    expect(
      siteProductSchema.safeParse({ ...sampleProduct(), imageUrl: "javascript:alert(1)" }).success
    ).toBe(false);
  });

  it("rejette une image protocol-relative //evil.com", () => {
    expect(
      siteProductSchema.safeParse({ ...sampleProduct(), imageUrl: "//evil.com/x.jpg" }).success
    ).toBe(false);
  });
});

describe("safeHrefSchema — anti-injection de lien", () => {
  it("accepte les chemins internes et https", () => {
    expect(safeHrefSchema.safeParse("/boutique").success).toBe(true);
    expect(safeHrefSchema.safeParse("https://wa.me/243812345678").success).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://exemple.com",
    "//evil.com",
    "/\\evil.com",
    "vbscript:msgbox(1)",
  ])("rejette %s", (href) => {
    expect(safeHrefSchema.safeParse(href).success).toBe(false);
  });
});

describe("siteSettingsSchema", () => {
  it("accepte les réglages par défaut", () => {
    expect(siteSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it("rejette un champ inconnu (strict)", () => {
    expect(siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, facebook: "https://x" }).success).toBe(
      false
    );
  });

  it("normalise les numéros congolais et accepte le vide", () => {
    const parsed = siteSettingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      phone: "081 234 5678",
      whatsapp: "",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.phone).toBe("+243812345678");
      expect(parsed.data.whatsapp).toBe("");
    }
  });

  it("rejette un numéro invalide et un itinéraire http", () => {
    expect(siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, phone: "12345" }).success).toBe(false);
    expect(
      siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, itineraryUrl: "http://maps.google.com" })
        .success
    ).toBe(false);
    expect(
      siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, itineraryUrl: "https://maps.app.goo.gl/abc" })
        .success
    ).toBe(true);
  });

  it("rejette un CTA avec un lien javascript", () => {
    const parsed = siteSettingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      ctaPrimary: { label: "Go", href: "javascript:alert(1)", style: "primary" },
    });
    expect(parsed.success).toBe(false);
  });
});

describe("siteDataSchema", () => {
  it("accepte le jeu de données complet du seed", () => {
    expect(siteDataSchema.safeParse(createSeedData()).success).toBe(true);
  });

  it("rejette une version différente", () => {
    const data = { ...createSeedData(), version: 2 };
    expect(siteDataSchema.safeParse(data).success).toBe(false);
  });
});

describe("requestRecordSchema", () => {
  const base = {
    id: "a".repeat(16),
    pickupNo: "D-1041",
    createdAt: "2026-12-29T10:00:00.000Z",
    name: "Client",
    phone: "+243812345678",
    note: "",
    items: [
      {
        productId: "prod-x",
        productSlug: "x",
        productName: "Produit",
        quantity: 1,
        requiresPrescription: false,
      },
    ],
    requiresPrescription: false,
    hasPrescriptionPhoto: false,
    status: "nouvelle" as const,
  };

  it("accepte un enregistrement minimal", () => {
    expect(requestRecordSchema.safeParse(base).success).toBe(true);
  });

  it("accepte plusieurs lignes de produits", () => {
    const multi = {
      ...base,
      items: [
        ...base.items,
        {
          productId: "libre",
          productSlug: "libre",
          productName: "Doliprane 1000 mg",
          quantity: 1,
          requiresPrescription: false,
          free: true,
        },
      ],
    };
    const parsed = requestRecordSchema.safeParse(multi);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.items).toHaveLength(2);
  });

  it("refuse une demande sans aucun produit", () => {
    expect(requestRecordSchema.safeParse({ ...base, items: [] }).success).toBe(false);
  });

  it("rejette un champ inconnu (strict)", () => {
    expect(requestRecordSchema.safeParse({ ...base, price: 5 }).success).toBe(false);
  });

  it("rejette une clé d'accès mal formée", () => {
    expect(requestRecordSchema.safeParse({ ...base, accessKey: "abc" }).success).toBe(false);
  });
});

describe("adminReplySchema", () => {
  it("accepte une réponse normale et la nettoie", () => {
    const parsed = adminReplySchema.safeParse("  Bonjour, le produit est disponible.  ");
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toBe("Bonjour, le produit est disponible.");
  });

  it("rejette une réponse trop courte", () => {
    expect(adminReplySchema.safeParse("a").success).toBe(false);
    expect(adminReplySchema.safeParse("   ").success).toBe(false);
  });

  it("rejette les chevrons HTML", () => {
    expect(adminReplySchema.safeParse("Bonjour <script>alert(1)</script>").success).toBe(false);
    expect(adminReplySchema.safeParse("a > b").success).toBe(false);
  });

  it("rejette une réponse de plus de 2000 caractères", () => {
    expect(adminReplySchema.safeParse("a".repeat(2001)).success).toBe(false);
    expect(adminReplySchema.safeParse("a".repeat(2000)).success).toBe(true);
  });
});

describe("demandeInputSchema", () => {
  const valid = {
    items: [{ productSlug: "tensiometre-electronique", quantity: 1 }],
    name: "Jean K.",
    phone: "081 234 5678",
    consent: true,
  };

  it("accepte une demande minimale et normalise le téléphone", () => {
    const parsed = demandeInputSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.phone).toBe("+243812345678");
      expect(parsed.data.items[0]?.quantity).toBe(1);
      expect(parsed.data.freeItems).toEqual([]);
      expect(parsed.data.note).toBe("");
    }
  });

  it("accepte plusieurs produits et des produits recherchés", () => {
    const parsed = demandeInputSchema.safeParse({
      ...valid,
      items: [
        { productSlug: "tensiometre-electronique", quantity: 2 },
        { productSlug: "attelle-poignet", quantity: 1 },
      ],
      freeItems: ["Doliprane 1000 mg"],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.items).toHaveLength(2);
      expect(parsed.data.freeItems).toEqual(["Doliprane 1000 mg"]);
    }
  });

  it("exige au moins un produit sélectionné ou un produit recherché", () => {
    expect(demandeInputSchema.safeParse({ ...valid, items: [] }).success).toBe(false);
    expect(
      demandeInputSchema.safeParse({ ...valid, items: [], freeItems: ["x"] }).success
    ).toBe(false);
    expect(
      demandeInputSchema.safeParse({ ...valid, items: [], freeItems: ["Doliprane 1000 mg"] })
        .success
    ).toBe(true);
  });

  it("refuse plus de 20 lignes au total", () => {
    const tooMany = Array.from({ length: 21 }, (_, index) => ({
      productSlug: `produit-${index}`,
      quantity: 1,
    }));
    expect(demandeInputSchema.safeParse({ ...valid, items: tooMany }).success).toBe(false);
  });

  it("convertit la quantité texte en nombre et refuse les bornes", () => {
    const parsed = demandeInputSchema.safeParse({
      ...valid,
      items: [{ productSlug: "tensiometre-electronique", quantity: "3" }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.items[0]?.quantity).toBe(3);
    expect(
      demandeInputSchema.safeParse({
        ...valid,
        items: [{ productSlug: "tensiometre-electronique", quantity: 0 }],
      }).success
    ).toBe(false);
    expect(
      demandeInputSchema.safeParse({
        ...valid,
        items: [{ productSlug: "tensiometre-electronique", quantity: 100 }],
      }).success
    ).toBe(false);
    expect(
      demandeInputSchema.safeParse({
        ...valid,
        items: [{ productSlug: "tensiometre-electronique", quantity: 1.5 }],
      }).success
    ).toBe(false);
  });

  it("refuse un consentement absent ou faux", () => {
    expect(demandeInputSchema.safeParse({ ...valid, consent: false }).success).toBe(false);
    const { consent: _consent, ...withoutConsent } = valid;
    void _consent;
    expect(demandeInputSchema.safeParse(withoutConsent).success).toBe(false);
  });

  it("refuse le honeypot rempli", () => {
    expect(demandeInputSchema.safeParse({ ...valid, website: "https://spam.example" }).success).toBe(
      false
    );
    expect(demandeInputSchema.safeParse({ ...valid, website: "" }).success).toBe(true);
  });

  it("refuse un téléphone non congolais", () => {
    expect(demandeInputSchema.safeParse({ ...valid, phone: "0612345678" }).success).toBe(false);
    expect(demandeInputSchema.safeParse({ ...valid, phone: "+33 6 12 34 56 78" }).success).toBe(false);
  });

  it("accepte un e-mail Gmail facultatif et le normalise", () => {
    const withoutEmail = demandeInputSchema.safeParse(valid);
    expect(withoutEmail.success).toBe(true);
    if (withoutEmail.success) expect(withoutEmail.data.email).toBe("");
    const blank = demandeInputSchema.safeParse({ ...valid, email: "   " });
    expect(blank.success).toBe(true);
    if (blank.success) expect(blank.data.email).toBe("");
    const withEmail = demandeInputSchema.safeParse({ ...valid, email: "  Awa.K@Gmail.com " });
    expect(withEmail.success).toBe(true);
    if (withEmail.success) expect(withEmail.data.email).toBe("awa.k@gmail.com");
  });

  it("refuse un e-mail invalide sans bloquer une demande sans e-mail", () => {
    expect(demandeInputSchema.safeParse({ ...valid, email: "pas-un-email" }).success).toBe(false);
    expect(demandeInputSchema.safeParse({ ...valid, email: "a b@gmail.com" }).success).toBe(false);
    expect(
      demandeInputSchema.safeParse({ ...valid, email: `${"a".repeat(120)}@gmail.com` }).success
    ).toBe(false);
  });

  it("refuse une photo SVG ou HTML déguisée", () => {
    const svg = `data:image/svg+xml;base64,${btoa("<svg></svg>")}`;
    const html = `data:text/html;base64,${btoa("<script>alert(1)</script>")}`;
    expect(demandeInputSchema.safeParse({ ...valid, prescriptionPhoto: svg }).success).toBe(false);
    expect(demandeInputSchema.safeParse({ ...valid, prescriptionPhoto: html }).success).toBe(false);
  });

  it("accepte une photo PNG et le vide", () => {
    expect(demandeInputSchema.safeParse({ ...valid, prescriptionPhoto: PNG_DATA_URL }).success).toBe(
      true
    );
    expect(demandeInputSchema.safeParse({ ...valid, prescriptionPhoto: "" }).success).toBe(true);
    expect(demandeInputSchema.safeParse({ ...valid, prescriptionPhoto: null }).success).toBe(true);
  });

  it("refuse une photo au-delà de la taille maximale", () => {
    const tooHeavy = `data:image/png;base64,${"A".repeat(MAX_PRESCRIPTION_DATA_URL_LENGTH)}`;
    expect(demandeInputSchema.safeParse({ ...valid, prescriptionPhoto: tooHeavy }).success).toBe(
      false
    );
  });
});

describe("siteSettingsSchema — coordonnées GPS de la pharmacie", () => {
  it("complète les réglages existants sans latitude ni longitude", () => {
    const withoutCoords: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    delete withoutCoords.latitude;
    delete withoutCoords.longitude;
    const parsed = siteSettingsSchema.safeParse(withoutCoords);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.latitude).toBe("");
      expect(parsed.data.longitude).toBe("");
    }
  });

  it("accepte et normalise des coordonnées valides, refuse les valeurs hors limites", () => {
    const parsed = siteSettingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      latitude: " -4,325 ",
      longitude: "15.322",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.latitude).toBe("-4.325");
      expect(parsed.data.longitude).toBe("15.322");
    }
    expect(siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, latitude: "95" }).success).toBe(false);
    expect(siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, longitude: "-181" }).success).toBe(false);
    expect(siteSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, latitude: "abc" }).success).toBe(false);
  });
});

describe("position partagée (livraison)", () => {
  const baseDemande = {
    items: [{ productSlug: "tensiometre-electronique", quantity: 1 }],
    name: "Jean K.",
    phone: "081 234 5678",
    consent: true,
  };

  it("accepte une position valide dans la demande et l'enregistrement", () => {
    const location = { latitude: -4.325, longitude: 15.322, accuracy: 25 };
    const parsedDemande = demandeInputSchema.safeParse({ ...baseDemande, location });
    expect(parsedDemande.success).toBe(true);
    if (parsedDemande.success) {
      expect(parsedDemande.data.location).toEqual(location);
    }
    expect(demandeInputSchema.safeParse({ ...baseDemande, location: null }).success).toBe(true);
    expect(demandeInputSchema.safeParse({ ...baseDemande, location: undefined }).success).toBe(true);

    const record = {
      id: "0123456789abcdef",
      pickupNo: "D-1042",
      createdAt: "2026-12-30T10:00:00.000Z",
      name: "Jean K.",
      phone: "+243812345678",
      note: "",
      items: [
        {
          productId: "prod-x",
          productSlug: "x",
          productName: "Produit",
          quantity: 1,
          requiresPrescription: false,
        },
      ],
      requiresPrescription: false,
      hasPrescriptionPhoto: false,
      status: "nouvelle",
      location,
    };
    const parsedRecord = requestRecordSchema.safeParse(record);
    expect(parsedRecord.success).toBe(true);
    if (parsedRecord.success) {
      expect(parsedRecord.data.location).toEqual(location);
    }
  });

  it("refuse des coordonnées hors limites ou un champ inconnu", () => {
    expect(
      demandeInputSchema.safeParse({ ...baseDemande, location: { latitude: 91, longitude: 0 } }).success
    ).toBe(false);
    expect(
      demandeInputSchema.safeParse({ ...baseDemande, location: { latitude: 0, longitude: -181 } }).success
    ).toBe(false);
    expect(
      demandeInputSchema.safeParse({
        ...baseDemande,
        location: { latitude: 0, longitude: 0, accuracy: -1 },
      }).success
    ).toBe(false);
    expect(
      demandeInputSchema.safeParse({
        ...baseDemande,
        location: { latitude: 0, longitude: 0, extra: "x" },
      }).success
    ).toBe(false);
  });
});

describe("isValidPrescriptionDataUrl", () => {
  it("reconnaît les formats image autorisés", () => {
    expect(isValidPrescriptionDataUrl(PNG_DATA_URL)).toBe(true);
    expect(isValidPrescriptionDataUrl("data:image/jpeg;base64,/9j/4AAQ")).toBe(true);
    expect(isValidPrescriptionDataUrl("data:image/webp;base64,UklGRg==")).toBe(true);
  });

  it("rejette SVG, HTML, absence et chaîne vide", () => {
    expect(isValidPrescriptionDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isValidPrescriptionDataUrl("data:text/html;base64,PGgxPg==")).toBe(false);
    expect(isValidPrescriptionDataUrl(undefined)).toBe(false);
    expect(isValidPrescriptionDataUrl(null)).toBe(false);
    expect(isValidPrescriptionDataUrl("")).toBe(false);
  });
});
