import type { StoredPassword } from "./password";
import { randomHex } from "./password";
import { formatPickupNo } from "./requests";
import { createSeedData } from "./seed";
import { catalogueMetaSchema, clientAccountSchema, requestRecordSchema, siteDataSchema } from "./types";
import type {
  CatalogueMeta,
  ClientAccount,
  RequestItem,
  RequestLocation,
  RequestRecord,
  RequestStatus,
  SiteData,
} from "./types";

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
const CATALOGUE_META_KEY = "site:catalogue";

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

const PRODUCT_IMAGE_PREFIX = "media:product:";
const PRODUCT_IMAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

function productImageKey(productId: string): string | null {
  return PRODUCT_IMAGE_ID_PATTERN.test(productId) ? `${PRODUCT_IMAGE_PREFIX}${productId}` : null;
}

/** Enregistre le visuel téléversé d'un produit (data URL) dans le stockage KV. */
export async function writeProductImage(productId: string, dataUrl: string): Promise<boolean> {
  const key = productImageKey(productId);
  if (!key) return false;
  const kv = await getKvClient();
  await kv.put(key, JSON.stringify({ dataUrl, updatedAt: new Date().toISOString() }));
  return true;
}

export async function readProductImage(productId: string): Promise<HeroImageRecord | null> {
  const key = productImageKey(productId);
  if (!key) return null;
  const kv = await getKvClient();
  const raw = await kv.get(key);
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

export async function deleteProductImage(productId: string): Promise<void> {
  const key = productImageKey(productId);
  if (!key) return;
  const kv = await getKvClient();
  await kv.delete(key);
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

export async function readCatalogueMeta(): Promise<CatalogueMeta | null> {
  const kv = await getKvClient();
  const raw = await kv.get(CATALOGUE_META_KEY);
  if (!raw) return null;
  try {
    const parsed = catalogueMetaSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // méta catalogue illisible
  }
  return null;
}

export async function writeCatalogueMeta(meta: CatalogueMeta): Promise<void> {
  const parsed = catalogueMetaSchema.parse(meta);
  const kv = await getKvClient();
  await kv.put(CATALOGUE_META_KEY, JSON.stringify(parsed));
}

const REQUEST_PREFIX = "demande:";
const REQUEST_INDEX_KEY = "demandes:index";
const PRESCRIPTION_PREFIX = "ordonnance:";
const PICKUP_COUNTER_KEY = "compteur:pickup";
const PICKUP_START = 1040;
const REQUEST_TTL_SECONDS = 15 * 24 * 60 * 60;
const ID_PATTERN = /^[a-f0-9]{8,32}$/;

interface RequestIndex {
  ids: string[];
  migrated: boolean;
}

async function readRequestIndex(kv: KVLike): Promise<RequestIndex> {
  const raw = await kv.get(REQUEST_INDEX_KEY);
  if (!raw) return { ids: [], migrated: false };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return {
        ids: parsed.filter((value): value is string => typeof value === "string" && ID_PATTERN.test(value)),
        migrated: false,
      };
    }
    if (parsed && typeof parsed === "object") {
      const record = parsed as { ids?: unknown; migrated?: unknown };
      if (Array.isArray(record.ids)) {
        return {
          ids: record.ids.filter(
            (value): value is string => typeof value === "string" && ID_PATTERN.test(value)
          ),
          migrated: record.migrated === true,
        };
      }
    }
  } catch {
    // index illisible : on repart d'un index vide
  }
  return { ids: [], migrated: false };
}

async function writeRequestIndex(kv: KVLike, index: RequestIndex): Promise<void> {
  // Index des demandes : évite les opérations KV list() (quotidiennement limitées)
  // sur les pages admin, le suivi et les événements temps réel.
  await kv.put(REQUEST_INDEX_KEY, JSON.stringify(index));
}

async function addRequestToIndex(kv: KVLike, id: string): Promise<void> {
  if (!ID_PATTERN.test(id)) return;
  const index = await readRequestIndex(kv);
  if (!index.ids.includes(id)) index.ids.unshift(id);
  await writeRequestIndex(kv, index);
}

export interface CreateRequestInput {
  name: string;
  phone: string;
  email?: string;
  note: string;
  items: RequestItem[];
  prescriptionPhoto: string | null;
  location?: RequestLocation;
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
    items: input.items,
    requiresPrescription: input.items.some((item) => item.requiresPrescription),
    hasPrescriptionPhoto: Boolean(input.prescriptionPhoto),
    status: "nouvelle",
    accessKey: randomHex(16),
    ...(input.location ? { location: input.location } : {}),
  };
  await kv.put(`${REQUEST_PREFIX}${id}`, JSON.stringify(record), {
    expirationTtl: REQUEST_TTL_SECONDS,
  });
  if (input.prescriptionPhoto) {
    await kv.put(`${PRESCRIPTION_PREFIX}${id}`, input.prescriptionPhoto, {
      expirationTtl: REQUEST_TTL_SECONDS,
    });
  }
  try {
    await addRequestToIndex(kv, id);
  } catch {
    // L'index sera reconstruit automatiquement si l'écriture échoue.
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
  let index = await readRequestIndex(kv);

  // Migration unique : les demandes créées avant l'index sont découvertes via
  // KV list(), puis l'index est marqué comme migré. Si le quota journalier de
  // list() est atteint, on continue simplement avec l'index local.
  if (!index.migrated) {
    try {
      const discovered: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const result = await kv.list(
          cursor ? { prefix: REQUEST_PREFIX, cursor } : { prefix: REQUEST_PREFIX }
        );
        for (const key of result.keys) {
          const id = key.name.slice(REQUEST_PREFIX.length);
          if (ID_PATTERN.test(id)) discovered.push(id);
        }
        if (result.list_complete || !result.cursor) break;
        cursor = result.cursor;
      }
      index = {
        ids: [...new Set([...index.ids, ...discovered])],
        migrated: true,
      };
      await writeRequestIndex(kv, index);
    } catch {
      // Quota KV list() épuisé : l'index local suffit pour les nouvelles demandes.
    }
  }

  const records: RequestRecord[] = [];
  for (const id of index.ids) {
    const raw = await kv.get(`${REQUEST_PREFIX}${id}`);
    if (!raw) continue;
    try {
      const parsed = requestRecordSchema.safeParse(JSON.parse(raw));
      if (parsed.success) records.push(parsed.data);
    } catch {
      // entrée illisible ignorée
    }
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

/** Remplace l'empreinte du mot de passe administrateur (changement ou réinitialisation). */
export async function replaceAdminCredential(stored: StoredPassword): Promise<void> {
  const kv = await getKvClient();
  await kv.put(ADMIN_CREDENTIAL_KEY, JSON.stringify(stored));
}

/** Supprime toutes les sessions administrateur (déconnexion de tous les appareils). */
export async function deleteAllAdminSessions(): Promise<void> {
  const kv = await getKvClient();
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: ADMIN_SESSION_PREFIX, cursor });
    for (const key of page.keys) {
      await kv.delete(key.name);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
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

const CLIENT_PREFIX = "client:";
const CLIENT_PASSWORD_PREFIX = "client:mdp:";
const CLIENT_PHONE_PREFIX = "client:tel:";
const CLIENT_SESSION_PREFIX = "client:session:";
export const CLIENT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const CLIENT_ID_PATTERN = /^[a-f0-9]{16}$/;
const CLIENT_PHONE_PATTERN = /^\+243\d{9}$/;

function parseStoredPassword(raw: string): StoredPassword | null {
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
    // empreinte illisible
  }
  return null;
}

export async function readClientAccount(id: string): Promise<ClientAccount | null> {
  if (!CLIENT_ID_PATTERN.test(id)) return null;
  const kv = await getKvClient();
  const raw = await kv.get(`${CLIENT_PREFIX}${id}`);
  if (!raw) return null;
  try {
    const parsed = clientAccountSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readClientPassword(id: string): Promise<StoredPassword | null> {
  if (!CLIENT_ID_PATTERN.test(id)) return null;
  const kv = await getKvClient();
  const raw = await kv.get(`${CLIENT_PASSWORD_PREFIX}${id}`);
  return raw ? parseStoredPassword(raw) : null;
}

export async function findClientByPhone(phone: string): Promise<ClientAccount | null> {
  if (!CLIENT_PHONE_PATTERN.test(phone)) return null;
  const kv = await getKvClient();
  const id = await kv.get(`${CLIENT_PHONE_PREFIX}${phone}`);
  if (!id || !CLIENT_ID_PATTERN.test(id)) return null;
  return readClientAccount(id);
}

export interface CreateClientAccountInput {
  name: string;
  phone: string;
  email: string;
  password: StoredPassword;
}

export async function createClientAccount(
  input: CreateClientAccountInput
): Promise<{ ok: true; account: ClientAccount } | { ok: false; reason: "phone" }> {
  const kv = await getKvClient();
  const phoneKey = `${CLIENT_PHONE_PREFIX}${input.phone}`;
  if (await kv.get(phoneKey)) return { ok: false, reason: "phone" };
  const id = randomHex(8);
  const now = new Date().toISOString();
  const account: ClientAccount = {
    id,
    name: input.name.trim(),
    phone: input.phone,
    email: input.email.trim().toLowerCase(),
    createdAt: now,
    updatedAt: now,
  };
  await kv.put(`${CLIENT_PREFIX}${id}`, JSON.stringify(account));
  await kv.put(`${CLIENT_PASSWORD_PREFIX}${id}`, JSON.stringify(input.password));
  await kv.put(phoneKey, id);
  return { ok: true, account };
}

export async function updateClientAccount(
  id: string,
  patch: { name: string; email: string }
): Promise<ClientAccount | null> {
  const existing = await readClientAccount(id);
  if (!existing) return null;
  const updated: ClientAccount = {
    ...existing,
    name: patch.name.trim(),
    email: patch.email.trim().toLowerCase(),
    updatedAt: new Date().toISOString(),
  };
  const kv = await getKvClient();
  await kv.put(`${CLIENT_PREFIX}${id}`, JSON.stringify(updated));
  return updated;
}

export async function deleteClientAccount(id: string): Promise<boolean> {
  const existing = await readClientAccount(id);
  if (!existing) return false;
  const kv = await getKvClient();
  await kv.delete(`${CLIENT_PREFIX}${id}`);
  await kv.delete(`${CLIENT_PASSWORD_PREFIX}${id}`);
  await kv.delete(`${CLIENT_PHONE_PREFIX}${existing.phone}`);
  const sessions = await kv.list({ prefix: CLIENT_SESSION_PREFIX });
  for (const entry of sessions.keys) {
    const sessionClientId = await kv.get(entry.name);
    if (sessionClientId === id) await kv.delete(entry.name);
  }
  return true;
}

export async function writeClientSession(token: string, clientId: string): Promise<void> {
  if (!SESSION_TOKEN_PATTERN.test(token) || !CLIENT_ID_PATTERN.test(clientId)) return;
  const kv = await getKvClient();
  await kv.put(`${CLIENT_SESSION_PREFIX}${token}`, clientId, {
    expirationTtl: CLIENT_SESSION_TTL_SECONDS,
  });
}

export async function readClientSession(token: string): Promise<string | null> {
  if (!SESSION_TOKEN_PATTERN.test(token)) return null;
  const kv = await getKvClient();
  const value = await kv.get(`${CLIENT_SESSION_PREFIX}${token}`);
  return value && CLIENT_ID_PATTERN.test(value) ? value : null;
}

export async function deleteClientSession(token: string): Promise<void> {
  if (!SESSION_TOKEN_PATTERN.test(token)) return;
  const kv = await getKvClient();
  await kv.delete(`${CLIENT_SESSION_PREFIX}${token}`);
}

export async function listClientRequests(phone: string): Promise<RequestRecord[]> {
  if (!CLIENT_PHONE_PATTERN.test(phone)) return [];
  const requests = await listRequests();
  return requests.filter((record) => record.phone === phone);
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
