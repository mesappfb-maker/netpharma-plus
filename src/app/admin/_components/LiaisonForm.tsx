"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/Button";
import { CheckIcon } from "@/components/icons";
import { saveLiaisonKeyAction } from "../actions";
import type { ActionState } from "../action-state";

export interface LiaisonFormProps {
  configured: boolean;
  configuredAt: string | null;
  baseUrl: string;
}

export function LiaisonForm({ configured, configuredAt, baseUrl }: LiaisonFormProps) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    saveLiaisonKeyAction,
    { ok: false }
  );
  const [copied, setCopied] = useState(false);
  const errors = state.fieldErrors ?? {};

  const handleCopy = async () => {
    if (!state.secret) return;
    try {
      await navigator.clipboard.writeText(state.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // presse-papiers indisponible : l'utilisateur peut sélectionner le texte
    }
  };

  return (
    <div className="liaison">
      <p className="liaison__status">
        {configured ? (
          <>
            <CheckIcon width={16} height={16} /> Liaison active
            {configuredAt ? ` — clé enregistrée le ${new Date(configuredAt).toLocaleDateString("fr-FR")}` : ""}
          </>
        ) : (
          "Aucune clé de liaison pour le moment. Générez-en une puis saisissez-la dans NetPharma+."
        )}
      </p>

      <form action={formAction} className="admin-form" noValidate>
        <div className="field">
          <label htmlFor="link-key">Clé de liaison (facultatif)</label>
          <input
            id="link-key"
            name="linkKey"
            type="password"
            autoComplete="new-password"
            minLength={16}
            maxLength={128}
            placeholder="Laisser vide pour générer une clé aléatoire"
            aria-invalid={errors.linkKey ? true : undefined}
          />
          {errors.linkKey ? (
            <p className="field__error" role="alert">
              {errors.linkKey}
            </p>
          ) : null}
          <p className="field__hint">
            La clé est conservée sous forme chiffrée (empreinte) et n&apos;est plus jamais affichée
            en entier. Utilisez la même clé dans NetPharma+ (Commandes en ligne, réglages de
            liaison).
          </p>
        </div>

        {state.message ? (
          <p className={state.ok ? "form-success" : "form-error"} role={state.ok ? "status" : "alert"}>
            {state.ok ? <CheckIcon width={16} height={16} /> : null}
            {state.message}
          </p>
        ) : null}

        {state.secret ? (
          <div className="liaison__secret">
            <label htmlFor="liaison-secret">
              Votre clé de liaison (affichée une seule fois — copiez-la maintenant)
            </label>
            <div className="liaison__secret-row">
              <input
                id="liaison-secret"
                type="text"
                readOnly
                value={state.secret}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button type="button" variant="ghost" onClick={handleCopy}>
                {copied ? "Copiée" : "Copier"}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="admin-form__actions">
          <Button type="submit" variant="primary" loading={pending} loadingLabel="Enregistrement…">
            {configured ? "Remplacer la clé de liaison" : "Générer la clé de liaison"}
          </Button>
        </div>
      </form>

      <dl className="liaison__docs">
        <div>
          <dt>Adresse du site</dt>
          <dd>
            <code>{baseUrl}</code>
          </dd>
        </div>
        <div>
          <dt>Liste des demandes (temps réel, attente longue)</dt>
          <dd>
            <code>GET {baseUrl}/api/liaison/demandes?revision=…&amp;attente=25</code>
          </dd>
        </div>
        <div>
          <dt>Répondre ou changer un statut</dt>
          <dd>
            <code>POST {baseUrl}/api/liaison/demandes/&lt;id&gt;</code>
          </dd>
        </div>
        <div>
          <dt>Photo d&apos;ordonnance</dt>
          <dd>
            <code>GET {baseUrl}/api/liaison/demandes/&lt;id&gt;/ordonnance</code>
          </dd>
        </div>
      </dl>
      <p className="field__hint">
        Chaque appel porte la clé dans l&apos;en-tête <code>x-liaison-cle</code> (ou
        <code> Authorization: Bearer …</code>). Dès qu&apos;une demande est déposée sur le site,
        NetPharma+ la reçoit en moins de deux secondes et la cloche sonne.
      </p>
    </div>
  );
}
