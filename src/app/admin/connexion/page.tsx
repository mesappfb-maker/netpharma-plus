import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BrandLockup } from "@/components/Brand";
import {
  ArrowRightIcon,
  InboxIcon,
  LockIcon,
  PackageIcon,
  RefreshIcon,
  ShieldCheckIcon,
} from "@/components/icons";
import { adminAccountExists, isAdminAuthenticated } from "@/lib/site/auth";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";
import { readSiteData } from "@/lib/site/store";
import { LoginForm } from "../_components/LoginForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Connexion" };

const HIGHLIGHTS = [
  {
    icon: InboxIcon,
    title: "Demandes clients en direct",
    text: "Répondez en privé aux demandes de prix et suivez chaque dossier.",
  },
  {
    icon: PackageIcon,
    title: "Catalogue et page d'accueil",
    text: "Publiez vos produits, gérez les catégories et les mises en avant.",
  },
  {
    icon: RefreshIcon,
    title: "Liaison NetPharma+",
    text: "Le catalogue de la pharmacie se synchronise automatiquement.",
  },
] as const;

export default async function AdminLoginPage() {
  if (await isAdminAuthenticated()) {
    redirect("/admin");
  }
  const isSetup = !(await adminAccountExists());
  let settings = DEFAULT_SETTINGS;
  try {
    settings = (await readSiteData()).settings;
  } catch {
    // Repli sur l'identité par défaut si le stockage n'est pas joignable.
  }

  return (
    <main className="admin-login">
      <div className="admin-login__shell">
        <aside className="admin-login__aside">
          <Link href="/" className="admin-login__brand" aria-label={`${settings.pharmacyName} — Accueil`}>
            <BrandLockup
              pharmacyName={settings.pharmacyName}
              baseline={settings.baseline}
              variant="light"
            />
          </Link>

          <div className="admin-login__pitch">
            <p className="admin-login__kicker">
              <LockIcon width={13} height={13} />
              Espace de gestion sécurisé
            </p>
            <h2>Pilotez votre pharmacie en toute simplicité.</h2>
            <p className="admin-login__lead">
              Un seul espace, protégé par mot de passe, pour gérer le site et les demandes de vos
              clients.
            </p>
          </div>

          <ul className="admin-login__highlights">
            {HIGHLIGHTS.map(({ icon: Icon, title, text }) => (
              <li key={title}>
                <span className="admin-login__hico" aria-hidden="true">
                  <Icon width={18} height={18} />
                </span>
                <span>
                  <strong>{title}</strong>
                  <span>{text}</span>
                </span>
              </li>
            ))}
          </ul>

          <p className="admin-login__aside-foot">
            <ShieldCheckIcon width={15} height={15} />
            Aucun prix public · Données des clients protégées
          </p>
        </aside>

        <section className="admin-login__card" aria-labelledby="admin-login-title">
          <div className="admin-login__brand admin-login__brand--mobile">
            <BrandLockup
              pharmacyName={settings.pharmacyName}
              baseline={settings.baseline}
              className="brand-lockup--compact"
            />
          </div>
          <p className="eyebrow">{isSetup ? "Première utilisation" : "Espace de gestion"}</p>
          <h1 id="admin-login-title">
            {isSetup ? "Créer le mot de passe administrateur" : "Connexion"}
          </h1>
          <p className="admin-login__text">
            {isSetup
              ? "Choisissez un mot de passe solide (8 caractères minimum). Il protège les demandes des clients, leurs réponses et les photos d'ordonnance."
              : "Saisissez votre mot de passe pour accéder aux demandes, aux produits et au contenu du site."}
          </p>

          <LoginForm setup={isSetup} />

          <div className="admin-login__foot">
            <Link href="/" className="admin-login__back">
              <ArrowRightIcon width={15} height={15} />
              Retour au site
            </Link>
            {!isSetup ? (
              <span className="admin-login__hint">
                Mot de passe oublié ? Contactez l&apos;administrateur du site.
              </span>
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}
