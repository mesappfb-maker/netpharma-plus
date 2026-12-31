// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureVapidKeys, notifyRequestReply } from "./notify";
import { bytesToBase64Url, encryptPushPayload } from "./push";
import {
  createStoredRequest,
  listPushSubscriptions,
  readVapidKeys,
  savePushSubscription,
} from "./store";
import type { RequestRecord } from "./types";

const memoryStore = globalThis as unknown as {
  __siteMemoryKv?: Map<string, { value: string; expiresAt?: number }>;
};

const encoder = new TextEncoder();

function concat(...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8
  );
  return new Uint8Array(bits);
}

async function makeSubscriber() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    publicRaw,
    authSecret,
    keys: { p256dh: bytesToBase64Url(publicRaw), auth: bytesToBase64Url(authSecret) },
  };
}

async function decrypt(body: Uint8Array, ua: Awaited<ReturnType<typeof makeSubscriber>>) {
  const salt = new Uint8Array(body.slice(0, 16));
  const idlen = body[20] ?? 0;
  const asPublic = new Uint8Array(body.slice(21, 21 + idlen));
  const ciphertext = new Uint8Array(body.slice(21 + idlen));
  const asKey = await crypto.subtle.importKey(
    "raw",
    asPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, ua.privateKey, 256)
  );
  const authInfo = concat(encoder.encode("WebPush: info\0"), ua.publicRaw, asPublic);
  const ikm = await hkdf(ua.authSecret, shared, authInfo, 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, ciphertext)
  );
  return new TextDecoder().decode(padded.slice(0, -1));
}

async function makeReplyRecord(reply: string): Promise<RequestRecord> {
  const created = await createStoredRequest({
    name: "Jean K.",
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
  return { ...created, status: "repondue", reply, repliedAt: new Date().toISOString() };
}

beforeEach(() => {
  delete memoryStore.__siteMemoryKv;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ensureVapidKeys", () => {
  it("génère les clés une seule fois puis les réutilise", async () => {
    const first = await ensureVapidKeys();
    expect(first.publicKey).toBeTruthy();
    const second = await ensureVapidKeys();
    expect(second).toEqual(first);
    expect(await readVapidKeys()).toEqual(first);
  });
});

describe("notifyRequestReply", () => {
  it("ne fait rien sans abonnement", async () => {
    const record = await makeReplyRecord("Disponible au comptoir.");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await notifyRequestReply(record);
    expect(result).toEqual({ sent: 0, removed: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("envoie la réponse chiffrée et tronque le corps à 160 caractères", async () => {
    const record = await makeReplyRecord(
      "Votre commande est prête au comptoir de la pharmacie, présentez le numéro de suivi. ".repeat(4)
    );
    const subscriber = await makeSubscriber();
    const subId = "c".repeat(32);
    await savePushSubscription(record.id, subId, {
      endpoint: "https://fcm.googleapis.com/fcm/send/sub-test",
      keys: subscriber.keys,
      createdAt: new Date().toISOString(),
    });
    const sentBodies: Uint8Array[] = [];
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      sentBodies.push(init.body as Uint8Array);
      return new Response(null, { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await notifyRequestReply(record);
    expect(result).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBodies).toHaveLength(1);
    const payload = JSON.parse(await decrypt(sentBodies[0] as Uint8Array, subscriber));
    expect(payload.title).toBe(`Réponse à votre demande ${record.pickupNo}`);
    expect(payload.url).toBe("/suivi");
    expect(payload.requestId).toBe(record.id);
    expect(payload.pickupNo).toBe(record.pickupNo);
    expect(payload.body.length).toBeLessThanOrEqual(160);
    expect(payload.body.length).toBe(158);
    expect(payload.body.endsWith("…")).toBe(true);
    expect(payload.body).not.toContain("\n");
    expect(payload.body).not.toContain("  ");
  });

  it("supprime les abonnements expirés (410) et compte les échecs", async () => {
    const record = await makeReplyRecord("Disponible au comptoir.");
    const alive = await makeSubscriber();
    const expired = await makeSubscriber();
    await savePushSubscription(record.id, "d".repeat(32), {
      endpoint: "https://fcm.googleapis.com/fcm/send/alive",
      keys: alive.keys,
      createdAt: new Date().toISOString(),
    });
    await savePushSubscription(record.id, "e".repeat(32), {
      endpoint: "https://fcm.googleapis.com/fcm/send/expired",
      keys: expired.keys,
      createdAt: new Date().toISOString(),
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/expired")) return new Response(null, { status: 410 });
      return new Response(null, { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await notifyRequestReply(record);
    expect(result).toEqual({ sent: 1, removed: 1, failed: 0 });
    const remaining = await listPushSubscriptions(record.id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.subscription.endpoint).toBe("https://fcm.googleapis.com/fcm/send/alive");
  });

  it("ne touche pas la base si VAPID est déjà présent", async () => {
    const vapid = await ensureVapidKeys();
    const record = await makeReplyRecord("OK");
    const subscriber = await makeSubscriber();
    await savePushSubscription(record.id, "f".repeat(32), {
      endpoint: "https://fcm.googleapis.com/fcm/send/sub-x",
      keys: subscriber.keys,
      createdAt: new Date().toISOString(),
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 201 })));
    await notifyRequestReply(record);
    expect(await readVapidKeys()).toEqual(vapid);
  });
});

// Appel direct au chiffrement pour prouver que notify réutilise le même format.
describe("cohérence de chiffrement", () => {
  it("encryptPushPayload reste déchiffrable par l'abonné", async () => {
    const subscriber = await makeSubscriber();
    const body = await encryptPushPayload({
      plaintext: "test",
      uaPublicKey: subscriber.keys.p256dh,
      authSecret: subscriber.keys.auth,
    });
    expect(await decrypt(body, subscriber)).toBe("test");
  });
});
