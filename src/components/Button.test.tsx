import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button, ButtonLink } from "./Button";

describe("Button et ButtonLink", () => {
  it("applique les variantes plein et contour", () => {
    render(
      <>
        <Button variant="primary">Primaire</Button>
        <Button variant="ghost">Contour</Button>
      </>
    );
    expect(screen.getByRole("button", { name: "Primaire" })).toHaveClass("btn", "btn--primary");
    expect(screen.getByRole("button", { name: "Contour" })).toHaveClass("btn", "btn--ghost");
  });

  it("bloque le clic en état chargement ou désactivé", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <>
        <Button loading onClick={onClick} loadingLabel="Envoi en cours…">
          Envoyer
        </Button>
        <Button disabled onClick={onClick}>
          Bloqué
        </Button>
      </>
    );
    const loadingButton = screen.getByRole("button", { name: "Envoi en cours…" });
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveAttribute("aria-busy", "true");
    await user.click(loadingButton);
    await user.click(screen.getByRole("button", { name: "Bloqué" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("rend un lien stylé en bouton pour ButtonLink", () => {
    render(<ButtonLink href="/styleguide" variant="ghost">Voir le guide</ButtonLink>);
    const link = screen.getByRole("link", { name: "Voir le guide" });
    expect(link).toHaveAttribute("href", "/styleguide");
    expect(link).toHaveClass("btn", "btn--ghost");
  });
});
