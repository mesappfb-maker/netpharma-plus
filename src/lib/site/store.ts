import type { StoredPassword } from "./password";
import { randomHex } from "./password";
import { formatPickupNo } from "./requests";
import { createSeedData } from "./seed";
import { requestRecordSchema, siteDataSchema } from "./types";
import type { RequestRecord, RequestStatus, SiteData } from "./types";

export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
  }): Promise<{ keys: { name: string }[]; list_complete?: boolean; cursor?: string }>;
}

interface MemoryEntry {
  value: string;
  expiresAt?: number;
}

const globalStore = globalThis as unknown as { __siteMemoryKv?: Map<string, MemoryEntry> };

function memoryStore(): Map<string, MemoryEntry> {
  if (!globalStore.__siteMemoryKv) globalStore.__siteMemoryKv = new Map();
  return globalStore.__siteMemoryKv;
}

const memoryKv: KVLike = {
  async get(key) {
    const entry = memoryStore().get(key);
    if (!entry) return null;
    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      memoryStore().delete(key);
      return null;
    }
    return entry.value;
  },
  async put(key, value, options) {
    memoryStore().set(key, {
      value,
      expiresAt: options?.expirationTtl ? Date.now() + options.expirationTtl * 1000 : undefined,
    });
  },
  async delete(key) {
    memoryStore().delete(key);
  },
  async list(options) {
    const prefix = options?.prefix ?? "";
    const keys = Array.from(memoryStore().entries())
      .filter(([name, entry]) => {
        if (!name.startsWith(prefix)) return false;
        if (entry.expiresAt && entry.expiresAt <= Date.now()) {
          memoryStore().delete(name);
          return false;
        }
        return true;
      })
      .map(([name]) => ({ name }));
    return { keys, list_complete: true };
  },
};

let warnedMemoryFallback = false;

async function getKvClient(): Promise<KVLike> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const context = await getCloudflareContext({ async: true });
    const binding = (context.env as unknown as Record<string, unknown>).SITE_DATA;
    if (
      binding &&
      typeof (binding as KVLike).get === "function" &&
      typeof (binding as KVLike).put === "function"
    ) {
      return binding as KVLike;
    }
  } catch {
    // Hors environnement Cloudflare (développement, tests) : repli mémoire.
  }
  if (!warnedMemoryFallback) {
    warnedMemoryFallback = true;
    if (process.env.NODE_ENV === "production") {
      console.warn("[site] Liaison de stockage absente : les données restent en mémoire tant que le stockage n'est pas relié.");
    }
  }
  return memoryKv;
}

const SITE_DATA_KEY = "site:data";
const SITE_REVISION_KEY = "site:revision";
const HERO_IMAGE_KEY = "media:hero";
const LIAISON_KEY = "site:liaison";

function newRevision(): string {
  return `${Date.now().toString(36)}-${randomHex(4)}`;
}

async function bumpRevision(kv: KVLike): Promise<void> {
  await kv.put(SITE_REVISION_KEY, newRevision());
}

export async function readSiteRevision(): Promise<string | null> {
  const kv = await getKvClient();
  return kv.get(SITE_REVISION_KEY);
}

export async function readSiteData(): Promise<SiteData> {
  const kv = await getKvClient();
  const raw = await kv.get(SITE_DATA_KEY);
  if (raw) {
    try {
      const parsed = siteDataSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data;
    } catch {
      // contenu illisible : on sert le contenu de départ sans l'écraser
    }
    return createSeedData();
  }
  const seed = createSeedData();
  await kv.put(SITE_DATA_KEY, JSON.stringify(seed));
  return seed;
}

export async function writeSiteData(data: SiteData): Promise<void> {
  const parsed = siteDataSchema.parse(data);
  const kv = await getKvClient();
  await kv.put(SITE_DATA_KEY, JSON.stringify(parsed));
  await bumpRevision(kv);
}

export interface HeroImageRecord {
  dataUrl: string;
  updatedAt: string;
}

export async function writeHeroImage(dataUrl: string): Promise<void> {
  const kv = await getKvClient();
  await kv.put(HERO_IMAGE_KEY, JSON.stringify({ dataUrl, updatedAt: new Date().toISOString() }));
}

export async function readHeroImage(): Promise<HeroImageRecord | null> {
  const kv = await getKvClient();
  const raw = await kv.get(HERO_IMAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<HeroImageRecord>;
    if (typeof parsed.dataUrl === "string" && typeof parsed.updatedAt === "string") {
      return parsed as HeroImageRecord;
    }
  } catch {
    // visuel illisible
  }
  return null;
}

export async function deleteHeroImage(): Promise<void> {
  const kv = await getKvClient();
  await kv.delete(HERO_IMAGE_KEY);
}

export interface StoredLiaison {
  keyHash: string;
  createdAt: string;
}

export async function readLiaison(): Promise<StoredLiaison | null> {
  const kv = await getKvClient();
  const raw = await kv.get(LIAISON_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredLiaison>;
    if (typeof parsed.keyHash === "string" && /^[a-f0-9]{64}$/.test(parsed.keyHash) && typeof parsed.createdAt === "string") {
      return parsed as StoredLiaison;
    }
  } catch {
    // liaison illisible
  }
  return null;
}

export async function writeLiaisonKeyHash(keyHash: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(keyHash)) return;
  const kv = await getKvClient();
  await kv.put(LIAISON_KEY, JSON.stringify({ keyHash, createdAt: new Date().toISOString() }));
}

const REQUEST_PREFIX = "demande:";
const PRESCRIPTION_PREFIX = "ordonnance:";
const PICKUP_COUNTER_KEY = "compteur:pickup";
const PICKUP_START = 1040;
const REQUEST_TTL_SECONDS = 15 * 24 * 60 * 60;
const ID_PATTERN = /^[a-f0-9]{8,32}$/;

export interface CreateRequestInput {
  name: string;
  phone: string;
  email?: string;
  note: string;
  productId: string;
  productSlug: string;
  productName: string;
  quantity: number;
  requiresPrescription: boolean;
  prescriptionPhoto: string | null;
}

async function nextPickupSequence(kv: KVLike): Promise<number> {
  const raw = await kv.get(PICKUP_COUNTER_KEY);
  const current = raw ? Number.parseInt(raw, 10) : Number.NaN;
  const next = (Number.isFinite(current) ? current : PICKUP_START) + 1;
  await kv.put(PICKUP_COUNTER_KEY, String(next));
  return next;
}

export async function createStoredRequest(input: CreateRequestInput): Promise<RequestRecord> {
  const kv = await getKvClient();
  const id = randomHex(8);
  const pickupNo = formatPickupNo(await nextPickupSequence(kv));
  const record: RequestRecord = {
    id,
    pickupNo,
    createdAt: new Date().toISOString(),
    name: input.name,
    phone: input.phone,
    email: (input.email ?? "").trim().toLowerCase(),
    note: input.note,
    productId: input.productId,
    productSlug: input.productSlug,
    productName: input.productName,
    quantity: input.quantity,
    requiresPrescription: input.requiresPrescription,
    hasPrescriptionPhoto: Boolean(input.prescriptionPhoto),
    status: "nouvelle",
    accessKey: randomHex(16),
  };
  await kv.put(`${REQUEST_PREFIX}${id}`, JSON.stringify(record), {
    expirationTtl: REQUEST_TTL_SECONDS,
  });
  if (input.prescriptionPhoto) {
    await kv.put(`${PRESCRIPTION_PREFIX}${id}`, input.prescriptionPhoto, {
      expirationTtl: REQUEST_TTL_SECONDS,
    });
  }
  await bumpRevision(kv);
  return record;
}

export async function getRequest(id: string): Promise<RequestRecord | null> {
  if (!ID_PATTERN.test(id)) return null;
  const kv = await getKvClient();
  const raw = await kv.get(`${REQUEST_PREFIX}${id}`);
  if (!raw) return null;
  try {
    const parsed = requestRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function listRequests(): Promise<RequestRecord[]> {
  const kv = await getKvClient();
  const records: RequestRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await kv.list(cursor ? { prefix: REQUEST_PREFIX, cursor } : { prefix: REQUEST_PREFIX });
    for (const key of result.keys) {
      const raw = await kv.get(key.name);
      if (!raw) continue;
      try {
        const parsed = requestRecordSchema.safeParse(JSON.parse(raw));
        if (parsed.success) records.push(parsed.data);
      } catch {
        // entrée illisible ignorée
      }
    }
    if (result.list_complete || !result.cursor) break;
    cursor = result.cursor;
  }
  return records.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function updateRequestStatus(id: string, status: RequestStatus): Promise<boolean> {
  if (!ID_PATTERN.test(id)) return false;
  const kv = await getKvClient();
  const key = `${REQUEST_PREFIX}${id}`;
  const raw = await kv.get(key);
  if (!raw) return false;
  try {
    const parsed = requestRecordSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return false;
    const updated: RequestRecord = { ...parsed.data, status, updatedAt: new Date().toISOString() };
    const expiry = new Date(parsed.data.createdAt).getTime() + REQUEST_TTL_SECONDS * 1000;
    const remainingSeconds = Math.floor((expiry - Date.now()) / 1000);
    await kv.put(
      key,
      JSON.stringify(updated),
      remainingSeconds > 60 ? { expirationTtl: remainingSeconds } : undefined
    );
    await bumpRevision(kv);
    return true;
  } catch {
    return false;
  }
}

export async function saveRequestReply(id: string, reply: string): Promise<RequestRecord | null> {
  if (!ID_PATTERN.test(id)) return null;
  const kv = await getKvClient();
  const key = `${REQUEST_PREFIX}${id}`;
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    const parsed = requestRecordSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const now = new Date().toISOString();
    const updated: RequestRecord = {
      ...parsed.data,
      reply,
      repliedAt: now,
      updatedAt: now,
      status: "repondue",
    };
    const expiry = new Date(parsed.data.createdAt).getTime() + REQUEST_TTL_SECONDS * 1000;
    const remainingSeconds = Math.floor((expiry - Date.now()) / 1000);
    await kv.put(
      key,
      JSON.stringify(updated),
      remainingSeconds > 60 ? { expirationTtl: remainingSeconds } : undefined
    );
    await bumpRevision(kv);
    return updated;
  } catch {
    return null;
  }
}

export async function getPrescriptionPhoto(id: string): Promise<string | null> {
  if (!ID_PATTERN.test(id)) return null;
  const kv = await getKvClient();
  return kv.get(`${PRESCRIPTION_PREFIX}${id}`);
}

const ADMIN_CREDENTIAL_KEY = "admin:identifiants";
const ADMIN_SESSION_PREFIX = "admin:session:";
export const ADMIN_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export async function readAdminCredential(): Promise<StoredPassword | null> {
  const kv = await getKvClient();
  const raw = await kv.get(ADMIN_CREDENTIAL_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPassword>;
    if (
      parsed.algorithm === "PBKDF2-SHA256" &&
      typeof parsed.iterations === "number" &&
      typeof parsed.salt === "string" &&
      typeof parsed.hash === "string"
    ) {
      return parsed as StoredPassword;
    }
  } catch {
    // identifiants illisibles
  }
  return null;
}

export async function writeAdminCredential(stored: StoredPassword): Promise<boolean> {
  const kv = await getKvClient();
  const existing = await kv.get(ADMIN_CREDENTIAL_KEY);
  if (existing) return false;
  await kv.put(ADMIN_CREDENTIAL_KEY, JSON.stringify(stored));
  return true;
}

export async function writeAdminSession(token: string): Promise<void> {
  const kv = await getKvClient();
  await kv.put(`${ADMIN_SESSION_PREFIX}${token}`, new Date().toISOString(), {
    expirationTtl: ADMIN_SESSION_TTL_SECONDS,
  });
}

export async function adminSessionExists(token: string): Promise<boolean> {
  if (!SESSION_TOKEN_PATTERN.test(token)) return false;
  const kv = await getKvClient();
  const raw = await kv.get(`${ADMIN_SESSION_PREFIX}${token}`);
  return raw !== null;
}

export async function deleteAdminSession(token: string): Promise<void> {
  if (!SESSION_TOKEN_PATTERN.test(token)) return;
  const kv = await getKvClient();
  await kv.delete(`${ADMIN_SESSION_PREFIX}${token}`);
}

const VAPID_KEY = "push:vapid";
const PUSH_PREFIX = "push:";
const PUSH_TTL_SECONDS = 15 * 24 * 60 * 60;

export interface StoredVapidKeys {
  publicKey: string;
  privateJwk: JsonWebKey;
  createdAt: string;
}

export interface StoredPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: string;
}

export async function readVapidKeys(): Promise<StoredVapidKeys | null> {
  const kv = await getKvClient();
  const raw = await kv.get(VAPID_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredVapidKeys>;
    if (
      typeof parsed.publicKey === "string" &&
      parsed.privateJwk &&
      typeof parsed.privateJwk === "object" &&
      typeof parsed.createdAt === "string"
    ) {
      return parsed as StoredVapidKeys;
    }
  } catch {
    // clés illisibles
  }
  return null;
}

export async function writeVapidKeys(keys: StoredVapidKeys): Promise<void> {
  const kv = await getKvClient();
  await kv.put(VAPID_KEY, JSON.stringify(keys));
}

export async function savePushSubscription(
  requestId: string,
  subscriptionId: string,
  subscription: StoredPushSubscription
): Promise<void> {
  if (!ID_PATTERN.test(requestId) || !/^[a-f0-9]{16,64}$/.test(subscriptionId)) return;
  const kv = await getKvClient();
  await kv.put(`${PUSH_PREFIX}${requestId}:${subscriptionId}`, JSON.stringify(subscription), {
    expirationTtl: PUSH_TTL_SECONDS,
  });
}

export async function listPushSubscriptions(
  requestId: string
): Promise<{ key: string; subscription: StoredPushSubscription }[]> {
  if (!ID_PATTERN.test(requestId)) return [];
  const kv = await getKvClient();
  const prefix = `${PUSH_PREFIX}${requestId}:`;
  const result = await kv.list({ prefix });
  const subscriptions: { key: string; subscription: StoredPushSubscription }[] = [];
  for (const entry of result.keys) {
    const raw = await kv.get(entry.name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as Partial<StoredPushSubscription>;
      if (
        typeof parsed.endpoint === "string" &&
        parsed.keys &&
        typeof parsed.keys.p256dh === "string" &&
        typeof parsed.keys.auth === "string"
      ) {
        subscriptions.push({ key: entry.name, subscription: parsed as StoredPushSubscription });
      }
    } catch {
      // abonnement illisible ignoré
    }
  }
  return subscriptions;
}

export async function deletePushSubscription(key: string): Promise<void> {
  if (!key.startsWith(PUSH_PREFIX)) return;
  const kv = await getKvClient();
  await kv.delete(key);
}
