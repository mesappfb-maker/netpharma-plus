"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { loginAction } from "../actions";
import type { ActionState } from "../action-state";

export function LoginForm({ setup }: { setup: boolean }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(loginAction, { ok: false });

  return (
    <form action={formAction} className="admin-login__form" noValidate>
      <Field
        id="admin-password"
        name="password"
        type="password"
        label="Mot de passe"
        autoComplete={setup ? "new-password" : "current-password"}
        required
        error={state.fieldErrors?.password}
        hint={setup ? "8 caractères minimum. Conservez-le en lieu sûr." : undefined}
      />
      {setup ? (
        <Field
          id="admin-confirm"
          name="confirm"
          type="password"
          label="Confirmer le mot de passe"
          autoComplete="new-password"
          required
          error={state.fieldErrors?.confirm}
        />
      ) : null}
      {state.message ? (
        <p className="form-error" role="alert">
          {state.message}
        </p>
      ) : null}
      <Button
        type="submit"
        variant="primary"
        fullWidth
        loading={pending}
        loadingLabel={setup ? "Création…" : "Connexion…"}
      >
        {setup ? "Créer mon mot de passe" : "Se connecter"}
      </Button>
    </form>
  );
}
