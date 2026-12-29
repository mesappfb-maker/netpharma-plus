import { NextResponse } from "next/server";
import { z } from "zod";
import { isLiaisonAuthorized, toLiaisonDemande } from "@/lib/site/liaison";
import { notifyRequestReply } from "@/lib/site/notify";
import { getRequest, saveRequestReply, updateRequestStatus } from "@/lib/site/store";
import { adminReplySchema, requestStatusSchema } from "@/lib/site/types";

export const dynamic = "force-dynamic";

const bodySchema = z.strictObject({
  statut: requestStatusSchema.optional(),
  reponse: z.string().optional(),
});

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!(await isLiaisonAuthorized(request.headers))) {
    return jsonNoStore({ ok: false, error: "Clé de liaison invalide." }, 401);
  }
  const { id } = await context.params;
  if (!/^[a-f0-9]{8,32}$/.test(id)) {
    return jsonNoStore({ ok: false, error: "Demande introuvable." }, 404);
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 12_000) {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 413);
  }
  let json: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 12_000) return jsonNoStore({ ok: false, error: "Requête invalide." }, 413);
    json = JSON.parse(raw);
  } catch {
    return jsonNoStore({ ok: false, error: "Requête invalide." }, 400);
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return jsonNoStore({ ok: false, error: "Demande invalide." }, 400);
  }
  const { statut, reponse } = parsed.data;
  if (statut === undefined && reponse === undefined) {
    return jsonNoStore({ ok: false, error: "Indiquez un statut ou une réponse." }, 400);
  }

  let replyText: string | undefined;
  if (reponse !== undefined) {
    const validated = adminReplySchema.safeParse(reponse);
    if (!validated.success) {
      return jsonNoStore(
        { ok: false, error: validated.error.issues[0]?.message ?? "Réponse invalide." },
        400
      );
    }
    replyText = validated.data;
  }

  if (replyText !== undefined) {
    const updated = await saveRequestReply(id, replyText);
    if (!updated) return jsonNoStore({ ok: false, error: "Demande introuvable." }, 404);
    try {
      await notifyRequestReply(updated);
    } catch {
      // notification push au mieux : la réponse reste enregistrée
    }
    if (statut && statut !== "repondue") {
      await updateRequestStatus(id, statut);
    }
  } else if (statut) {
    const updatedOk = await updateRequestStatus(id, statut);
    if (!updatedOk) return jsonNoStore({ ok: false, error: "Demande introuvable." }, 404);
  }

  const record = await getRequest(id);
  if (!record) return jsonNoStore({ ok: false, error: "Demande introuvable." }, 404);
  return jsonNoStore({ ok: true, demande: toLiaisonDemande(record) });
}
