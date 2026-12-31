"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon, GridIcon, SearchIcon, UserIcon } from "./icons";

const TABS = [
  { href: "/", label: "Accueil", icon: GridIcon, exact: true },
  { href: "/boutique", label: "Boutique", icon: SearchIcon, exact: false },
  { href: "/suivi", label: "Suivi", icon: BellIcon, exact: false },
  { href: "/mon-compte", label: "Compte", icon: UserIcon, exact: false },
] as const;

const ACCOUNT_PATHS = new Set(["/mon-compte", "/connexion", "/inscription"]);

export function MobileTabBar() {
  const pathname = usePathname();

  return (
    <nav className="tabbar" aria-label="Navigation rapide">
      {TABS.map(({ href, label, icon: Icon, exact }) => {
        const active =
          (exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`)) ||
          (href === "/mon-compte" && ACCOUNT_PATHS.has(pathname));
        return (
          <Link
            key={href}
            href={href}
            className={`tabbar__item${active ? " tabbar__item--active" : ""}`}
            aria-current={active ? "page" : undefined}
          >
            <Icon width={20} height={20} />
            <span>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
