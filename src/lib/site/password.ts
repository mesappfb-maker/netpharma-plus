export interface StoredPassword {
  algorithm: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  hash: string;
}

export const PASSWORD_ITERATIONS = 100_000;
export const PASSWORD_MIN_LENGTH = 8;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function deriveHash(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256
  );
  return new Uint8Array(bits);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

export async function hashPassword(
  password: string,
  salt?: Uint8Array,
  iterations = PASSWORD_ITERATIONS
): Promise<StoredPassword> {
  const saltBytes = salt ? new Uint8Array(salt) : crypto.getRandomValues(new Uint8Array(16));
  const hash = await deriveHash(password, saltBytes, iterations);
  return {
    algorithm: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(saltBytes),
    hash: bytesToBase64(hash),
  };
}

export async function verifyPassword(password: string, stored: StoredPassword): Promise<boolean> {
  const salt = base64ToBytes(stored.salt);
  const candidate = await deriveHash(password, salt, stored.iterations);
  return timingSafeEqual(candidate, base64ToBytes(stored.hash));
}

export function randomHex(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
