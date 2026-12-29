import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: {
    default: "Espace de gestion",
    template: "%s · Gestion BELLA LAND & F PHARMA",
  },
  description: "Espace de gestion privé de la pharmacie BELLA LAND & F PHARMA.",
  robots: { index: false, follow: false },
};

export default function AdminRootLayout({ children }: { children: ReactNode }) {
  return <div className="admin-root">{children}</div>;
}
