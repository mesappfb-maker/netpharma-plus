"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { isNavActive } from "@/lib/navigation";
import { countSelectionArticles } from "@/lib/selection";
import { SITE_CONFIG } from "@/lib/site/brand";
import { MobileMenu } from "./MobileMenu";
import {
  BagIcon,
  BellIcon,
  LockIcon,
  MenuIcon,
  SearchIcon,
  UserIcon,
} from "./icons";
import { useSelection } from "./useSelection";

export interface HeaderCategory {
  name: string;
  slug: string;
}

export interface HeaderProps {
  pharmacyName?: string;
  baseline?: string;
  phoneHref?: string;
  clientName?: string | null;
  categories?: readonly HeaderCategory[];
}

export function Header({
  pharmacyName = SITE_CONFIG.pharmacyName,
  baseline = SITE_CONFIG.baseline,
  phoneHref,
  clientName = null,
  categories = [],
}: HeaderProps) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const selection = useSelection();
  const selectionCount = countSelectionArticles(selection);

  const selectionLabel =
    selectionCount > 0
      ? `Ma sélection (${selectionCount} article${selectionCount > 1 ? "s" : ""})`
      : "Ma sélection";

  return (
    <header className="dc-header">
      <div className="dc-announce">
        <div className="container dc-announce__inner">
          <p className="dc-announce__msg">
            <LockIcon width={13} height={13} />
            <span>
              Aucun prix public : demandez votre prix, la pharmacie vous répond en privé.
            </span>
          </p>
          <div className="dc-announce__links">
            <span className="dc-announce__extra">Retrait au comptoir ou livraison</span>
            {phoneHref ? <a href={phoneHref}>Appeler la pharmacie</a> : null}
          </div>
        </div>
      </div>

      <div className="dc-header__main">
        <div className="container dc-header__row">
          <button
            ref={menuButtonRef}
            type="button"
            className="dc-menu-btn"
            aria-expanded={menuOpen}
            aria-controls="mobile-menu-dialog"
            onClick={() => setMenuOpen(true)}
          >
            <MenuIcon width={22} height={22} />
            <span className="visually-hidden">Menu</span>
          </button>

          <Link href="/" className="dc-brand" aria-label={`${pharmacyName} — Accueil`}>
            <span className="dc-brand__tile" aria-hidden="true">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/embleme.png" alt="" width={48} height={48} />
            </span>
            <span className="dc-brand__text">
              <span className="dc-brand__name">{pharmacyName}</span>
              <span className="dc-brand__tag">{baseline}</span>
            </span>
          </Link>

          <form className="dc-search" method="get" action="/boutique" role="search">
            <label htmlFor="dc-search-input" className="visually-hidden">
              Rechercher un produit
            </label>
            <input
              id="dc-search-input"
              type="search"
              name="q"
              placeholder="Rechercher un produit, une marque, un symptôme…"
              maxLength={80}
              autoComplete="off"
            />
            <button type="submit" className="dc-search__btn" aria-label="Rechercher">
              <SearchIcon width={19} height={19} />
            </button>
          </form>

          <nav className="dc-utils" aria-label="Espace client">
            <Link href="/suivi" className="dc-util">
              <span className="dc-util__ico">
                <BellIcon width={21} height={21} />
              </span>
              <span className="dc-util__lbl">Suivi</span>
            </Link>
            <Link
              href={clientName ? "/mon-compte" : "/connexion"}
              className="dc-util"
              aria-label={
                clientName ? `Mon compte (${clientName})` : "Se connecter ou s'inscrire"
              }
            >
              <span className="dc-util__ico">
                <UserIcon width={21} height={21} />
              </span>
              <span className="dc-util__lbl">{clientName ? "Mon compte" : "Connexion"}</span>
            </Link>
            <Link
              href="/demande"
              className="dc-util dc-util--selection"
              aria-label={selectionLabel}
            >
              <span className="dc-util__ico">
                <BagIcon width={21} height={21} />
                {selectionCount > 0 ? (
                  <span className="dc-util__badge" aria-hidden="true">
                    {selectionCount > 99 ? "99+" : selectionCount}
                  </span>
                ) : null}
              </span>
              <span className="dc-util__lbl">Ma sélection</span>
            </Link>
          </nav>
        </div>
      </div>

      <div className="dc-nav">
        <div className="container dc-nav__inner">
          <nav className="dc-nav__links" aria-label="Navigation principale">
            <Link
              href="/boutique"
              className="dc-nav__link dc-nav__link--strong"
              aria-current={isNavActive(pathname, "/boutique") ? "page" : undefined}
            >
              Boutique
            </Link>
            <Link
              href="/shop-by-department"
              className="dc-nav__link dc-nav__link--strong"
              aria-current={isNavActive(pathname, "/shop-by-department") ? "page" : undefined}
            >
              Départements
            </Link>
            {categories.map((category) => (
              <Link
                key={category.slug}
                href={`/boutique?categorie=${category.slug}`}
                className="dc-nav__link dc-nav__cat"
              >
                {category.name}
              </Link>
            ))}
          </nav>
          <nav className="dc-nav__aside" aria-label="Informations pratiques">
            <Link href="/a-propos" aria-current={isNavActive(pathname, "/a-propos") ? "page" : undefined}>
              À propos
            </Link>
            <Link href="/faq" aria-current={isNavActive(pathname, "/faq") ? "page" : undefined}>
              FAQ
            </Link>
            <Link href="/contact" aria-current={isNavActive(pathname, "/contact") ? "page" : undefined}>
              Contact
            </Link>
          </nav>
        </div>
      </div>

      <MobileMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        pharmacyName={pharmacyName}
        baseline={baseline}
        phoneHref={phoneHref}
        clientName={clientName}
        categories={categories}
        returnFocusRef={menuButtonRef}
      />
    </header>
  );
}
