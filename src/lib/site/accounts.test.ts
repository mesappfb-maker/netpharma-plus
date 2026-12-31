// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import type { StoredPassword } from "./password";
import {
  createClientAccount,
  createStoredRequest,
  deleteClientAccount,
  deleteClientSession,
  findClientByPhone,
  listClientRequests,
  readClientAccount,
  readClientPassword,
  readClientSession,
  updateClientAccount,
  writeClientSession,
} from "./store";
import {
  clientAccountSchema,
  clientLoginSchema,
  clientProfileSchema,
  clientRegisterSchema,
} from "./types";

const memoryStore = globalThis as unknown as {
  __siteMemoryKv?: Map<string, { value: string; expiresAt?: number }>;
};

beforeEach(() => {
  delete memoryStore.__siteMemoryKv;
});

const storedPassword: StoredPassword = {
  algorithm: "PBKDF2-SHA256",
  iterations: 100000,
  salt: "a".repeat(32),
  hash: "b".repeat(64),
};

const VALID_TOKEN = "c".repeat(64);
const OTHER_TOKEN = "d".repeat(64);

async function seedAccount(phone = "081 234 5678", name = "Grâce Mbala", email = "Grace@Gmail.com") {
  const normalized = phone === "081 234 5678" ? "+243812345678" : phone;
  const created = await createClientAccount({
    name,
    phone: normalized,
    email,
    password: storedPassword,
  });
  if (!created.ok) throw new Error("création du compte de test impossible");
  return created.account;
}

describe("schémas du compte client", () => {
  it("normalise le téléphone et l'e-mail à l'inscription", () => {
    const parsed = clientRegisterSchema.parse({
      name: "  Grâce Mbala ",
      phone: "081 234 5678",
      email: "  Grace@Gmail.com ",
      password: "secret123",
      confirm: "secret123",
    });
    expect(parsed.name).toBe("Grâce Mbala");
    expect(parsed.phone).toBe("+243812345678");
    expect(parsed.email).toBe("grace@gmail.com");
  });

  it("accepte une inscription sans e-mail", () => {
    const parsed = clientRegisterSchema.parse({
      name: "Jean K.",
      phone: "+243 81 234 5678",
      email: "",
      password: "motdepasse",
      confirm: "motdepasse",
    });
    expect(parsed.email).toBe("");
    expect(parsed.phone).toBe("+243812345678");
  });

  it("refuse un mot de passe trop court ou une confirmation différente", () => {
    const short = clientRegisterSchema.safeParse({
      name: "Jean K.",
      phone: "0812345678",
      email: "",
      password: "court",
      confirm: "court",
    });
    expect(short.success).toBe(false);

    const mismatch = clientRegisterSchema.safeParse({
      name: "Jean K.",
      phone: "0812345678",
      email: "",
      password: "secret123",
      confirm: "secret124",
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues.some((issue) => issue.path[0] === "confirm")).toBe(true);
    }
  });

  it("refuse un numéro non congolais ou un nom trop court", () => {
    expect(
      clientRegisterSchema.safeParse({
        name: "Jean K.",
        phone: "+33612345678",
        email: "",
        password: "secret123",
        confirm: "secret123",
      }).success
    ).toBe(false);
    expect(
      clientRegisterSchema.safeParse({
        name: "J",
        phone: "0812345678",
        email: "",
        password: "secret123",
        confirm: "secret123",
      }).success
    ).toBe(false);
  });

  it("valide la connexion et le profil", () => {
    const login = clientLoginSchema.parse({ phone: "081 234 5678", password: "x" });
    expect(login.phone).toBe("+243812345678");
    expect(clientLoginSchema.safeParse({ phone: "081 234 5678", password: "" }).success).toBe(false);

    const profile = clientProfileSchema.parse({ name: "Jean K.", email: "Jean@Gmail.com" });
    expect(profile.email).toBe("jean@gmail.com");
    expect(clientProfileSchema.safeParse({ name: "Jean K.", email: "pas-un-email" }).success).toBe(
      false
    );
  });

  it("refuse une fiche compte avec des champs en trop ou un identifiant invalide", () => {
    const valid = {
      id: "0123456789abcdef",
      name: "Jean K.",
      phone: "+243812345678",
      email: "",
      createdAt: "2026-12-30T10:00:00.000Z",
      updatedAt: "2026-12-30T10:00:00.000Z",
    };
    expect(clientAccountSchema.safeParse(valid).success).toBe(true);
    expect(clientAccountSchema.safeParse({ ...valid, id: "court" }).success).toBe(false);
    expect(clientAccountSchema.safeParse({ ...valid, password: "fuite" }).success).toBe(false);
  });
});

describe("stockage des comptes clients", () => {
  it("crée un compte, l'indexe par téléphone et refuse les doublons", async () => {
    const account = await seedAccount();
    expect(account.id).toMatch(/^[a-f0-9]{16}$/);
    expect(account.email).toBe("grace@gmail.com");

    const readBack = await readClientAccount(account.id);
    expect(readBack?.name).toBe("Grâce Mbala");
    expect(readBack && "password" in readBack).toBe(false);

    const byPhone = await findClientByPhone("+243812345678");
    expect(byPhone?.id).toBe(account.id);

    const duplicate = await createClientAccount({
      name: "Autre Personne",
      phone: "+243812345678",
      email: "",
      password: storedPassword,
    });
    expect(duplicate).toEqual({ ok: false, reason: "phone" });
  });

  it("relit l'empreinte du mot de passe et ignore une empreinte corrompue", async () => {
    const account = await seedAccount();
    const stored = await readClientPassword(account.id);
    expect(stored).toEqual(storedPassword);

    memoryStore.__siteMemoryKv?.set(`client:mdp:${account.id}`, { value: "n'importe quoi" });
    expect(await readClientPassword(account.id)).toBeNull();

    memoryStore.__siteMemoryKv?.set(`client:mdp:${account.id}`, {
      value: JSON.stringify({ algorithm: "MD5", iterations: 1, salt: "x", hash: "y" }),
    });
    expect(await readClientPassword(account.id)).toBeNull();
  });

  it("met à jour le nom et l'e-mail du profil", async () => {
    const account = await seedAccount();
    const updated = await updateClientAccount(account.id, {
      name: "  Grâce M. ",
      email: "  NEW@Gmail.com ",
    });
    expect(updated?.name).toBe("Grâce M.");
    expect(updated?.email).toBe("new@gmail.com");
    expect(updated?.phone).toBe("+243812345678");
    expect(await updateClientAccount("0000000000000000", { name: "X Y", email: "" })).toBeNull();
  });

  it("gère les sessions clients (écriture, lecture, suppression)", async () => {
    const account = await seedAccount();
    await writeClientSession(VALID_TOKEN, account.id);
    expect(await readClientSession(VALID_TOKEN)).toBe(account.id);

    await deleteClientSession(VALID_TOKEN);
    expect(await readClientSession(VALID_TOKEN)).toBeNull();

    await writeClientSession("token-trop-court", account.id);
    expect(await readClientSession("token-trop-court")).toBeNull();
  });

  it("supprime le compte, l'empreinte, l'index téléphone et toutes ses sessions", async () => {
    const account = await seedAccount();
    await writeClientSession(VALID_TOKEN, account.id);
    await writeClientSession(OTHER_TOKEN, account.id);

    expect(await deleteClientAccount(account.id)).toBe(true);
    expect(await readClientAccount(account.id)).toBeNull();
    expect(await readClientPassword(account.id)).toBeNull();
    expect(await findClientByPhone("+243812345678")).toBeNull();
    expect(await readClientSession(VALID_TOKEN)).toBeNull();
    expect(await readClientSession(OTHER_TOKEN)).toBeNull();
    expect(await deleteClientAccount(account.id)).toBe(false);

    const recreated = await createClientAccount({
      name: "Grâce Mbala",
      phone: "+243812345678",
      email: "",
      password: storedPassword,
    });
    expect(recreated.ok).toBe(true);
  });

  it("liste uniquement les demandes envoyées avec le téléphone du compte", async () => {
    const base = {
      name: "Grâce M.",
      note: "",
      items: [
        {
          productId: "prod-test",
          productSlug: "prod-test",
          productName: "Produit test",
          quantity: 1,
          requiresPrescription: false,
        },
      ],
      prescriptionPhoto: null,
    };
    const mine = await createStoredRequest({ ...base, phone: "+243812345678" });
    const other = await createStoredRequest({ ...base, phone: "+243899999999" });

    const list = await listClientRequests("+243812345678");
    expect(list.map((item) => item.id)).toEqual([mine.id]);
    expect(list.some((item) => item.id === other.id)).toBe(false);
    expect(await listClientRequests("0812345678")).toEqual([]);
  });
});
