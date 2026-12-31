import type { ReactNode } from "react";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { InstallPrompt } from "@/components/InstallPrompt";
import { MobileTabBar } from "@/components/MobileTabBar";
import { PwaRegister } from "@/components/PwaRegister";
import { SelectionBar } from "@/components/SelectionBar";
import { WhatsAppBubble } from "@/components/WhatsAppBubble";
import { getCurrentClient } from "@/lib/site/clientAuth";
import { telephoneHref } from "@/lib/site/requests";
import { getPublicCategories } from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export default async function SiteLayout({ children }: { children: ReactNode }) {
  const data = await readSiteData();
  const client = await getCurrentClient();
  const { settings } = data;
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : undefined;
  const categories = getPublicCategories(data).map((category) => ({
    name: category.name,
    slug: category.slug,
  }));

  return (
    <>
      <a href="#contenu-principal" className="skip-link">
        Aller au contenu principal
      </a>
      <Header
        pharmacyName={settings.pharmacyName}
        baseline={settings.baseline}
        phoneHref={phoneHref}
        clientName={client?.name ?? null}
        categories={categories.slice(0, 5)}
      />
      <main id="contenu-principal" className="site-main">
        {children}
      </main>
      <Footer settings={settings} categories={categories.slice(0, 7)} />
      <MobileTabBar />
      <SelectionBar />
      <WhatsAppBubble
        whatsapp={settings.whatsapp}
        phone={settings.phone}
        pharmacyName={settings.pharmacyName}
      />
      <InstallPrompt />
      <PwaRegister />
    </>
  );
}
