import { describe, expect, it } from "vitest";
import { contactFormSchema, normalizePhoneCd, phoneCdSchema } from "./validation";

describe("normalizePhoneCd", () => {
  it("normalise les formats locaux et internationaux vers +243", () => {
    expect(normalizePhoneCd("0812345678")).toBe("+243812345678");
    expect(normalizePhoneCd("081 234 5678")).toBe("+243812345678");
    expect(normalizePhoneCd("+243 81 234 5678")).toBe("+243812345678");
    expect(normalizePhoneCd("00243 81 234 5678")).toBe("+243812345678");
    expect(normalizePhoneCd("912345678")).toBe("+243912345678");
  });

  it("refuse les numéros incomplets ou non congolais", () => {
    expect(normalizePhoneCd("")).toBeNull();
    expect(normalizePhoneCd("12345")).toBeNull();
    expect(normalizePhoneCd("+33 1 23 45 67 89")).toBeNull();
    expect(normalizePhoneCd("0712345678")).toBeNull();
  });

  it("expose un schéma Zod transformant le numéro", () => {
    const parsed = phoneCdSchema.parse(" 081-234-5678 ");
    expect(parsed).toBe("+243812345678");
  });
});

describe("contactFormSchema", () => {
  it("valide une entrée conforme et normalise le téléphone", () => {
    const result = contactFormSchema.safeParse({
      phone: "082 345 6789",
      topic: "commande",
      message: "Bonjour, je souhaite connaître la disponibilité.",
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.phone).toBe("+243823456789");
  });

  it("retourne des erreurs en français pour les champs invalides", () => {
    const result = contactFormSchema.safeParse({ phone: "", topic: "commande", message: "court" });
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message).join(" | ");
      expect(messages).toContain("téléphone");
      expect(messages).toContain("10 caractères");
    }
  });
});
