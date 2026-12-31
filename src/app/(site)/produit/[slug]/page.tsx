import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AddToSelectionButton } from "@/components/AddToSelectionButton";
import { ButtonLink } from "@/components/Button";
import { ProductCard } from "@/components/ProductCard";
import {
  ArrowRightIcon,
  BellIcon,
  CheckIcon,
  LockIcon,
  PhotoIcon,
  ShieldCheckIcon,
  StoreIcon,
} from "@/components/icons";
import {
  categoryById,
  getPublicProductBySlug,
  getRelatedProducts,
} from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const data = await readSiteData();
  const product = getPublicProductBySlug(data, slug);
  if (!product) {
    return { title: "Produit introuvable" };
  }
  return {
    title: product.name,
    description:
      product.summary ||
      `Demandez le prix de ${product.name} en privé auprès de la pharmacie.`,
  };
}

export default async function ProduitPage({ params }: PageProps) {
  const { slug } = await params;
  const data = await readSiteData();
  const product = getPublicProductBySlug(data, slug);
  if (!product) {
    notFound();
  }
  const category = categoryById(data, product.categoryId);
  const related = getRelatedProducts(data, product, 3);
  const paragraphs = product.description
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const askHref = `/demande?produit=${product.slug}`;
  const askLabel = `Demander le prix de ${product.name}`;

  return (
    <>
      <div className="container">
        <nav className="breadcrumb" aria-label="Fil d'Ariane">
          <ol>
            <li>
              <Link href="/">Accueil</Link>
            </li>
            <li>
              <Link href="/boutique">Boutique</Link>
            </li>
            {category ? (
              <li>
                <Link href={`/boutique?categorie=${category.slug}`}>{category.name}</Link>
              </li>
            ) : null}
            <li aria-current="page">{product.name}</li>
          </ol>
        </nav>
      </div>

      <article className="section section--tight">
        <div className="container">
          <div className="product-layout">
            <figure className="product-media">
              <Image
                src={product.imageUrl}
                alt={product.imageAlt}
                width={800}
                height={800}
                priority
                sizes="(min-width: 960px) 48vw, 100vw"
              />
              {product.prescriptionRequired || product.demo ? (
                <figcaption className="product-media__flags">
                  {product.prescriptionRequired ? (
                    <span className="card__flag card__flag--rx">
                      <PhotoIcon width={14} height={14} />
                      Ordonnance requise
                    </span>
                  ) : null}
                  {product.demo ? <span className="card__flag card__flag--demo">Exemple</span> : null}
                </figcaption>
              ) : null}
            </figure>

            <div className="product-info">
              {category ? (
                <p className="eyebrow">
                  <Link href={`/boutique?categorie=${category.slug}`}>{category.name}</Link>
                </p>
              ) : (
                <p className="eyebrow">Boutique</p>
              )}
              <h1>{product.name}</h1>
              {product.summary ? <p className="product-info__lead">{product.summary}</p> : null}
              {product.unit ? (
                <dl className="product-meta">
                  <div>
                    <dt>Conditionnement</dt>
                    <dd>{product.unit}</dd>
                  </div>
                </dl>
              ) : null}

              {paragraphs.length > 0 ? (
                <div className="product-info__desc">
                  {paragraphs.map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                </div>
              ) : null}

              {product.prescriptionRequired ? (
                <div className="product-rx">
                  <span className="product-rx__icon" aria-hidden="true">
                    <ShieldCheckIcon width={20} height={20} />
                  </span>
                  <div>
                    <h2>Ordonnance requise</h2>
                    <p>
                      Pour ce produit, une photo lisible de votre ordonnance est exigée avant
                      l&apos;envoi de la demande. Elle reste privée, n&apos;est consultée que par
                      la pharmacie et est supprimée après 15 jours.
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="product-buy">
                <p className="price-ask">
                  <LockIcon width={18} height={18} />
                  <span>
                    <strong>Prix communiqué en privé.</strong> Aucun montant n&apos;est affiché en
                    ligne : faites votre demande, la pharmacie vous répond personnellement.
                  </span>
                </p>
                <ButtonLink href={askHref} variant="primary" aria-label={askLabel}>
                  Demander le prix
                  <ArrowRightIcon width={17} height={17} />
                </ButtonLink>
                <AddToSelectionButton slug={product.slug} name={product.name} size="md" />
                <ul className="product-notes">
                  <li>
                    <CheckIcon width={16} height={16} />
                    Réponse privée dans votre suivi
                  </li>
                  <li>
                    <BellIcon width={16} height={16} />
                    Alerte sonore sur l&apos;application installée
                  </li>
                  <li>
                    <StoreIcon width={16} height={16} />
                    Retrait au comptoir ou livraison
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </article>

      {related.length > 0 ? (
        <section className="section section--tinted" aria-labelledby="similaires-titre">
          <div className="container">
            <div className="section-head">
              <div>
                <p className="eyebrow">À découvrir</p>
                <h2 id="similaires-titre">Dans le même rayon</h2>
              </div>
              {category ? (
                <Link href={`/boutique?categorie=${category.slug}`} className="text-link">
                  Tout le rayon {category.name}
                  <ArrowRightIcon width={16} height={16} />
                </Link>
              ) : null}
            </div>
            <div className="grid-products">
              {related.map((item) => (
                <ProductCard
                  key={item.id}
                  slug={item.slug}
                  name={item.name}
                  summary={item.summary}
                  categoryLabel={categoryById(data, item.categoryId)?.name ?? "Boutique"}
                  imageUrl={item.imageUrl}
                  imageAlt={item.imageAlt}
                  prescriptionRequired={item.prescriptionRequired}
                  demo={item.demo}
                />
              ))}
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
