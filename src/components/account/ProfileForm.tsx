"use client";

import { useActionState, useState } from "react";
import { updateProfileAction } from "@/app/(site)/mon-compte/actions";
import type { AccountActionState } from "@/app/(site)/mon-compte/state";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";

export function ProfileForm({
  name,
  email,
  phoneDisplay,
}: {
  name: string;
  email: string;
  phoneDisplay: string;
}) {
  const [state, formAction, pending] = useActionState<AccountActionState, FormData>(
    updateProfileAction,
    { ok: false }
  );
  const [fullName, setFullName] = useState(name);
  const [mail, setMail] = useState(email);
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="account-form" noValidate>
      <div className="account-phone">
        <span className="account-phone__label">Téléphone (identifiant du compte)</span>
        <span className="account-phone__value">{phoneDisplay}</span>
      </div>

      <div className="form-grid">
        <Field
          id="profil-nom"
          name="name"
          label="Votre nom"
          autoComplete="name"
          required
          value={fullName}
          error={errors.name}
          onChange={(event) => setFullName(event.target.value)}
        />
        <Field
          id="profil-email"
          name="email"
          label="Votre e-mail / Gmail (facultatif)"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="nom@gmail.com"
          value={mail}
          error={errors.email}
          onChange={(event) => setMail(event.target.value)}
        />
      </div>

      {state.message ? (
        state.ok ? (
          <p className="form-success" role="status">
            {state.message}
          </p>
        ) : (
          <p className="form-error" role="alert">
            {state.message}
          </p>
        )
      ) : null}

      <div className="account-form__submit">
        <Button type="submit" variant="primary" loading={pending} loadingLabel="Enregistrement…">
          Enregistrer
        </Button>
      </div>
    </form>
  );
}
