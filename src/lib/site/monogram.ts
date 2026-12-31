const EMPTY_WORDS = new Set([
  "et",
  "de",
  "la",
  "le",
  "les",
  "des",
  "du",
  "aux",
  "en",
]);

/** Initiales d'un département, ex. « Douleur & Fièvre » → « DF ». */
export function categoryMonogram(name: string): string {
  const tokens = name
    .split(/[^A-Za-zÀ-ÿ0-9]+/)
    .filter((token) => token.length > 0 && !EMPTY_WORDS.has(token.toLowerCase()));
  const [first, second] = tokens;
  if (!first) return "RX";
  if (!second) {
    const lower = first.toLowerCase();
    // « Antipaludéens » → AP, « Antihistaminiques » → AH (évite deux « AN »).
    if (lower.startsWith("anti") && first.length > 5) {
      return `${first.charAt(0)}${first.charAt(4)}`.toUpperCase();
    }
    return first.slice(0, 2).toUpperCase();
  }
  return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
}
