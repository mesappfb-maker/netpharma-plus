import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { hashPassword, randomHex, verifyPassword } from "./password";
import {
  CLIENT_SESSION_TTL_SECONDS,
  createClientAccount,
  deleteClientAccount,
  deleteClientSession,
  findClientByPhone,
  readClientAccount,
  readClientPassword,
  readClientSession,
  updateClientAccount,
  writeClientSession,
} from "./store";
import type { ClientAccount } from "./types";

export const CLIENT_COOKIE = "blfp_client";

export async function getCurrentClient(): Promise<ClientAccount | null> {
  const jar = await cookies();
  const token = jar.get(CLIENT_COOKIE)?.value;
  if (!token) return null;
  const clientId = await readClientSession(token);
  if (!clientId) return null;
  return readClientAccount(clientId);
}

export async function startClientSession(clientId: string): Promise<void> {
  const token = randomHex(32);
  await writeClientSession(token, clientId);
  const jar = await cookies();
  const requestHeaders = await headers();
  const host = requestHeaders.get("host") ?? "";
  const forwardedProto = requestHeaders.get("x-forwarded-proto") ?? "";
  const isLocalhost = host.startsWith("localhost") || host.startsWith("127.0.0.1");
  const secure = forwardedProto === "https" || (process.env.NODE_ENV === "production" && !isLocalhost);
  jar.set(CLIENT_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: CLIENT_SESSION_TTL_SECONDS,
  });
}

export async function endClientSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(CLIENT_COOKIE)?.value;
  if (token) await deleteClientSession(token);
  jar.delete(CLIENT_COOKIE);
}

export async function registerClient(input: {
  name: string;
  phone: string;
  email: string;
  password: string;
}): Promise<{ ok: true; account: ClientAccount } | { ok: false; reason: "phone" }> {
  const stored = await hashPassword(input.password);
  const created = await createClientAccount({
    name: input.name,
    phone: input.phone,
    email: input.email,
    password: stored,
  });
  if (!created.ok) return { ok: false, reason: created.reason };
  await startClientSession(created.account.id);
  return { ok: true, account: created.account };
}

export async function authenticateClient(
  phone: string,
  password: string
): Promise<ClientAccount | null> {
  const account = await findClientByPhone(phone);
  if (!account) return null;
  const stored = await readClientPassword(account.id);
  if (!stored) return null;
  const valid = await verifyPassword(password, stored);
  return valid ? account : null;
}

export async function requireClientPage(): Promise<ClientAccount> {
  const client = await getCurrentClient();
  if (!client) redirect("/connexion");
  return client;
}

export async function updateCurrentClientProfile(patch: {
  name: string;
  email: string;
}): Promise<ClientAccount | null> {
  const client = await getCurrentClient();
  if (!client) return null;
  return updateClientAccount(client.id, patch);
}

export async function deleteCurrentClient(): Promise<boolean> {
  const client = await getCurrentClient();
  if (!client) return false;
  const deleted = await deleteClientAccount(client.id);
  await endClientSession();
  return deleted;
}
