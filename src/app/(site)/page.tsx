import Image from "next/image";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { ProductCarousel } from "@/components/ProductCarousel";
import type { CarouselProduct } from "@/components/ProductCarousel";
import {
  ArrowRightIcon,
  BellIcon,
  ClockIcon,
  ExternalIcon,
  LockIcon,
  MapPinIcon,
  PhoneIcon,
  ShieldCheckIcon,
  StoreIcon,
} from "@/components/icons";
import { categoryMonogram } from "@/lib/site/monogram";
import {
  formatPhoneDisplay,
  normalizeWhatsAppDigits,
  telephoneHref,
} from "@/lib/site/requests";
import {
  categoryById,
  getFeaturedProducts,
  getPublicCategories,
  getPublicProducts,
} from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";
import type { SiteData, SiteProduct } from "@/lib/site/types";

export const dynamic = "force-dynamic";

const SERVICES = [
  {
    icon: LockIcon,
    title: "Prix en privé",
    text: "Jamais affiché en ligne",
  },
  {
    icon: BellIcon,
    title: "Réponse suivie",
    text: "Alerte à chaque réponse",
  },
  {
    icon: ShieldCheckIcon,
    title: "Ordonnance protégée",
    text: "Privée, supprimée après 15 jours",
  },
  {
    icon: StoreIcon,
    title: "Retrait ou livraison",
    text: "Paiement à la remise",
  },
] as const;

const PROMOS = [
  {
    tone: "teal",
    icon: ShieldCheckIcon,
    title: "Ordonnance requise ?",
    text: "Ajoutez une photo lisible de votre ordonnance : elle reste privée et supprimée après 15 jours.",
    href: "/demande",
    cta: "Préparer ma demande",
  },
  {
    tone: "navy",
    icon: BellIcon,
    title: "Un produit introuvable ?",
    text: "Décrivez-le en quelques mots : la pharmacie vérifie la disponibilité et vous répond en privé.",
    href: "/demande",
    cta: "Demande libre",
  },
  {
    tone: "mint",
    icon: StoreIcon,
    title: "Sans paiement en ligne",
    text: "Présentez votre numéro de suivi au comptoir ou faites-vous livrer, puis réglez à la remise.",
    href: "/suivi",
    cta: "Suivre ma demande",
  },
] as const;

function toCarouselProduct(data: SiteData, product: SiteProduct): CarouselProduct {
  return {
    slug: product.slug,
    name: product.name,
    summary: product.summary,
    categoryLabel: categoryById(data, product.categoryId)?.name ?? "Boutique",
    imageUrl: product.imageUrl,
    imageAlt: product.imageAlt,
    prescriptionRequired: product.prescriptionRequired,
    demo: product.demo,
  };
}

/** Sélection variée : un produit par rayon, en évitant les doublons et « Autres ». */
function pickDiscoveryProducts(
  data: SiteData,
  excludeIds: ReadonlySet<string>,
  limit: number
): SiteProduct[] {
  const pools = getPublicCategories(data)
    .filter((category) => category.slug !== "autres")
    .map((category) =>
      getPublicProducts(data).filter(
        (product) => product.categoryId === category.id && !excludeIds.has(product.id)
      )
    )
    .filter((pool) => pool.length > 0);
  const picked: SiteProduct[] = [];
  let depth = 0;
  while (picked.length < limit && pools.some((pool) => pool.length > depth)) {
    for (const pool of pools) {
      const product = pool[depth];
      if (product && picked.length < limit) picked.push(product);
    }
    depth += 1;
  }
  return picked;
}

export default async function HomePage() {
  const data = await readSiteData();
  const { settings } = data;
  const featured = getFeaturedProducts(data, 12);
  const featuredIds = new Set(featured.map((product) => product.id));
  const discovery = pickDiscoveryProducts(data, featuredIds, 10);
  const categories = getPublicCategories(data);
  const departments = categories;
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : "";
  const whatsappDigits = normalizeWhatsAppDigits(settings.whatsapp);
  const hasCoords = Boolean(
    settings.address || settings.openingHours || phoneHref || whatsappDigits
  );

  return (
    <>
      <section
        className={`dc-hero${settings.heroImageOnly ? " dc-hero--ad" : ""}`}
        aria-labelledby={settings.heroImageOnly ? undefined : "hero-titre"}
        aria-label={settings.heroImageOnly ? settings.heroTitle : undefined}
      >
        <div className="container">
          {settings.heroImageOnly ? (
            <div
              className="dc-hero__ad"
              role="img"
              aria-label={settings.heroTitle}
              style={{ backgroundImage: `url("${settings.heroImageUrl}")` }}
            />
          ) : (
            <div className="dc-hero__panel">
              <div className="dc-hero__copy">
                <p className="dc-hero__eyebrow">{settings.heroEyebrow}</p>
                <h1 id="hero-titre" className="dc-hero__title">
                  {settings.heroTitle}
                </h1>
                <p className="dc-hero__text">{settings.heroText}</p>
                <div className="dc-hero__actions">
                  <ButtonLink
                    href={settings.ctaPrimary.href}
                    variant={settings.ctaPrimary.style}
                    className="dc-hero__btn dc-hero__btn--primary"
                  >
                    {settings.ctaPrimary.label}
                    <ArrowRightIcon width={17} height={17} />
                  </ButtonLink>
                  <ButtonLink
                    href={settings.ctaSecondary.href}
                    variant={settings.ctaSecondary.style}
                    className="dc-hero__btn dc-hero__btn--ghost"
                  >
                    {settings.ctaSecondary.label}
                  </ButtonLink>
                </div>
              </div>
              <div className="dc-hero__media" aria-hidden="true">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={settings.heroImageUrl} alt="" fetchPriority="high" />
              </div>
            </div>
          )}
        </div>
      </section>

      {departments.length > 0 ? (
        <section className="dc-depts" aria-labelledby="depts-titre">
          <div className="container">
            <div className="dc-sec-head">
              <h2 id="depts-titre" className="dc-sec-title">
                Acheter par département
              </h2>
              <Link href="/shop-by-department" className="dc-sec-link">
                Tous les départements
                <ArrowRightIcon width={15} height={15} />
              </Link>
            </div>
            <ul className="dc-depts__row">
              {departments.map((category, index) => (
                <li key={category.id}>
                  <Link
                    href={`/boutique?categorie=${category.slug}`}
                    className="dc-dept"
                    title={`${category.name} — ${category.description || "Découvrir le rayon"}`}
                  >
                    <span
                      className={`dc-dept__circle dc-dept__circle--${index % 4}`}
                      aria-hidden="true"
                    >
                      {categoryMonogram(category.name)}
                    </span>
                    <span className="dc-dept__name">{category.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {featured.length > 0 ? (
        <ProductCarousel
          id="selection"
          title={settings.featuredTitle}
          subtitle={settings.featuredIntro}
          href="/boutique"
          hrefLabel="Toute la boutique"
          products={featured.map((product) => toCarouselProduct(data, product))}
        />
      ) : null}

      <section className="dc-promos" aria-label="Services et engagements">
        <div className="container dc-promos__grid">
          {PROMOS.map(({ tone, icon: Icon, title, text, href, cta }) => (
            <article key={title} className={`dc-promo dc-promo--${tone}`}>
              <span className="dc-promo__icon" aria-hidden="true">
                <Icon width={22} height={22} />
              </span>
              <h2 className="dc-promo__title">{title}</h2>
              <p className="dc-promo__text">{text}</p>
              <Link href={href} className="dc-promo__link">
                {cta}
                <ArrowRightIcon width={15} height={15} />
              </Link>
            </article>
          ))}
        </div>
      </section>

      <section className="dc-services" aria-label="Nos engagements">
        <div className="container">
          <ul className="dc-services__grid">
            {SERVICES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="dc-service">
                <span className="dc-service__icon" aria-hidden="true">
                  <Icon width={20} height={20} />
                </span>
                <span className="dc-service__copy">
                  <span className="dc-service__title">{title}</span>
                  <span className="dc-service__text">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {discovery.length > 0 ? (
        <ProductCarousel
          id="decouverte"
          title="À découvrir"
          subtitle="Un aperçu de nos rayons : vitamines, hygiène, soins et essentiels du quotidien."
          href="/boutique"
          hrefLabel="Voir tous les produits"
          products={discovery.map((product) => toCarouselProduct(data, product))}
          tone="tint"
        />
      ) : null}

      <section className="dc-pharma" aria-labelledby="pharmacie-titre">
        <div className="container dc-pharma__grid">
          <figure className="dc-pharma__figure">
            <Image
              src="/ambiances/comptoir.jpg"
              alt={`Pharmacienne au comptoir de ${settings.pharmacyName}`}
              width={1200}
              height={800}
              sizes="(min-width: 960px) 44vw, 100vw"
            />
          </figure>
          <div className="dc-pharma__copy">
            <p className="eyebrow">La pharmacie</p>
            <h2 id="pharmacie-titre">{settings.pharmacyName}</h2>
            <p className="dc-pharma__baseline">{settings.baseline}</p>
            {hasCoords ? (
              <dl className="dc-pharma__facts">
                {settings.address ? (
                  <div>
                    <dt>
                      <MapPinIcon width={16} height={16} />
                      Adresse
                    </dt>
                    <dd>{settings.address}</dd>
                  </div>
                ) : null}
                {settings.openingHours ? (
                  <div>
                    <dt>
                      <ClockIcon width={16} height={16} />
                      Horaires
                    </dt>
                    <dd className="preline">{settings.openingHours}</dd>
                  </div>
                ) : null}
                {phoneHref ? (
                  <div>
                    <dt>
                      <PhoneIcon width={16} height={16} />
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
                      <PhoneIcon width={16} height={16} />
                      WhatsApp
                    </dt>
                    <dd>
                      <a
                        href={`https://wa.me/${whatsappDigits}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {formatPhoneDisplay(settings.whatsapp)}
                      </a>
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : (
              <p className="dc-pharma__text">
                Aucun prix n&apos;est publié en ligne : chaque demande reçoit une réponse privée.
                Adresse, horaires et téléphone sont publiés sur la page contact.
              </p>
            )}
            <div className="dc-pharma__actions">
              {settings.itineraryUrl ? (
                <ButtonLink
                  href={settings.itineraryUrl}
                  variant="primary"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Itinéraire
                  <ExternalIcon width={16} height={16} />
                </ButtonLink>
              ) : null}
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
