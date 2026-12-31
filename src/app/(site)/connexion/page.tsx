import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/account/LoginForm";
import { ButtonLink } from "@/components/Button";
import { InboxIcon, LockIcon, ShieldCheckIcon } from "@/components/icons";
import { getCurrentClient } from "@/lib/site/clientAuth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Se connecter",
  description:
    "Connectez-vous à votre compte client pour retrouver vos demandes et les réponses de la pharmacie. La demande de prix reste possible sans compte.",
};

export default async function ConnexionPage() {
  const client = await getCurrentClient();
  if (client) redirect("/mon-compte");

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Mon compte</p>
          <h1>Se connecter</h1>
          <p className="page-hero__text">
            Accédez à vos demandes et aux réponses de la pharmacie avec votre numéro de
            téléphone et votre mot de passe.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container demande-layout">
          <div>
            <div className="form-card">
              <LoginForm />
            </div>
          </div>

          <aside className="demande-aside" aria-label="Informations sur le compte">
            <div className="aside-card">
              <h2>Pas encore de compte ?</h2>
              <ul className="aside-list">
                <li>
                  <InboxIcon width={16} height={16} />
                  <span>Vos demandes et les réponses de la pharmacie réunies au même endroit.</span>
                </li>
                <li>
                  <ShieldCheckIcon width={16} height={16} />
                  <span>Formulaire de demande prérempli avec vos informations.</span>
                </li>
              </ul>
              <ButtonLink href="/inscription" variant="ghost" size="sm" fullWidth>
                Créer un compte
              </ButtonLink>
            </div>

            <div className="aside-card">
              <h2>Sans compte</h2>
              <ul className="aside-list">
                <li>
                  <LockIcon width={16} height={16} />
                  <span>
                    Vous pouvez envoyer une demande de prix sans vous inscrire : le suivi se
                    fait avec votre numéro de suivi et votre téléphone.
                  </span>
                </li>
              </ul>
              <p className="aside-note">
                <Link href="/demande">Faire une demande sans compte</Link> — voir aussi la{" "}
                <Link href="/confidentialite">politique de confidentialité</Link>.
              </p>
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}
