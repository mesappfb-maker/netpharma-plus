"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon, GridIcon, PhoneIcon, SearchIcon } from "./icons";

const TABS = [
  { href: "/", label: "Accueil", icon: GridIcon, exact: true },
  { href: "/boutique", label: "Boutique", icon: SearchIcon, exact: false },
  { href: "/suivi", label: "Suivi", icon: BellIcon, exact: false },
  { href: "/contact", label: "Contact", icon: PhoneIcon, exact: false },
] as const;

export function MobileTabBar() {
  const pathname = usePathname();

  return (
    <nav className="tabbar" aria-label="Navigation rapide">
      {TABS.map(({ href, label, icon: Icon, exact }) => {
        const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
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
