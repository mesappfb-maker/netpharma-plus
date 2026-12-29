// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  base64UrlToBytes,
  buildVapidAuthHeader,
  bytesToBase64Url,
  encryptPushPayload,
  generateVapidKeys,
  isAllowedPushEndpoint,
  sendWebPush,
  sha256Hex,
} from "./push";
import type { StoredPushSubscription, StoredVapidKeys } from "./store";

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

interface UaFixture {
  privateKey: CryptoKey;
  publicRaw: Uint8Array<ArrayBuffer>;
  publicKey: string;
  authSecret: Uint8Array<ArrayBuffer>;
  auth: string;
}

async function makeUaFixture(): Promise<UaFixture> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    publicRaw,
    publicKey: bytesToBase64Url(publicRaw),
    authSecret,
    auth: bytesToBase64Url(authSecret),
  };
}

async function decryptPushPayload(
  body: Uint8Array,
  ua: UaFixture
): Promise<string> {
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
  if (padded[padded.length - 1] !== 0x02) throw new Error("Délimiteur de padding absent");
  return new TextDecoder().decode(padded.slice(0, -1));
}

describe("base64url", () => {
  it("fait un aller-retour sans caractère interdit", async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(65));
    const encoded = bytesToBase64Url(bytes);
    expect(encoded).not.toMatch(/[+/=]/);
    expect(Array.from(base64UrlToBytes(encoded))).toEqual(Array.from(bytes));
  });
});

describe("generateVapidKeys", () => {
  it("génère une paire P-256 exploitable", async () => {
    const keys = await generateVapidKeys();
    expect(keys.publicKey).not.toMatch(/[+/=]/);
    const raw = base64UrlToBytes(keys.publicKey);
    expect(raw).toHaveLength(65);
    expect(raw[0]).toBe(0x04);
    expect(keys.privateJwk.kty).toBe("EC");
    expect(keys.privateJwk.crv).toBe("P-256");
    expect(typeof keys.privateJwk.d).toBe("string");
    expect(Number.isNaN(Date.parse(keys.createdAt))).toBe(false);
  });
});

describe("buildVapidAuthHeader", () => {
  it("produit un JWT ES256 signé et vérifiable", async () => {
    const vapid = await generateVapidKeys();
    const header = await buildVapidAuthHeader("https://fcm.googleapis.com/fcm/send/abc", vapid, {
      nowSeconds: 1_700_000_000,
    });
    expect(header.startsWith("vapid t=")).toBe(true);
    expect(header).toContain(`, k=${vapid.publicKey}`);
    const jwt = header.slice("vapid t=".length).split(",")[0] ?? "";
    const [h, p, s] = jwt.split(".");
    expect(h && p && s).toBeTruthy();
    const decodedHeader = JSON.parse(new TextDecoder().decode(base64UrlToBytes(h ?? "")));
    const decodedPayload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(p ?? "")));
    expect(decodedHeader).toEqual({ typ: "JWT", alg: "ES256" });
    expect(decodedPayload.aud).toBe("https://fcm.googleapis.com");
    expect(decodedPayload.exp).toBe(1_700_000_000 + 12 * 60 * 60);
    expect(decodedPayload.sub).toBe("mailto:netpharmaplus@gmail.com");

    const publicJwk: JsonWebKey = {
      kty: "EC",
      crv: "P-256",
      x: vapid.privateJwk.x,
      y: vapid.privateJwk.y,
      ext: true,
    };
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      publicJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      base64UrlToBytes(s ?? ""),
      encoder.encode(`${h}.${p}`)
    );
    expect(valid).toBe(true);
  });
});

describe("encryptPushPayload (RFC 8291 aes128gcm)", () => {
  it("écrit un en-tête conforme et chiffre déchiffrable", async () => {
    const ua = await makeUaFixture();
    const body = await encryptPushPayload({
      plaintext: "Bonjour, réponse à votre demande D-1041",
      uaPublicKey: ua.publicKey,
      authSecret: ua.auth,
    });
    expect(body.length).toBeGreaterThan(86);
    expect(body[20]).toBe(65);
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    expect(view.getUint32(16, false)).toBe(4096);
    expect(body[21]).toBe(0x04);
    const text = await decryptPushPayload(body, ua);
    expect(text).toBe("Bonjour, réponse à votre demande D-1041");
  });

  it("reste déterministe avec sel et clé éphémère imposés", async () => {
    const ua = await makeUaFixture();
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    const ephemeralPublicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const salt = new Uint8Array(16).fill(3);
    const options = {
      plaintext: "même contenu",
      uaPublicKey: ua.publicKey,
      authSecret: ua.auth,
      salt,
      ephemeralPrivateKey: pair.privateKey,
      ephemeralPublicRaw,
    };
    const first = await encryptPushPayload(options);
    const second = await encryptPushPayload(options);
    expect(Array.from(first)).toEqual(Array.from(second));
  });

  it("refuse une clé abonné ou un secret invalide", async () => {
    const ua = await makeUaFixture();
    await expect(
      encryptPushPayload({ plaintext: "x", uaPublicKey: bytesToBase64Url(new Uint8Array(10)), authSecret: ua.auth })
    ).rejects.toThrow();
    await expect(
      encryptPushPayload({ plaintext: "x", uaPublicKey: ua.publicKey, authSecret: bytesToBase64Url(new Uint8Array(8)) })
    ).rejects.toThrow();
  });
});

describe("isAllowedPushEndpoint — anti-SSRF", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/xyz",
    "https://web.push.apple.com/QGVsbG8",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://abc.push.apple.com/x",
  ])("accepte %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://127.0.0.1/x",
    "https://localhost/x",
    "https://evil.com/x",
    "https://fcm.googleapis.com.evil.com/x",
    "https://user:pass@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://evilfcm.googleapis.com/x",
    "https://api.internal/x",
    "not a url",
    "javascript:alert(1)",
    "https://[::1]/x",
  ])("refuse %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });
});

describe("sha256Hex", () => {
  it("correspond au vecteur de test connu", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });
});

describe("sendWebPush", () => {
  async function setup(): Promise<{
    subscription: StoredPushSubscription;
    vapid: StoredVapidKeys;
  }> {
    const ua = await makeUaFixture();
    const vapid = await generateVapidKeys();
    return {
      subscription: {
        endpoint: "https://fcm.googleapis.com/fcm/send/sub-1",
        keys: { p256dh: ua.publicKey, auth: ua.auth },
        createdAt: new Date().toISOString(),
      },
      vapid,
    };
  }

  it("envoie la requête et renvoie sent sur 201", async () => {
    const { subscription, vapid } = await setup();
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    const outcome = await sendWebPush(
      subscription,
      JSON.stringify({ title: "Test" }),
      vapid,
      fetchMock as unknown as typeof fetch
    );
    expect(outcome).toBe("sent");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(subscription.endpoint);
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization?.startsWith("vapid t=")).toBe(true);
    expect(headers["Content-Encoding"]).toBe("aes128gcm");
    expect(headers.TTL).toBe("86400");
    expect(headers.Urgency).toBe("high");
    expect(init.body).toBeInstanceOf(Uint8Array);
    expect((init.body as Uint8Array).length).toBeGreaterThan(86);
  });

  it("renvoie gone sur 404 et 410", async () => {
    const { subscription, vapid } = await setup();
    for (const status of [404, 410]) {
      const fetchMock = vi.fn(async () => new Response(null, { status }));
      const outcome = await sendWebPush(
        subscription,
        "{}",
        vapid,
        fetchMock as unknown as typeof fetch
      );
      expect(outcome).toBe("gone");
    }
  });

  it("renvoie failed sur erreur serveur ou exception réseau", async () => {
    const { subscription, vapid } = await setup();
    const failing = vi.fn(async () => new Response(null, { status: 500 }));
    expect(
      await sendWebPush(subscription, "{}", vapid, failing as unknown as typeof fetch)
    ).toBe("failed");
    const throwing = vi.fn(async () => {
      throw new Error("réseau");
    });
    expect(
      await sendWebPush(subscription, "{}", vapid, throwing as unknown as typeof fetch)
    ).toBe("failed");
  });

  it("n'appelle jamais fetch pour un endpoint interdit", async () => {
    const { subscription, vapid } = await setup();
    const fetchMock = vi.fn();
    const outcome = await sendWebPush(
      { ...subscription, endpoint: "https://127.0.0.1/abus" },
      "{}",
      vapid,
      fetchMock as unknown as typeof fetch
    );
    expect(outcome).toBe("failed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
