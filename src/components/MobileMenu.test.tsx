import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { MobileMenu } from "./MobileMenu";

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-controls="mobile-menu-dialog" aria-expanded={open}>
        Menu
      </button>
      <MobileMenu
        open={open}
        onClose={() => {
          setOpen(false);
          onClose?.();
        }}
      />
    </>
  );
}

describe("MobileMenu — tiroir accessible", () => {
  it("masque le dialogue quand fermé et le montre en modal quand ouvert", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Menu" });
    await user.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Menu de navigation" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.id).toBe("mobile-menu-dialog");
    expect(screen.getByRole("button", { name: "Fermer le menu" })).toHaveFocus();
  });

  it("ferme avec Échap et rend le focus au bouton déclencheur", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    await user.click(screen.getByRole("button", { name: "Menu" }));
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
  });
});
