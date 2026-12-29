import { sha256Hex } from "./push";
import { timingSafeStringEqual } from "./rateLimit";
import { readLiaison } from "./store";
import type { RequestRecord, RequestStatus } from "./types";

export function extractLiaisonKey(headers: Headers): string {
  const direct = headers.get("x-liaison-cle");
  if (direct && direct.trim()) return direct.trim();
  const auth = headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return "";
}

export async function isLiaisonAuthorized(headers: Headers): Promise<boolean> {
  const key = extractLiaisonKey(headers);
  if (key.length < 16 || key.length > 128) return false;
  const stored = await readLiaison();
  if (!stored) return false;
  const hash = await sha256Hex(key);
  return timingSafeStringEqual(hash, stored.keyHash);
}

export interface LiaisonDemande {
  id: string;
  pickupNo: string;
  createdAt: string;
  updatedAt: string;
  name: string;
  phone: string;
  note: string;
  productId: string;
  productSlug: string;
  productName: string;
  quantity: number;
  requiresPrescription: boolean;
  hasPrescriptionPhoto: boolean;
  status: RequestStatus;
  reply: string;
  repliedAt: string;
}

export function toLiaisonDemande(record: RequestRecord): LiaisonDemande {
  return {
    id: record.id,
    pickupNo: record.pickupNo,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt ?? record.repliedAt ?? record.createdAt,
    name: record.name,
    phone: record.phone,
    note: record.note,
    productId: record.productId,
    productSlug: record.productSlug,
    productName: record.productName,
    quantity: record.quantity,
    requiresPrescription: record.requiresPrescription,
    hasPrescriptionPhoto: record.hasPrescriptionPhoto,
    status: record.status,
    reply: record.reply ?? "",
    repliedAt: record.repliedAt ?? "",
  };
}
