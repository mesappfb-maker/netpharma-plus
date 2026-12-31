"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { formatDateTimeFr, summarizeTrackingItems } from "@/lib/site/requests";
import {
  isStandaloneDisplay,
  playChime,
  readSuiviEntries,
  removeSuiviEntry,
  saveSuiviEntry,
  unlockAudio,
} from "@/lib/pwa";
import type { SuiviEntry } from "@/lib/pwa";
import { Button, ButtonLink } from "./Button";
import { Field } from "./Field";
import { BellIcon, CheckIcon, ClockIcon, InboxIcon, PhotoIcon, RefreshIcon } from "./icons";

interface TrackedProductLine {
  name: string;
  quantity: number;
  free?: boolean;
  requiresPrescription?: boolean;
}

interface TrackedItem {
  id: string;
  pickupNo: string;
  items?: TrackedProductLine[];
  createdAt: string;
  requiresPrescription: boolean;
  status: "nouvelle" | "repondue" | "traitee";
  reply: string;
  repliedAt: string;
  key?: string;
}

interface SuiviClientProps {
  pharmacyName: string;
}

const SEEN_KEY = "blfp_suivi_seen_v1";
const POLL_MS = 45_000;

function readSeen(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SEEN_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeSeen(seen: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // stockage indisponible
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) output[index] = raw.charCodeAt(index);
  return output;
}

async function showBrowserNotification(title: string, body: string, tag: string): Promise<void> {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  const options: NotificationOptions = {
    body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag,
    data: { url: "/suivi" },
  };
  try {
    if ("serviceWorker" in navigator) {
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
      ]);
      if (registration) {
        await registration.showNotification(title, options);
        return;
      }
    }
    new Notification(title, options);
  } catch {
    // notification refusée par le système : le suivi à l'écran reste à jour
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function consumeSse(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string, data: string) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separator = buffer.indexOf("\n\n");
    while (separator >= 0) {
      const chunk = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      separator = buffer.indexOf("\n\n");
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of chunk.split("\n")) {
        if (!line || line.startsWith(":")) continue;
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (dataLines.length > 0) onEvent(eventName, dataLines.join("\n"));
    }
  }
}

async function subscribePush(list: SuiviEntry[]): Promise<boolean> {
  if (list.length === 0) return false;
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return false;
  }
  try {
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
    ]);
    if (!registration) return false;
    const keyResponse = await fetch("/api/push/cle");
    if (!keyResponse.ok) return false;
    const keyPayload = (await keyResponse.json()) as { publicKey?: string };
    if (!keyPayload.publicKey) return false;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyPayload.publicKey),
      });
    }
    const response = await fetch("/api/push/souscrire", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subscription: subscription.toJSON(),
        entries: list.map(({ id, key }) => ({ id, key })),
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function SuiviClient({ pharmacyName }: SuiviClientProps) {
  const [entries, setEntries] = useState<SuiviEntry[]>([]);
  const [items, setItems] = useState<Record<string, TrackedItem>>({});
  const [ready, setReady] = useState(false);
  const [fetchError, setFetchError] = useState("");
  const [alertMessage, setAlertMessage] = useState("");
  const [alertsBusy, setAlertsBusy] = useState(false);
  const [pushActive, setPushActive] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported" | "unknown">("unknown");
  const [standalone, setStandalone] = useState(false);
  const [installHint, setInstallHint] = useState("");
  const [linkPickup, setLinkPickup] = useState("");
  const [linkPhone, setLinkPhone] = useState("");
  const [linkError, setLinkError] = useState("");
  const [linking, setLinking] = useState(false);

  const entriesRef = useRef<SuiviEntry[]>([]);
  const entriesKey = entries.map((entry) => entry.id).join(",");
  const pushNotifiedRef = useRef<Set<string>>(new Set());
  const [refreshNonce, setRefreshNonce] = useState(0);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    // Lecture navigateur uniquement (stockage local, permissions, mode installé) :
    // différée après l'hydratation pour rester identique au rendu serveur.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEntries(readSuiviEntries());
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
    setStandalone(isStandaloneDisplay());
    setReady(true);
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; requestId?: string | null } | null;
      if (!data || data.type !== "blfp-push") return;
      if (typeof data.requestId === "string" && data.requestId) {
        pushNotifiedRef.current.add(data.requestId);
      }
      setRefreshNonce((value) => value + 1);
    };
    navigator.serviceWorker.addEventListener("message", onServiceWorkerMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onServiceWorkerMessage);
  }, []);

  useEffect(() => {
    if (!ready) return;
    if (entriesRef.current.length === 0) {
      setItems({});
      return;
    }
    let cancelled = false;
    let streamAbort: AbortController | null = null;

    const applyItems = (list: TrackedItem[]) => {
      if (cancelled) return;
      setFetchError("");
      const map: Record<string, TrackedItem> = {};
      const seen = readSeen();
      let seenChanged = false;
      let newReplies = 0;
      let linkedSaved = false;

      for (const item of list) {
        map[item.id] = item;
        if (item.key && /^[a-f0-9]{32}$/.test(item.key)) {
          const known = entriesRef.current.some((entry) => entry.id === item.id);
          if (!known) {
            saveSuiviEntry({
              id: item.id,
              key: item.key,
              pickupNo: item.pickupNo,
              productName: summarizeTrackingItems(item.items ?? []).slice(0, 120),
            });
            linkedSaved = true;
          }
        }
        if (item.reply && item.repliedAt && seen[item.id] !== item.repliedAt) {
          seen[item.id] = item.repliedAt;
          seenChanged = true;
          newReplies += 1;
          const preview = item.reply.length > 160 ? `${item.reply.slice(0, 157)}…` : item.reply;
          const alreadyNotified = pushNotifiedRef.current.delete(item.id);
          if (!alreadyNotified) {
            void showBrowserNotification(
              `Réponse à votre demande ${item.pickupNo}`,
              preview,
              `blfp-reply-${item.id}`
            );
          }
        }
      }
      if (seenChanged) writeSeen(seen);
      setItems(map);
      if (newReplies > 0) void playChime();
      if (linkedSaved) setEntries(readSuiviEntries());
    };

    const tick = async () => {
      try {
        const response = await fetch("/api/suivi", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entries: entriesRef.current.map(({ id, key }) => ({ id, key })),
          }),
        });
        if (cancelled) return;
        if (!response.ok) {
          setFetchError("Le suivi est momentanément indisponible. Nouvelle tentative automatique.");
          return;
        }
        const payload = (await response.json()) as {
          ok?: boolean;
          items?: TrackedItem[];
          error?: string;
        };
        if (cancelled) return;
        if (!payload.ok || !Array.isArray(payload.items)) {
          setFetchError(payload.error ?? "Le suivi est momentanément indisponible.");
          return;
        }
        applyItems(payload.items);
      } catch {
        if (!cancelled) {
          setFetchError("Connexion interrompue. Nouvelle tentative automatique.");
        }
      }
    };

    const connectStream = async () => {
      if (cancelled) return;
      const controller = new AbortController();
      streamAbort = controller;
      let completed = false;
      try {
        const response = await fetch("/api/suivi/flux", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entries: entriesRef.current.map(({ id, key }) => ({ id, key })),
          }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw new Error("flux indisponible");
        await consumeSse(response.body, (eventName, data) => {
          if (cancelled || eventName !== "suivi") return;
          try {
            const list = JSON.parse(data) as TrackedItem[];
            if (Array.isArray(list)) applyItems(list);
          } catch {
            // trame illisible ignorée
          }
        });
        completed = true;
      } catch {
        completed = false;
      }
      if (controller.signal.aborted || cancelled) return;
      if (!completed) {
        setFetchError("Suivi en direct interrompu. Nouvelle tentative automatique.");
        void tick();
        await delay(2500);
      }
      if (!cancelled) void connectStream();
    };

    void connectStream();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void tick();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    return () => {
      cancelled = true;
      streamAbort?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [entriesKey, ready, refreshNonce]);

  const handleEnableAlerts = async () => {
    setAlertsBusy(true);
    setAlertMessage("");
    try {
      await unlockAudio();
      if (typeof Notification === "undefined") {
        setPermission("unsupported");
        setAlertMessage(
          "Ce navigateur ne gère pas les notifications système. Le son d'alerte et le suivi sur cette page restent actifs."
        );
        void playChime();
        return;
      }
      let current = Notification.permission;
      if (current === "default") current = await Notification.requestPermission();
      setPermission(current);
      if (current !== "granted") {
        setAlertMessage(
          "Notifications refusées par le navigateur. Autorisez-les dans les réglages du site pour recevoir les alertes."
        );
        return;
      }
      void playChime();
      if (entries.length === 0) {
        setAlertMessage("Alertes autorisées. Ajoutez une demande pour recevoir sa réponse.");
        return;
      }
      const ok = await subscribePush(entries);
      setPushActive(ok);
      setAlertMessage(
        ok
          ? "Alertes activées : un son et une notification vous préviennent dès que la pharmacie répond, même application fermée."
          : "Alertes autorisées sur cette page (son + notification). Pour recevoir les alertes application fermée, ouvrez l'application installée puis réessayez."
      );
    } finally {
      setAlertsBusy(false);
    }
  };

  const handleTestSound = async () => {
    await unlockAudio();
    const ok = await playChime();
    setAlertMessage(ok ? "Son d'alerte joué." : "Le son n'a pas pu être joué. Touchez l'écran puis réessayez.");
  };

  const handleInstall = async () => {
    setInstallHint("");
    const promptEvent = window.__blfpInstallPrompt;
    if (!promptEvent) {
      setInstallHint(
        "Sur Android : menu ⋮ du navigateur puis « Installer l'application ». Sur iPhone : Partager puis « Sur l'écran d'accueil »."
      );
      return;
    }
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } catch {
      // invite fermée
    }
    window.__blfpInstallPrompt = null;
  };

  const handleLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLinkError("");
    if (!linkPickup.trim() || !linkPhone.trim()) {
      setLinkError("Saisissez votre numéro de suivi et votre téléphone.");
      return;
    }
    setLinking(true);
    try {
      const response = await fetch("/api/suivi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pickup: { pickupNo: linkPickup.trim(), phone: linkPhone.trim() } }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        items?: TrackedItem[];
        error?: string;
      };
      if (!response.ok || !payload.ok || !Array.isArray(payload.items)) {
        setLinkError(payload.error ?? "Retrouver la demande est momentanément impossible.");
        return;
      }
      const found = payload.items[0];
      if (!found || !found.key) {
        setLinkError("Aucune demande ne correspond à ce numéro de suivi et à ce téléphone.");
        return;
      }
      saveSuiviEntry({
        id: found.id,
        key: found.key,
        pickupNo: found.pickupNo,
        productName: summarizeTrackingItems(found.items ?? []).slice(0, 120),
      });
      const nextEntries = readSuiviEntries();
      setEntries(nextEntries);
      setItems((previous) => ({ ...previous, [found.id]: found }));
      setLinkPickup("");
      setLinkPhone("");
      setAlertMessage(`Demande ${found.pickupNo} ajoutée à votre suivi.`);
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        void subscribePush(nextEntries).then(setPushActive);
      }
    } catch {
      setLinkError("Connexion interrompue. Réessayez.");
    } finally {
      setLinking(false);
    }
  };

  const handleRemove = (id: string) => {
    const next = removeSuiviEntry(id);
    setEntries(next);
    setItems((previous) => {
      const copy = { ...previous };
      delete copy[id];
      return copy;
    });
  };

  const statusLabel = (item: TrackedItem | undefined) => {
    if (!item) return { label: "Vérification…", tone: "wait" as const };
    if (item.reply) {
      return item.status === "traitee"
        ? { label: "Réponse reçue · dossier clôturé", tone: "ok" as const }
        : { label: "Réponse reçue", tone: "ok" as const };
    }
    if (item.status === "traitee") return { label: "Dossier clôturé", tone: "ok" as const };
    return { label: "En attente de réponse", tone: "wait" as const };
  };

  const answeredCount = entries.filter((entry) => Boolean(items[entry.id]?.reply)).length;
  const waitingCount = entries.filter((entry) => {
    const item = items[entry.id];
    return item !== undefined && !item.reply;
  }).length;

  return (
    <div className="suivi">
      <div className="suivi-toolbar">
        <div className="suivi-toolbar__actions">
          <Button
            type="button"
            variant={pushActive ? "ghost" : "primary"}
            loading={alertsBusy}
            loadingLabel="Activation…"
            onClick={handleEnableAlerts}
          >
            <BellIcon width={18} height={18} />
            {pushActive ? "Alertes activées" : "Activer les alertes"}
          </Button>
          <Button type="button" variant="ghost" onClick={handleTestSound}>
            Tester le son
          </Button>
          {!standalone ? (
            <Button type="button" variant="ghost" onClick={handleInstall}>
              Installer l&apos;application
            </Button>
          ) : (
            <span className="pill pill--ok">
              <CheckIcon width={14} height={14} />
              Application installée
            </span>
          )}
        </div>
        <p className="suivi-toolbar__status" role="status" aria-live="polite">
          {alertMessage ||
            (permission === "granted"
              ? "Notifications autorisées : un son et une notification vous alertent dès qu'une réponse arrive."
              : "Activez les alertes pour être prévenu par notification sonore dès que la pharmacie répond.")}
        </p>
        {installHint ? <p className="suivi-toolbar__hint">{installHint}</p> : null}
      </div>

      {fetchError ? (
        <p className="form-error" role="alert">
          {fetchError}
        </p>
      ) : null}

      {entries.length > 0 ? (
        <dl className="suivi-stats" aria-label="Résumé de mon tableau de bord">
          <div className="suivi-stats__item">
            <dt>Demandes suivies</dt>
            <dd>{entries.length}</dd>
          </div>
          <div className="suivi-stats__item suivi-stats__item--wait">
            <dt>En attente</dt>
            <dd>{waitingCount}</dd>
          </div>
          <div className="suivi-stats__item suivi-stats__item--ok">
            <dt>Réponses reçues</dt>
            <dd>{answeredCount}</dd>
          </div>
        </dl>
      ) : null}

      {ready && entries.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state__icon" aria-hidden="true">
            <InboxIcon width={26} height={26} />
          </span>
          <h2>Aucune demande suivie sur cet appareil</h2>
          <p>
            Choisissez un produit dans la boutique puis envoyez votre demande : la pharmacie vous
            répond en privé et la réponse s&apos;affiche ici, avec une alerte sonore.
          </p>
          <div className="empty-state__actions">
            <ButtonLink href="/demande" variant="primary">
              Faire une demande
            </ButtonLink>
            <ButtonLink href="/boutique" variant="ghost">
              Voir la boutique
            </ButtonLink>
          </div>
        </div>
      ) : null}

      {entries.length > 0 ? (
        <ul className="suivi-list">
          {entries.map((entry) => {
            const item = items[entry.id];
            const status = statusLabel(item);
            const pickupNo = item?.pickupNo ?? entry.pickupNo;
            const lines = item?.items ?? [];
            return (
              <li key={entry.id} className="suivi-card">
                <div className="suivi-card__head">
                  <div>
                    <p className="eyebrow">Demande</p>
                    <p className="suivi-card__no">{pickupNo || "—"}</p>
                  </div>
                  <span className={`pill ${status.tone === "ok" ? "pill--ok" : "pill--wait"}`}>
                    {status.tone === "ok" ? (
                      <CheckIcon width={14} height={14} />
                    ) : (
                      <ClockIcon width={14} height={14} />
                    )}
                    {status.label}
                  </span>
                </div>
                {lines.length > 0 ? (
                  <ul className="suivi-card__items" aria-label="Produits demandés">
                    {lines.map((line, index) => (
                      <li key={`${line.name}-${index}`}>
                        <span className="suivi-card__item-name">
                          {line.name}
                          {line.free ? <span className="badge">Demande libre</span> : null}
                        </span>
                        <span className="suivi-card__qty">× {line.quantity}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="suivi-card__product">{entry.productName}</p>
                )}
                {item?.createdAt ? (
                  <p className="suivi-card__meta">Envoyée le {formatDateTimeFr(item.createdAt)}</p>
                ) : null}

                {item?.reply ? (
                  <div className="suivi-card__reply">
                    <p className="eyebrow">Réponse de la pharmacie</p>
                    <p className="suivi-card__reply-text">{item.reply}</p>
                    {item.repliedAt ? (
                      <p className="suivi-card__meta">Le {formatDateTimeFr(item.repliedAt)}</p>
                    ) : null}
                  </div>
                ) : (
                  <p className="suivi-card__waiting">
                    <RefreshIcon width={16} height={16} />
                    <span>
                      {pharmacyName} n&apos;a pas encore répondu. Cette page se met à jour en
                      direct : la réponse s&apos;affiche ici dès que la pharmacie l&apos;envoie,
                      avec une alerte sonore.
                    </span>
                  </p>
                )}

                {item?.requiresPrescription ? (
                  <p className="suivi-card__rx">
                    <PhotoIcon width={15} height={15} />
                    Ordonnance jointe et conservée de façon privée.
                  </p>
                ) : null}

                <div className="suivi-card__foot">
                  <button
                    type="button"
                    className="link-btn link-btn--danger"
                    onClick={() => handleRemove(entry.id)}
                  >
                    Retirer du suivi
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}

      <form className="form-card link-card" onSubmit={handleLink} noValidate>
        <h2 className="link-card__title">Retrouver une demande</h2>
        <p className="link-card__text">
          Vous avez changé de téléphone ou installé l&apos;application ailleurs ? Saisissez votre
          numéro de suivi et le téléphone utilisé lors de la demande.
        </p>
        <div className="form-grid form-grid--2">
          <Field
            id="suivi-pickup"
            name="pickupNo"
            label="Numéro de suivi"
            placeholder="D-1041"
            value={linkPickup}
            onChange={(event) => {
              setLinkPickup(event.target.value);
              setLinkError("");
            }}
          />
          <Field
            id="suivi-phone"
            name="phone"
            label="Téléphone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="081 234 5678"
            value={linkPhone}
            onChange={(event) => {
              setLinkPhone(event.target.value);
              setLinkError("");
            }}
          />
        </div>
        {linkError ? (
          <p className="field__error" role="alert">
            {linkError}
          </p>
        ) : null}
        <Button type="submit" variant="ghost" loading={linking} loadingLabel="Recherche…">
          Retrouver ma demande
        </Button>
      </form>
    </div>
  );
}
