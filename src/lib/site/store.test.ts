// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import {
  adminSessionExists,
  createStoredRequest,
  deleteAdminSession,
  deleteProductImage,
  deletePushSubscription,
  getPrescriptionPhoto,
  getRequest,
  listPushSubscriptions,
  listRequests,
  readAdminCredential,
  readProductImage,
  readSiteData,
  readVapidKeys,
  savePushSubscription,
  saveRequestReply,
  updateRequestStatus,
  writeAdminCredential,
  writeAdminSession,
  writeProductImage,
  writeSiteData,
  writeVapidKeys,
} from "./store";
import { createSeedData } from "./seed";
import type { StoredPassword } from "./password";

const memoryStore = globalThis as unknown as { __siteMemoryKv?: Map<string, { value: string; expiresAt?: number }> };

beforeEach(() => {
  delete memoryStore.__siteMemoryKv;
});

const validRequest = {
  name: "Jean K.",
  phone: "+243812345678",
  note: "Merci",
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
};

function fakeSubscription(endpoint = "https://fcm.googleapis.com/fcm/send/x") {
  return {
    endpoint,
    keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) },
    createdAt: new Date().toISOString(),
  };
}

describe("données du site", () => {
  it("sème le contenu au premier accès puis relit la version enregistrée", async () => {
    const seed = await readSiteData();
    expect(seed.products).toHaveLength(23);
    const modified = { ...seed, settings: { ...seed.settings, pharmacyName: "Pharmacie Test" } };
    await writeSiteData(modified);
    const readBack = await readSiteData();
    expect(readBack.settings.pharmacyName).toBe("Pharmacie Test");
  });

  it("refuse d'enregistrer des données invalides", async () => {
    const seed = createSeedData();
    const corrupted = {
      ...seed,
      products: [{ ...seed.products[0], price: 10 }],
    };
    await expect(writeSiteData(corrupted as unknown as typeof seed)).rejects.toThrow();
  });

  it("sert le seed si le contenu stocké est illisible sans l'écraser", async () => {
    memoryStore.__siteMemoryKv = new Map([["site:data", { value: "{invalide" }]]);
    const data = await readSiteData();
    expect(data.products).toHaveLength(23);
    expect(memoryStore.__siteMemoryKv.get("site:data")?.value).toBe("{invalide");
  });
});

describe("demandes", () => {
  it("attribue des numéros croissants et des clés imprévisibles", async () => {
    const first = await createStoredRequest(validRequest);
    const second = await createStoredRequest(validRequest);
    expect(first.pickupNo).toBe("D-1041");
    expect(second.pickupNo).toBe("D-1042");
    expect(first.id).toMatch(/^[a-f0-9]{16}$/);
    expect(first.accessKey).toMatch(/^[a-f0-9]{32}$/);
    expect(first.accessKey).not.toBe(second.accessKey);
    expect(first.status).toBe("nouvelle");
    expect(first.hasPrescriptionPhoto).toBe(false);
  });

  it("conserve la position partagée pour la livraison, sans l'imposer", async () => {
    const without = await createStoredRequest(validRequest);
    expect(without.location).toBeUndefined();
    const location = { latitude: -4.325, longitude: 15.322, accuracy: 30 };
    const withLocation = await createStoredRequest({ ...validRequest, location });
    expect(withLocation.location).toEqual(location);
    const reloaded = await getRequest(withLocation.id);
    expect(reloaded?.location).toEqual(location);
  });

  it("stocke la photo d'ordonnance séparément avec la même durée de vie", async () => {
    const photo = "data:image/png;base64,iVBORw0KGgo=";
    const record = await createStoredRequest({
      ...validRequest,
      items: validRequest.items.map((item) => ({ ...item, requiresPrescription: true })),
      prescriptionPhoto: photo,
    });
    expect(record.hasPrescriptionPhoto).toBe(true);
    expect(await getPrescriptionPhoto(record.id)).toBe(photo);
    const entry = memoryStore.__siteMemoryKv?.get(`ordonnance:${record.id}`);
    expect(entry?.expiresAt).toBeGreaterThan(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const requestEntry = memoryStore.__siteMemoryKv?.get(`demande:${record.id}`);
    expect(requestEntry?.expiresAt).toBeGreaterThan(Date.now() + 14 * 24 * 60 * 60 * 1000);
  });

  it("refuse les identifiants qui sortent du format", async () => {
    expect(await getRequest("../site:data")).toBeNull();
    expect(await getRequest("ABCDEF0123456789")).toBeNull();
    expect(await getPrescriptionPhoto("../../x")).toBeNull();
    expect(await saveRequestReply("zzz", "Bonjour")).toBeNull();
    expect(await updateRequestStatus("zzz", "traitee")).toBe(false);
  });

  it("enregistre une réponse et passe le statut à repondue", async () => {
    const record = await createStoredRequest(validRequest);
    const updated = await saveRequestReply(record.id, "Disponible au comptoir.");
    expect(updated?.status).toBe("repondue");
    expect(updated?.reply).toBe("Disponible au comptoir.");
    expect(updated?.repliedAt).toBeTruthy();
    const reread = await getRequest(record.id);
    expect(reread?.reply).toBe("Disponible au comptoir.");
    expect(await saveRequestReply("a".repeat(16), "Bonjour")).toBeNull();
  });

  it("met à jour le statut et liste les demandes", async () => {
    const first = await createStoredRequest(validRequest);
    const second = await createStoredRequest(validRequest);
    expect(await updateRequestStatus(first.id, "traitee")).toBe(true);
    expect((await getRequest(first.id))?.status).toBe("traitee");
    const list = await listRequests();
    expect(list.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
  });

  it("ignore une demande stockée altérée", async () => {
    const record = await createStoredRequest(validRequest);
    memoryStore.__siteMemoryKv?.set(`demande:${record.id}`, { value: JSON.stringify({ id: record.id }) });
    expect(await getRequest(record.id)).toBeNull();
  });
});

describe("administrateur", () => {
  const credential: StoredPassword = {
    algorithm: "PBKDF2-SHA256",
    iterations: 100_000,
    salt: "c2Vs",
    hash: "aGFzaA==",
  };

  it("n'écrase jamais un compte existant", async () => {
    expect(await readAdminCredential()).toBeNull();
    expect(await writeAdminCredential(credential)).toBe(true);
    expect(await writeAdminCredential({ ...credential, hash: "YXV0cmU=" })).toBe(false);
    const stored = await readAdminCredential();
    expect(stored?.hash).toBe("aGFzaA==");
  });

  it("gère les sessions avec un jeton au format strict", async () => {
    const token = "a".repeat(64);
    expect(await adminSessionExists(token)).toBe(false);
    await writeAdminSession(token);
    expect(await adminSessionExists(token)).toBe(true);
    expect(await adminSessionExists("a".repeat(63))).toBe(false);
    expect(await adminSessionExists(`${token} `)).toBe(false);
    await deleteAdminSession(token);
    expect(await adminSessionExists(token)).toBe(false);
  });
});

describe("notifications push", () => {
  it("enregistre, liste et supprime les abonnements par demande", async () => {
    const record = await createStoredRequest(validRequest);
    const subId = "b".repeat(32);
    await savePushSubscription(record.id, subId, fakeSubscription());
    const list = await listPushSubscriptions(record.id);
    expect(list).toHaveLength(1);
    expect(list[0]?.key).toBe(`push:${record.id}:${subId}`);
    expect(list[0]?.subscription.endpoint).toBe("https://fcm.googleapis.com/fcm/send/x");
    const entry = memoryStore.__siteMemoryKv?.get(`push:${record.id}:${subId}`);
    expect(entry?.expiresAt).toBeGreaterThan(Date.now() + 14 * 24 * 60 * 60 * 1000);
    await deletePushSubscription(`push:${record.id}:${subId}`);
    expect(await listPushSubscriptions(record.id)).toEqual([]);
  });

  it("refuse les identifiants d'abonnement invalides", async () => {
    const record = await createStoredRequest(validRequest);
    await savePushSubscription(record.id, "court", fakeSubscription());
    await savePushSubscription("../autre", "b".repeat(32), fakeSubscription());
    expect(await listPushSubscriptions(record.id)).toEqual([]);
    expect(await listPushSubscriptions("invalide")).toEqual([]);
    await deletePushSubscription("site:data");
    expect(await readSiteData()).toBeTruthy();
  });

  it("mémorise et relit les clés VAPID", async () => {
    expect(await readVapidKeys()).toBeNull();
    const keys = {
      publicKey: "cHVibGlj",
      privateJwk: { kty: "EC", crv: "P-256", d: "abc" },
      createdAt: "2026-12-29T00:00:00.000Z",
    };
    await writeVapidKeys(keys);
    expect(await readVapidKeys()).toEqual(keys);
  });
});

describe("visuels téléversés des produits", () => {
  const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lY3J0wAAAABJRU5ErkJggg==";

  it("enregistre, relit et supprime le visuel d'un produit", async () => {
    expect(await readProductImage("prod-abc123")).toBeNull();
    expect(await writeProductImage("prod-abc123", dataUrl)).toBe(true);
    const stored = await readProductImage("prod-abc123");
    expect(stored?.dataUrl).toBe(dataUrl);
    expect(memoryStore.__siteMemoryKv?.has("media:product:prod-abc123")).toBe(true);

    await deleteProductImage("prod-abc123");
    expect(await readProductImage("prod-abc123")).toBeNull();
  });

  it("refuse un identifiant de produit dangereux", async () => {
    expect(await writeProductImage("../site:data", dataUrl)).toBe(false);
    expect(await readProductImage("a/b")).toBeNull();
    await deleteProductImage("../site:data");
    expect(memoryStore.__siteMemoryKv?.has("media:product:../site:data")).not.toBe(true);
  });
});
