"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";
import { EyeIcon, EyeOffIcon } from "@/components/icons";
import { loginAction } from "../actions";
import type { ActionState } from "../action-state";

export function LoginForm({ setup }: { setup: boolean }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(loginAction, {
    ok: false,
  });
  const [visible, setVisible] = useState(false);

  return (
    <form action={formAction} className="admin-login__form" noValidate>
      <div className="admin-login__field">
        <Field
          id="admin-password"
          name="password"
          type={visible ? "text" : "password"}
          label="Mot de passe"
          autoComplete={setup ? "new-password" : "current-password"}
          required
          error={state.fieldErrors?.password}
          hint={
            setup ? "8 caractères minimum. Conservez-le en lieu sûr." : undefined
          }
        />
        <button
          type="button"
          className="password-toggle"
          onClick={() => setVisible((value) => !value)}
          aria-label={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
          aria-pressed={visible}
          title={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
        >
          {visible ? <EyeOffIcon width={18} height={18} /> : <EyeIcon width={18} height={18} />}
        </button>
      </div>
      {setup ? (
        <Field
          id="admin-confirm"
          name="confirm"
          type={visible ? "text" : "password"}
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
