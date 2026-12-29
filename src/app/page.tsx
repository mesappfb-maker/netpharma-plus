import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { ClockIcon, LockIcon, ShieldCheckIcon, StoreIcon } from "@/components/icons";

const PROMISES = [
  {
    icon: LockIcon,
    title: "Prix communiqués en privé",
    text: "Le prix ne s'affiche jamais publiquement. Demandez-le et recevez la réponse réservée à votre numéro.",
  },
  {
    icon: ClockIcon,
    title: "Réponse rapide en journée",
    text: "L'équipe de la pharmacie traite les demandes en heures d'ouverture et vous confirme la disponibilité.",
  },
  {
    icon: StoreIcon,
    title: "Retrait et paiement au comptoir",
    text: "Aucun paiement en ligne. Vous réglez au comptoir au moment du retrait de votre commande.",
  },
  {
    icon: ShieldCheckIcon,
    title: "Ordonnances confidentielles",
    text: "Les photos d'ordonnances sont stockées de façon privée et vues uniquement par le personnel autorisé.",
  },
] as const;

export default function HomePage() {
  return (
    <>
      <section className="hero">
        <div className="container">
          <div className="hero__content">
            <span className="badge">Parapharmacie, diagnostic et premiers secours</span>
            <h1 style={{ marginTop: "0.75rem" }}>Ma pharmacie</h1>
            <p>
              Les fondations visuelles sont en place. Consultez le guide de style pour voir chaque
              composant et tous ses états, sur ordinateur comme sur téléphone.
            </p>
            <div className="hero__actions">
              <ButtonLink href="/styleguide" variant="primary">
                Ouvrir le guide de style
              </ButtonLink>
              <ButtonLink href="/styleguide#produits" variant="ghost">
                Voir les produits
              </ButtonLink>
            </div>
          </div>
        </div>
      </section>

      <section className="section" aria-labelledby="promesses-titre">
        <div className="container">
          <h2 id="promesses-titre">Nos engagements</h2>
          <div className="promises">
            {PROMISES.map(({ icon: Icon, title, text }) => (
              <div className="promise-item" key={title}>
                <span className="promise-item__icon" aria-hidden="true">
                  <Icon />
                </span>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            ))}
          </div>
          <p style={{ marginTop: "1.5rem" }}>
            <Link href="/styleguide">Consulter la charte graphique et les composants</Link>
          </p>
        </div>
      </section>
    </>
  );
}
