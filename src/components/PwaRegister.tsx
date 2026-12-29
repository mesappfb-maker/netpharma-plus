"use client";

import { useEffect } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    __blfpInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      const register = () => {
        navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
          // l'application reste pleinement utilisable sans service worker
        });
      };
      if (document.readyState === "complete") register();
      else window.addEventListener("load", register, { once: true });
    }

    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      window.__blfpInstallPrompt = event as BeforeInstallPromptEvent;
      window.dispatchEvent(new Event("blfp-install-available"));
    };
    const handleInstalled = () => {
      window.__blfpInstallPrompt = null;
      window.dispatchEvent(new Event("blfp-install-available"));
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleInstalled);
    };
  }, []);

  return null;
}
