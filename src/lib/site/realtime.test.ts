// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ adminToken: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "blfp_admin" && session.adminToken ? { value: session.adminToken } : undefined,
    set: () => {},
    delete: () => {},
  }),
  headers: async () => new Headers({ host: "localhost:3000" }),
}));

import { GET as adminEvents } from "@/app/api/admin/evenements/route";
import { POST as createDemande } from "@/app/api/demandes/route";
import { GET as liaisonList } from "@/app/api/liaison/demandes/route";
import { POST as liaisonPost } from "@/app/api/liaison/demandes/[id]/route";
import { GET as liaisonOrdonnance } from "@/app/api/liaison/demandes/[id]/ordonnance/route";
import { GET as heroMedia } from "@/app/api/media/hero/route";
import { POST as suiviFlux } from "@/app/api/suivi/flux/route";
import { POST as suiviPost } from "@/app/api/suivi/route";
import { sha256Hex } from "./push";
import {
  createStoredRequest,
  deleteHeroImage,
  readSiteData,
  readSiteRevision,
  saveRequestReply,
  updateRequestStatus,
  writeAdminSession,
  writeHeroImage,
  writeLiaisonKeyHash,
  writeSiteData,
} from "./store";

const memoryStore = globalThis as unknown as {
  __siteMemoryKv?: Map<string, { value: string; expiresAt?: number }>;
  __siteRateBuckets?: Map<string, number[]>;
};

beforeEach(() => {
  delete memoryStore.__siteMemoryKv;
  delete memoryStore.__siteRateBuckets;
  session.adminToken = null;
});

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const LIAISON_KEY = "cle-liaison-test-0123456789abcdef";

function jsonPost(
  path: string,
  body: unknown,
  ip: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal
): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...headers },
    body: JSON.stringify(body),
    signal,
  });
}

function getRequest(
  path: string,
  ip: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal
): Request {
  return new Request(`http://localhost${path}`, {
    method: "GET",
    headers: { "cf-connecting-ip": ip, ...headers },
    signal,
  });
}

function demandeBody(slug = "tensiometre-electronique", extra: Record<string, unknown> = {}) {
  return {
    items: [{ productSlug: slug, quantity: 1 }],
    freeItems: [],
    name: "Jean Test",
    phone: "081 234 5678",
    note: "Test intégration",
    consent: true,
    website: "",
    prescriptionPhoto: null,
    ...extra,
  };
}

interface SseEvent {
  event: string;
  data: string;
}

async function openSse(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Flux sans corps lisible");
  const decoder = new TextDecoder();
  let buffer = "";

  const nextEvent = async (timeoutMs = 8000): Promise<SseEvent> => {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const sep = buffer.indexOf("\n\n");
      if (sep !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        if (!frame.trim() || frame.startsWith(":")) continue;
        let event = "message";
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        return { event, data: dataLines.join("\n") };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Délai SSE dépassé");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Délai SSE dépassé")), remaining);
      });
      const read = reader.read();
      read.catch(() => {});
      try {
        const chunk = await Promise.race([read, timeout]);
        if (chunk.done) throw new Error("Flux SSE fermé");
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, "\n");
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };

  const close = async () => {
    try {
      await reader.cancel();
    } catch {
      // flux déjà fermé
    }
  };

  return { nextEvent, close };
}

interface DemandeCreated {
  ok: boolean;
  id: string;
  key: string;
  pickupNo: string;
  whatsappUrl: string;
}

interface TrackingItem {
  id: string;
  pickupNo: string;
  items: { name: string; quantity: number; free: boolean; requiresPrescription: boolean }[];
  createdAt: string;
  requiresPrescription: boolean;
  status: string;
  reply: string;
  repliedAt: string;
}

interface LiaisonDemandeView {
  id: string;
  pickupNo: string;
  name: string;
  phone: string;
  items: { productName: string; quantity: number; free?: boolean }[];
  requiresPrescription: boolean;
  hasPrescriptionPhoto: boolean;
  status: string;
  reply: string;
  repliedAt: string;
  updatedAt: string;
}

interface AdminSummaryPayload {
  revision: string | null;
  total: number;
  counts: Record<string, number>;
  nouvelles: { id: string; pickupNo: string; productName: string; name: string; createdAt: string }[];
}

describe("flux temps réel site ↔ pharmacie", () => {
  it("demande → SSE suivi → réponse publiée en direct sans rechargement", async () => {
    const createdRes = await createDemande(
      jsonPost("/api/demandes", demandeBody(), "203.0.113.10")
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as DemandeCreated;
    expect(created.ok).toBe(true);

    const controller = new AbortController();
    const res = await suiviFlux(
      jsonPost(
        "/api/suivi/flux",
        { entries: [{ id: created.id, key: created.key }] },
        "203.0.113.11",
        {},
        controller.signal
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("text/event-stream");
    expect(res.headers.get("cache-control") ?? "").toContain("no-cache");

    const sse = await openSse(res);
    try {
      const first = await sse.nextEvent(5000);
      expect(first.event).toBe("suivi");
      expect(first.data).not.toContain(created.key);
      expect(first.data).not.toContain("0812345678");
      expect(first.data).not.toContain("Jean Test");
      const firstItems = JSON.parse(first.data) as TrackingItem[];
      expect(firstItems).toHaveLength(1);
      expect(firstItems[0]).toMatchObject({
        id: created.id,
        pickupNo: created.pickupNo,
        status: "nouvelle",
        reply: "",
      });

      const replyText = "Prix confirmé : 15 000 FC. Retrait au comptoir sous 24 h.";
      const saved = await saveRequestReply(created.id, replyText);
      expect(saved?.status).toBe("repondue");

      const second = await sse.nextEvent(7000);
      expect(second.event).toBe("suivi");
      const secondItems = JSON.parse(second.data) as TrackingItem[];
      expect(secondItems).toHaveLength(1);
      expect(secondItems[0]?.status).toBe("repondue");
      expect(secondItems[0]?.reply).toBe(replyText);
      expect(secondItems[0]?.repliedAt).toBeTruthy();
    } finally {
      controller.abort();
      await sse.close();
    }
  }, 20000);

  it("flux suivi : une mauvaise clé ne diffuse rien", async () => {
    const createdRes = await createDemande(
      jsonPost("/api/demandes", demandeBody(), "203.0.113.12")
    );
    const created = (await createdRes.json()) as DemandeCreated;
    const controller = new AbortController();
    const res = await suiviFlux(
      jsonPost(
        "/api/suivi/flux",
        { entries: [{ id: created.id, key: "0".repeat(32) }] },
        "203.0.113.13",
        {},
        controller.signal
      )
    );
    expect(res.status).toBe(200);
    const sse = await openSse(res);
    try {
      const first = await sse.nextEvent(5000);
      expect(first.event).toBe("suivi");
      expect(JSON.parse(first.data)).toEqual([]);
    } finally {
      controller.abort();
      await sse.close();
    }
  }, 15000);

  it("admin : session requise, puis SSE des nouvelles demandes et des réponses", async () => {
    const noSession = await adminEvents(
      getRequest("/api/admin/evenements", "203.0.113.30")
    );
    expect(noSession.status).toBe(401);
    expect(noSession.headers.get("cache-control") ?? "").toContain("no-store");
    expect(await noSession.json()).toEqual({ ok: false, error: "Session requise." });

    session.adminToken = "f".repeat(64);
    const forged = await adminEvents(getRequest("/api/admin/evenements", "203.0.113.30"));
    expect(forged.status).toBe(401);

    const token = "a".repeat(64);
    await writeAdminSession(token);
    session.adminToken = token;

    const controller = new AbortController();
    const res = await adminEvents(
      getRequest("/api/admin/evenements", "203.0.113.31", {}, controller.signal)
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("text/event-stream");
    const sse = await openSse(res);
    try {
      const first = await sse.nextEvent(5000);
      expect(first.event).toBe("demandes");
      const firstPayload = JSON.parse(first.data) as AdminSummaryPayload;
      expect(firstPayload.total).toBe(0);
      expect(firstPayload.nouvelles).toEqual([]);

      const createdRes = await createDemande(
        jsonPost("/api/demandes", demandeBody(), "203.0.113.32")
      );
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as DemandeCreated;

      const second = await sse.nextEvent(7000);
      expect(second.event).toBe("demandes");
      const secondPayload = JSON.parse(second.data) as AdminSummaryPayload;
      expect(secondPayload.total).toBe(1);
      expect(secondPayload.counts.nouvelle).toBe(1);
      expect(secondPayload.nouvelles).toHaveLength(1);
      expect(secondPayload.nouvelles[0]).toMatchObject({
        id: created.id,
        pickupNo: created.pickupNo,
        name: "Jean Test",
      });
      expect(secondPayload.revision).toBeTruthy();
      expect(secondPayload.revision).not.toBe(firstPayload.revision);

      const saved = await saveRequestReply(created.id, "Le prix est de 15 000 FC.");
      expect(saved?.status).toBe("repondue");

      const third = await sse.nextEvent(7000);
      expect(third.event).toBe("demandes");
      const thirdPayload = JSON.parse(third.data) as AdminSummaryPayload;
      expect(thirdPayload.counts.nouvelle).toBe(0);
      expect(thirdPayload.counts.repondue).toBe(1);
      expect(thirdPayload.nouvelles).toEqual([]);
    } finally {
      controller.abort();
      await sse.close();
    }
  }, 25000);

  it("liaison : clé hashée, liste sans secret, réponse privée, long-poll et ordonnance protégée", async () => {
    await writeLiaisonKeyHash(await sha256Hex(LIAISON_KEY));

    const createdRes = await createDemande(
      jsonPost(
        "/api/demandes",
        demandeBody("attelle-poignet", {
          name: "Awa K.",
          phone: "081 234 5678",
          prescriptionPhoto: `data:image/png;base64,${PNG_1X1_B64}`,
        }),
        "203.0.113.20"
      )
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as DemandeCreated;

    const sansCle = await liaisonList(getRequest("/api/liaison/demandes", "203.0.113.21"));
    expect(sansCle.status).toBe(401);
    const sansCleJson = (await sansCle.json()) as { ok: boolean; error: string };
    expect(sansCleJson.ok).toBe(false);
    expect(sansCleJson.error).toContain("invalide");

    const mauvaiseCle = await liaisonList(
      getRequest("/api/liaison/demandes", "203.0.113.21", { "x-liaison-cle": "mauvaise-cle-0123456789" })
    );
    expect(mauvaiseCle.status).toBe(401);

    const listeRes = await liaisonList(
      getRequest("/api/liaison/demandes", "203.0.113.22", { "x-liaison-cle": LIAISON_KEY })
    );
    expect(listeRes.status).toBe(200);
    expect(listeRes.headers.get("cache-control") ?? "").toContain("no-store");
    const listeText = await listeRes.text();
    expect(listeText).not.toContain(created.key);
    expect(listeText).not.toContain("accessKey");
    const liste = JSON.parse(listeText) as {
      ok: boolean;
      revision: string | null;
      demandes: LiaisonDemandeView[];
    };
    expect(liste.ok).toBe(true);
    expect(liste.demandes).toHaveLength(1);
    const vue = liste.demandes[0];
    expect(vue).toMatchObject({
      id: created.id,
      pickupNo: created.pickupNo,
      name: "Awa K.",
      items: [{ productName: "Attelle de poignet réglable", quantity: 1, requiresPrescription: true }],
      requiresPrescription: true,
      hasPrescriptionPhoto: true,
      status: "nouvelle",
      reply: "",
    });
    expect(typeof vue?.phone).toBe("string");
    expect((vue?.phone ?? "").length).toBeGreaterThanOrEqual(8);

    const bearerRes = await liaisonList(
      getRequest("/api/liaison/demandes", "203.0.113.22", {
        Authorization: `Bearer ${LIAISON_KEY}`,
      })
    );
    expect(bearerRes.status).toBe(200);

    const params = { params: Promise.resolve({ id: created.id }) };
    const emptyRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, {}, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(emptyRes.status).toBe(400);
    const shortRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, { reponse: "a" }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(shortRes.status).toBe(400);
    const htmlRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, { reponse: "<script>alert(1)</script>" }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(htmlRes.status).toBe(400);
    const badStatusRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, { statut: "invalide" }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(badStatusRes.status).toBe(400);

    const unknownRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${"0".repeat(16)}`, { reponse: "Bonjour" }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      { params: Promise.resolve({ id: "0".repeat(16) }) }
    );
    expect(unknownRes.status).toBe(404);
    const traversalRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${encodeURIComponent("../site:data")}`, { reponse: "Bonjour" }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      { params: Promise.resolve({ id: "../site:data" }) }
    );
    expect(traversalRes.status).toBe(404);

    const unauthorizedPost = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, { reponse: "Bonjour" }, "203.0.113.23"),
      params
    );
    expect(unauthorizedPost.status).toBe(401);

    const replyText = "Prix : 12 000 FC. Présentez l'ordonnance au comptoir.";
    const replyRes = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, { reponse: replyText }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(replyRes.status).toBe(200);
    const replyBody = (await replyRes.json()) as { ok: boolean; demande: LiaisonDemandeView };
    expect(replyBody.ok).toBe(true);
    expect(replyBody.demande.status).toBe("repondue");
    expect(replyBody.demande.reply).toBe(replyText);
    expect(replyBody.demande.repliedAt).toBeTruthy();
    expect("accessKey" in replyBody.demande).toBe(false);

    const suiviRes = await suiviPost(
      jsonPost("/api/suivi", { entries: [{ id: created.id, key: created.key }] }, "203.0.113.24")
    );
    const suiviBody = (await suiviRes.json()) as { ok: boolean; items: TrackingItem[] };
    expect(suiviBody.items[0]?.status).toBe("repondue");
    expect(suiviBody.items[0]?.reply).toBe(replyText);

    const revBefore = await readSiteRevision();
    expect(revBefore).toBeTruthy();
    const longPollPromise = liaisonList(
      getRequest(
        `/api/liaison/demandes?revision=${encodeURIComponent(revBefore ?? "")}&attente=5`,
        "203.0.113.25",
        { "x-liaison-cle": LIAISON_KEY }
      )
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const startedTick = Date.now();
    const marked = await liaisonPost(
      jsonPost(`/api/liaison/demandes/${created.id}`, { statut: "traitee" }, "203.0.113.23", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(marked.status).toBe(200);
    const longPollRes = await longPollPromise;
    expect(longPollRes.status).toBe(200);
    const longPoll = (await longPollRes.json()) as {
      ok: boolean;
      revision: string | null;
      demandes: LiaisonDemandeView[];
    };
    expect(longPoll.ok).toBe(true);
    expect(longPoll.revision).not.toBe(revBefore);
    expect(longPoll.demandes[0]?.status).toBe("traitee");
    expect(Date.now() - startedTick).toBeLessThan(4500);

    const ordonnanceSansCle = await liaisonOrdonnance(
      getRequest(`/api/liaison/demandes/${created.id}/ordonnance`, "203.0.113.26"),
      params
    );
    expect(ordonnanceSansCle.status).toBe(401);

    const ordonnanceRes = await liaisonOrdonnance(
      getRequest(`/api/liaison/demandes/${created.id}/ordonnance`, "203.0.113.26", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      params
    );
    expect(ordonnanceRes.status).toBe(200);
    expect(ordonnanceRes.headers.get("content-type")).toBe("image/png");
    expect(ordonnanceRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ordonnanceRes.headers.get("content-security-policy") ?? "").toContain("sandbox");
    expect(ordonnanceRes.headers.get("cache-control") ?? "").toContain("no-store");
    expect(ordonnanceRes.headers.get("content-disposition") ?? "").toContain("inline");
    const ordonnanceBytes = Array.from(new Uint8Array(await ordonnanceRes.arrayBuffer()));
    expect(ordonnanceBytes).toEqual(Array.from(Buffer.from(PNG_1X1_B64, "base64")));

    const ordonnanceInconnue = await liaisonOrdonnance(
      getRequest(`/api/liaison/demandes/${"0".repeat(16)}/ordonnance`, "203.0.113.26", {
        "x-liaison-cle": LIAISON_KEY,
      }),
      { params: Promise.resolve({ id: "0".repeat(16) }) }
    );
    expect(ordonnanceInconnue.status).toBe(404);
  }, 20000);

  it("média hero : 404 sans visuel, 200 image sans renommage, 404 après suppression", async () => {
    const absent = await heroMedia();
    expect(absent.status).toBe(404);
    expect(absent.headers.get("cache-control") ?? "").toContain("no-store");
    expect(absent.headers.get("x-content-type-options")).toBe("nosniff");

    await writeHeroImage(`data:image/png;base64,${PNG_1X1_B64}`);
    const present = await heroMedia();
    expect(present.status).toBe(200);
    expect(present.headers.get("content-type")).toBe("image/png");
    expect(present.headers.get("cache-control") ?? "").toContain("immutable");
    expect(present.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = Array.from(new Uint8Array(await present.arrayBuffer()));
    expect(bytes).toEqual(Array.from(Buffer.from(PNG_1X1_B64, "base64")));

    await deleteHeroImage();
    const removed = await heroMedia();
    expect(removed.status).toBe(404);
  });

  it("révision KV : chaque écriture change la révision", async () => {
    const data = await readSiteData();
    expect(await readSiteRevision()).toBeNull();

    const record = await createStoredRequest({
      name: "Awa K.",
      phone: "+243812345678",
      note: "",
      items: [
        {
          productId: "prod-tensiometre-electronique",
          productSlug: "tensiometre-electronique",
          productName: "Tensiomètre électronique au bras",
          quantity: 1,
          requiresPrescription: false,
        },
      ],
      prescriptionPhoto: null,
    });
    const rev1 = await readSiteRevision();
    expect(rev1).toBeTruthy();

    expect(await updateRequestStatus(record.id, "traitee")).toBe(true);
    const rev2 = await readSiteRevision();
    expect(rev2).not.toBe(rev1);

    expect(await saveRequestReply(record.id, "Réponse test")).not.toBeNull();
    const rev3 = await readSiteRevision();
    expect(rev3).not.toBe(rev2);

    await writeSiteData(data);
    const rev4 = await readSiteRevision();
    expect(rev4).not.toBe(rev3);
  });
});
