export const SELECTION_STORAGE_KEY = "blfp_selection_v1";
export const SELECTION_EVENT = "blfp:selection";
export const MAX_SELECTION_LINES = 20;
export const MAX_SELECTION_QUANTITY = 99;

export interface SelectionLine {
  slug: string;
  name: string;
  quantity: number;
}

export interface SelectionProduct {
  slug: string;
  name: string;
}

const SLUG_PATTERN = /^[a-z0-9-]+$/;

export const EMPTY_SELECTION: readonly SelectionLine[] = Object.freeze([]);

let memoryRaw: string | null = null;
let cachedRaw: string | null | undefined;
let cachedSelection: readonly SelectionLine[] = EMPTY_SELECTION;

function sanitizeLines(value: unknown): SelectionLine[] {
  if (!Array.isArray(value)) return [];
  const lines: SelectionLine[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.slug !== "string" || !SLUG_PATTERN.test(candidate.slug)) continue;
    if (lines.some((line) => line.slug === candidate.slug)) continue;
    const name =
      typeof candidate.name === "string" && candidate.name.trim()
        ? candidate.name.trim().slice(0, 120)
        : candidate.slug;
    const rawQty = typeof candidate.quantity === "number" ? candidate.quantity : 1;
    const quantity = Number.isFinite(rawQty)
      ? Math.min(MAX_SELECTION_QUANTITY, Math.max(1, Math.round(rawQty)))
      : 1;
    lines.push({ slug: candidate.slug, name, quantity });
    if (lines.length >= MAX_SELECTION_LINES) break;
  }
  return lines;
}

function readRaw(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(SELECTION_STORAGE_KEY);
  } catch {
    return memoryRaw;
  }
}

function storeRaw(raw: string | null): void {
  memoryRaw = raw;
  if (typeof window === "undefined") return;
  try {
    if (raw === null) window.localStorage.removeItem(SELECTION_STORAGE_KEY);
    else window.localStorage.setItem(SELECTION_STORAGE_KEY, raw);
  } catch {
    // stockage local indisponible : la sélection reste en mémoire pour l'onglet
  }
}

export function readSelection(): readonly SelectionLine[] {
  const raw = readRaw();
  if (raw === cachedRaw) return cachedSelection;
  cachedRaw = raw;
  if (!raw) {
    cachedSelection = EMPTY_SELECTION;
    return cachedSelection;
  }
  try {
    cachedSelection = sanitizeLines(JSON.parse(raw));
  } catch {
    cachedSelection = EMPTY_SELECTION;
  }
  return cachedSelection;
}

function commit(lines: SelectionLine[]): readonly SelectionLine[] {
  const raw = lines.length > 0 ? JSON.stringify(lines) : null;
  storeRaw(raw);
  cachedRaw = raw;
  cachedSelection = lines.length > 0 ? lines : EMPTY_SELECTION;
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent(SELECTION_EVENT));
    } catch {
      // événement indisponible
    }
  }
  return cachedSelection;
}

export function countSelectionArticles(lines: readonly SelectionLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function addToSelection(product: SelectionProduct, quantity = 1): readonly SelectionLine[] {
  const lines = [...readSelection()];
  const index = lines.findIndex((line) => line.slug === product.slug);
  if (index >= 0) {
    const current = lines[index];
    if (!current) return commit(lines);
    const nextQty = Math.min(MAX_SELECTION_QUANTITY, current.quantity + Math.max(1, quantity));
    lines[index] = { ...current, name: product.name.slice(0, 120), quantity: nextQty };
    return commit(lines);
  }
  if (lines.length >= MAX_SELECTION_LINES) return readSelection();
  lines.push({
    slug: product.slug,
    name: product.name.trim().slice(0, 120) || product.slug,
    quantity: Math.min(MAX_SELECTION_QUANTITY, Math.max(1, quantity)),
  });
  return commit(lines);
}

export function ensureInSelection(product: SelectionProduct): readonly SelectionLine[] {
  const lines = readSelection();
  if (lines.some((line) => line.slug === product.slug)) return lines;
  return addToSelection(product, 1);
}

export function setSelectionQuantity(slug: string, quantity: number): readonly SelectionLine[] {
  const lines = readSelection();
  const index = lines.findIndex((line) => line.slug === slug);
  if (index < 0) return lines;
  const current = lines[index];
  if (!current) return lines;
  const nextQty = Number.isFinite(quantity)
    ? Math.min(MAX_SELECTION_QUANTITY, Math.max(1, Math.round(quantity)))
    : 1;
  if (nextQty === current.quantity) return lines;
  const next = [...lines];
  next[index] = { ...current, quantity: nextQty };
  return commit(next);
}

export function removeFromSelection(slug: string): readonly SelectionLine[] {
  const lines = readSelection();
  if (!lines.some((line) => line.slug === slug)) return lines;
  return commit(lines.filter((line) => line.slug !== slug));
}

export function clearSelection(): readonly SelectionLine[] {
  return commit([]);
}

export function subscribeSelection(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === SELECTION_STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener(SELECTION_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(SELECTION_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}
