"use client";

import { useEffect, useState } from "react";
import { isStandaloneDisplay } from "@/lib/pwa";
import { CloseIcon, StoreIcon } from "./icons";

const SNOOZE_KEY = "blfp_install_snooze_v1";
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;
const SHOW_DELAY_MS = 1400;

type Platform = "ios" | "android" | "desktop";

function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/android/i.test(ua)) return "android";
  return "desktop";
}

function isSnoozed(): boolean {
  try {
    const raw = window.localStorage.getItem(SNOOZE_KEY);
    if (!raw) return false;
    const at = Number.parseInt(raw, 10);
    return Number.isFinite(at) && Date.now() - at < SNOOZE_MS;
  } catch {
    return false;
  }
}

export function InstallPrompt() {
  const [visible, setVisible] = useState(false);
  const [platform, setPlatform] = useState<Platform>("desktop");
  const [hasNative, setHasNative] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    if (isStandaloneDisplay() || isSnoozed()) return;
    const timer = window.setTimeout(() => {
      setPlatform(detectPlatform());
      setHasNative(Boolean(window.__blfpInstallPrompt));
      setVisible(true);
    }, SHOW_DELAY_MS);
    const onAvailable = () => {
      setHasNative(Boolean(window.__blfpInstallPrompt));
      setVisible(true);
    };
    const onInstalled = () => {
      setInstalled(true);
      setVisible(false);
    };
    window.addEventListener("blfp-install-available", onAvailable);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blfp-install-available", onAvailable);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const snooze = () => {
    try {
      window.localStorage.setItem(SNOOZE_KEY, String(Date.now()));
    } catch {
      // stockage local indisponible : l'invite se masque pour cette visite
    }
    setVisible(false);
  };

  const install = async () => {
    const promptEvent = window.__blfpInstallPrompt;
    if (!promptEvent) {
      setHasNative(false);
      return;
    }
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      window.__blfpInstallPrompt = null;
      setHasNative(false);
      if (choice.outcome === "accepted") setVisible(false);
      else snooze();
    } catch {
      setHasNative(false);
    }
  };

  if (!visible || installed) return null;

  const instructions =
    platform === "ios"
      ? "Sur iPhone : touchez Partager puis « Sur l'écran d'accueil »."
      : platform === "android"
        ? "Sur Android : menu du navigateur puis « Installer l'application »."
        : "Sur ordinateur : icône d'installation dans la barre d'adresse, ou menu du navigateur puis « Installer ».";

  return (
    <aside className="install-prompt" role="dialog" aria-label="Installer l'application">
      <div className="install-prompt__icon" aria-hidden="true">
        <StoreIcon width={20} height={20} />
      </div>
      <div className="install-prompt__copy">
        <strong>Installer l&apos;application</strong>
        <p>
          {hasNative
            ? "Suivez vos demandes et recevez la réponse avec une alerte sonore, même application fermée."
            : instructions}
        </p>
      </div>
      <div className="install-prompt__actions">
        {hasNative ? (
          <button type="button" className="btn btn--primary btn--sm" onClick={() => void install()}>
            Installer
          </button>
        ) : null}
        <button type="button" className="install-prompt__later" onClick={snooze}>
          Plus tard
        </button>
        <button
          type="button"
          className="install-prompt__close"
          onClick={snooze}
          aria-label="Fermer l'invite d'installation"
        >
          <CloseIcon width={16} height={16} />
        </button>
      </div>
    </aside>
  );
}
