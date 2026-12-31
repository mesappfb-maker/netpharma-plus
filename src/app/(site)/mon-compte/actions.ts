"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ZodError } from "zod";
import {
  authenticateClient,
  deleteCurrentClient,
  endClientSession,
  getCurrentClient,
  registerClient,
  startClientSession,
  updateCurrentClientProfile,
} from "@/lib/site/clientAuth";
import { checkRateLimit, getClientIp } from "@/lib/site/rateLimit";
import { clientLoginSchema, clientProfileSchema, clientRegisterSchema } from "@/lib/site/types";
import type { AccountActionState } from "./state";

function readString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function zodFieldErrors(error: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".") || "_form";
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

export async function registerAction(
  _prev: AccountActionState,
  formData: FormData
): Promise<AccountActionState> {
  const raw = {
    name: readString(formData, "name"),
    phone: readString(formData, "phone"),
    email: readString(formData, "email"),
    password: readString(formData, "password"),
    confirm: readString(formData, "confirm"),
  };
  const requestHeaders = await headers();
  const ip = getClientIp(requestHeaders);
  const limit = checkRateLimit(`client-register:${ip}`, 6, 10 * 60 * 1000);
  if (!limit.allowed) {
    return {
      ok: false,
      message: `Trop de tentatives. Réessayez dans ${limit.retryAfterSeconds} secondes.`,
    };
  }
  if (readString(formData, "website")) {
    return { ok: false, message: "Inscription impossible pour le moment." };
  }

  const parsed = clientRegisterSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, fieldErrors: zodFieldErrors(parsed.error) };
  }

  const created = await registerClient({
    name: parsed.data.name,
    phone: parsed.data.phone,
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (!created.ok) {
    return {
      ok: false,
      fieldErrors: { phone: "Un compte existe déjà avec ce numéro. Connectez-vous plutôt." },
    };
  }
  redirect("/mon-compte");
}

export async function loginAction(
  _prev: AccountActionState,
  formData: FormData
): Promise<AccountActionState> {
  const phoneRaw = readString(formData, "phone");
  const password = readString(formData, "password");
  const requestHeaders = await headers();
  const ip = getClientIp(requestHeaders);
  const limit = checkRateLimit(`client-login:${ip}`, 12, 10 * 60 * 1000);
  if (!limit.allowed) {
    return {
      ok: false,
      message: `Trop de tentatives. Réessayez dans ${limit.retryAfterSeconds} secondes.`,
    };
  }

  const parsed = clientLoginSchema.safeParse({ phone: phoneRaw, password });
  if (!parsed.success) {
    return { ok: false, fieldErrors: zodFieldErrors(parsed.error) };
  }

  const account = await authenticateClient(parsed.data.phone, parsed.data.password);
  if (!account) {
    return { ok: false, message: "Numéro ou mot de passe incorrect." };
  }
  await startClientSession(account.id);
  redirect("/mon-compte");
}

export async function logoutAction(): Promise<void> {
  await endClientSession();
  redirect("/");
}

export async function updateProfileAction(
  _prev: AccountActionState,
  formData: FormData
): Promise<AccountActionState> {
  const client = await getCurrentClient();
  if (!client) redirect("/connexion");
  const parsed = clientProfileSchema.safeParse({
    name: readString(formData, "name"),
    email: readString(formData, "email"),
  });
  if (!parsed.success) {
    return { ok: false, fieldErrors: zodFieldErrors(parsed.error) };
  }
  const updated = await updateCurrentClientProfile(parsed.data);
  if (!updated) {
    return { ok: false, message: "Votre compte est introuvable. Déconnectez-vous puis reconnectez-vous." };
  }
  revalidatePath("/mon-compte");
  return { ok: true, message: "Informations enregistrées.", savedAt: Date.now() };
}

export async function deleteAccountAction(): Promise<void> {
  const client = await getCurrentClient();
  if (!client) redirect("/connexion");
  await deleteCurrentClient();
  redirect("/");
}
