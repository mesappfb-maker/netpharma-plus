"use client";

import { useActionState, useEffect, useRef } from "react";
import { Button } from "@/components/Button";
import { CheckIcon, PlusIcon } from "@/components/icons";
import { addCategoryAction } from "../actions";
import type { ActionState } from "../action-state";

export function AddCategoryForm() {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(addCategoryAction, { ok: false });
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.savedAt) {
      formRef.current?.reset();
    }
  }, [state.savedAt]);

  const errors = state.fieldErrors ?? {};

  return (
    <form ref={formRef} action={formAction} className="admin-form" noValidate>
      <div className="admin-form-grid">
        <div className="field">
          <label htmlFor="category-name">
            Nom de la catégorie
            <span className="field__required" aria-hidden="true">
              *
            </span>
          </label>
          <input
            id="category-name"
            name="name"
            type="text"
            required
            maxLength={60}
            placeholder="Ex. : Soins du cheveux"
            aria-invalid={errors.name ? true : undefined}
          />
          {errors.name ? (
            <p className="field__error" role="alert">
              {errors.name}
            </p>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor="category-description">Description courte</label>
          <input
            id="category-description"
            name="description"
            type="text"
            maxLength={240}
            placeholder="Une phrase affichée sous le nom du rayon."
            aria-invalid={errors.description ? true : undefined}
          />
          {errors.description ? (
            <p className="field__error" role="alert">
              {errors.description}
            </p>
          ) : null}
        </div>
      </div>
      {state.message ? (
        <p
          className={state.ok ? "form-success" : "form-error"}
          role={state.ok ? "status" : "alert"}
        >
          {state.ok ? <CheckIcon width={16} height={16} /> : null}
          {state.message}
        </p>
      ) : null}
      <div className="admin-form__actions">
        <Button type="submit" variant="primary" loading={pending} loadingLabel="Création…">
          <PlusIcon width={16} height={16} />
          Ajouter la catégorie
        </Button>
      </div>
    </form>
  );
}
