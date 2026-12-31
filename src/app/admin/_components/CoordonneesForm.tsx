"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { CheckIcon } from "@/components/icons";
import { saveCoordonneesAction } from "../actions";
import type { ActionState } from "../action-state";
import type { SiteSettings } from "@/lib/site/types";

export function CoordonneesForm({ settings }: { settings: SiteSettings }) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(saveCoordonneesAction, { ok: false });
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} className="admin-form" noValidate>
      <fieldset className="admin-fieldset">
        <legend>Identité affichée</legend>
        <div className="admin-form-grid">
          <div className="field">
            <label htmlFor="settings-name">
              Nom de la pharmacie
              <span className="field__required" aria-hidden="true">
                *
              </span>
            </label>
            <input
              id="settings-name"
              name="pharmacyName"
              type="text"
              required
              maxLength={80}
              defaultValue={settings.pharmacyName}
              aria-invalid={errors.pharmacyName ? true : undefined}
            />
            {errors.pharmacyName ? (
              <p className="field__error" role="alert">
                {errors.pharmacyName}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="settings-baseline">Slogan</label>
            <input
              id="settings-baseline"
              name="baseline"
              type="text"
              maxLength={120}
              defaultValue={settings.baseline}
              aria-invalid={errors.baseline ? true : undefined}
            />
            {errors.baseline ? (
              <p className="field__error" role="alert">
                {errors.baseline}
              </p>
            ) : null}
          </div>
        </div>
      </fieldset>

      <fieldset className="admin-fieldset">
        <legend>Téléphone et WhatsApp</legend>
        <div className="admin-form-grid">
          <div className="field">
            <label htmlFor="settings-phone">Téléphone</label>
            <input
              id="settings-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              maxLength={30}
              placeholder="081 234 5678 ou +243 81 234 5678"
              defaultValue={settings.phone}
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby="settings-phone-hint"
            />
            <p className="field__hint" id="settings-phone-hint">
              Numéro congolais. Laissez vide pour ne rien afficher.
            </p>
            {errors.phone ? (
              <p className="field__error" role="alert">
                {errors.phone}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="settings-whatsapp">Numéro WhatsApp</label>
            <input
              id="settings-whatsapp"
              name="whatsapp"
              type="tel"
              inputMode="tel"
              maxLength={30}
              placeholder="081 234 5678 ou +243 81 234 5678"
              defaultValue={settings.whatsapp}
              aria-invalid={errors.whatsapp ? true : undefined}
            />
            {errors.whatsapp ? (
              <p className="field__error" role="alert">
                {errors.whatsapp}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="settings-email">Adresse e-mail</label>
            <input
              id="settings-email"
              name="email"
              type="email"
              maxLength={120}
              placeholder="contact@pharmacie.cd"
              defaultValue={settings.email}
              aria-invalid={errors.email ? true : undefined}
            />
            {errors.email ? (
              <p className="field__error" role="alert">
                {errors.email}
              </p>
            ) : null}
          </div>
        </div>
      </fieldset>

      <fieldset className="admin-fieldset">
        <legend>Adresse, horaires et itinéraire</legend>
        <div className="admin-form-grid">
          <div className="field admin-form-grid__full">
            <label htmlFor="settings-address">Adresse de la pharmacie</label>
            <input
              id="settings-address"
              name="address"
              type="text"
              maxLength={240}
              placeholder="Ex. : Avenue …, Quartier …, Commune …, Kinshasa"
              defaultValue={settings.address}
              aria-invalid={errors.address ? true : undefined}
            />
            {errors.address ? (
              <p className="field__error" role="alert">
                {errors.address}
              </p>
            ) : null}
          </div>
          <div className="field admin-form-grid__full">
            <label htmlFor="settings-hours">Horaires d&apos;ouverture</label>
            <textarea
              id="settings-hours"
              name="openingHours"
              rows={3}
              maxLength={300}
              placeholder={"Lundi – Vendredi : 8 h – 19 h\nSamedi : 8 h – 14 h\nDimanche : fermé"}
              defaultValue={settings.openingHours}
              aria-invalid={errors.openingHours ? true : undefined}
            />
            {errors.openingHours ? (
              <p className="field__error" role="alert">
                {errors.openingHours}
              </p>
            ) : null}
          </div>
          <div className="field admin-form-grid__full">
            <label htmlFor="settings-itinerary">Lien d&apos;itinéraire (Google Maps, etc.)</label>
            <input
              id="settings-itinerary"
              name="itineraryUrl"
              type="url"
              inputMode="url"
              maxLength={500}
              placeholder="https://maps.google.com/…"
              defaultValue={settings.itineraryUrl}
              aria-invalid={errors.itineraryUrl ? true : undefined}
              aria-describedby="settings-itinerary-hint"
            />
            <p className="field__hint" id="settings-itinerary-hint">
              Adresse commençant par https://. Le bouton « Itinéraire » ouvre ce lien dans un
              nouvel onglet.
            </p>
            {errors.itineraryUrl ? (
              <p className="field__error" role="alert">
                {errors.itineraryUrl}
              </p>
            ) : null}
          </div>
        </div>
      </fieldset>

      <fieldset className="admin-fieldset">
        <legend>Position de la pharmacie (distance de livraison)</legend>
        <div className="admin-form-grid">
          <div className="field">
            <label htmlFor="settings-latitude">Latitude</label>
            <input
              id="settings-latitude"
              name="latitude"
              type="text"
              inputMode="decimal"
              maxLength={20}
              placeholder="Ex. : -4.325"
              defaultValue={settings.latitude}
              aria-invalid={errors.latitude ? true : undefined}
              aria-describedby="settings-coords-hint"
            />
            {errors.latitude ? (
              <p className="field__error" role="alert">
                {errors.latitude}
              </p>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="settings-longitude">Longitude</label>
            <input
              id="settings-longitude"
              name="longitude"
              type="text"
              inputMode="decimal"
              maxLength={20}
              placeholder="Ex. : 15.322"
              defaultValue={settings.longitude}
              aria-invalid={errors.longitude ? true : undefined}
              aria-describedby="settings-coords-hint"
            />
            {errors.longitude ? (
              <p className="field__error" role="alert">
                {errors.longitude}
              </p>
            ) : null}
          </div>
          <div className="field admin-form-grid__full">
            <p className="field__hint" id="settings-coords-hint">
              Facultatif. Dans Google Maps, faites un clic droit sur la pharmacie puis copiez
              les coordonnées (latitude, longitude). Lorsqu&apos;elles sont renseignées, le
              formulaire de demande propose au client de partager sa position pour la livraison,
              et la distance jusqu&apos;à la pharmacie est calculée. Laissez vide pour masquer
              cette option.
            </p>
          </div>
        </div>
      </fieldset>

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
          Enregistrer les coordonnées
        </Button>
      </div>
    </form>
  );
}
