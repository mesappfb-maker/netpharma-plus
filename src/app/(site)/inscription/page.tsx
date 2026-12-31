import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { RegisterForm } from "@/components/account/RegisterForm";
import { BellIcon, InboxIcon, LockIcon, ShieldCheckIcon } from "@/components/icons";
import { getCurrentClient } from "@/lib/site/clientAuth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Créer un compte",
  description:
    "Créez votre compte client facultatif pour retrouver vos demandes de prix et les réponses de la pharmacie dans un seul espace. Le formulaire de demande reste prérempli.",
};

export default async function InscriptionPage() {
  const client = await getCurrentClient();
  if (client) redirect("/mon-compte");

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Mon compte</p>
          <h1>Créer un compte</h1>
          <p className="page-hero__text">
            Un compte facultatif pour suivre vos demandes et retrouver les réponses de la
            pharmacie. Votre numéro de téléphone sert d&apos;identifiant ; l&apos;e-mail est
            facultatif. Vous pouvez aussi envoyer une demande sans compte.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container demande-layout">
          <div>
            <div className="form-card">
              <RegisterForm />
            </div>
          </div>

          <aside className="demande-aside" aria-label="Informations sur le compte">
            <div className="aside-card">
              <h2>À quoi sert le compte</h2>
              <ul className="aside-list">
                <li>
                  <InboxIcon width={16} height={16} />
                  <span>
                    Retrouver toutes vos demandes envoyées avec votre numéro de téléphone, en
                    un seul endroit.
                  </span>
                </li>
                <li>
                  <BellIcon width={16} height={16} />
                  <span>
                    Lire les réponses de la pharmacie directement dans votre espace, sans
                    ressaisir votre numéro de suivi.
                  </span>
                </li>
                <li>
                  <ShieldCheckIcon width={16} height={16} />
                  <span>
                    Le formulaire de demande est prérempli avec votre nom, votre téléphone et
                    votre e-mail.
                  </span>
                </li>
              </ul>
            </div>

            <div className="aside-card">
              <h2>Vos informations</h2>
              <ul className="aside-list">
                <li>
                  <LockIcon width={16} height={16} />
                  <span>
                    Nom, téléphone, e-mail facultatif. Le mot de passe n&apos;est jamais
                    conservé en clair : seule une empreinte chiffrée est enregistrée.
                  </span>
                </li>
              </ul>
              <p className="aside-note">
                Pour en savoir plus, consultez notre{" "}
                <Link href="/confidentialite">politique de confidentialité</Link>.
              </p>
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}
