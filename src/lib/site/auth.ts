import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { hashPassword, PASSWORD_MIN_LENGTH, randomHex, verifyPassword } from "./password";
import {
  ADMIN_SESSION_TTL_SECONDS,
  adminSessionExists,
  deleteAdminSession,
  deleteAllAdminSessions,
  readAdminCredential,
  replaceAdminCredential,
  writeAdminCredential,
  writeAdminSession,
} from "./store";

export const ADMIN_COOKIE = "blfp_admin";

export async function adminAccountExists(): Promise<boolean> {
  return (await readAdminCredential()) !== null;
}

export async function setupAdminPassword(password: string): Promise<boolean> {
  if (password.length < PASSWORD_MIN_LENGTH) return false;
  const stored = await hashPassword(password);
  return writeAdminCredential(stored);
}

export async function verifyAdminPassword(password: string): Promise<boolean> {
  const stored = await readAdminCredential();
  if (!stored) return false;
  return verifyPassword(password, stored);
}

export type ChangePasswordResult = "ok" | "invalid-current" | "weak" | "missing-account";

/**
 * Change le mot de passe administrateur après vérification de l'actuel.
 * Toutes les sessions existantes sont invalidées (y compris les autres appareils).
 */
export async function changeAdminPassword(
  currentPassword: string,
  newPassword: string
): Promise<ChangePasswordResult> {
  if (!(await adminAccountExists())) return "missing-account";
  if (newPassword.length < PASSWORD_MIN_LENGTH) return "weak";
  if (!(await verifyAdminPassword(currentPassword))) return "invalid-current";
  const stored = await hashPassword(newPassword);
  await replaceAdminCredential(stored);
  await deleteAllAdminSessions();
  return "ok";
}

export async function startAdminSession(): Promise<void> {
  const token = randomHex(32);
  await writeAdminSession(token);
  const jar = await cookies();
  const requestHeaders = await headers();
  const host = requestHeaders.get("host") ?? "";
  const forwardedProto = requestHeaders.get("x-forwarded-proto") ?? "";
  const isLocalhost = host.startsWith("localhost") || host.startsWith("127.0.0.1");
  const secure = forwardedProto === "https" || (process.env.NODE_ENV === "production" && !isLocalhost);
  jar.set(ADMIN_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  });
}

export async function getAdminSessionToken(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(ADMIN_COOKIE)?.value ?? null;
}

export async function isAdminAuthenticated(): Promise<boolean> {
  const token = await getAdminSessionToken();
  if (!token) return false;
  return adminSessionExists(token);
}

export async function requireAdminPage(): Promise<void> {
  if (!(await isAdminAuthenticated())) redirect("/admin/connexion");
}

/** À appeler au début de chaque action serveur du back-office. */
export async function assertAdmin(): Promise<void> {
  if (!(await isAdminAuthenticated())) redirect("/admin/connexion");
}

export async function endAdminSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(ADMIN_COOKIE)?.value;
  if (token) await deleteAdminSession(token);
  jar.delete(ADMIN_COOKIE);
}
