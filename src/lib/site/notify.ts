import { generateVapidKeys, sendWebPush } from "./push";
import {
  deletePushSubscription,
  listPushSubscriptions,
  readVapidKeys,
  writeVapidKeys,
} from "./store";
import type { StoredVapidKeys } from "./store";
import type { RequestRecord } from "./types";

export async function ensureVapidKeys(): Promise<StoredVapidKeys> {
  const existing = await readVapidKeys();
  if (existing) return existing;
  const created = await generateVapidKeys();
  await writeVapidKeys(created);
  return created;
}

export interface NotifyResult {
  sent: number;
  removed: number;
  failed: number;
}

export async function notifyRequestReply(record: RequestRecord): Promise<NotifyResult> {
  const result: NotifyResult = { sent: 0, removed: 0, failed: 0 };
  const subscriptions = await listPushSubscriptions(record.id);
  if (subscriptions.length === 0) return result;

  const vapid = await ensureVapidKeys();
  const cleanReply = (record.reply ?? "").replace(/\s+/g, " ").trim();
  const payload = JSON.stringify({
    title: `Réponse à votre demande ${record.pickupNo}`,
    body: cleanReply.length > 160 ? `${cleanReply.slice(0, 157)}…` : cleanReply,
    url: "/suivi",
    requestId: record.id,
    pickupNo: record.pickupNo,
  });

  const outcomes = await Promise.all(
    subscriptions.map(async (entry) => ({
      entry,
      outcome: await sendWebPush(entry.subscription, payload, vapid),
    }))
  );

  for (const { entry, outcome } of outcomes) {
    if (outcome === "sent") {
      result.sent += 1;
    } else if (outcome === "gone") {
      result.removed += 1;
      await deletePushSubscription(entry.key);
    } else {
      result.failed += 1;
    }
  }
  return result;
}
