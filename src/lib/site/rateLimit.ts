interface RateStore {
  __siteRateBuckets?: Map<string, number[]>;
}

const globalStore = globalThis as unknown as RateStore;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** Limiteur en mémoire, par isolate : ralentit les abus sans dépendance externe. */
export function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  if (!globalStore.__siteRateBuckets) globalStore.__siteRateBuckets = new Map();
  const buckets = globalStore.__siteRateBuckets;
  const now = Date.now();
  const recent = (buckets.get(key) ?? []).filter((timestamp) => now - timestamp < windowMs);
  if (recent.length >= limit) {
    const oldest = recent[0] ?? now;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)),
    };
  }
  recent.push(now);
  buckets.set(key, recent);
  if (buckets.size > 4000) {
    for (const [bucketKey, timestamps] of buckets) {
      const last = timestamps[timestamps.length - 1] ?? 0;
      if (now - last > windowMs) buckets.delete(bucketKey);
      if (buckets.size <= 2000) break;
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function getClientIp(headers: { get(name: string): string | null }): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "local";
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}
