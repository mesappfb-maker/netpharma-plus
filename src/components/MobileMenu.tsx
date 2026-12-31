"use client";

import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { usePathname } from "next/navigation";
import type { HeaderCategory } from "./Header";
import { MobileMenuPanel } from "./MobileMenuPanel";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface MobileMenuProps {
  open: boolean;
  onClose: () => void;
  dialogId?: string;
  pharmacyName?: string;
  baseline?: string;
  phoneHref?: string;
  clientName?: string | null;
  categories?: readonly HeaderCategory[];
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function MobileMenu({
  open,
  onClose,
  dialogId = "mobile-menu-dialog",
  pharmacyName,
  baseline,
  phoneHref,
  clientName = null,
  categories = [],
  returnFocusRef,
}: MobileMenuProps) {
  const pathname = usePathname();
  const drawerRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    const returnFocusTarget = returnFocusRef?.current ?? (document.activeElement as HTMLElement | null);

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const drawer = drawerRef.current;
    const closeButton = drawer?.querySelector<HTMLButtonElement>('button[aria-label="Fermer le menu"]');
    closeButton?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !drawer) return;

      const items = Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      returnFocusTarget?.focus();
    };
  }, [open, returnFocusRef]);

  return (
    <>
      {open ? <div className="menu-backdrop" onClick={onClose} aria-hidden="true" /> : null}
      <div
        id={dialogId}
        ref={drawerRef}
        className="menu-drawer"
        role="dialog"
        aria-modal={open ? "true" : undefined}
        aria-label="Menu de navigation"
        hidden={!open}
      >
        {open ? (
          <MobileMenuPanel
            pathname={pathname}
            pharmacyName={pharmacyName}
            baseline={baseline}
            phoneHref={phoneHref}
            clientName={clientName}
            categories={categories}
            onClose={onClose}
            onNavigate={onClose}
          />
        ) : null}
      </div>
    </>
  );
}
