import { NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, getClientIp, timingSafeStringEqual } from "@/lib/site/rateLimit";
import { normalizePickupNo, toPublicTrackingView } from "@/lib/site/requests";
import { getRequest, listRequests } from "@/lib/site/store";
import type { PublicTrackingView } from "@/lib/site/types";
import { normalizePhoneCd } from "@/lib/validation";

export const dynamic = "force-dynamic";

const entrySchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  key: z.string().regex(/^[a-f0-9]{32}$/),
});

const suiviSchema = z.object({
  entries: z.array(entrySchema).max(20).optional(),
  pickup: z
    .object({
      pickupNo: z.string().trim().min(1).max(20),
      phone: z.string().trim().min(1).max(30),
    })
    .optional(),
});

interface TrackedItem extends PublicTrackingView {
  key?: string;
}

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`suivi:${ip}`, 90, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: "Trop de vérifications. Patientez un instant." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds), "Cache-Control": "no-store" } }
    );
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 16_000) {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 413);
  }

  let json: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 16_000) return jsonNoStore({ ok: false, error: "Requête invalide." }, 413);
    json = JSON.parse(raw);
  } catch {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 400);
  }

  const parsed = suiviSchema.safeParse(json);
  if (!parsed.success) {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 400);
  }

  const items: TrackedItem[] = [];

  for (const entry of parsed.data.entries ?? []) {
    const record = await getRequest(entry.id);
    if (record && record.accessKey && timingSafeStringEqual(record.accessKey, entry.key)) {
      items.push(toPublicTrackingView(record));
    }
  }

  if (parsed.data.pickup) {
    const pickupLimit = checkRateLimit(`suivi-pickup:${ip}`, 12, 5 * 60_000);
    if (!pickupLimit.allowed) {
      return NextResponse.json(
        { ok: false, error: "Trop de tentatives. Réessayez dans quelques minutes." },
        { status: 429, headers: { "Retry-After": String(pickupLimit.retryAfterSeconds), "Cache-Control": "no-store" } }
      );
    }
    const pickupNo = normalizePickupNo(parsed.data.pickup.pickupNo);
    const phone = normalizePhoneCd(parsed.data.pickup.phone);
    if (pickupNo && phone) {
      const records = await listRequests();
      const match = records.find((record) => record.pickupNo === pickupNo && record.phone === phone);
      if (match && match.accessKey) {
        const view = toPublicTrackingView(match);
        if (!items.some((item) => item.id === view.id)) {
          items.push({ ...view, key: match.accessKey });
        }
      }
    }
  }

  return jsonNoStore({ ok: true, items });
}
