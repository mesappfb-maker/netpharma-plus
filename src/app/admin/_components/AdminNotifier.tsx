"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { BellIcon, CloseIcon } from "@/components/icons";
import { playChime, unlockAudio } from "@/lib/pwa";

interface AdminSummary {
  revision: string | null;
  total: number;
  counts: { nouvelle: number; repondue: number; traitee: number };
  nouvelles: { id: string; pickupNo: string; productName: string; name: string; createdAt: string }[];
}

interface Toast {
  id: string;
  pickupNo: string;
  productName: string;
  name: string;
}

export function AdminNotifier() {
  const router = useRouter();
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [connected, setConnected] = useState(false);
  const knownRef = useRef<Set<string> | null>(null);
  const revisionRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unlock = () => {
      void unlockAudio();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const source = new EventSource("/api/admin/evenements");
    const handleMessage = (event: MessageEvent<string>) => {
      setConnected(true);
      let next: AdminSummary;
      try {
        next = JSON.parse(event.data) as AdminSummary;
      } catch {
        return;
      }
      setSummary(next);
      const known = knownRef.current;
      let fresh: AdminSummary["nouvelles"] = [];
      if (known) {
        fresh = next.nouvelles.filter((item) => !known.has(item.id));
        for (const item of next.nouvelles) known.add(item.id);
      } else {
        knownRef.current = new Set(next.nouvelles.map((item) => item.id));
      }
      const previousRevision = revisionRef.current;
      revisionRef.current = next.revision;
      const first = fresh[0];
      if (first) {
        void playChime();
        setToast({
          id: first.id,
          pickupNo: first.pickupNo,
          productName: first.productName,
          name: first.name,
        });
        router.refresh();
      } else if (previousRevision !== undefined && previousRevision !== next.revision) {
        router.refresh();
      }
    };
    source.addEventListener("demandes", handleMessage as EventListener);
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    return () => {
      source.removeEventListener("demandes", handleMessage as EventListener);
      source.close();
    };
  }, [router]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 12_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const count = summary?.counts.nouvelle ?? 0;

  return (
    <div className="admin-notifier">
      {toast ? (
        <Link href={`/admin/demandes/${toast.id}`} className="admin-toast" onClick={() => setToast(null)}>
          <span className="admin-toast__kicker">Nouvelle demande {toast.pickupNo}</span>
          <strong>{toast.productName}</strong>
          <span>{toast.name} — ouvrir la demande</span>
        </Link>
      ) : null}
      {open ? (
        <div className="admin-bell__panel" role="dialog" aria-label="Nouvelles demandes">
          <div className="admin-bell__head">
            <strong>Demandes en attente</strong>
            <button
              type="button"
              className="admin-bell__close"
              onClick={() => setOpen(false)}
              aria-label="Fermer"
            >
              <CloseIcon width={16} height={16} />
            </button>
          </div>
          {summary && summary.nouvelles.length > 0 ? (
            <ul className="admin-bell__list">
              {summary.nouvelles.slice(0, 8).map((item) => (
                <li key={item.id}>
                  <Link href={`/admin/demandes/${item.id}`} onClick={() => setOpen(false)}>
                    <span className="admin-bell__no">{item.pickupNo}</span>
                    <span className="admin-bell__prod">{item.productName}</span>
                    <span className="admin-bell__who">{item.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="admin-bell__empty">
              Aucune nouvelle demande pour le moment. La cloche sonne dès qu&apos;une demande
              arrive.
            </p>
          )}
          <Link href="/admin/demandes" className="admin-bell__all" onClick={() => setOpen(false)}>
            Voir toutes les demandes
          </Link>
        </div>
      ) : null}
      <button
        type="button"
        className={`admin-bell${count > 0 ? " admin-bell--active" : ""}`}
        onClick={() => setOpen((value) => !value)}
        aria-label={`Notifications : ${count} nouvelle${count > 1 ? "s" : ""} demande${count > 1 ? "s" : ""}`}
        aria-expanded={open}
      >
        <BellIcon width={22} height={22} />
        {count > 0 ? <span className="admin-bell__badge">{count > 99 ? "99+" : count}</span> : null}
        <span className={`admin-bell__dot${connected ? " admin-bell__dot--on" : ""}`} aria-hidden="true" />
      </button>
    </div>
  );
}
