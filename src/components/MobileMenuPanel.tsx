"use client";

import Link from "next/link";
import { MAIN_NAV, isNavActive } from "@/lib/navigation";
import { SITE_CONFIG } from "@/lib/site/brand";
import { BrandLockup } from "./Brand";
import { ButtonLink } from "./Button";
import type { HeaderCategory } from "./Header";
import {
  ArrowRightIcon,
  BagIcon,
  BellIcon,
  CloseIcon,
  PhoneIcon,
  SearchIcon,
  UserIcon,
} from "./icons";

export interface MobileMenuPanelProps {
  pathname: string;
  pharmacyName?: string;
  baseline?: string;
  phoneHref?: string;
  clientName?: string | null;
  categories?: readonly HeaderCategory[];
  onClose?: () => void;
  onNavigate?: () => void;
}

export function MobileMenuPanel({
  pathname,
  pharmacyName = SITE_CONFIG.pharmacyName,
  baseline = SITE_CONFIG.baseline,
  phoneHref,
  clientName = null,
  categories = [],
  onClose,
  onNavigate,
}: MobileMenuPanelProps) {
  return (
    <div className="menu-panel">
      <div className="menu-panel__header">
        <BrandLockup pharmacyName={pharmacyName} baseline={baseline} className="brand-lockup--compact" />
        {onClose ? (
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer le menu">
            <CloseIcon />
          </button>
        ) : null}
      </div>

      <form className="dc-search menu-panel__search" method="get" action="/boutique" role="search">
        <label htmlFor="menu-search-input" className="visually-hidden">
          Rechercher un produit
        </label>
        <input
          id="menu-search-input"
          type="search"
          name="q"
          placeholder="Rechercher un produit…"
          maxLength={80}
          autoComplete="off"
        />
        <button type="submit" className="dc-search__btn" aria-label="Rechercher">
          <SearchIcon width={18} height={18} />
        </button>
      </form>

      <nav className="menu-panel__nav" aria-label="Navigation mobile">
        {MAIN_NAV.filter((item) => item.href !== "/").map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="menu-panel__link"
            aria-current={isNavActive(pathname, item.href) ? "page" : undefined}
            onClick={onNavigate}
          >
            {item.label}
            <ArrowRightIcon width={16} height={16} />
          </Link>
        ))}
      </nav>

      {categories.length > 0 ? (
        <div className="menu-panel__cats">
          <p className="menu-panel__cats-title">Rayons populaires</p>
          <div className="menu-panel__chips">
            {categories.map((category) => (
              <Link
                key={category.slug}
                href={`/boutique?categorie=${category.slug}`}
                className="menu-chip"
                onClick={onNavigate}
              >
                {category.name}
              </Link>
            ))}
          </div>
        </div>
      ) : null}

      <div className="menu-panel__secondary">
        <ButtonLink href="/demande" variant="primary" fullWidth onClick={onNavigate}>
          Faire une demande
          <ArrowRightIcon width={17} height={17} />
        </ButtonLink>
        <div className="menu-panel__shortcuts">
          <Link href="/demande" className="menu-panel__phone" onClick={onNavigate}>
            <BagIcon width={18} height={18} />
            Ma sélection
          </Link>
          <Link href="/suivi" className="menu-panel__phone" onClick={onNavigate}>
            <BellIcon width={18} height={18} />
            Suivre mes demandes
          </Link>
          <Link
            href={clientName ? "/mon-compte" : "/connexion"}
            className="menu-panel__phone"
            onClick={onNavigate}
          >
            <UserIcon width={18} height={18} />
            {clientName ? "Mon compte" : "Se connecter / S'inscrire"}
          </Link>
          {phoneHref ? (
            <a href={phoneHref} className="menu-panel__phone" onClick={onNavigate}>
              <PhoneIcon width={18} height={18} />
              Appeler la pharmacie
            </a>
          ) : null}
        </div>
        <p className="menu-panel__note">
          Prix communiqués en privé. Retrait au comptoir ou livraison.
        </p>
      </div>
    </div>
  );
}
