// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  hashPassword,
  PASSWORD_ITERATIONS,
  PASSWORD_MIN_LENGTH,
  randomHex,
  verifyPassword,
} from "./password";

describe("mot de passe administrateur (PBKDF2)", () => {
  it("utilise les paramètres attendus", () => {
    expect(PASSWORD_ITERATIONS).toBe(100_000);
    expect(PASSWORD_MIN_LENGTH).toBe(8);
  });

  it("produit un sel et une empreinte conformes", async () => {
    const stored = await hashPassword("motdepasse-solide", undefined, 1_000);
    expect(stored.algorithm).toBe("PBKDF2-SHA256");
    expect(stored.iterations).toBe(1_000);
    expect(atob(stored.salt)).toHaveLength(16);
    expect(atob(stored.hash)).toHaveLength(32);
  });

  it("vérifie le bon mot de passe et rejette le mauvais", async () => {
    const stored = await hashPassword("motdepasse-solide", undefined, 2_000);
    await expect(verifyPassword("motdepasse-solide", stored)).resolves.toBe(true);
    await expect(verifyPassword("motdepasse-solide!", stored)).resolves.toBe(false);
    await expect(verifyPassword("", stored)).resolves.toBe(false);
    await expect(verifyPassword("MOTDEPASSE-SOLIDE", stored)).resolves.toBe(false);
  });

  it("salage : deux appels donnent des empreintes différentes", async () => {
    const first = await hashPassword("motdepasse-solide", undefined, 1_000);
    const second = await hashPassword("motdepasse-solide", undefined, 1_000);
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);
  });

  it("déterminisme : même sel et même mot de passe donnent la même empreinte", async () => {
    const salt = new Uint8Array(16).fill(7);
    const first = await hashPassword("motdepasse-solide", salt, 1_000);
    const second = await hashPassword("motdepasse-solide", salt, 1_000);
    expect(first.hash).toBe(second.hash);
    expect(first.salt).toBe(second.salt);
  });
});

describe("randomHex", () => {
  it("produit de l'hexadécimal minuscule de la bonne longueur", () => {
    const value = randomHex(16);
    expect(value).toMatch(/^[a-f0-9]{32}$/);
    expect(randomHex(32)).toMatch(/^[a-f0-9]{64}$/);
    expect(randomHex(16)).not.toBe(value);
  });
});
