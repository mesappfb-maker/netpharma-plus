import Link from "next/link";
import { MAIN_NAV } from "@/lib/navigation";
import { formatPhoneDisplay, normalizeWhatsAppDigits, telephoneHref } from "@/lib/site/requests";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";
import type { SiteSettings } from "@/lib/site/types";
import { BrandLockup } from "./Brand";
import { ClockIcon, ExternalIcon, MailIcon, MapPinIcon, PhoneIcon } from "./icons";

export interface FooterProps {
  settings?: SiteSettings;
  year?: number;
}

export function Footer({ settings = DEFAULT_SETTINGS, year = new Date().getFullYear() }: FooterProps) {
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : "";
  const whatsappDigits = normalizeWhatsAppDigits(settings.whatsapp);
  const hasContact = Boolean(
    settings.address ||
      settings.openingHours ||
      settings.phone ||
      settings.whatsapp ||
      settings.email ||
      settings.itineraryUrl
  );

  return (
    <footer className="footer">
      <div className="container">
        <div className="footer__grid">
          <div className="footer__brand-col">
            <Link href="/" className="footer__brand" aria-label={`${settings.pharmacyName} — Accueil`}>
              <BrandLockup pharmacyName={settings.pharmacyName} baseline={settings.baseline} variant="light" />
            </Link>
            <p className="footer__blurb">
              Parapharmacie, cosmétique, hygiène et matériel de soin. Une sélection courte, choisie
              avec soin.
            </p>
            <p className="footer__blurb">
              Aucun prix n&apos;est publié en ligne : le prix vous est communiqué en privé, sur simple
              demande. Retrait et paiement au comptoir.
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
                <Link href="/demande">Faire une demande</Link>
              </li>
              <li>
                <Link href="/suivi">Suivre ma demande</Link>
              </li>
              <li>
                <Link href="/boutique">Parcourir la boutique</Link>
              </li>
              <li>
                <Link href="/faq">Questions fréquentes</Link>
              </li>
              <li>
                <Link href="/confidentialite">Confidentialité</Link>
              </li>
            </ul>
          </div>

          <div>
            <h2 className="footer__title">La pharmacie</h2>
            {hasContact ? (
              <ul className="footer__contact">
                {settings.address ? (
                  <li>
                    <MapPinIcon width={16} height={16} />
                    <span>{settings.address}</span>
                  </li>
                ) : null}
                {settings.openingHours ? (
                  <li>
                    <ClockIcon width={16} height={16} />
                    <span className="footer__hours">{settings.openingHours}</span>
                  </li>
                ) : null}
                {phoneHref ? (
                  <li>
                    <PhoneIcon width={16} height={16} />
                    <a href={phoneHref}>{formatPhoneDisplay(settings.phone)}</a>
                  </li>
                ) : null}
                {whatsappDigits ? (
                  <li>
                    <a
                      href={`https://wa.me/${whatsappDigits}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      WhatsApp — {formatPhoneDisplay(settings.whatsapp)}
                    </a>
                  </li>
                ) : null}
                {settings.email ? (
                  <li>
                    <MailIcon width={16} height={16} />
                    <a href={`mailto:${settings.email}`}>{settings.email}</a>
                  </li>
                ) : null}
                {settings.itineraryUrl ? (
                  <li>
                    <a href={settings.itineraryUrl} target="_blank" rel="noopener noreferrer">
                      Itinéraire
                      <ExternalIcon width={14} height={14} />
                    </a>
                  </li>
                ) : null}
              </ul>
            ) : (
              <p className="footer__blurb">
                Les coordonnées de la pharmacie seront publiées ici.{" "}
                <Link href="/contact">Page contact</Link>
              </p>
            )}
          </div>
        </div>

        <div className="footer__bottom">
          <span>
            © {year} {settings.pharmacyName}. Tous droits réservés.
          </span>
          <span className="footer__bottom-links">
            <Link href="/confidentialite">Confidentialité</Link>
            <span aria-hidden="true">·</span>
            <Link href="/admin">Espace de gestion</Link>
          </span>
        </div>
      </div>
    </footer>
  );
}
