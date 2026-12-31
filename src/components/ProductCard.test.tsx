import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSelection } from "@/lib/selection";
import { ProductCard } from "./ProductCard";
import type { ProductCardProps } from "./ProductCard";

type Assert<T extends true> = T;
type NoPricePropOnCard = Assert<"price" extends keyof ProductCardProps ? false : true>;
type NoStockPropOnCard = Assert<"inStock" extends keyof ProductCardProps ? false : true>;
const _typeProof: [NoPricePropOnCard, NoStockPropOnCard] = [true, true];
void _typeProof;

const baseProps: ProductCardProps = {
  slug: "tensiometre-digital",
  name: "Tensiomètre digital",
  summary: "Mesure fiable de la tension à domicile.",
  categoryLabel: "Diagnostic",
  imageUrl: "/produits/tensiometre.jpg",
  imageAlt: "Tensiomètre digital",
};

const FORBIDDEN = /(FC|CDF|USD|\$|€|£|\bprix\s*:|rupture|indisponible|en stock|stock)/i;

describe("ProductCard — aucun prix, demande privée", () => {
  afterEach(() => {
    clearSelection();
  });

  it("n'affiche aucun prix, devise, stock ni mention de rupture", () => {
    const { container } = render(<ProductCard {...baseProps} />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(FORBIDDEN);
    expect(text).not.toMatch(/\d[\d\s.,]*\s?(FC|CDF|USD|\$)/i);
    expect(text).toContain("Prix communiqué en privé, uniquement à vous.");
  });

  it("renvoie vers le formulaire de demande avec le produit présélectionné", () => {
    render(<ProductCard {...baseProps} />);
    const ask = screen.getByRole("link", { name: "Demander le prix de Tensiomètre digital" });
    expect(ask).toBeVisible();
    expect(ask).toHaveAttribute("href", "/demande?produit=tensiometre-digital");
    expect(ask).toHaveTextContent("Demander le prix");
  });

  it("lie le titre et l'image à la fiche produit", () => {
    render(<ProductCard {...baseProps} />);
    const titleLink = screen.getByRole("link", { name: "Tensiomètre digital" });
    expect(titleLink).toHaveAttribute("href", "/produit/tensiometre-digital");
    expect(screen.getByText("Diagnostic")).toBeInTheDocument();
    expect(screen.getByText("Mesure fiable de la tension à domicile.")).toBeInTheDocument();
  });

  it("respecte un href personnalisé", () => {
    render(<ProductCard {...baseProps} href="/produit/autre" />);
    expect(screen.getByRole("link", { name: "Tensiomètre digital" })).toHaveAttribute(
      "href",
      "/produit/autre"
    );
  });

  it("n'affiche aucun drapeau par défaut", () => {
    render(<ProductCard {...baseProps} />);
    expect(screen.queryByText("Ordonnance requise")).not.toBeInTheDocument();
    expect(screen.queryByText("Exemple")).not.toBeInTheDocument();
  });

  it("affiche les drapeaux ordonnance et exemple quand ils sont demandés", () => {
    render(<ProductCard {...baseProps} prescriptionRequired demo />);
    expect(screen.getByText("Ordonnance requise")).toBeInTheDocument();
    expect(screen.getByText("Exemple")).toBeInTheDocument();
  });

  it("gère le favori en interne avec aria-pressed", async () => {
    const user = userEvent.setup();
    render(<ProductCard {...baseProps} />);
    const wish = screen.getByRole("button", { name: "Ajouter Tensiomètre digital aux favoris" });
    expect(wish).toHaveAttribute("aria-pressed", "false");
    await user.click(wish);
    expect(
      screen.getByRole("button", { name: "Retirer Tensiomètre digital des favoris" })
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("notifie le parent au clic sur le favori", async () => {
    const user = userEvent.setup();
    const onToggleWishlist = vi.fn();
    render(<ProductCard {...baseProps} onToggleWishlist={onToggleWishlist} />);
    await user.click(screen.getByRole("button", { name: "Ajouter Tensiomètre digital aux favoris" }));
    expect(onToggleWishlist).toHaveBeenCalledWith("tensiometre-digital", true);
  });

  it("reste contrôlé lorsque wishlisted est fourni", async () => {
    const user = userEvent.setup();
    const onToggleWishlist = vi.fn();
    render(
      <ProductCard {...baseProps} wishlisted={false} onToggleWishlist={onToggleWishlist} />
    );
    const wish = screen.getByRole("button", { name: "Ajouter Tensiomètre digital aux favoris" });
    await user.click(wish);
    expect(onToggleWishlist).toHaveBeenCalledWith("tensiometre-digital", true);
    expect(wish).toHaveAttribute("aria-pressed", "false");
  });

  it("échappe le slug dans l'URL de demande", () => {
    render(<ProductCard {...baseProps} slug="gel main" />);
    const ask = screen.getByRole("link", { name: "Demander le prix de Tensiomètre digital" });
    expect(ask).toHaveAttribute("href", "/demande?produit=gel%20main");
  });

  it("bascule le produit dans la sélection locale", async () => {
    const user = userEvent.setup();
    render(<ProductCard {...baseProps} />);
    const add = screen.getByRole("button", { name: "Ajouter Tensiomètre digital à ma sélection" });
    expect(add).toHaveAttribute("aria-pressed", "false");
    await user.click(add);
    const remove = screen.getByRole("button", {
      name: "Retirer Tensiomètre digital de ma sélection",
    });
    expect(remove).toHaveAttribute("aria-pressed", "true");
    expect(remove).toHaveTextContent("Dans ma sélection");
    await user.click(remove);
    expect(
      screen.getByRole("button", { name: "Ajouter Tensiomètre digital à ma sélection" })
    ).toHaveAttribute("aria-pressed", "false");
  });
});
