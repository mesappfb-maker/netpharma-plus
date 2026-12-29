"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { ButtonLink } from "./Button";
import { Parallax } from "./Parallax";
import { HeartIcon, LockIcon } from "./icons";

export interface ProductCardProps {
  slug: string;
  name: string;
  summary?: string;
  categoryLabel: string;
  imageUrl: string;
  imageAlt: string;
  prescriptionRequired?: boolean;
  demo?: boolean;
  wishlisted?: boolean;
  defaultWishlisted?: boolean;
  href?: string;
  onToggleWishlist?: (slug: string, wishlisted: boolean) => void;
  priority?: boolean;
}

type _PriceNeverInCardProps = "price" extends keyof ProductCardProps ? never : true;
const _assertNoPrice: _PriceNeverInCardProps = true;
void _assertNoPrice;

type _StockNeverInCardProps = "inStock" extends keyof ProductCardProps ? never : true;
const _assertNoStock: _StockNeverInCardProps = true;
void _assertNoStock;

export function ProductCard({
  slug,
  name,
  summary,
  categoryLabel,
  imageUrl,
  imageAlt,
  prescriptionRequired = false,
  demo = false,
  wishlisted,
  defaultWishlisted = false,
  href,
  onToggleWishlist,
  priority = false,
}: ProductCardProps) {
  const [internalWishlisted, setInternalWishlisted] = useState(defaultWishlisted);
  const isWishlisted = wishlisted ?? internalWishlisted;

  const handleWish = () => {
    const next = !isWishlisted;
    if (wishlisted === undefined) setInternalWishlisted(next);
    onToggleWishlist?.(slug, next);
  };

  const detailHref = href ?? `/produit/${encodeURIComponent(slug)}`;
  const hasFlags = prescriptionRequired || demo;

  return (
    <article className="card" data-product-slug={slug}>
      <div className="card__media-wrap">
        <Link href={detailHref} className="card__media-link" tabIndex={-1} aria-hidden="true">
          <Parallax speed={0.04} clamp={14} className="card__media-shift">
            <Image
              src={imageUrl}
              alt={imageAlt}
              width={800}
              height={800}
              className="card__media"
              priority={priority}
              sizes="(min-width: 1100px) 25vw, (min-width: 768px) 33vw, 50vw"
            />
          </Parallax>
        </Link>
        <button
          type="button"
          className="card__wish"
          onClick={handleWish}
          aria-pressed={isWishlisted}
          aria-label={isWishlisted ? `Retirer ${name} des favoris` : `Ajouter ${name} aux favoris`}
        >
          <HeartIcon filled={isWishlisted} />
        </button>
        {hasFlags ? (
          <div className="card__flags">
            {prescriptionRequired ? (
              <span className="card__flag card__flag--rx">Ordonnance requise</span>
            ) : null}
            {demo ? <span className="card__flag card__flag--demo">Exemple</span> : null}
          </div>
        ) : null}
      </div>

      <div className="card__body">
        <p className="card__category">{categoryLabel}</p>
        <h3 className="card__title">
          <Link href={detailHref}>{name}</Link>
        </h3>
        {summary ? <p className="card__summary">{summary}</p> : null}
        <p className="price-ask">
          <LockIcon width={14} height={14} />
          <span>Prix communiqué en privé, uniquement à vous.</span>
        </p>
        <div className="card__action">
          <ButtonLink
            href={`/demande?produit=${encodeURIComponent(slug)}`}
            variant="ghost"
            size="sm"
            fullWidth
            aria-label={`Demander le prix de ${name}`}
          >
            Demander le prix
          </ButtonLink>
        </div>
      </div>
    </article>
  );
}
