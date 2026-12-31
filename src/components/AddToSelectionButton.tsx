"use client";

import { addToSelection, removeFromSelection } from "@/lib/selection";
import { Button } from "./Button";
import { CheckIcon, PlusIcon } from "./icons";
import { useSelection } from "./useSelection";

export interface AddToSelectionButtonProps {
  slug: string;
  name: string;
  size?: "md" | "sm";
  fullWidth?: boolean;
  className?: string;
}

export function AddToSelectionButton({
  slug,
  name,
  size = "sm",
  fullWidth = false,
  className,
}: AddToSelectionButtonProps) {
  const selection = useSelection();
  const line = selection.find((item) => item.slug === slug);
  const inSelection = Boolean(line);

  return (
    <Button
      type="button"
      variant={inSelection ? "ghost" : "primary"}
      size={size}
      fullWidth={fullWidth}
      className={className ? `selection-toggle ${className}` : "selection-toggle"}
      aria-pressed={inSelection}
      aria-label={inSelection ? `Retirer ${name} de ma sélection` : `Ajouter ${name} à ma sélection`}
      onClick={() => {
        if (inSelection) removeFromSelection(slug);
        else addToSelection({ slug, name }, 1);
      }}
    >
      {inSelection ? <CheckIcon width={16} height={16} /> : <PlusIcon width={16} height={16} />}
      {inSelection
        ? `Dans ma sélection${line && line.quantity > 1 ? ` · ${line.quantity}` : ""}`
        : "Ajouter à ma sélection"}
    </Button>
  );
}
