import { NextResponse } from "next/server";
import { checkRateLimit, getClientIp } from "@/lib/site/rateLimit";
import { buildWhatsAppUrl, decodeDataUrl, sniffImageMime } from "@/lib/site/requests";
import { getPublicProductBySlug } from "@/lib/site/rules";
import { createStoredRequest, readSiteData } from "@/lib/site/store";
import {
  MAX_REQUEST_ITEMS,
  demandeInputSchema,
  isValidPrescriptionDataUrl,
} from "@/lib/site/types";
import type { RequestItem } from "@/lib/site/types";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 5_000_000;
const MAX_DECODED_PHOTO_BYTES = 2_500_000;

function errorResponse(error: string, status: number, fields?: Record<string, string>) {
  return NextResponse.json(
    { ok: false, error, ...(fields ? { fields } : {}) },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`demande:${ip}`, 8, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: "Trop de demandes envoyées. Réessayez dans une minute." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds), "Cache-Control": "no-store" } }
    );
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return errorResponse("La photo est trop lourde. Reprenez-la ou réduisez sa taille.", 413);
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return errorResponse("Requête invalide.", 400);
  }
  if (rawBody.length > MAX_BODY_BYTES) {
    return errorResponse("La photo est trop lourde. Reprenez-la ou réduisez sa taille.", 413);
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return errorResponse("Requête invalide.", 400);
  }

  const parsed = demandeInputSchema.safeParse(json);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string" && !fields[key]) fields[key] = issue.message;
    }
    return errorResponse("Merci de corriger les champs signalés.", 400, fields);
  }
  const input = parsed.data;

  const data = await readSiteData();

  const wanted = new Map<string, number>();
  for (const entry of input.items) {
    wanted.set(entry.productSlug, Math.min(99, (wanted.get(entry.productSlug) ?? 0) + entry.quantity));
  }

  const items: RequestItem[] = [];
  for (const [slug, quantity] of wanted) {
    const product = getPublicProductBySlug(data, slug);
    if (!product) {
      return errorResponse(
        "Un produit de votre sélection n'est plus proposé. Retirez-le puis renvoyez votre demande.",
        404,
        { items: "Un produit de votre sélection n'est plus proposé. Retirez-le." }
      );
    }
    items.push({
      productId: product.id,
      productSlug: product.slug,
      productName: product.name.slice(0, 160),
      quantity,
      requiresPrescription: product.prescriptionRequired,
      free: false,
    });
  }
  for (const label of input.freeItems) {
    items.push({
      productId: "libre",
      productSlug: "libre",
      productName: label.slice(0, 160),
      quantity: 1,
      requiresPrescription: false,
      free: true,
    });
  }
  if (items.length === 0 || items.length > MAX_REQUEST_ITEMS) {
    return errorResponse("Choisissez au moins un produit ou décrivez celui que vous recherchez.", 400, {
      items: "Choisissez au moins un produit ou décrivez celui que vous recherchez.",
    });
  }

  const requiresPrescription = items.some((item) => item.requiresPrescription);

  let photoDataUrl: string | null = null;
  if (requiresPrescription) {
    if (!isValidPrescriptionDataUrl(input.prescriptionPhoto)) {
      return errorResponse("Un produit de votre sélection exige une photo d'ordonnance.", 400, {
        prescriptionPhoto: "Ajoutez une photo lisible de votre ordonnance.",
      });
    }
    const decoded = decodeDataUrl(input.prescriptionPhoto);
    if (!decoded || decoded.bytes.length === 0 || decoded.bytes.length > MAX_DECODED_PHOTO_BYTES) {
      return errorResponse("La photo de l'ordonnance est illisible ou trop lourde.", 400, {
        prescriptionPhoto: "Reprenez la photo (2,5 Mo maximum).",
      });
    }
    const sniffed = sniffImageMime(decoded.bytes);
    const declared = decoded.mimeType === "image/jpg" ? "image/jpeg" : decoded.mimeType;
    if (!sniffed || sniffed !== declared) {
      return errorResponse("Le fichier joint n'est pas une image valide.", 400, {
        prescriptionPhoto: "Choisissez une photo JPEG, PNG ou WebP.",
      });
    }
    photoDataUrl = input.prescriptionPhoto;
  }

  try {
    const record = await createStoredRequest({
      name: input.name,
      phone: input.phone,
      email: input.email,
      note: input.note,
      items,
      prescriptionPhoto: photoDataUrl,
      location: input.location ?? undefined,
    });
    const whatsappUrl = buildWhatsAppUrl(
      data.settings.whatsapp,
      record.pickupNo,
      data.settings.pharmacyName
    );
    return NextResponse.json(
      {
        ok: true,
        id: record.id,
        key: record.accessKey,
        pickupNo: record.pickupNo,
        whatsappUrl,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return errorResponse("L'enregistrement a échoué. Réessayez dans quelques instants.", 500);
  }
}
