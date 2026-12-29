import { NextResponse } from "next/server";
import { isLiaisonAuthorized, toLiaisonDemande } from "@/lib/site/liaison";
import { checkRateLimit, getClientIp } from "@/lib/site/rateLimit";
import { listRequests, readSiteRevision } from "@/lib/site/store";

export const dynamic = "force-dynamic";

const MAX_WAIT_SECONDS = 25;

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function GET(request: Request) {
  if (!(await isLiaisonAuthorized(request.headers))) {
    return jsonNoStore({ ok: false, error: "Clé de liaison invalide." }, 401);
  }
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`liaison:${ip}`, 300, 5 * 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: "Trop de requêtes. Patientez un instant." },
      {
        status: 429,
        headers: {
          "Retry-After": String(limit.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  const url = new URL(request.url);
  const knownRevision = (url.searchParams.get("revision") ?? "").slice(0, 80);
  const waitRaw = Number.parseInt(url.searchParams.get("attente") ?? "0", 10);
  const waitSeconds = Number.isFinite(waitRaw)
    ? Math.min(Math.max(waitRaw, 0), MAX_WAIT_SECONDS)
    : 0;

  let revision = await readSiteRevision();
  if (knownRevision && knownRevision === revision && waitSeconds > 0) {
    const deadline = Date.now() + waitSeconds * 1000;
    while (Date.now() < deadline) {
      await sleep(1000);
      if (request.signal.aborted) break;
      const next = await readSiteRevision();
      if (next !== revision) {
        revision = next;
        break;
      }
    }
  }

  const demandes = (await listRequests()).map(toLiaisonDemande);
  return jsonNoStore({ ok: true, revision, demandes });
}
