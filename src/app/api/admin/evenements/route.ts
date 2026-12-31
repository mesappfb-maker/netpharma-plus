import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/site/auth";
import { checkRateLimit, getClientIp } from "@/lib/site/rateLimit";
import { summarizeRequestItems } from "@/lib/site/requests";
import { listRequests, readSiteRevision } from "@/lib/site/store";
import type { RequestStatus } from "@/lib/site/types";

export const dynamic = "force-dynamic";

const TICK_MS = 2_000;
const HEARTBEAT_EVERY_TICKS = 8;
const MAX_DURATION_MS = 240_000;

interface AdminSummary {
  revision: string | null;
  total: number;
  counts: Record<RequestStatus, number>;
  nouvelles: { id: string; pickupNo: string; productName: string; name: string; createdAt: string }[];
}

async function buildSummary(revision: string | null): Promise<AdminSummary> {
  const records = await listRequests();
  const counts: Record<RequestStatus, number> = { nouvelle: 0, repondue: 0, traitee: 0 };
  for (const record of records) counts[record.status] += 1;
  return {
    revision,
    total: records.length,
    counts,
    nouvelles: records
      .filter((record) => record.status === "nouvelle")
      .map((record) => ({
        id: record.id,
        pickupNo: record.pickupNo,
        productName: summarizeRequestItems(record.items),
        name: record.name,
        createdAt: record.createdAt,
      })),
  };
}

export async function GET(request: Request) {
  const authed = await isAdminAuthenticated();
  if (!authed) {
    return NextResponse.json(
      { ok: false, error: "Session requise." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`admin-events:${ip}`, 90, 5 * 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { ok: false, error: "Trop de connexions." },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds), "Cache-Control": "no-store" },
      }
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // flux déjà fermé
        }
      };
      const onAbort = () => close();
      request.signal.addEventListener("abort", onAbort);

      try {
        let revision = await readSiteRevision();
        let payload = JSON.stringify(await buildSummary(revision));
        controller.enqueue(encoder.encode(`event: demandes\ndata: ${payload}\n\n`));

        const startedAt = Date.now();
        let ticks = 0;
        while (!closed && Date.now() - startedAt < MAX_DURATION_MS) {
          await new Promise((resolve) => setTimeout(resolve, TICK_MS));
          if (closed) break;
          ticks += 1;
          const nextRevision = await readSiteRevision();
          if (nextRevision !== revision) {
            revision = nextRevision;
            payload = JSON.stringify(await buildSummary(revision));
            controller.enqueue(encoder.encode(`event: demandes\ndata: ${payload}\n\n`));
          }
          if (ticks % HEARTBEAT_EVERY_TICKS === 0) {
            controller.enqueue(encoder.encode(": ping\n\n"));
          }
        }
      } catch {
        // client déconnecté ou stockage indisponible
      } finally {
        request.signal.removeEventListener("abort", onAbort);
        close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
