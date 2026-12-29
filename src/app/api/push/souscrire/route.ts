import { NextResponse } from "next/server";
import { z } from "zod";
import { base64UrlToBytes, isAllowedPushEndpoint, sha256Hex } from "@/lib/site/push";
import { checkRateLimit, getClientIp, timingSafeStringEqual } from "@/lib/site/rateLimit";
import { getRequest, savePushSubscription } from "@/lib/site/store";

export const dynamic = "force-dynamic";

const subscribeSchema = z.object({
  subscription: z.object({
    endpoint: z.string().trim().min(12).max(1000),
    keys: z.object({
      p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,120}$/),
      auth: z.string().regex(/^[A-Za-z0-9_-]{16,32}$/),
    }),
  }),
  entries: z
    .array(
      z.object({
        id: z.string().regex(/^[a-f0-9]{16}$/),
        key: z.string().regex(/^[a-f0-9]{32}$/),
      })
    )
    .min(1)
    .max(20),
});

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`push:${ip}`, 20, 60_000);
  if (!limit.allowed) {
    return jsonNoStore({ ok: false, error: "Trop de tentatives. Patientez un instant." }, 429);
  }

  let json: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 12_000) return jsonNoStore({ ok: false, error: "Requête invalide." }, 413);
    json = JSON.parse(raw);
  } catch {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 400);
  }

  const parsed = subscribeSchema.safeParse(json);
  if (!parsed.success) {
    return jsonNoStore({ ok: false, error: "Abonnement invalide." }, 400);
  }
  const { subscription, entries } = parsed.data;

  if (!isAllowedPushEndpoint(subscription.endpoint)) {
    return jsonNoStore({ ok: false, error: "Service de notification non reconnu." }, 400);
  }
  let p256dhLength = 0;
  let authLength = 0;
  try {
    p256dhLength = base64UrlToBytes(subscription.keys.p256dh).length;
    authLength = base64UrlToBytes(subscription.keys.auth).length;
  } catch {
    return jsonNoStore({ ok: false, error: "Clés de notification invalides." }, 400);
  }
  if (p256dhLength !== 65 || authLength !== 16) {
    return jsonNoStore({ ok: false, error: "Clés de notification invalides." }, 400);
  }

  const subscriptionId = (await sha256Hex(subscription.endpoint)).slice(0, 32);
  const createdAt = new Date().toISOString();
  let saved = 0;

  for (const entry of entries) {
    const record = await getRequest(entry.id);
    if (!record || !record.accessKey || !timingSafeStringEqual(record.accessKey, entry.key)) continue;
    await savePushSubscription(entry.id, subscriptionId, {
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      createdAt,
    });
    saved += 1;
  }

  if (saved === 0) {
    return jsonNoStore({ ok: false, error: "Demande introuvable ou expirée." }, 404);
  }
  return jsonNoStore({ ok: true, count: saved });
}
