import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUIVI_STORAGE_KEY } from "@/lib/pwa";
import { SuiviClient } from "./SuiviClient";

const ENTRY_ID = "a".repeat(16);
const ENTRY_KEY = "b".repeat(32);

class FakeAudio {
  currentTime = 0;
  muted = false;
  volume = 1;
  preload = "";
  play = vi.fn().mockResolvedValue(undefined);
  pause = vi.fn();
}

interface StreamHandle {
  controller: ReadableStreamDefaultController<Uint8Array> | null;
}

function trackedItem(overrides: Record<string, unknown> = {}) {
  return {
    id: ENTRY_ID,
    pickupNo: "D-1041",
    items: [
      {
        name: "Tensiomètre électronique au bras",
        quantity: 1,
        free: false,
        requiresPrescription: false,
      },
    ],
    createdAt: "2026-12-29T09:00:00.000Z",
    requiresPrescription: false,
    status: "nouvelle",
    reply: "",
    repliedAt: "",
    ...overrides,
  };
}

describe("SuiviClient — mise à jour en direct sans rechargement", () => {
  let stream: StreamHandle;
  let encoder: TextEncoder;

  beforeEach(() => {
    stream = { controller: null };
    encoder = new TextEncoder();
    window.localStorage.clear();
    window.localStorage.setItem(
      SUIVI_STORAGE_KEY,
      JSON.stringify([
        {
          id: ENTRY_ID,
          key: ENTRY_KEY,
          pickupNo: "D-1041",
          productName: "Tensiomètre électronique au bras",
        },
      ])
    );
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("Notification", undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url === "/api/suivi/flux") {
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              stream.controller = controller;
            },
          });
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "text/event-stream; charset=utf-8" },
          });
        }
        if (url === "/api/suivi") {
          return new Response(JSON.stringify({ ok: true, items: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("introuvable", { status: 404 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("affiche la demande puis la réponse dès la trame reçue, sans recharger", async () => {
    render(<SuiviClient pharmacyName="BELLA LAND & F PHARMA" />);

    await screen.findByText("D-1041");
    await waitFor(() => expect(stream.controller).not.toBeNull());

    await act(async () => {
      stream.controller?.enqueue(
        encoder.encode(`event: suivi\ndata: ${JSON.stringify([trackedItem()])}\n\n`)
      );
    });
    await screen.findByText("En attente de réponse");
    expect(screen.queryByText(/Réponse de la pharmacie/)).not.toBeInTheDocument();

    const replyText = "Prix confirmé : 15 000 FC. Retrait au comptoir sous 24 h.";
    await act(async () => {
      stream.controller?.enqueue(
        encoder.encode(
          `event: suivi\ndata: ${JSON.stringify([
            trackedItem({
              status: "repondue",
              reply: replyText,
              repliedAt: "2026-12-29T09:05:00.000Z",
            }),
          ])}\n\n`
        )
      );
    });

    await screen.findByText(replyText);
    expect(screen.getByText("Réponse reçue")).toBeInTheDocument();
    expect(screen.queryByText("En attente de réponse")).not.toBeInTheDocument();
  });

  it("affiche plusieurs produits, la demande libre et les compteurs du tableau de bord", async () => {
    render(<SuiviClient pharmacyName="BELLA LAND & F PHARMA" />);

    await screen.findByText("D-1041");
    await waitFor(() => expect(stream.controller).not.toBeNull());

    await act(async () => {
      stream.controller?.enqueue(
        encoder.encode(
          `event: suivi\ndata: ${JSON.stringify([
            trackedItem({
              items: [
                {
                  name: "Tensiomètre électronique au bras",
                  quantity: 2,
                  free: false,
                  requiresPrescription: false,
                },
                {
                  name: "Doliprane 1000 mg",
                  quantity: 1,
                  free: true,
                  requiresPrescription: false,
                },
              ],
            }),
          ])}\n\n`
        )
      );
    });

    await screen.findByText("Doliprane 1000 mg");
    expect(screen.getByText("Tensiomètre électronique au bras")).toBeInTheDocument();
    expect(screen.getByText("Demande libre")).toBeInTheDocument();
    expect(screen.getByText("× 2")).toBeInTheDocument();
    expect(screen.getByText("Demandes suivies")).toBeInTheDocument();
    expect(screen.getByText("En attente")).toBeInTheDocument();
    expect(screen.getByText("Réponses reçues")).toBeInTheDocument();
  });
});
