"use client";

import { usePathname } from "next/navigation";
import { clearSelection, countSelectionArticles } from "@/lib/selection";
import { Button, ButtonLink } from "./Button";
import { ArrowRightIcon, TrashIcon } from "./icons";
import { useSelection } from "./useSelection";

export function SelectionBar() {
  const selection = useSelection();
  const pathname = usePathname();

  if (selection.length === 0) return null;
  if (pathname === "/demande" || pathname.startsWith("/demande/")) return null;

  const count = countSelectionArticles(selection);

  return (
    <div className="selection-bar" role="region" aria-label="Ma sélection">
      <div className="container selection-bar__inner">
        <p className="selection-bar__text">
          <strong>{count}</strong> article{count > 1 ? "s" : ""} dans ma sélection
        </p>
        <div className="selection-bar__actions">
          <Button type="button" variant="ghost" size="sm" onClick={() => clearSelection()}>
            <TrashIcon width={15} height={15} />
            Vider
          </Button>
          <ButtonLink href="/demande" variant="primary" size="sm">
            Voir ma sélection
            <ArrowRightIcon width={16} height={16} />
          </ButtonLink>
        </div>
      </div>
    </div>
  );
}
