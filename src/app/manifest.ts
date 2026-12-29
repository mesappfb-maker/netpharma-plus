import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "BELLA LAND & F PHARMA",
    short_name: "BELLA PHARMA",
    description:
      "Votre santé, notre priorité. Demandez le prix d'un produit, la pharmacie vous répond en privé.",
    lang: "fr",
    dir: "ltr",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#f5f2e7",
    theme_color: "#06291f",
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
        name: "Suivi de ma demande",
        short_name: "Suivi",
        description: "Voir les réponses de la pharmacie et activer les alertes",
        url: "/suivi",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Faire une demande",
        short_name: "Demande",
        description: "Demander le prix d'un produit",
        url: "/demande",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
