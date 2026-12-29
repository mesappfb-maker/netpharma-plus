import Image from "next/image";
import Link from "next/link";
import { MAIN_NAV } from "@/lib/navigation";
import { CrossMarkIcon } from "./icons";

export interface FooterWhatsAppLink {
  label: string;
  href: string;
}

export interface FooterProps {
  pharmacyName?: string;
  logoUrl?: string | null;
  address?: string;
  openingHours?: string;
  whatsappLinks?: readonly FooterWhatsAppLink[];
  year?: number;
}

export function Footer({
  pharmacyName = "Ma pharmacie",
  logoUrl = null,
  address,
  openingHours,
  whatsappLinks = [],
  year = new Date().getFullYear(),
}: FooterProps) {
  return (
    <footer className="footer">
      <div className="container">
        <div className="footer__grid">
          <div>
            <div className="footer__brand">
              {logoUrl ? (
                <Image src={logoUrl} alt="" width={36} height={36} className="brand-logo" unoptimized />
              ) : (
                <CrossMarkIcon />
              )}
              <span>{pharmacyName}</span>
            </div>
            <p>
              Parapharmacie, cosmétique, diagnostic et premiers secours. Aucun médicament n&apos;est
              présenté sur ce site.
            </p>
            <p>
              Les prix sont communiqués en privé sur demande. Paiement et retrait au comptoir de la
              pharmacie.
            </p>
          </div>

          <div>
            <h2 className="footer__title">Navigation</h2>
            <ul className="footer__list">
              {MAIN_NAV.map((item) => (
                <li key={item.href}>
                  <Link href={item.href}>{item.label}</Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h2 className="footer__title">Vos démarches</h2>
            <ul className="footer__list">
              <li>
                <Link href="/panier">Mon panier de demande</Link>
              </li>
              <li>
                <Link href="/mon-compte">Mon compte</Link>
              </li>
              <li>
                <Link href="/recherche">Rechercher un produit</Link>
              </li>
              <li>
                <Link href="/politique-confidentialite">Politique de confidentialité</Link>
              </li>
            </ul>
          </div>

          <div>
            <h2 className="footer__title">La pharmacie</h2>
            {address ? <p>{address}</p> : null}
            {openingHours ? <p>{openingHours}</p> : null}
            {whatsappLinks.length > 0 ? (
              <ul className="footer__list">
                {whatsappLinks.map((link) => (
                  <li key={link.href}>
                    <a href={link.href} rel="noopener noreferrer" target="_blank">
                      WhatsApp — {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            <p>
              <Link href="/contact">Nous contacter</Link> · <Link href="/faq">Questions fréquentes</Link>
            </p>
          </div>
        </div>

        <div className="footer__bottom">
          <span>© {year} {pharmacyName}. Tous droits réservés.</span>
          <span>Réponse en heures d&apos;ouverture.</span>
        </div>
      </div>
    </footer>
  );
}
