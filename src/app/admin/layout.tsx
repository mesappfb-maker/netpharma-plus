import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SITE_CONFIG } from "@/lib/site/brand";

export const metadata: Metadata = {
  title: {
    default: "Espace de gestion",
    template: `%s · Gestion ${SITE_CONFIG.pharmacyName}`,
  },
  description: `Espace de gestion privé de la pharmacie ${SITE_CONFIG.pharmacyName}.`,
  robots: { index: false, follow: false },
};

export default function AdminRootLayout({ children }: { children: ReactNode }) {
  return <div className="admin-root">{children}</div>;
}
