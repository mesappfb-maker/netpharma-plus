import type { StoredPushSubscription, StoredVapidKeys } from "./store";

const encoder = new TextEncoder();
const RECORD_SIZE = 4096;
const VAPID_SUBJECT = "mailto:netpharmaplus@gmail.com";
const VAPID_TTL_SECONDS = 12 * 60 * 60;

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function generateVapidKeys(): Promise<StoredVapidKeys> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );
  const rawPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: bytesToBase64Url(rawPublic), privateJwk, createdAt: new Date().toISOString() };
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  lengthBytes: number
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    lengthBytes * 8
  );
  return new Uint8Array(bits);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export interface EncryptPushOptions {
  plaintext: string;
  uaPublicKey: string;
  authSecret: string;
  salt?: Uint8Array;
  ephemeralPrivateKey?: CryptoKey;
  ephemeralPublicRaw?: Uint8Array;
}

/**
 * Chiffre une charge utile Web Push (RFC 8291, content coding aes128gcm).
 * Retourne le corps HTTP complet : en-tête (salt, rs, idlen, clé publique éphémère) + texte chiffré.
 */
export async function encryptPushPayload(options: EncryptPushOptions): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = base64UrlToBytes(options.uaPublicKey);
  const authSecret = base64UrlToBytes(options.authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error("Clé publique abonné invalide.");
  if (authSecret.length !== 16) throw new Error("Secret d'authentification invalide.");

  let ephemeralPrivateKey = options.ephemeralPrivateKey;
  let asPublic = options.ephemeralPublicRaw;
  if (!ephemeralPrivateKey || !asPublic) {
    const pair = (await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"]
    )) as CryptoKeyPair;
    ephemeralPrivateKey = pair.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  }
  if (asPublic.length !== 65) throw new Error("Clé éphémère invalide.");

  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaKey },
    ephemeralPrivateKey,
    256
  );
  const sharedSecret = new Uint8Array(sharedBits);

  const authInfo = concatBytes(encoder.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, sharedSecret, authInfo, 32);

  const salt = options.salt
    ? new Uint8Array(options.salt)
    : crypto.getRandomValues(new Uint8Array(16));
  const saltBuffer = new Uint8Array(salt) as Uint8Array<ArrayBuffer>;

  const cek = await hkdf(saltBuffer, ikm, encoder.encode("Content-Encoding: aes128gcm\0") as Uint8Array<ArrayBuffer>, 16);
  const nonce = await hkdf(saltBuffer, ikm, encoder.encode("Content-Encoding: nonce\0") as Uint8Array<ArrayBuffer>, 12);

  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plaintextBytes = encoder.encode(options.plaintext);
  const padded = concatBytes(plaintextBytes, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, padded)
  );

  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
  header[20] = 65;
  header.set(asPublic, 21);

  return concatBytes(header, ciphertext);
}

export async function buildVapidAuthHeader(
  endpoint: string,
  vapid: StoredVapidKeys,
  options?: { nowSeconds?: number; subject?: string }
): Promise<string> {
  const audience = new URL(endpoint).origin;
  const now = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = bytesToBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = bytesToBase64Url(
    encoder.encode(
      JSON.stringify({
        aud: audience,
        exp: now + VAPID_TTL_SECONDS,
        sub: options?.subject ?? VAPID_SUBJECT,
      })
    )
  );
  const signingInput = `${header}.${payload}`;
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    vapid.privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, encoder.encode(signingInput))
  );
  return `vapid t=${signingInput}.${bytesToBase64Url(signature)}, k=${vapid.publicKey}`;
}

const ALLOWED_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
];
const ALLOWED_PUSH_SUFFIXES = [".notify.windows.com", ".push.services.mozilla.com", ".push.apple.com"];

/** Empêche toute requête sortante vers une adresse interne ou un service non Push (anti-SSRF). */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  if (ALLOWED_PUSH_HOSTS.includes(host)) return true;
  return ALLOWED_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export type WebPushOutcome = "sent" | "gone" | "failed";

export async function sendWebPush(
  subscription: StoredPushSubscription,
  payload: string,
  vapid: StoredVapidKeys,
  fetchImpl: typeof fetch = fetch
): Promise<WebPushOutcome> {
  if (!isAllowedPushEndpoint(subscription.endpoint)) return "failed";
  try {
    const body = await encryptPushPayload({
      plaintext: payload,
      uaPublicKey: subscription.keys.p256dh,
      authSecret: subscription.keys.auth,
    });
    const authorization = await buildVapidAuthHeader(subscription.endpoint, vapid);
    const response = await fetchImpl(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: "86400",
        Urgency: "high",
      },
      body,
    });
    if (response.status === 404 || response.status === 410) return "gone";
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
