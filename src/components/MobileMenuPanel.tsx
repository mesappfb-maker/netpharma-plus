"use client";

import Link from "next/link";
import { MAIN_NAV, isNavActive } from "@/lib/navigation";
import { ButtonLink } from "./Button";
import { CartIcon, CloseIcon, SearchIcon, UserIcon } from "./icons";

export interface MobileMenuPanelProps {
  pathname: string;
  pharmacyName?: string;
  onClose?: () => void;
  onNavigate?: () => void;
  cartCount?: number;
}

export function MobileMenuPanel({
  pathname,
  pharmacyName = "Ma pharmacie",
  onClose,
  onNavigate,
  cartCount = 0,
}: MobileMenuPanelProps) {
  return (
    <div className="menu-panel">
      <div className="menu-panel__header">
        <p className="menu-panel__title">Menu · {pharmacyName}</p>
        {onClose ? (
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer le menu">
            <CloseIcon />
          </button>
        ) : null}
      </div>

      <nav className="menu-panel__nav" aria-label="Navigation mobile">
        {MAIN_NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="menu-panel__link"
            aria-current={isNavActive(pathname, item.href) ? "page" : undefined}
            onClick={onNavigate}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      <div className="menu-panel__secondary">
        <ButtonLink href="/recherche" variant="ghost" fullWidth onClick={onNavigate}>
          <SearchIcon width={19} height={19} />
          Rechercher un produit
        </ButtonLink>
        <ButtonLink
          href="/panier"
          variant="ghost"
          fullWidth
          onClick={onNavigate}
        >
          <CartIcon width={19} height={19} />
          Panier{cartCount > 0 ? ` (${cartCount})` : ""}
        </ButtonLink>
        <ButtonLink
          href="/mon-compte"
          variant="primary"
          fullWidth
          onClick={onNavigate}
        >
          <UserIcon width={19} height={19} />
          Mon compte
        </ButtonLink>
      </div>
    </div>
  );
}
