import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandLockup } from "@/components/Brand";
import { adminAccountExists, isAdminAuthenticated } from "@/lib/site/auth";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";
import { LoginForm } from "../_components/LoginForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Connexion" };

export default async function AdminLoginPage() {
  if (await isAdminAuthenticated()) {
    redirect("/admin");
  }
  const isSetup = !(await adminAccountExists());

  return (
    <main className="admin-login">
      <div className="admin-login__card">
        <div className="admin-login__brand">
          <BrandLockup
            pharmacyName={DEFAULT_SETTINGS.pharmacyName}
            baseline={DEFAULT_SETTINGS.baseline}
            className="brand-lockup--compact"
          />
        </div>
        <p className="eyebrow">Espace de gestion</p>
        <h1>{isSetup ? "Créer le mot de passe administrateur" : "Connexion"}</h1>
        <p className="admin-login__text">
          {isSetup
            ? "Première utilisation : choisissez un mot de passe solide (8 caractères minimum). Il protège les demandes des clients, leurs réponses et les photos d'ordonnance."
            : "Saisissez votre mot de passe pour accéder aux demandes, aux produits et au contenu du site."}
        </p>
        <LoginForm setup={isSetup} />
        <p className="admin-login__back">
          <Link href="/">Retour au site</Link>
        </p>
      </div>
    </main>
  );
}
