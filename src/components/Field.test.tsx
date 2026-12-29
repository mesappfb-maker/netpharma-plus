import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Field } from "./Field";

describe("Field — accessibilité AA", () => {
  it("associe le label, le texte d'aide et l'erreur au champ", () => {
    render(
      <Field
        id="phone"
        name="phone"
        label="Numéro de téléphone"
        hint="Format +243"
        error="Numéro invalide"
        required
      />
    );
    const input = screen.getByLabelText(/Numéro de téléphone/);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-required", "true");
    expect(input).toHaveAttribute("aria-describedby", "phone-hint phone-error");
    expect(screen.getByText("Numéro invalide")).toHaveAttribute("role", "alert");
  });

  it("ne fuit pas les props internes vers l'élément select", () => {
    const { container } = render(
      <Field
        kind="select"
        id="topic"
        name="topic"
        label="Motif"
        placeholder="Choisir"
        options={[{ value: "a", label: "Choix A" }]}
      />
    );
    expect(screen.getByLabelText("Motif")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("options=");
    expect(container.innerHTML).not.toContain("kind=");
    expect(screen.getByRole("option", { name: "Choisir" })).toHaveValue("");
  });

  it("rend un textarea et un input désactivé", () => {
    render(
      <>
        <Field kind="textarea" id="msg" name="msg" label="Message" />
        <Field id="off" name="off" label="Désactivé" disabled />
      </>
    );
    expect(screen.getByLabelText("Message").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Désactivé")).toBeDisabled();
  });
});
