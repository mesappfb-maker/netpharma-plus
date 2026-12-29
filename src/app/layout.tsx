import type { Metadata, Viewport } from "next";
import { Catamaran, Poppins } from "next/font/google";
import type { ReactNode } from "react";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import "./globals.css";

const catamaran = Catamaran({
  subsets: ["latin"],
  weight: ["700", "800"],
  variable: "--font-catamaran",
  display: "swap",
});

const poppins = Poppins({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-poppins",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Ma pharmacie — Parapharmacie et premiers secours",
    template: "%s · Ma pharmacie",
  },
  description:
    "Parapharmacie, cosmétique, diagnostic et premiers secours. Prix communiqués en privé sur demande et retrait au comptoir.",
  applicationName: "Ma pharmacie",
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0e5c45",
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr" className={`${catamaran.variable} ${poppins.variable}`}>
      <body>
        <a href="#contenu-principal" className="skip-link">
          Aller au contenu principal
        </a>
        <Header />
        <main id="contenu-principal">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
