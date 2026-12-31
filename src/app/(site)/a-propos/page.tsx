import type { Metadata } from "next";
import Image from "next/image";
import { ButtonLink } from "@/components/Button";
import { ArrowRightIcon, BellIcon, LockIcon, ShieldCheckIcon, StoreIcon } from "@/components/icons";
import { SITE_CONFIG } from "@/lib/site/brand";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "À propos",
  description: `${SITE_CONFIG.pharmacyName} — ${SITE_CONFIG.baseline}. Nous vendons des génériques et des spécialités.`,
};

export default async function AProposPage() {
  const data = await readSiteData();
  const { settings } = data;

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">À propos</p>
          <h1>{settings.pharmacyName}</h1>
          <p className="page-hero__text">{settings.baseline}</p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container about-grid">
          <figure className="about-figure">
            <Image
              src="/ambiances/comptoir.jpg"
              alt={`Pharmacienne au comptoir de ${SITE_CONFIG.pharmacyName}`}
              width={1200}
              height={800}
              sizes="(min-width: 960px) 48vw, 100vw"
              priority
            />
            <figcaption>
              {settings.pharmacyName} — {settings.baseline}
            </figcaption>
          </figure>

          <div className="about-copy">
            <p className="eyebrow">Notre pharmacie</p>
            <h2>Nous vendons des génériques et des spécialités</h2>
            <p>
              {settings.pharmacyName} vous accueille au comptoir et vous conseille sur les
              produits de parapharmacie, de cosmétique, d&apos;hygiène, de puériculture, de
              nutrition et le matériel de soin.
            </p>
            <p>
              Notre priorité : que chaque personne qui pousse la porte ou fait une demande en
              ligne reçoive une réponse claire, personnelle et adaptée à son besoin — dans le
              respect des règles qui encadrent la délivrance des produits de santé.
            </p>

            <h2>Ce que vous trouvez sur ce site</h2>
            <ul className="about-list">
              <li>
                <LockIcon width={18} height={18} />
                <span>
                  <strong>Aucun prix public.</strong> Vous choisissez un produit, vous demandez
                  son prix, la pharmacie vous répond en privé.
                </span>
              </li>
              <li>
                <BellIcon width={18} height={18} />
                <span>
                  <strong>Une réponse suivie.</strong> Votre suivi personnel affiche la réponse de
                  la pharmacie ; l&apos;application installée vous alerte par un son et une
                  notification.
                </span>
              </li>
              <li>
                <ShieldCheckIcon width={18} height={18} />
                <span>
                  <strong>Des ordonnances protégées.</strong> Photo exigée pour les produits
                  signalés, conservée de façon privée et supprimée après 15 jours.
                </span>
              </li>
              <li>
                <StoreIcon width={18} height={18} />
                <span>
                  <strong>Le retrait au comptoir ou la livraison.</strong> Aucun paiement en ligne :
                  vous réglez et retirez votre produit sur place, ou vous vous faites livrer.
                </span>
              </li>
            </ul>

            <h2>Ce que nous ne publions pas</h2>
            <p>
              Les médicaments — antibiotiques, psychotropes et autres médicaments — ne sont pas
              publiés sur le site. Ils sont délivrés au comptoir, dans le respect de la
              réglementation et des conseils du pharmacien.
            </p>

            <div className="about-actions">
              <ButtonLink href="/boutique" variant="primary">
                Découvrir la boutique
                <ArrowRightIcon width={16} height={16} />
              </ButtonLink>
              <ButtonLink href="/contact" variant="ghost">
                Nous contacter
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
