import type { Metadata } from "next";
import Link from "next/link";
import { ConfirmSubmit } from "@/app/admin/_components/ConfirmSubmit";
import { ProfileForm } from "@/components/account/ProfileForm";
import { ButtonLink } from "@/components/Button";
import { CheckIcon, ClockIcon, InboxIcon, RefreshIcon } from "@/components/icons";
import { requireClientPage } from "@/lib/site/clientAuth";
import { formatDateTimeFr, formatPhoneDisplay } from "@/lib/site/requests";
import { listClientRequests, readSiteData } from "@/lib/site/store";
import type { RequestStatus } from "@/lib/site/types";
import { deleteAccountAction, logoutAction } from "./actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mon compte",
  description:
    "Votre espace client : vos demandes de prix, les réponses de la pharmacie et vos informations.",
};

const STATUS_LABELS: Record<RequestStatus, { label: string; ok: boolean }> = {
  nouvelle: { label: "En attente de réponse", ok: false },
  repondue: { label: "Réponse envoyée", ok: true },
  traitee: { label: "Dossier clôturé", ok: true },
};

export default async function MonComptePage() {
  const client = await requireClientPage();
  const [data, requests] = await Promise.all([readSiteData(), listClientRequests(client.phone)]);
  const phoneDisplay = formatPhoneDisplay(client.phone);

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Mon compte</p>
          <h1>Bonjour, {client.name}</h1>
          <p className="page-hero__text">
            Retrouvez ici les demandes envoyées avec le numéro {phoneDisplay} et les réponses
            de {data.settings.pharmacyName}.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container demande-layout">
          <div className="account-requests">
            <h2 className="account-requests__title">
              Mes demandes <span className="account-requests__count">{requests.length}</span>
            </h2>

            {requests.length === 0 ? (
              <div className="form-card account-empty">
                <InboxIcon width={30} height={30} />
                <p>
                  <strong>Aucune demande pour le moment.</strong>
                </p>
                <p className="form-note">
                  Parcourez la boutique pour sélectionner des produits, ou décrivez celui que
                  vous recherchez. Les demandes envoyées avec votre numéro {phoneDisplay}
                  apparaîtront ici automatiquement.
                </p>
                <div className="account-empty__actions">
                  <ButtonLink href="/boutique" variant="primary" size="sm">
                    Parcourir la boutique
                  </ButtonLink>
                  <ButtonLink href="/demande" variant="ghost" size="sm">
                    Faire une demande
                  </ButtonLink>
                </div>
              </div>
            ) : (
              <div className="account-requests__list">
                {requests.map((item) => {
                  const status = STATUS_LABELS[item.status];
                  return (
                    <article key={item.id} className="suivi-card account-request">
                      <div className="suivi-card__head">
                        <div>
                          <p className="eyebrow">Demande</p>
                          <p className="suivi-card__no">{item.pickupNo}</p>
                        </div>
                        <span className={`pill ${status.ok ? "pill--ok" : "pill--wait"}`}>
                          {status.ok ? (
                            <CheckIcon width={14} height={14} />
                          ) : (
                            <ClockIcon width={14} height={14} />
                          )}
                          {status.label}
                        </span>
                      </div>

                      <ul className="suivi-card__items" aria-label="Produits demandés">
                        {item.items.map((line, index) => (
                          <li key={`${line.productSlug}-${index}`}>
                            <span className="suivi-card__item-name">
                              {line.productName}
                              {line.free ? <span className="badge">Demande libre</span> : null}
                            </span>
                            <span className="suivi-card__qty">× {line.quantity}</span>
                          </li>
                        ))}
                      </ul>

                      <p className="suivi-card__meta">
                        Envoyée le {formatDateTimeFr(item.createdAt)}
                      </p>

                      {item.reply ? (
                        <div className="suivi-card__reply">
                          <p className="eyebrow">Réponse de la pharmacie</p>
                          <p className="suivi-card__reply-text">{item.reply}</p>
                          {item.repliedAt ? (
                            <p className="suivi-card__meta">
                              Le {formatDateTimeFr(item.repliedAt)}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="suivi-card__waiting">
                          <RefreshIcon width={16} height={16} />
                          <span>
                            En attente de réponse de la pharmacie. Elle s&apos;affichera ici dès
                            son envoi.
                          </span>
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          <aside className="demande-aside" aria-label="Mon profil">
            <div className="aside-card">
              <h2>Mes informations</h2>
              <ProfileForm
                name={client.name}
                email={client.email}
                phoneDisplay={phoneDisplay}
              />
            </div>

            <div className="aside-card account-session">
              <h2>Session</h2>
              <form action={logoutAction}>
                <button type="submit" className="btn btn--ghost btn--sm btn--full">
                  Se déconnecter
                </button>
              </form>
              <p className="aside-note">
                Supprimer le compte efface vos informations de connexion. Vos demandes en cours
                restent consultables avec votre numéro de suivi pendant 15 jours.
              </p>
              <form action={deleteAccountAction}>
                <ConfirmSubmit message="Supprimer définitivement votre compte ? Vous ne pourrez plus vous connecter avec ce numéro.">
                  Supprimer mon compte
                </ConfirmSubmit>
              </form>
            </div>

            <div className="aside-card">
              <h2>Besoin d&apos;aide ?</h2>
              <p className="aside-note">
                Vérifiez le <Link href="/suivi">suivi de vos demandes</Link> ou consultez la{" "}
                <Link href="/confidentialite">politique de confidentialité</Link>.
              </p>
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}
