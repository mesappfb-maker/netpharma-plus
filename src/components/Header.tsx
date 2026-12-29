"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { MAIN_NAV, isNavActive } from "@/lib/navigation";
import { ButtonLink } from "./Button";
import { MobileMenu } from "./MobileMenu";
import { ArrowRightIcon, BellIcon, MenuIcon } from "./icons";

export interface HeaderProps {
  pharmacyName?: string;
  baseline?: string;
  phoneHref?: string;
}

export function Header({
  pharmacyName = "BELLA LAND & F PHARMA",
  baseline = "Votre santé, notre priorité",
  phoneHref,
}: HeaderProps) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <header className="header">
      <div className="container header__inner">
        <Link href="/" className="header__brand" aria-label={`${pharmacyName} — Accueil`}>
          <span className="header__logo-tile" aria-hidden="true">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/embleme.svg" alt="" width={52} height={52} />
          </span>
          <span className="header__brand-text">
            <span className="header__name">{pharmacyName}</span>
            <span className="header__tagline">Commande en ligne · Retrait &amp; livraison</span>
          </span>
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
          <Link href="/suivi" className="header__icon-btn" aria-label="Suivi de mes demandes">
            <BellIcon width={18} height={18} />
          </Link>
          <ButtonLink href="/demande" size="sm" className="header__cta">
            Faire une demande
            <ArrowRightIcon width={16} height={16} />
          </ButtonLink>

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
        baseline={baseline}
        phoneHref={phoneHref}
        returnFocusRef={menuButtonRef}
      />
    </header>
  );
}
