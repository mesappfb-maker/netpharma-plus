"use client";

import Link from "next/link";
import { useRef } from "react";

export interface MobileCategoryLink {
  id: string;
  name: string;
  href: string;
  count: number;
}

export interface MobileCategoryMenuProps {
  activeCategoryId?: string;
  activeCategoryName?: string;
  activeCount: number;
  allHref: string;
  allCount: number;
  categories: readonly MobileCategoryLink[];
}

/**
 * Accordéon de catégories sur mobile : la liste se replie dès qu'un rayon est
 * choisi pour laisser apparaître les résultats.
 */
export function MobileCategoryMenu({
  activeCategoryId,
  activeCategoryName,
  activeCount,
  allHref,
  allCount,
  categories,
}: MobileCategoryMenuProps) {
  const detailsRef = useRef<HTMLDetailsElement>(null);

  const closeMenu = () => {
    if (detailsRef.current) detailsRef.current.open = false;
  };

  return (
    <details ref={detailsRef} className="cat-menu dc-mobile-cats">
      <summary className="cat-menu__toggle">
        <span className="cat-menu__label">
          {activeCategoryName ?? "Toutes les catégories"}
          <span className="chip__count">{activeCount}</span>
        </span>
        <span className="cat-menu__chev" aria-hidden="true" />
      </summary>
      <div className="cat-menu__panel">
        <Link
          href={allHref}
          onClick={closeMenu}
          className={`cat-menu__link${!activeCategoryId ? " cat-menu__link--active" : ""}`}
          aria-current={!activeCategoryId ? "page" : undefined}
        >
          Tous les produits
          <span className="chip__count">{allCount}</span>
        </Link>
        {categories.map((category) => {
          const isActive = activeCategoryId === category.id;
          return (
            <Link
              key={category.id}
              href={category.href}
              onClick={closeMenu}
              className={`cat-menu__link${isActive ? " cat-menu__link--active" : ""}`}
              aria-current={isActive ? "page" : undefined}
            >
              {category.name}
              <span className="chip__count">{category.count}</span>
            </Link>
          );
        })}
      </div>
    </details>
  );
}
