"use client";

import Link from "next/link";
import { useState } from "react";
import { formatPhoneDisplay, normalizeWhatsAppDigits, telephoneHref } from "@/lib/site/requests";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";
import type { SiteSettings } from "@/lib/site/types";
import { BrandLockup } from "./Brand";
import type { HeaderCategory } from "./Header";
import {
  ChevronRightIcon,
  ClockIcon,
  ExternalIcon,
  MailIcon,
  MapPinIcon,
  PhoneIcon,
} from "./icons";

export interface FooterProps {
  settings?: SiteSettings;
  year?: number;
  categories?: readonly HeaderCategory[];
}

const HELP_LINKS = [
  { href: "/demande", label: "Faire une demande" },
  { href: "/suivi", label: "Suivre ma demande" },
  { href: "/mon-compte", label: "Mon compte" },
  { href: "/faq", label: "Questions fréquentes" },
  { href: "/contact", label: "Nous contacter" },
  { href: "/a-propos", label: "À propos de la pharmacie" },
] as const;

export function Footer({
  settings = DEFAULT_SETTINGS,
  year = new Date().getFullYear(),
  categories = [],
}: FooterProps) {
  const [open, setOpen] = useState(false);
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : "";
  const whatsappDigits = normalizeWhatsAppDigits(settings.whatsapp);
  const hasContact = Boolean(
    settings.address ||
      settings.openingHours ||
      phoneHref ||
      whatsappDigits ||
      settings.email ||
      settings.itineraryUrl
  );

  return (
    <footer className="footer dc-footer">
      <div className="container">
        {/* Pied de page mobile replié : logo, téléphone et lien « Voir tout » */}
        <div className="dc-footer__mhead">
          <div className="dc-footer__mtop">
            <Link
              href="/"
              className="dc-footer__mbrand"
              aria-label={`${settings.pharmacyName} — Accueil`}
            >
              <BrandLockup pharmacyName={settings.pharmacyName} baseline={settings.baseline} />
            </Link>
            {phoneHref ? (
              <a href={phoneHref} className="dc-footer__mphone">
                <PhoneIcon width={16} height={16} />
                {formatPhoneDisplay(settings.phone)}
              </a>
            ) : (
              <Link href="/contact" className="dc-footer__mphone">
                <PhoneIcon width={16} height={16} />
                Nous contacter
              </Link>
            )}
          </div>
          <button
            type="button"
            className="dc-footer__mtoggle"
            aria-expanded={open}
            aria-controls="dc-footer-full"
            onClick={() => setOpen((value) => !value)}
          >
            <span>{open ? "Réduire le pied de page" : "Voir tout le pied de page"}</span>
            <ChevronRightIcon
              width={16}
              height={16}
              className={`dc-footer__mchev${open ? " dc-footer__mchev--open" : ""}`}
            />
          </button>
        </div>

        <div
          id="dc-footer-full"
          className={`dc-footer__full${open ? " dc-footer__full--open" : ""}`}
        >
          <div className="dc-footer__grid">
            <div className="dc-footer__brand-col">
              <Link
                href="/"
                className="dc-footer__brand"
                aria-label={`${settings.pharmacyName} — Accueil`}
              >
                <BrandLockup pharmacyName={settings.pharmacyName} baseline={settings.baseline} />
              </Link>
              <p className="dc-footer__blurb">
                Parapharmacie, médicaments et soins du quotidien. Aucun prix n&apos;est publié en
                ligne : la pharmacie vous répond personnellement.
              </p>
            </div>

            {categories.length > 0 ? (
              <div>
                <h2 className="footer__title">Départements</h2>
                <ul className="footer__list">
                  {categories.map((category) => (
                    <li key={category.slug}>
                      <Link href={`/boutique?categorie=${category.slug}`}>{category.name}</Link>
                    </li>
                  ))}
                  <li>
                    <Link href="/shop-by-department" className="dc-footer__more">
                      Tous les rayons
                    </Link>
                  </li>
                </ul>
              </div>
            ) : null}

            <div>
              <h2 className="footer__title">Aide &amp; services</h2>
              <ul className="footer__list">
                {HELP_LINKS.map((item) => (
                  <li key={item.href}>
                    <Link href={item.href}>{item.label}</Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="footer__contact-col">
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
                <ul className="footer__list">
                  <li>
                    <Link href="/contact">Coordonnées &amp; horaires</Link>
                  </li>
                  <li>
                    <Link href="/demande">Demande de prix privée</Link>
                  </li>
                  <li>
                    <Link href="/confidentialite">Confidentialité</Link>
                  </li>
                </ul>
              )}
            </div>
          </div>

          <div className="footer__bottom dc-footer__bottom">
            <span>
              © {year} {settings.pharmacyName}. Tous droits réservés.
            </span>
            <span className="footer__bottom-links">
              <Link href="/confidentialite">Confidentialité</Link>
              <span aria-hidden="true">·</span>
              <Link href="/contact">Contact</Link>
              <span aria-hidden="true">·</span>
              <Link href="/admin">Espace de gestion</Link>
            </span>
          </div>
        </div>
      </div>
    </footer>
  );
}
