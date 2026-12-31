import type { MetadataRoute } from "next";
import { SITE_CONFIG } from "@/lib/site/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: SITE_CONFIG.pharmacyName,
    short_name: SITE_CONFIG.shortName,
    description: `${SITE_CONFIG.baseline}. Demandez le prix d'un produit, la pharmacie vous répond en privé.`,
    lang: "fr",
    dir: "ltr",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#f3f7f8",
    theme_color: SITE_CONFIG.themeColor,
    categories: ["shopping", "health", "medical"],
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Mon tableau de bord",
        short_name: "Suivi",
        description: "Voir les réponses de la pharmacie et activer les alertes",
        url: "/suivi",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Faire une demande",
        short_name: "Demande",
        description: "Sélectionner des produits et demander leur prix",
        url: "/demande",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
