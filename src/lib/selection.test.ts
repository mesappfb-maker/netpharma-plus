import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addToSelection,
  clearSelection,
  countSelectionArticles,
  ensureInSelection,
  MAX_SELECTION_LINES,
  MAX_SELECTION_QUANTITY,
  readSelection,
  removeFromSelection,
  SELECTION_EVENT,
  SELECTION_STORAGE_KEY,
  setSelectionQuantity,
  subscribeSelection,
} from "./selection";

beforeEach(() => {
  window.localStorage.clear();
  clearSelection();
});

describe("sélection locale multi-produits", () => {
  it("ajoute un produit puis incrémente sa quantité", () => {
    addToSelection({ slug: "creme-hydratante", name: "Crème hydratante" }, 1);
    addToSelection({ slug: "creme-hydratante", name: "Crème hydratante" }, 2);
    const lines = readSelection();
    expect(lines).toEqual([{ slug: "creme-hydratante", name: "Crème hydratante", quantity: 3 }]);
    expect(countSelectionArticles(lines)).toBe(3);
    const stored = JSON.parse(window.localStorage.getItem(SELECTION_STORAGE_KEY) ?? "[]") as unknown;
    expect(stored).toEqual(lines);
  });

  it("gère plusieurs lignes, le plafond de quantité et la suppression", () => {
    addToSelection({ slug: "creme-hydratante", name: "Crème hydratante" }, 1);
    addToSelection({ slug: "tensiometre-digital", name: "Tensiomètre digital" }, 98);
    setSelectionQuantity("tensiometre-digital", 500);
    expect(readSelection().find((line) => line.slug === "tensiometre-digital")?.quantity).toBe(
      MAX_SELECTION_QUANTITY
    );
    setSelectionQuantity("tensiometre-digital", 0);
    expect(readSelection().find((line) => line.slug === "tensiometre-digital")?.quantity).toBe(1);
    removeFromSelection("creme-hydratante");
    expect(readSelection().map((line) => line.slug)).toEqual(["tensiometre-digital"]);
    expect(removeFromSelection("inconnu")).toEqual(readSelection());
  });

  it("n'ajoute pas un produit déjà présent avec ensureInSelection", () => {
    ensureInSelection({ slug: "creme-hydratante", name: "Crème hydratante" });
    ensureInSelection({ slug: "creme-hydratante", name: "Crème hydratante" });
    expect(readSelection()).toHaveLength(1);
    expect(readSelection()[0]?.quantity).toBe(1);
  });

  it("plafonne le nombre de lignes", () => {
    for (let index = 0; index < MAX_SELECTION_LINES + 3; index += 1) {
      addToSelection({ slug: `produit-${index}`, name: `Produit ${index}` }, 1);
    }
    expect(readSelection()).toHaveLength(MAX_SELECTION_LINES);
    expect(readSelection().some((line) => line.slug === `produit-${MAX_SELECTION_LINES}`)).toBe(false);
    addToSelection({ slug: "produit-0", name: "Produit 0" }, 1);
    expect(readSelection()[0]?.quantity).toBe(2);
  });

  it("vide la sélection et retire la clé de stockage", () => {
    addToSelection({ slug: "creme-hydratante", name: "Crème hydratante" }, 1);
    const lines = clearSelection();
    expect(lines).toEqual([]);
    expect(window.localStorage.getItem(SELECTION_STORAGE_KEY)).toBeNull();
  });

  it("ignore un stockage local corrompu ou invalide", () => {
    window.localStorage.setItem(SELECTION_STORAGE_KEY, "{pas du json");
    expect(readSelection()).toEqual([]);
    window.localStorage.setItem(
      SELECTION_STORAGE_KEY,
      JSON.stringify([
        { slug: "Bon Slug", name: "x", quantity: 1 },
        { slug: "creme-hydratante", name: "  Crème  ", quantity: 0 },
        { slug: "creme-hydratante", name: "Doublon", quantity: 5 },
        { slug: "serum", name: "", quantity: "beaucoup" },
      ])
    );
    expect(readSelection()).toEqual([
      { slug: "creme-hydratante", name: "Crème", quantity: 1 },
      { slug: "serum", name: "serum", quantity: 1 },
    ]);
  });

  it("notifie les abonnés à chaque changement", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSelection(listener);
    addToSelection({ slug: "creme-hydratante", name: "Crème hydratante" }, 1);
    expect(listener).toHaveBeenCalled();
    const events: string[] = [];
    const onEvent = () => events.push("ok");
    window.addEventListener(SELECTION_EVENT, onEvent);
    removeFromSelection("creme-hydratante");
    window.removeEventListener(SELECTION_EVENT, onEvent);
    expect(events).toHaveLength(1);
    unsubscribe();
    listener.mockClear();
    addToSelection({ slug: "creme-hydratante", name: "Crème hydratante" }, 1);
    expect(listener).not.toHaveBeenCalled();
  });
});
