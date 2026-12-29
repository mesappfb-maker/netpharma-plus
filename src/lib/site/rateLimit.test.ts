// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, getClientIp, timingSafeStringEqual } from "./rateLimit";

function headersFrom(map: Record<string, string>): { get(name: string): string | null } {
  const lower = new Map(Object.entries(map).map(([key, value]) => [key.toLowerCase(), value]));
  return { get: (name: string) => lower.get(name.toLowerCase()) ?? null };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("checkRateLimit", () => {
  it("autorise jusqu'à la limite puis bloque avec un délai de reprise", () => {
    const key = `test-${Math.random()}`;
    expect(checkRateLimit(key, 3, 60_000).allowed).toBe(true);
    expect(checkRateLimit(key, 3, 60_000).allowed).toBe(true);
    expect(checkRateLimit(key, 3, 60_000).allowed).toBe(true);
    const blocked = checkRateLimit(key, 3, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(blocked.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("isole les compteurs par clé", () => {
    const keyA = `a-${Math.random()}`;
    const keyB = `b-${Math.random()}`;
    expect(checkRateLimit(keyA, 1, 60_000).allowed).toBe(true);
    expect(checkRateLimit(keyA, 1, 60_000).allowed).toBe(false);
    expect(checkRateLimit(keyB, 1, 60_000).allowed).toBe(true);
  });

  it("libère la place après expiration de la fenêtre", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T10:00:00.000Z"));
    const key = `w-${Math.random()}`;
    expect(checkRateLimit(key, 1, 10_000).allowed).toBe(true);
    expect(checkRateLimit(key, 1, 10_000).allowed).toBe(false);
    vi.advanceTimersByTime(10_001);
    expect(checkRateLimit(key, 1, 10_000).allowed).toBe(true);
  });
});

describe("getClientIp", () => {
  it("privilégie cf-connecting-ip", () => {
    expect(
      getClientIp(headersFrom({ "cf-connecting-ip": " 203.0.113.5 ", "x-forwarded-for": "10.0.0.1" }))
    ).toBe("203.0.113.5");
  });

  it("utilise le premier x-forwarded-for", () => {
    expect(getClientIp(headersFrom({ "x-forwarded-for": "198.51.100.2, 10.0.0.1" }))).toBe(
      "198.51.100.2"
    );
  });

  it("retombe sur local", () => {
    expect(getClientIp(headersFrom({}))).toBe("local");
  });
});

describe("timingSafeStringEqual", () => {
  it("compare correctement", () => {
    expect(timingSafeStringEqual("abcdef", "abcdef")).toBe(true);
    expect(timingSafeStringEqual("abcdef", "abcdeg")).toBe(false);
    expect(timingSafeStringEqual("abcdef", "abcde")).toBe(false);
    expect(timingSafeStringEqual("", "")).toBe(true);
  });
});
