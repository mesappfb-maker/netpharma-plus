// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildGmailReplyUrl,
  buildWhatsAppUrl,
  dataUrlMimeType,
  decodeDataUrl,
  formatDateTimeFr,
  formatPhoneDisplay,
  formatPickupNo,
  normalizePickupNo,
  normalizeWhatsAppDigits,
  countRequestArticles,
  sniffImageMime,
  summarizeRequestItems,
  summarizeTrackingItems,
  telephoneHref,
  toPublicTrackingView,
} from "./requests";
import type { RequestRecord } from "./types";

const record: RequestRecord = {
  id: "0123456789abcdef",
  pickupNo: "D-1041",
  createdAt: "2026-12-29T10:00:00.000Z",
  name: "Jean Kabongo",
  phone: "+243812345678",
  note: "Appeler après 17 h",
  items: [
    {
      productId: "prod-x",
      productSlug: "x",
      productName: "Tensiomètre électronique au bras",
      quantity: 2,
      requiresPrescription: false,
    },
    {
      productId: "libre",
      productSlug: "libre",
      productName: "Doliprane 1000 mg",
      quantity: 1,
      requiresPrescription: false,
      free: true,
    },
  ],
  requiresPrescription: false,
  hasPrescriptionPhoto: false,
  status: "repondue",
  accessKey: "a".repeat(32),
  reply: "Disponible au comptoir.",
  repliedAt: "2026-12-29T11:00:00.000Z",
};

describe("numéros de suivi", () => {
  it("formate en D-n", () => {
    expect(formatPickupNo(1041)).toBe("D-1041");
  });

  it("accepte plusieurs écritures", () => {
    expect(normalizePickupNo("1041")).toBe("D-1041");
    expect(normalizePickupNo("D-1041")).toBe("D-1041");
    expect(normalizePickupNo("  d 1041 ")).toBe("D-1041");
  });

  it("rejette les entrées invalides", () => {
    expect(normalizePickupNo("")).toBeNull();
    expect(normalizePickupNo("abc")).toBeNull();
    expect(normalizePickupNo("D-0")).toBeNull();
    expect(normalizePickupNo("1234567")).toBeNull();
    expect(normalizePickupNo("D--12")).toBeNull();
  });
});

describe("toPublicTrackingView — vue visiteur minimale", () => {
  it("n'expose ni clé, ni téléphone, ni nom, ni note", () => {
    const view = toPublicTrackingView(record);
    expect(Object.keys(view).sort()).toEqual([
      "createdAt",
      "id",
      "items",
      "pickupNo",
      "repliedAt",
      "reply",
      "requiresPrescription",
      "status",
    ]);
    expect(view.items).toEqual([
      {
        name: "Tensiomètre électronique au bras",
        quantity: 2,
        free: false,
        requiresPrescription: false,
      },
      { name: "Doliprane 1000 mg", quantity: 1, free: true, requiresPrescription: false },
    ]);
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(record.accessKey);
    expect(serialized).not.toContain(record.phone);
    expect(serialized).not.toContain(record.name);
    expect(serialized).not.toContain(record.note);
    expect(serialized).not.toContain("accessKey");
  });

  it("remplit les champs absents par des chaînes vides", () => {
    const fresh: RequestRecord = { ...record, status: "nouvelle" };
    delete fresh.reply;
    delete fresh.repliedAt;
    const view = toPublicTrackingView(fresh);
    expect(view.reply).toBe("");
    expect(view.repliedAt).toBe("");
  });
});

describe("résumés des demandes multi-produits", () => {
  it("résume une liste : premier produit puis nombre d'autres lignes", () => {
    expect(summarizeRequestItems(record.items)).toBe("Tensiomètre électronique au bras +1 autre");
    expect(summarizeRequestItems([])).toBe("Demande");
    expect(
      summarizeRequestItems([
        { ...record.items[0]!, productName: "A" },
        { ...record.items[0]!, productName: "B" },
        { ...record.items[0]!, productName: "C" },
      ])
    ).toBe("A +2 autres");
  });

  it("résume les lignes de suivi et compte les articles", () => {
    const lines = record.items.map((item) => ({ name: item.productName }));
    expect(summarizeTrackingItems(lines)).toBe("Tensiomètre électronique au bras +1 autre");
    expect(summarizeTrackingItems(lines.slice(0, 1))).toBe("Tensiomètre électronique au bras");
    expect(summarizeTrackingItems([])).toBe("Demande");
    expect(countRequestArticles(record.items)).toBe(3);
  });
});

describe("sniffImageMime — détection par signature", () => {
  it("reconnaît JPEG, PNG et WebP", () => {
    expect(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "image/png"
    );
    const webp = new Uint8Array(12);
    webp.set([0x52, 0x49, 0x46, 0x46], 0);
    webp.set([0x57, 0x45, 0x42, 0x50], 8);
    expect(sniffImageMime(webp)).toBe("image/webp");
  });

  it("rejette le texte, le HTML et les tableaux trop courts", () => {
    expect(sniffImageMime(new TextEncoder().encode("<svg></svg>"))).toBeNull();
    expect(sniffImageMime(new TextEncoder().encode("<html></html>"))).toBeNull();
    expect(sniffImageMime(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(sniffImageMime(new Uint8Array())).toBeNull();
  });
});

describe("WhatsApp et téléphone", () => {
  it("extrait les chiffres utiles", () => {
    expect(normalizeWhatsAppDigits("+243 81 234 5678")).toBe("243812345678");
    expect(normalizeWhatsAppDigits("12345")).toBe("");
    expect(normalizeWhatsAppDigits("appeler")).toBe("");
  });

  it("construit un lien qui ne contient que le numéro de suivi", () => {
    const url = buildWhatsAppUrl("+243 81 234 5678", "D-1041", "BELLA LAND & F PHARMA");
    expect(url).not.toBeNull();
    expect(url?.startsWith("https://wa.me/243812345678?text=")).toBe(true);
    const message = decodeURIComponent(url?.split("?text=")[1] ?? "");
    expect(message).toContain("D-1041");
    expect(message).toContain("BELLA LAND & F PHARMA");
    expect(message).not.toContain("Disponible");
    expect(message).not.toContain("Tensiomètre");
    expect(message.toLowerCase()).not.toContain("prix");
  });

  it("renvoie null sans numéro WhatsApp exploitable", () => {
    expect(buildWhatsAppUrl("", "D-1041", "Pharmacie")).toBeNull();
    expect(buildWhatsAppUrl("12", "D-1041", "Pharmacie")).toBeNull();
  });
  it("formate les liens et l'affichage du téléphone", () => {
    expect(telephoneHref("+243812345678")).toBe("tel:+243812345678");
    expect(telephoneHref("")).toBe("");
    expect(formatPhoneDisplay("+243812345678")).toBe("+243 81 234 5678");
    expect(formatPhoneDisplay("inconnu")).toBe("inconnu");
  });
});

describe("buildGmailReplyUrl — réponse facultative par Gmail", () => {
  it("prépare un brouillon Gmail avec le destinataire, l'objet et la réponse", () => {
    const reply = "Prix confirmé : 15 000 FC & retrait sous 24 h.\nPrésentez le suivi D-1041.";
    const url = buildGmailReplyUrl("awa.k@gmail.com", "D-1041", reply, "BELLA LAND & F PHARMA");
    expect(url).not.toBeNull();
    expect(url?.startsWith("https://mail.google.com/mail/?")).toBe(true);
    expect(url).toContain("view=cm");
    expect(url).toContain("to=awa.k%40gmail.com");
    expect(url).not.toContain(" ");
    const decoded = decodeURIComponent(url?.split("body=")[1] ?? "");
    expect(decoded).toBe(reply);
    const subject = decodeURIComponent((url?.match(/su=([^&]+)/) ?? [])[1] ?? "");
    expect(subject).toContain("D-1041");
    expect(subject).toContain("BELLA LAND & F PHARMA");
  });

  it("renvoie null sans adresse valide ou sans réponse", () => {
    expect(buildGmailReplyUrl("", "D-1041", "Réponse", "Pharmacie")).toBeNull();
    expect(buildGmailReplyUrl("pas-un-email", "D-1041", "Réponse", "Pharmacie")).toBeNull();
    expect(buildGmailReplyUrl("awa.k@gmail.com", "D-1041", "   ", "Pharmacie")).toBeNull();
  });
});

describe("dates", () => {
  it("formate en français ou renvoie la chaîne d'origine", () => {
    const formatted = formatDateTimeFr("2026-12-29T10:00:00.000Z");
    expect(formatted).not.toBe("2026-12-29T10:00:00.000Z");
    expect(formatted).toContain("2026");
    expect(formatDateTimeFr("pas une date")).toBe("pas une date");
  });
});

describe("data URL d'ordonnance", () => {
  it("n'accepte que jpeg, jpg, png et webp", () => {
    expect(dataUrlMimeType("data:image/jpeg;base64,AA==")).toBe("image/jpeg");
    expect(dataUrlMimeType("data:image/jpg;base64,AA==")).toBe("image/jpg");
    expect(dataUrlMimeType("data:image/png;base64,AA==")).toBe("image/png");
    expect(dataUrlMimeType("data:image/webp;base64,AA==")).toBe("image/webp");
    expect(dataUrlMimeType("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(dataUrlMimeType("data:text/html;base64,PGgxPg==")).toBeNull();
  });

  it("décode les octets d'une image valide", () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const decoded = decodeDataUrl(`data:image/png;base64,${btoa(binary)}`);
    expect(decoded).not.toBeNull();
    expect(decoded?.mimeType).toBe("image/png");
    expect(Array.from(decoded?.bytes ?? [])).toEqual(Array.from(bytes));
  });

  it("renvoie null pour du SVG, du HTML ou du base64 corrompu", () => {
    expect(decodeDataUrl(`data:image/svg+xml;base64,${btoa("<svg></svg>")}`)).toBeNull();
    expect(decodeDataUrl(`data:text/html;base64,${btoa("<h1>x</h1>")}`)).toBeNull();
    expect(decodeDataUrl("data:image/png;base64,@@@")).toBeNull();
    expect(decodeDataUrl("pas une data url")).toBeNull();
  });
});
