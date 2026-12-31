import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { clearSelection } from "@/lib/selection";
import { DemandeForm } from "./DemandeForm";

const baseProps = {
  products: [],
  whatsapp: "",
  pharmacyName: "Pharmacie Test",
};

const PHARMACY = { latitude: -4.325, longitude: 15.322 };

function mockGeolocation(
  implementation: (success: PositionCallback, error?: PositionErrorCallback) => void
) {
  const getCurrentPosition = vi.fn(
    (success: PositionCallback, error?: PositionErrorCallback) => implementation(success, error)
  );
  Object.defineProperty(navigator, "geolocation", {
    value: { getCurrentPosition },
    configurable: true,
  });
  return getCurrentPosition;
}

afterEach(() => {
  clearSelection();
  Reflect.deleteProperty(navigator, "geolocation");
});

describe("DemandeForm — partage de position pour la livraison", () => {
  it("masque le partage de position si la pharmacie n'a pas de coordonnées", () => {
    render(<DemandeForm {...baseProps} />);
    expect(screen.queryByRole("button", { name: "Partager ma position" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Livraison : partager ma position/i)).not.toBeInTheDocument();
  });

  it("affiche le partage, lit la position et calcule la distance à la pharmacie", async () => {
    const user = userEvent.setup();
    const getCurrentPosition = mockGeolocation((success) => {
      success({
        coords: { latitude: -4.335, longitude: 15.322, accuracy: 20 } as GeolocationCoordinates,
      } as GeolocationPosition);
    });
    render(<DemandeForm {...baseProps} pharmacyCoords={PHARMACY} />);
    await user.click(screen.getByRole("button", { name: "Partager ma position" }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(/Position partagée · à environ 1,1 km de la pharmacie \(précision ± 20 m\)/)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retirer ma position" })).toBeInTheDocument();
  });

  it("explique un refus de localisation sans bloquer la demande", async () => {
    const user = userEvent.setup();
    mockGeolocation((_success, error) => {
      error?.({ code: 1 } as GeolocationPositionError);
    });
    render(<DemandeForm {...baseProps} pharmacyCoords={PHARMACY} />);
    await user.click(screen.getByRole("button", { name: "Partager ma position" }));
    expect(
      await screen.findByText(/Localisation refusée\. Vous pouvez envoyer votre demande sans partager/)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Partager ma position" })).toBeInTheDocument();
  });
});
