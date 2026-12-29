"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import { Button } from "./Button";
import { HeartIcon } from "./icons";

export interface ProductCardProps {
  slug: string;
  name: string;
  categoryLabel: string;
  imageUrl: string;
  imageAlt: string;
  inStock?: boolean;
  wishlisted?: boolean;
  defaultWishlisted?: boolean;
  href?: string;
  onToggleWishlist?: (slug: string, wishlisted: boolean) => void;
  onAskPrice?: (slug: string) => void;
  priority?: boolean;
}

type _PriceNeverInCardProps = "price" extends keyof ProductCardProps ? never : true;
const _assertNoPrice: _PriceNeverInCardProps = true;
void _assertNoPrice;

export function ProductCard({
  slug,
  name,
  categoryLabel,
  imageUrl,
  imageAlt,
  inStock = true,
  wishlisted,
  defaultWishlisted = false,
  href,
  onToggleWishlist,
  onAskPrice,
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

  return (
    <article className="card" data-product-slug={slug}>
      <Link href={detailHref} className="card__media-link">
        <Image
          src={imageUrl}
          alt={imageAlt}
          width={600}
          height={600}
          className="card__media"
          priority={priority}
        />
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

      <div className="card__body">
        <div className="card__badges">
          <span className="badge">{categoryLabel}</span>
          {inStock ? (
            <span className="badge badge--neutral">Disponible</span>
          ) : (
            <span className="badge badge--out">Indisponible</span>
          )}
        </div>
        <h3 className="card__title">
          <Link href={detailHref}>{name}</Link>
        </h3>

        <div className="card__price-area">
          <p className="price-ask">Prix communiqué en privé, uniquement à vous.</p>
          <Button
            variant="primary"
            size="sm"
            fullWidth
            onClick={() => onAskPrice?.(slug)}
            aria-label={`Demander le prix de ${name}`}
          >
            Demander le prix
          </Button>
        </div>
      </div>
    </article>
  );
}
