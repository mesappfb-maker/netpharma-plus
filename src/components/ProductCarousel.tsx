"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ProductCard } from "./ProductCard";
import type { ProductCardProps } from "./ProductCard";
import { ArrowRightIcon, ChevronLeftIcon, ChevronRightIcon } from "./icons";

export type CarouselProduct = Omit<ProductCardProps, "priority">;

export interface ProductCarouselProps {
  id: string;
  title: string;
  subtitle?: string;
  href?: string;
  hrefLabel?: string;
  products: readonly CarouselProduct[];
  tone?: "plain" | "tint";
}

export function ProductCarousel({
  id,
  title,
  subtitle,
  href,
  hrefLabel = "Tout voir",
  products,
  tone = "plain",
}: ProductCarouselProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(true);

  const updateArrows = useCallback(() => {
    const track = trackRef.current;
    if (!track) return;
    const maxScroll = track.scrollWidth - track.clientWidth;
    setCanPrev(track.scrollLeft > 6);
    setCanNext(maxScroll > 6 && track.scrollLeft < maxScroll - 6);
  }, []);

  useEffect(() => {
    updateArrows();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateArrows);
    observer.observe(track);
    return () => observer.disconnect();
  }, [updateArrows]);

  const scrollByPage = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const step = Math.max(260, Math.round(track.clientWidth * 0.8));
    track.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  if (products.length === 0) return null;

  return (
    <section
      className={`pcarousel${tone === "tint" ? " pcarousel--tint" : ""}`}
      aria-labelledby={`${id}-titre`}
    >
      <div className="container">
        <div className="pcarousel__head">
          <div className="pcarousel__heading">
            <h2 id={`${id}-titre`} className="pcarousel__title">
              {title}
            </h2>
            {subtitle ? <p className="pcarousel__sub">{subtitle}</p> : null}
          </div>
          <div className="pcarousel__tools">
            {href ? (
              <Link href={href} className="pcarousel__all">
                {hrefLabel}
                <ArrowRightIcon width={15} height={15} />
              </Link>
            ) : null}
            <div className="pcarousel__arrows">
              <button
                type="button"
                className="pcarousel__arrow"
                onClick={() => scrollByPage(-1)}
                disabled={!canPrev}
                aria-label={`${title} : produits précédents`}
              >
                <ChevronLeftIcon width={20} height={20} />
              </button>
              <button
                type="button"
                className="pcarousel__arrow"
                onClick={() => scrollByPage(1)}
                disabled={!canNext}
                aria-label={`${title} : produits suivants`}
              >
                <ChevronRightIcon width={20} height={20} />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div
        className="pcarousel__track"
        ref={trackRef}
        onScroll={updateArrows}
        role="group"
        aria-label={`${title} — liste défilante`}
        tabIndex={0}
      >
        {products.map((product, index) => (
          <div className="pcarousel__item" key={product.slug}>
            <ProductCard {...product} priority={index < 3} />
          </div>
        ))}
      </div>
    </section>
  );
}
