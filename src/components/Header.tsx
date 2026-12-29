"use client";

import Image from "next/image";
import Link from "next/link";
import { useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { MAIN_NAV, isNavActive } from "@/lib/navigation";
import { MobileMenu } from "./MobileMenu";
import { CartIcon, CrossMarkIcon, MenuIcon, SearchIcon, UserIcon } from "./icons";

export interface HeaderProps {
  pharmacyName?: string;
  logoUrl?: string | null;
  cartCount?: number;
}

export function Header({ pharmacyName = "Ma pharmacie", logoUrl = null, cartCount = 0 }: HeaderProps) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <header className="header">
      <div className="container header__inner">
        <Link href="/" className="header__brand" aria-label={`${pharmacyName} — Accueil`}>
          {logoUrl ? (
            <Image src={logoUrl} alt="" width={40} height={40} className="brand-logo" unoptimized />
          ) : (
            <span className="brand-mark" aria-hidden="true">
              <CrossMarkIcon />
            </span>
          )}
          <span className="header__brand-text">{pharmacyName}</span>
        </Link>

        <nav className="header__nav" aria-label="Navigation principale">
          {MAIN_NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="nav-link"
              aria-current={isNavActive(pathname, item.href) ? "page" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="header__actions">
          <Link href="/recherche" className="icon-btn header__icon-secondary" aria-label="Rechercher un produit">
            <SearchIcon />
          </Link>
          <Link href="/panier" className="icon-btn" aria-label={cartCount > 0 ? `Panier (${cartCount} article${cartCount > 1 ? "s" : ""})` : "Panier"}>
            <CartIcon />
            {cartCount > 0 ? (
              <span className="icon-btn__count" aria-hidden="true">
                {cartCount > 99 ? "99+" : cartCount}
              </span>
            ) : null}
          </Link>
          <Link href="/mon-compte" className="icon-btn header__icon-secondary" aria-label="Mon compte">
            <UserIcon />
          </Link>

          <button
            ref={menuButtonRef}
            type="button"
            className="menu-toggle"
            aria-expanded={menuOpen}
            aria-controls="mobile-menu-dialog"
            onClick={() => setMenuOpen(true)}
          >
            <MenuIcon width={20} height={20} />
            <span>Menu</span>
          </button>
        </div>
      </div>

      <MobileMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        pharmacyName={pharmacyName}
        cartCount={cartCount}
        returnFocusRef={menuButtonRef}
      />
    </header>
  );
}
