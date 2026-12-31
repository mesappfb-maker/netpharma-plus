import raw from "@/site.config.json";

/**
 * Configuration unique du site client (template white-label).
 * Un nouveau client = ce fichier + le binding KV (wrangler.jsonc), rien d'autre à coder.
 */
export interface SiteConfig {
  /** Identifiant technique du site (nom du worker Cloudflare, package). */
  slug: string;
  /** URL publique de production, sans barre finale. */
  siteUrl: string;
  /** Nom complet de la pharmacie, affiché dans l'en-tête et les métadonnées. */
  pharmacyName: string;
  /** Nom court (PWA installée, écran d'accueil). */
  shortName: string;
  /** Slogan affiché sous le nom. */
  baseline: string;
  /** Code de la branche NetPharma+ dont ce site publie le catalogue (ex. BLF01). */
  netpharmaBranch: string;
  /** Couleur de thème du navigateur (mobile). */
  themeColor: string;
}

export const SITE_CONFIG: SiteConfig = raw;

export const SITE_HOST: string = new URL(SITE_CONFIG.siteUrl).host;

export const SITE_ORIGIN: string = new URL(SITE_CONFIG.siteUrl).origin;
