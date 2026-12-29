import { z } from "zod";
import { checkRateLimit, getClientIp, timingSafeStringEqual } from "@/lib/site/rateLimit";
import { toPublicTrackingView } from "@/lib/site/requests";
import { getRequest, readSiteRevision } from "@/lib/site/store";
import type { PublicTrackingView } from "@/lib/site/types";

export const dynamic = "force-dynamic";

const entrySchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  key: z.string().regex(/^[a-f0-9]{32}$/),
});

const fluxSchema = z.strictObject({
  entries: z.array(entrySchema).min(1).max(20),
});

const TICK_MS = 2_000;
const HEARTBEAT_EVERY_TICKS = 8;
const MAX_DURATION_MS = 240_000;

function textError(message: string, status: number, extra?: Record<string, string>) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

export async function POST(request: Request) {
  const ip = getClientIp(request.headers);
  const limit = checkRateLimit(`suivi-flux:${ip}`, 60, 5 * 60_000);
  if (!limit.allowed) {
    return textError("Trop de connexions. Patientez un instant.", 429, {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 16_000) {
    return textError("Requête invalide.", 413);
  }

  let json: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 16_000) return textError("Requête invalide.", 413);
    json = JSON.parse(raw);
  } catch {
    return textError("Requête invalide.", 400);
  }

  const parsed = fluxSchema.safeParse(json);
  if (!parsed.success) return textError("Requête invalide.", 400);
  const entries = parsed.data.entries;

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
          // flux déjà fermé par le client
        }
      };
      const onAbort = () => close();
      request.signal.addEventListener("abort", onAbort);

      const snapshot = async (): Promise<string> => {
        const items: PublicTrackingView[] = [];
        for (const entry of entries) {
          const record = await getRequest(entry.id);
          if (record && record.accessKey && timingSafeStringEqual(record.accessKey, entry.key)) {
            items.push(toPublicTrackingView(record));
          }
        }
        return JSON.stringify(items);
      };

      try {
        let lastItems = await snapshot();
        let lastRevision = await readSiteRevision();
        controller.enqueue(encoder.encode(`event: suivi\ndata: ${lastItems}\n\n`));

        const startedAt = Date.now();
        let ticks = 0;
        while (!closed && Date.now() - startedAt < MAX_DURATION_MS) {
          await new Promise((resolve) => setTimeout(resolve, TICK_MS));
          if (closed) break;
          ticks += 1;
          const revision = await readSiteRevision();
          if (revision !== lastRevision) {
            lastRevision = revision;
            const next = await snapshot();
            if (next !== lastItems) {
              lastItems = next;
              controller.enqueue(encoder.encode(`event: suivi\ndata: ${next}\n\n`));
            }
          }
          if (ticks % HEARTBEAT_EVERY_TICKS === 0) {
            controller.enqueue(encoder.encode(": ping\n\n"));
          }
        }
      } catch {
        // client déconnecté ou stockage indisponible : le flux se termine proprement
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
