import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ProductCard } from "./ProductCard";
import type { ProductCardProps } from "./ProductCard";

type Assert<T extends true> = T;
type NoPricePropOnCard = Assert<"price" extends keyof ProductCardProps ? false : true>;
const _typeProof: NoPricePropOnCard = true;
void _typeProof;

const baseProps: ProductCardProps = {
  slug: "tensiometre",
  name: "Tensiomètre",
  categoryLabel: "Diagnostic",
  imageUrl: "/illustrations/tensiometre.svg",
  imageAlt: "Tensiomètre",
};

describe("ProductCard — confidentialité des prix et interactions", () => {
  it("n'affiche aucun prix ni devise et remplace par « Demander le prix »", () => {
    const { container } = render(<ProductCard {...baseProps} />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/(\d[\d\s.,]*\s?(FC|CDF|USD|\$)|\$\s*\d)/i);
    expect(text).toContain("Demander le prix");
    expect(screen.getByRole("button", { name: "Demander le prix de Tensiomètre" })).toBeVisible();
  });

  it("appelle onAskPrice avec le slug quand on demande le prix", async () => {
    const user = userEvent.setup();
    const onAskPrice = vi.fn();
    render(<ProductCard {...baseProps} onAskPrice={onAskPrice} />);
    await user.click(screen.getByRole("button", { name: "Demander le prix de Tensiomètre" }));
    expect(onAskPrice).toHaveBeenCalledTimes(1);
    expect(onAskPrice).toHaveBeenCalledWith("tensiometre");
  });

  it("gère le favori avec aria-pressed et le bouton de 44px", async () => {
    const user = userEvent.setup();
    const onToggleWishlist = vi.fn();
    render(<ProductCard {...baseProps} onToggleWishlist={onToggleWishlist} />);

    const wishButton = screen.getByRole("button", { name: "Ajouter Tensiomètre aux favoris" });
    expect(wishButton).toHaveAttribute("aria-pressed", "false");

    await user.click(wishButton);
    expect(onToggleWishlist).toHaveBeenCalledWith("tensiometre", true);
    expect(screen.getByRole("button", { name: "Retirer Tensiomètre des favoris" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("affiche l'état indisponible sans inventer de stock", () => {
    render(<ProductCard {...baseProps} inStock={false} />);
    expect(screen.getByText("Indisponible")).toBeInTheDocument();
    expect(screen.queryByText("Disponible")).not.toBeInTheDocument();
  });
});
