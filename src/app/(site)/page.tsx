import Image from "next/image";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { Parallax } from "@/components/Parallax";
import { ProductCard } from "@/components/ProductCard";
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
import {
  formatPhoneDisplay,
  normalizeWhatsAppDigits,
  telephoneHref,
} from "@/lib/site/requests";
import {
  categoryById,
  countPublicProductsByCategory,
  getFeaturedProducts,
  getPublicCategories,
  getPublicProducts,
} from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

const PROMISES = [
  {
    icon: LockIcon,
    title: "Aucun prix public",
    text: "Le prix ne s'affiche jamais en ligne. Demandez-le : la pharmacie vous répond personnellement.",
  },
  {
    icon: BellIcon,
    title: "Réponse privée et suivie",
    text: "La réponse s'affiche dans votre suivi. Sur l'application installée, une notification sonore vous prévient.",
  },
  {
    icon: ShieldCheckIcon,
    title: "Ordonnances protégées",
    text: "La photo d'ordonnance est exigée quand il le faut, conservée en privé et supprimée après 15 jours.",
  },
  {
    icon: StoreIcon,
    title: "Retrait au comptoir",
    text: "Aucun paiement en ligne. Vous présentez votre numéro de suivi et réglez au comptoir.",
  },
] as const;

const STEPS = [
  {
    no: "01",
    title: "Choisissez",
    text: "Parcourez la boutique sans prix affiché. Chaque fiche indique si une ordonnance est requise.",
  },
  {
    no: "02",
    title: "Demandez",
    text: "Envoyez votre demande avec votre nom et votre téléphone. Pour les produits signalés, joignez la photo de l'ordonnance.",
  },
  {
    no: "03",
    title: "Recevez la réponse",
    text: "La pharmacie vous répond en privé : prix et instructions arrivent dans votre suivi, avec une alerte sonore sur l'application installée.",
  },
  {
    no: "04",
    title: "Retirez au comptoir",
    text: "Présentez votre numéro de suivi. Paiement et remise se font au comptoir de la pharmacie.",
  },
] as const;

export default async function HomePage() {
  const data = await readSiteData();
  const { settings } = data;
  const featured = getFeaturedProducts(data, 6);
  const categories = getPublicCategories(data);
  const counts = countPublicProductsByCategory(data);
  const publicCount = getPublicProducts(data).length;
  const phoneHref = settings.phone ? telephoneHref(settings.phone) : "";
  const whatsappDigits = normalizeWhatsAppDigits(settings.whatsapp);
  const hasCoords = Boolean(
    settings.address || settings.openingHours || phoneHref || whatsappDigits
  );

  return (
    <>
      <section className="home-hero">
        <div className="container">
          <div className="hero-panel">
            <div className="hero-panel__bg" aria-hidden="true">
              <Parallax speed={0.14} clamp={64} className="hero-panel__parallax">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={settings.heroImageUrl}
                  alt=""
                  className="hero-panel__img"
                  fetchPriority="high"
                />
              </Parallax>
            </div>
            <div className="hero-panel__copy">
              <p className="hero-panel__eyebrow">{settings.heroEyebrow}</p>
              <h1 className="hero-panel__title">{settings.heroTitle}</h1>
              <p className="hero-panel__text">{settings.heroText}</p>
              <div className="hero-panel__actions">
                <ButtonLink
                  href={settings.ctaPrimary.href}
                  variant={settings.ctaPrimary.style}
                  className="btn--hero-primary"
                >
                  {settings.ctaPrimary.label}
                  <ArrowRightIcon width={17} height={17} />
                </ButtonLink>
                <ButtonLink
                  href={settings.ctaSecondary.href}
                  variant={settings.ctaSecondary.style}
                  className="btn--hero-secondary"
                >
                  {settings.ctaSecondary.label}
                </ButtonLink>
              </div>
              <ul className="hero-panel__notes">
                <li>
                  <LockIcon width={15} height={15} />
                  Aucun prix public
                </li>
                <li>
                  <ShieldCheckIcon width={15} height={15} />
                  Réponse privée
                </li>
                <li>
                  <StoreIcon width={15} height={15} />
                  Retrait au comptoir
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {categories.length > 0 ? (
        <section className="home-rays" aria-label="Rayons de la pharmacie">
          <div className="container">
            <div className="chips home-rays__chips">
              <Link href="/boutique" className="chip chip--active">
                Tout voir
                <span className="chip__count">{publicCount}</span>
              </Link>
              {categories.map((category) => (
                <Link
                  key={category.id}
                  href={`/boutique?categorie=${category.slug}`}
                  className="chip"
                >
                  {category.name}
                </Link>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <section className="strip-promises" aria-label="Nos engagements">
        <div className="container strip-promises__grid">
          {PROMISES.map(({ icon: Icon, title, text }) => (
            <div className="promise-item" key={title}>
              <span className="promise-item__icon" aria-hidden="true">
                <Icon width={20} height={20} />
              </span>
              <div>
                <h2 className="promise-item__title">{title}</h2>
                <p>{text}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="section" aria-labelledby="selection-titre">
        <div className="container">
          <div className="section-head">
            <div>
              <p className="eyebrow">Sélection</p>
              <h2 id="selection-titre">{settings.featuredTitle}</h2>
              <p>{settings.featuredIntro}</p>
            </div>
            <Link href="/boutique" className="text-link">
              Toute la boutique
              <ArrowRightIcon width={16} height={16} />
            </Link>
          </div>
          {featured.length > 0 ? (
            <div className="grid-products">
              {featured.map((product, index) => (
                <ProductCard
                  key={product.id}
                  slug={product.slug}
                  name={product.name}
                  summary={product.summary}
                  categoryLabel={categoryById(data, product.categoryId)?.name ?? "Boutique"}
                  imageUrl={product.imageUrl}
                  imageAlt={product.imageAlt}
                  prescriptionRequired={product.prescriptionRequired}
                  demo={product.demo}
                  priority={index < 3}
                />
              ))}
            </div>
          ) : (
            <p className="empty-note">
              La sélection du moment se prépare. Parcourez la boutique pour découvrir les produits
              disponibles à la demande.
            </p>
          )}
        </div>
      </section>

      <section className="section section--tinted" aria-labelledby="categories-titre">
        <div className="container">
          <div className="section-head">
            <div>
              <p className="eyebrow">Rayons</p>
              <h2 id="categories-titre">Explorer par catégorie</h2>
              <p>
                {publicCount} produit{publicCount > 1 ? "s" : ""} dans {categories.length} rayon
                {categories.length > 1 ? "s" : ""}. Les médicaments réglementés ne sont jamais
                publiés ici.
              </p>
            </div>
            <Link href="/boutique" className="text-link">
              Tout parcourir
              <ArrowRightIcon width={16} height={16} />
            </Link>
          </div>
          <ol className="cat-index">
            {categories.map((category, index) => {
              const count = counts[category.id] ?? 0;
              return (
                <li key={category.id}>
                  <Link href={`/boutique?categorie=${category.slug}`} className="cat-row">
                    <span className="cat-row__no">{String(index + 1).padStart(2, "0")}</span>
                    <span className="cat-row__body">
                      <span className="cat-row__name">{category.name}</span>
                      <span className="cat-row__desc">{category.description}</span>
                    </span>
                    <span className="cat-row__count">
                      {count} produit{count > 1 ? "s" : ""}
                    </span>
                    <ArrowRightIcon width={18} height={18} />
                  </Link>
                </li>
              );
            })}
          </ol>
        </div>
      </section>

      <section className="steps-band" aria-labelledby="etapes-titre">
        <div className="container">
          <div className="section-head section-head--light">
            <div>
              <p className="eyebrow">Le parcours</p>
              <h2 id="etapes-titre">De la demande au comptoir, en quatre temps</h2>
            </div>
          </div>
          <ol className="steps">
            {STEPS.map((step) => (
              <li key={step.no} className="step">
                <span className="step__no">{step.no}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section" aria-labelledby="ordonnance-titre">
        <div className="container">
          <div className="rx-band">
            <div className="rx-band__icon" aria-hidden="true">
              <ShieldCheckIcon width={28} height={28} />
            </div>
            <div className="rx-band__copy">
              <p className="eyebrow">Produits sur ordonnance</p>
              <h2 id="ordonnance-titre">
                Certains produits ne partent jamais sans ordonnance
              </h2>
              <p>
                Lorsqu&apos;une fiche porte la mention « Ordonnance requise », une photo lisible de
                votre ordonnance est exigée pour envoyer la demande. Elle est conservée de façon
                privée, consultée uniquement par le pharmacien et supprimée après 15 jours.
              </p>
              <p>
                Les médicaments à statut particulier — antibiotiques, psychotropes et autres
                médicaments — ne sont jamais publiés sur ce site. Renseignez-vous et retirez-les au
                comptoir.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="pharma-band" aria-labelledby="pharmacie-titre">
        <div className="container pharma-band__grid">
          <figure className="pharma-band__figure">
            <Image
              src="/ambiances/comptoir.jpg"
              alt="Pharmacienne au comptoir de BELLA LAND & F PHARMA"
              width={1200}
              height={800}
              sizes="(min-width: 960px) 46vw, 100vw"
            />
          </figure>
          <div className="pharma-band__copy">
            <p className="eyebrow">La pharmacie</p>
            <h2 id="pharmacie-titre">{settings.pharmacyName}</h2>
            <p className="pharma-band__baseline">{settings.baseline}</p>
            {hasCoords ? (
              <dl className="pharma-facts">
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
              <p>
                Adresse, horaires et téléphone sont publiés sur la page contact dès leur mise à
                jour par la pharmacie.
              </p>
            )}
            <div className="pharma-band__actions">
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
