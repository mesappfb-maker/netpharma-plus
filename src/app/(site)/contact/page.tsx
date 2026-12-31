import type { Metadata } from "next";
import { ButtonLink } from "@/components/Button";
import {
  ArrowRightIcon,
  ClockIcon,
  ExternalIcon,
  MailIcon,
  MapPinIcon,
  PhoneIcon,
} from "@/components/icons";
import {
  formatPhoneDisplay,
  normalizeWhatsAppDigits,
  telephoneHref,
} from "@/lib/site/requests";
import { SITE_CONFIG } from "@/lib/site/brand";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Contact",
  description: `Coordonnées, horaires et itinéraire de la pharmacie ${SITE_CONFIG.pharmacyName}. Écrivez-nous ou venez au comptoir.`,
};

export default async function ContactPage() {
  const data = await readSiteData();
  const { settings } = data;
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : "";
  const whatsappDigits = normalizeWhatsAppDigits(settings.whatsapp);
  const hasDirect = Boolean(
    settings.address ||
      settings.openingHours ||
      phoneHref ||
      whatsappDigits ||
      settings.email ||
      settings.itineraryUrl
  );

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Contact</p>
          <h1>Nous joindre</h1>
          <p className="page-hero__text">
            Une question sur un produit, une réponse à votre demande ou l&apos;envie de passer au
            comptoir : voici comment nous trouver.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container contact-grid">
          {hasDirect ? (
            <div className="contact-card">
              <h2>Coordonnées de la pharmacie</h2>
              <dl className="contact-list">
                {settings.address ? (
                  <div>
                    <dt>
                      <MapPinIcon width={18} height={18} />
                      Adresse
                    </dt>
                    <dd>{settings.address}</dd>
                  </div>
                ) : null}
                {settings.openingHours ? (
                  <div>
                    <dt>
                      <ClockIcon width={18} height={18} />
                      Horaires d&apos;ouverture
                    </dt>
                    <dd className="preline">{settings.openingHours}</dd>
                  </div>
                ) : null}
                {phoneHref ? (
                  <div>
                    <dt>
                      <PhoneIcon width={18} height={18} />
                      Téléphone
                    </dt>
                    <dd>
                      <a href={phoneHref}>{formatPhoneDisplay(settings.phone)}</a>
                    </dd>
                  </div>
                ) : null}
                {whatsappDigits ? (
                  <div>
                    <dt>
                      <PhoneIcon width={18} height={18} />
                      WhatsApp
                    </dt>
                    <dd>
                      <a
                        href={`https://wa.me/${whatsappDigits}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {formatPhoneDisplay(settings.whatsapp)}
                        <ExternalIcon width={14} height={14} />
                      </a>
                    </dd>
                  </div>
                ) : null}
                {settings.email ? (
                  <div>
                    <dt>
                      <MailIcon width={18} height={18} />
                      E-mail
                    </dt>
                    <dd>
                      <a href={`mailto:${settings.email}`}>{settings.email}</a>
                    </dd>
                  </div>
                ) : null}
              </dl>

              {settings.itineraryUrl || whatsappDigits ? (
                <div className="contact-actions">
                  {settings.itineraryUrl ? (
                    <ButtonLink
                      href={settings.itineraryUrl}
                      variant="primary"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Ouvrir l&apos;itinéraire
                      <ExternalIcon width={16} height={16} />
                    </ButtonLink>
                  ) : null}
                  {whatsappDigits ? (
                    <ButtonLink
                      href={`https://wa.me/${whatsappDigits}`}
                      variant={settings.itineraryUrl ? "ghost" : "primary"}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Écrire sur WhatsApp
                      <ExternalIcon width={16} height={16} />
                    </ButtonLink>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="contact-card contact-card--tint">
            <h2>Demander le prix d&apos;un produit</h2>
            <p>
              Le site n&apos;affiche aucun prix. Choisissez un produit dans la boutique, envoyez
              votre demande et recevez la réponse en privé dans votre suivi.
            </p>
            <div className="contact-actions">
              <ButtonLink href="/boutique" variant="primary">
                Parcourir la boutique
                <ArrowRightIcon width={16} height={16} />
              </ButtonLink>
              <ButtonLink href="/demande" variant="ghost">
                Faire une demande
              </ButtonLink>
            </div>
            <h2 className="contact-card__sub">Déjà envoyé une demande ?</h2>
            <p>
              Consultez la réponse de la pharmacie dans votre suivi, ou retrouvez une demande
              avec votre numéro de suivi et votre téléphone.
            </p>
            <ButtonLink href="/suivi" variant="ghost">
              Ouvrir mon suivi
              <ArrowRightIcon width={16} height={16} />
            </ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}
