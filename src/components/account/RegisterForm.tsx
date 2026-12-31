"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { registerAction } from "@/app/(site)/mon-compte/actions";
import type { AccountActionState } from "@/app/(site)/mon-compte/state";
import { Button } from "@/components/Button";
import { Field } from "@/components/Field";

export function RegisterForm() {
  const [state, formAction, pending] = useActionState<AccountActionState, FormData>(
    registerAction,
    { ok: false }
  );
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="account-form" noValidate>
      <div className="form-grid">
        <Field
          id="inscription-nom"
          name="name"
          label="Votre nom"
          autoComplete="name"
          placeholder="Ex. : Grâce Mbala"
          required
          value={name}
          error={errors.name}
          onChange={(event) => setName(event.target.value)}
        />
        <Field
          id="inscription-telephone"
          name="phone"
          label="Votre téléphone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="081 234 5678"
          hint="Format : 081 234 5678 ou +243 81 234 5678. Ce numéro identifie votre compte."
          required
          value={phone}
          error={errors.phone}
          onChange={(event) => setPhone(event.target.value)}
        />
        <Field
          id="inscription-email"
          name="email"
          label="Votre e-mail / Gmail (facultatif)"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="nom@gmail.com"
          value={email}
          error={errors.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Field
          id="inscription-mdp"
          name="password"
          label="Mot de passe"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          hint="8 caractères minimum. Il n'est jamais affiché ni transmis en clair."
          error={errors.password}
        />
        <Field
          id="inscription-confirm"
          name="confirm"
          label="Confirmer le mot de passe"
          type="password"
          autoComplete="new-password"
          required
          error={errors.confirm}
        />
      </div>

      <div className="hp-field" aria-hidden="true">
        <label htmlFor="inscription-website">Ne pas remplir</label>
        <input id="inscription-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      {state.message ? (
        <p className="form-error" role="alert">
          {state.message}
        </p>
      ) : null}

      <div className="account-form__submit">
        <Button
          type="submit"
          variant="primary"
          loading={pending}
          loadingLabel="Création du compte…"
        >
          Créer mon compte
        </Button>
        <p className="form-note">
          Déjà un compte ? <Link href="/connexion">Se connecter</Link>
        </p>
      </div>
    </form>
  );
}
