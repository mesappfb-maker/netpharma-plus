import type { Metadata } from "next";
import Link from "next/link";
import { SuiviClient } from "@/components/SuiviClient";
import { BellIcon, ClockIcon, LockIcon, RefreshIcon } from "@/components/icons";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mon tableau de bord",
  description:
    "Vos demandes, les réponses privées de la pharmacie et les alertes sonores, réunis au même endroit. Aucun compte à créer.",
};

export default async function SuiviPage() {
  const data = await readSiteData();

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Espace personnel</p>
          <h1>Mon tableau de bord</h1>
          <p className="page-hero__text">
            Vos demandes, les réponses de la pharmacie et les alertes, réunis au même endroit.
            Aucun compte à créer : votre tableau de bord est lié à cet appareil. Installez
            l&apos;application et activez les alertes pour recevoir un son et une notification dès
            qu&apos;une réponse arrive.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container suivi-layout">
          <SuiviClient pharmacyName={data.settings.pharmacyName} />

          <aside className="demande-aside" aria-label="Aide sur le suivi">
            <div className="aside-card">
              <h2>Recevoir la réponse en temps réel</h2>
              <ol className="aside-steps">
                <li>
                  <span>1</span>
                  <p>
                    Depuis cette page, touchez <strong>« Installer l&apos;application »</strong>{" "}
                    et confirmez l&apos;installation sur votre téléphone.
                  </p>
                </li>
                <li>
                  <span>2</span>
                  <p>
                    Touchez <strong>« Activer les alertes »</strong> puis autorisez les
                    notifications.
                  </p>
                </li>
                <li>
                  <span>3</span>
                  <p>
                    Dès que la pharmacie répond, un son retentit et une notification s&apos;affiche
                    — même si l&apos;application est fermée.
                  </p>
                </li>
              </ol>
            </div>

            <div className="aside-card">
              <h2>Bon à savoir</h2>
              <ul className="aside-list">
                <li>
                  <BellIcon width={16} height={16} />
                  <span>
                    Sur iPhone, l&apos;application doit d&apos;abord être ajoutée à
                    l&apos;écran d&apos;accueil (Partager → « Sur l&apos;écran d&apos;accueil »)
                    pour recevoir les alertes.
                  </span>
                </li>
                <li>
                  <RefreshIcon width={16} height={16} />
                  <span>
                    Le suivi se met à jour en direct : la réponse s&apos;affiche ici dès que la
                    pharmacie l&apos;envoie, sans recharger la page.
                  </span>
                </li>
                <li>
                  <LockIcon width={16} height={16} />
                  <span>
                    Seul ce téléphone conserve l&apos;accès à vos demandes. Sur un autre appareil,
                    utilisez votre numéro de suivi et votre téléphone pour les retrouver.
                  </span>
                </li>
                <li>
                  <ClockIcon width={16} height={16} />
                  <span>
                    Les demandes et les réponses sont supprimées automatiquement après 15 jours.
                  </span>
                </li>
              </ul>
              <p className="aside-note">
                Une question sans réponse ?{" "}
                <Link href="/contact">Contactez la pharmacie</Link> ou{" "}
                <Link href="/demande">envoyez une nouvelle demande</Link>.
              </p>
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}
