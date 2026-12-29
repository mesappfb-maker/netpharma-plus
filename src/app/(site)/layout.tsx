import type { ReactNode } from "react";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { InstallPrompt } from "@/components/InstallPrompt";
import { MobileTabBar } from "@/components/MobileTabBar";
import { PwaRegister } from "@/components/PwaRegister";
import { telephoneHref } from "@/lib/site/requests";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export default async function SiteLayout({ children }: { children: ReactNode }) {
  const data = await readSiteData();
  const { settings } = data;
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : undefined;

  return (
    <>
      <a href="#contenu-principal" className="skip-link">
        Aller au contenu principal
      </a>
      <Header
        pharmacyName={settings.pharmacyName}
        baseline={settings.baseline}
        phoneHref={phoneHref}
      />
      <main id="contenu-principal" className="site-main">
        {children}
      </main>
      <Footer settings={settings} />
      <MobileTabBar />
      <InstallPrompt />
      <PwaRegister />
    </>
  );
}
