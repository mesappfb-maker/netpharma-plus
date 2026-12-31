import type { Metadata } from "next";
import { PasswordForm } from "@/app/admin/_components/PasswordForm";
import { ADMIN_SESSION_TTL_SECONDS } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Mot de passe" };

const SESSION_DAYS = Math.round(ADMIN_SESSION_TTL_SECONDS / (24 * 60 * 60));

export default function AdminPasswordPage() {
  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Sécurité</p>
          <h1>Mot de passe administrateur</h1>
          <p className="admin-head__text">
            Protégez l&apos;accès aux demandes des clients, à leurs réponses et aux photos
            d&apos;ordonnance. La session reste ouverte {SESSION_DAYS} jours sur cet appareil.
          </p>
        </div>
      </header>

      <section className="admin-panel password-panel">
        <PasswordForm />
      </section>
    </>
  );
}
