import type { PublicTrackingView, RequestItem, RequestRecord } from "./types";

export function formatPickupNo(sequence: number): string {
  return `D-${sequence}`;
}

export function normalizePickupNo(input: string): string | null {
  const match = /^(?:d[\s-]?)?(\d{1,6})$/i.exec(input.trim());
  if (!match || !match[1]) return null;
  const value = Number.parseInt(match[1], 10);
  if (!Number.isFinite(value) || value <= 0) return null;
  return formatPickupNo(value);
}

export function toPublicTrackingView(record: RequestRecord): PublicTrackingView {
  return {
    id: record.id,
    pickupNo: record.pickupNo,
    items: record.items.map((item) => ({
      name: item.productName,
      quantity: item.quantity,
      free: item.free === true,
      requiresPrescription: item.requiresPrescription,
    })),
    createdAt: record.createdAt,
    requiresPrescription: record.requiresPrescription,
    status: record.status,
    reply: record.reply ?? "",
    repliedAt: record.repliedAt ?? "",
  };
}

/** Libellé court pour les listes : premier produit + nombre d'autres lignes. */
export function summarizeRequestItems(items: readonly RequestItem[]): string {
  const first = items[0];
  if (!first) return "Demande";
  const others = items.length - 1;
  if (others <= 0) return first.productName;
  return `${first.productName} +${others} autre${others > 1 ? "s" : ""}`;
}

export function summarizeTrackingItems(items: readonly { name: string }[]): string {
  const first = items[0];
  if (!first) return "Demande";
  const others = items.length - 1;
  if (others <= 0) return first.name;
  return `${first.name} +${others} autre${others > 1 ? "s" : ""}`;
}

export function countRequestArticles(items: readonly Pick<RequestItem, "quantity">[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export type SniffedImageMime = "image/jpeg" | "image/png" | "image/webp";

export function sniffImageMime(bytes: Uint8Array): SniffedImageMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((value, index) => bytes[index] === value)) {
    return "image/png";
  }
  const riff = [0x52, 0x49, 0x46, 0x46];
  const webp = [0x57, 0x45, 0x42, 0x50];
  if (
    bytes.length >= 12 &&
    riff.every((value, index) => bytes[index] === value) &&
    webp.every((value, index) => bytes[index + 8] === value)
  ) {
    return "image/webp";
  }
  return null;
}

export function normalizeWhatsAppDigits(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 8 ? digits : "";
}

export function buildWhatsAppUrl(
  whatsappNumber: string,
  pickupNo: string,
  pharmacyName: string
): string | null {
  const digits = normalizeWhatsAppDigits(whatsappNumber);
  if (!digits) return null;
  const message = `Bonjour, je viens d'envoyer la demande n° ${pickupNo} sur le site de ${pharmacyName}. Merci.`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export function buildGmailReplyUrl(
  email: string,
  pickupNo: string,
  reply: string,
  pharmacyName: string
): string | null {
  const address = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || !reply.trim()) return null;
  const subject = `Votre demande ${pickupNo} — ${pharmacyName}`;
  const query = [
    "view=cm",
    "fs=1",
    "tf=1",
    `to=${encodeURIComponent(address)}`,
    `su=${encodeURIComponent(subject)}`,
    `body=${encodeURIComponent(reply)}`,
  ].join("&");
  return `https://mail.google.com/mail/?${query}`;
}

export function telephoneHref(normalizedPhone: string): string {
  const trimmed = normalizedPhone.trim();
  if (!trimmed) return "";
  return `tel:${trimmed.replace(/[^\d+]/g, "")}`;
}

export function formatPhoneDisplay(normalizedPhone: string): string {
  const match = /^\+243(\d{9})$/.exec(normalizedPhone);
  if (!match || !match[1]) return normalizedPhone;
  const digits = match[1];
  return `+243 ${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
}

export function formatDateTimeFr(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Africa/Kinshasa",
  }).format(date);
}

export function dataUrlMimeType(dataUrl: string): string | null {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,/.exec(dataUrl);
  return match && match[1] ? match[1] : null;
}

export function decodeDataUrl(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const mimeType = dataUrlMimeType(dataUrl);
  if (!mimeType) return null;
  const separator = dataUrl.indexOf(",");
  if (separator < 0) return null;
  try {
    const binary = atob(dataUrl.slice(separator + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return { mimeType, bytes };
  } catch {
    return null;
  }
}
