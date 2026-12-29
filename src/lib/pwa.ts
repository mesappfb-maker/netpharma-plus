export const SUIVI_STORAGE_KEY = "blfp_suivi_v1";
const MAX_ENTRIES = 20;
const ID_PATTERN = /^[a-f0-9]{16}$/;
const KEY_PATTERN = /^[a-f0-9]{32}$/;

export interface SuiviEntry {
  id: string;
  key: string;
  pickupNo: string;
  productName: string;
}

function sanitizeEntry(value: unknown): SuiviEntry | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    !ID_PATTERN.test(candidate.id) ||
    typeof candidate.key !== "string" ||
    !KEY_PATTERN.test(candidate.key)
  ) {
    return null;
  }
  return {
    id: candidate.id,
    key: candidate.key,
    pickupNo: typeof candidate.pickupNo === "string" ? candidate.pickupNo.slice(0, 20) : "",
    productName: typeof candidate.productName === "string" ? candidate.productName.slice(0, 120) : "",
  };
}

export function readSuiviEntries(): SuiviEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SUIVI_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: SuiviEntry[] = [];
    for (const item of parsed) {
      const entry = sanitizeEntry(item);
      if (entry && !entries.some((existing) => existing.id === entry.id)) entries.push(entry);
    }
    return entries.slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

function writeSuiviEntries(entries: SuiviEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SUIVI_STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
  } catch {
    // stockage local indisponible (navigation privée) : le suivi reste utilisable sans mémoire
  }
}

export function saveSuiviEntry(entry: SuiviEntry): SuiviEntry[] {
  const sanitized = sanitizeEntry(entry);
  if (!sanitized) return readSuiviEntries();
  const existing = readSuiviEntries().filter((item) => item.id !== sanitized.id);
  const next = [sanitized, ...existing].slice(0, MAX_ENTRIES);
  writeSuiviEntries(next);
  return next;
}

export function removeSuiviEntry(id: string): SuiviEntry[] {
  const next = readSuiviEntries().filter((item) => item.id !== id);
  writeSuiviEntries(next);
  return next;
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const media = window.matchMedia?.("(display-mode: standalone)").matches ?? false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return media || iosStandalone;
}

let sharedAudio: HTMLAudioElement | null = null;

function getAudio(): HTMLAudioElement | null {
  if (typeof window === "undefined") return null;
  if (!sharedAudio) {
    sharedAudio = new Audio("/sounds/alerte.wav");
    sharedAudio.preload = "auto";
    sharedAudio.volume = 1;
  }
  return sharedAudio;
}

export async function playChime(): Promise<boolean> {
  const audio = getAudio();
  if (!audio) return false;
  try {
    audio.currentTime = 0;
    await audio.play();
    return true;
  } catch {
    return false;
  }
}

export async function unlockAudio(): Promise<void> {
  const audio = getAudio();
  if (!audio) return;
  try {
    audio.muted = true;
    await audio.play();
    audio.pause();
    audio.currentTime = 0;
    audio.muted = false;
  } catch {
    audio.muted = false;
  }
}
