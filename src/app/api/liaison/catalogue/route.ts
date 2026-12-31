import { NextResponse } from "next/server";
import { applyCataloguePush, buildCatalogueMeta } from "@/lib/site/catalogue";
import { isLiaisonAuthorized } from "@/lib/site/liaison";
import { checkRateLimit, getClientIp } from "@/lib/site/rateLimit";
import { readCatalogueMeta, readSiteData, writeCatalogueMeta, writeSiteData } from "@/lib/site/store";
import { cataloguePushSchema } from "@/lib/site/types";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2_500_000;

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  if (!(await isLiaisonAuthorized(request.headers))) {
    return jsonNoStore({ ok: false, error: "Clé de liaison invalide." }, 401);
  }
  const meta = await readCatalogueMeta();
  return jsonNoStore({ ok: true, meta });
}

export async function POST(request: Request) {
  if (!(await isLiaisonAuthorized(request.headers))) {
    return jsonNoStore({ ok: false, error: "Clé de liaison invalide." }, 401);
  }
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`liaison-catalogue:${ip}`, 30, 5 * 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: "Trop de synchronisations. Patientez un instant." },
      {
        status: 429,
        headers: {
          "Retry-After": String(limit.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return jsonNoStore({ ok: false, error: "Catalogue trop volumineux." }, 413);
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 400);
  }
  if (rawBody.length > MAX_BODY_BYTES) {
    return jsonNoStore({ ok: false, error: "Catalogue trop volumineux." }, 413);
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 400);
  }

  const parsed = cataloguePushSchema.safeParse(json);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string" && !fields[key]) fields[key] = issue.message;
    }
    return jsonNoStore({ ok: false, error: "Catalogue invalide.", fields }, 400);
  }

  try {
    const nowIso = new Date().toISOString();
    const data = await readSiteData();
    const { data: nextData, stats } = applyCataloguePush(data, parsed.data, nowIso);
    await writeSiteData(nextData);
    const meta = buildCatalogueMeta(parsed.data, stats, nowIso);
    await writeCatalogueMeta(meta);
    return jsonNoStore({ ok: true, stats, meta });
  } catch {
    return jsonNoStore({ ok: false, error: "La synchronisation du catalogue a échoué." }, 500);
  }
}
