"use client";

import { useActionState, useEffect, useRef } from "react";
import { Button } from "@/components/Button";
import { CheckIcon, RefreshIcon } from "@/components/icons";
import { replyToRequestAction } from "../actions";
import type { ActionState } from "../action-state";

export function ReplyForm({
  requestId,
  initialReply,
  repliedAtLabel,
  alreadyTreated,
}: {
  requestId: string;
  initialReply: string;
  repliedAtLabel?: string;
  alreadyTreated: boolean;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(replyToRequestAction, { ok: false });
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state.savedAt) {
      textareaRef.current?.focus();
    }
  }, [state.savedAt]);

  return (
    <section className="admin-panel" aria-labelledby="reply-titre">
      <div className="admin-panel__head">
        <h2 id="reply-titre">
          {initialReply ? "Modifier la réponse" : "Répondre au client"}
        </h2>
        {repliedAtLabel ? (
          <p className="admin-panel__hint">
            Dernière réponse envoyée le {repliedAtLabel}
            {alreadyTreated ? " · Demande marquée traitée" : ""}.
          </p>
        ) : (
          <p className="admin-panel__hint">
            Cette réponse est privée : elle s&apos;affiche uniquement dans le suivi du client. Si
            le client a activé les alertes sur l&apos;application, une notification sonore lui est
            envoyée.
          </p>
        )}
      </div>
      <form action={formAction} className="admin-form" noValidate>
        <input type="hidden" name="id" value={requestId} />
        <div className="field">
          <label htmlFor="reply-text">
            Réponse au client
            <span className="field__required" aria-hidden="true">
              *
            </span>
          </label>
          <textarea
            ref={textareaRef}
            id="reply-text"
            name="reply"
            rows={6}
            maxLength={2000}
            required
            defaultValue={initialReply}
            aria-invalid={state.fieldErrors?.reply ? true : undefined}
            aria-describedby="reply-hint reply-error"
            placeholder="Ex. : Le produit est disponible. Prix : … Votre commande est prête au comptoir (ou en livraison), présentez ce numéro de suivi. Ouverture de 8 h à 19 h."
          />
          <p className="field__hint" id="reply-hint">
            Indiquez le prix, la disponibilité et les instructions de retrait ou de livraison. Les caractères &lt;
            et &gt; ne sont pas autorisés. 2 000 caractères maximum.
          </p>
          {state.fieldErrors?.reply ? (
            <p className="field__error" id="reply-error" role="alert">
              {state.fieldErrors.reply}
            </p>
          ) : null}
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
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            loadingLabel="Enregistrement…"
          >
            <RefreshIcon width={16} height={16} />
            {initialReply ? "Mettre à jour la réponse" : "Envoyer la réponse"}
          </Button>
        </div>
      </form>
    </section>
  );
}
