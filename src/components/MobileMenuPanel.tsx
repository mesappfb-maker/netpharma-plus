"use client";

import Link from "next/link";
import { MAIN_NAV, isNavActive } from "@/lib/navigation";
import { BrandLockup } from "./Brand";
import { ButtonLink } from "./Button";
import { ArrowRightIcon, CloseIcon, PhoneIcon } from "./icons";

export interface MobileMenuPanelProps {
  pathname: string;
  pharmacyName?: string;
  baseline?: string;
  phoneHref?: string;
  onClose?: () => void;
  onNavigate?: () => void;
}

export function MobileMenuPanel({
  pathname,
  pharmacyName = "BELLA LAND & F PHARMA",
  baseline = "Votre santé, notre priorité",
  phoneHref,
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
            <ArrowRightIcon width={16} height={16} />
          </Link>
        ))}
      </nav>

      <div className="menu-panel__secondary">
        <ButtonLink href="/demande" variant="primary" fullWidth onClick={onNavigate}>
          Faire une demande
          <ArrowRightIcon width={17} height={17} />
        </ButtonLink>
        {phoneHref ? (
          <a href={phoneHref} className="menu-panel__phone" onClick={onNavigate}>
            <PhoneIcon width={18} height={18} />
            Appeler la pharmacie
          </a>
        ) : null}
        <p className="menu-panel__note">
          Prix communiqués en privé. Retrait et paiement au comptoir.
        </p>
      </div>
    </div>
  );
}
