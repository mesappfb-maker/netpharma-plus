"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { CheckIcon, LockIcon } from "@/components/icons";
import { Field } from "@/components/Field";
import { changePasswordAction } from "../actions";
import type { ActionState } from "../action-state";

export function PasswordForm() {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    changePasswordAction,
    { ok: false }
  );
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="admin-form password-form" noValidate>
      <div className="password-form__intro">
        <span className="password-form__icon" aria-hidden="true">
          <LockIcon width={20} height={20} />
        </span>
        <div>
          <h2>Changer le mot de passe</h2>
          <p>
            Saisissez le mot de passe actuel puis choisissez un nouveau mot de passe de 8
            caractères minimum. Tous les autres appareils connectés seront déconnectés.
          </p>
        </div>
      </div>

      <Field
        id="current-password"
        name="currentPassword"
        type="password"
        label="Mot de passe actuel"
        autoComplete="current-password"
        required
        error={errors.currentPassword}
      />
      <div className="admin-form-grid">
        <Field
          id="new-password"
          name="newPassword"
          type="password"
          label="Nouveau mot de passe"
          autoComplete="new-password"
          required
          minLength={8}
          error={errors.newPassword}
          hint="8 caractères minimum. Évitez les mots de passe déjà utilisés."
        />
        <Field
          id="confirm-password"
          name="confirmPassword"
          type="password"
          label="Confirmer le nouveau mot de passe"
          autoComplete="new-password"
          required
          error={errors.confirmPassword}
        />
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
        <Button type="submit" variant="primary" loading={pending} loadingLabel="Enregistrement…">
          Enregistrer le nouveau mot de passe
        </Button>
      </div>
    </form>
  );
}
