"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  FolderIcon,
  GridIcon,
  InboxIcon,
  LockIcon,
  MapPinIcon,
  PackageIcon,
  RefreshIcon,
  SettingsIcon,
} from "@/components/icons";

const ITEMS = [
  { href: "/admin", label: "Vue d'ensemble", icon: GridIcon, exact: true },
  { href: "/admin/demandes", label: "Demandes", icon: InboxIcon, exact: false },
  { href: "/admin/produits", label: "Produits", icon: PackageIcon, exact: false },
  { href: "/admin/categories", label: "Catégories", icon: FolderIcon, exact: false },
  { href: "/admin/contenu", label: "Page d'accueil", icon: SettingsIcon, exact: false },
  { href: "/admin/coordonnees", label: "Coordonnées", icon: MapPinIcon, exact: false },
  { href: "/admin/liaison", label: "Liaison NetPharma+", icon: RefreshIcon, exact: false },
  { href: "/admin/mot-de-passe", label: "Mot de passe", icon: LockIcon, exact: false },
] as const;

export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav className="admin-nav" aria-label="Navigation de l'espace de gestion">
      {ITEMS.map(({ href, label, icon: Icon, exact }) => {
        const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            className={`admin-nav__item${active ? " admin-nav__item--active" : ""}`}
            aria-current={active ? "page" : undefined}
          >
            <Icon width={18} height={18} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
