import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Footer } from "./Footer";
import { MobileCategoryMenu } from "./MobileCategoryMenu";
import { WhatsAppBubble } from "./WhatsAppBubble";

describe("MobileCategoryMenu — repli après sélection", () => {
  it("referme l'accordéon dès qu'un rayon est choisi", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MobileCategoryMenu
        activeCount={10}
        allHref="/boutique"
        allCount={10}
        categories={[
          { id: "c1", name: "Visage", href: "/boutique?categorie=visage", count: 6 },
          { id: "c2", name: "Corps", href: "/boutique?categorie=corps", count: 4 },
        ]}
      />
    );
    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    details!.open = true;
    expect(details!.open).toBe(true);

    await user.click(screen.getByRole("link", { name: /Visage/ }));
    expect(details!.open).toBe(false);

    details!.open = true;
    await user.click(screen.getByRole("link", { name: /Tous les produits/ }));
    expect(details!.open).toBe(false);
  });
});

describe("WhatsAppBubble — affichage conditionné aux coordonnées", () => {
  it("ne s'affiche pas sans numéro", () => {
    const { container } = render(<WhatsAppBubble whatsapp="" phone="" />);
    expect(container.querySelector(".wa-bubble")).toBeNull();
  });

  it("pointe vers wa.me avec le numéro WhatsApp ou, à défaut, le téléphone", () => {
    const { container, rerender } = render(
      <WhatsAppBubble whatsapp="+243 990 000 111" phone="+243 810 000 222" pharmacyName="BELLA" />
    );
    const link = container.querySelector(".wa-bubble") as HTMLAnchorElement;
    expect(link).not.toBeNull();
    expect(link.getAttribute("href")).toContain("https://wa.me/243990000111");

    rerender(<WhatsAppBubble whatsapp="" phone="+243 810 000 222" pharmacyName="BELLA" />);
    const fallback = container.querySelector(".wa-bubble") as HTMLAnchorElement;
    expect(fallback.getAttribute("href")).toContain("https://wa.me/243810000222");
  });
});

describe("Footer — accordéon mobile", () => {
  it("déplie tout le pied de page avec le bouton souligné", async () => {
    const user = userEvent.setup();
    render(<Footer />);
    const toggle = screen.getByRole("button", { name: /Voir tout le pied de page/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById("dc-footer-full");
    expect(panel).not.toBeNull();
    expect(panel).not.toHaveClass("dc-footer__full--open");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).toHaveClass("dc-footer__full--open");
    expect(toggle).toHaveTextContent(/Réduire le pied de page/i);
  });
});
