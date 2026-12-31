"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { loginAction } from "@/app/(site)/mon-compte/actions";
import type { AccountActionState } from "@/app/(site)/mon-compte/state";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";

export function LoginForm() {
  const [state, formAction, pending] = useActionState<AccountActionState, FormData>(loginAction, {
    ok: false,
  });
  const [phone, setPhone] = useState("");
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="account-form" noValidate>
      <div className="form-grid">
        <Field
          id="connexion-telephone"
          name="phone"
          label="Votre téléphone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="081 234 5678"
          hint="Le numéro utilisé lors de votre inscription."
          required
          value={phone}
          error={errors.phone}
          onChange={(event) => setPhone(event.target.value)}
        />
        <Field
          id="connexion-mdp"
          name="password"
          label="Mot de passe"
          type="password"
          autoComplete="current-password"
          required
          error={errors.password}
        />
      </div>

      {state.message ? (
        <p className="form-error" role="alert">
          {state.message}
        </p>
      ) : null}

      <div className="account-form__submit">
        <Button type="submit" variant="primary" loading={pending} loadingLabel="Connexion…">
          Se connecter
        </Button>
        <p className="form-note">
          Pas encore de compte ? <Link href="/inscription">Créer un compte</Link>
        </p>
        <p className="form-note">
          Vous préférez sans compte ? <Link href="/demande">Envoyer une demande</Link>
        </p>
      </div>
    </form>
  );
}
