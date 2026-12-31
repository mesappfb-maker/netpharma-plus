import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { ArrowRightIcon } from "@/components/icons";

export const metadata: Metadata = {
  title: "Questions fréquentes",
  description:
    "Prix non affichés, demande privée, ordonnance, suivi et notifications : les réponses aux questions les plus fréquentes.",
};

const FAQ_ITEMS = [
  {
    question: "Pourquoi aucun prix n'est-il affiché sur le site ?",
    answer:
      "Les prix ne sont jamais publiés en ligne. Vous choisissez un produit, vous envoyez une demande, et la pharmacie vous communique le prix en privé dans votre suivi personnel.",
  },
  {
    question: "Comment demander le prix d'un produit ?",
    answer:
      "Ouvrez la fiche du produit et touchez « Demander le prix », ou passez par la page Demande. Indiquez la quantité, votre nom et votre téléphone : vous recevez un numéro de suivi (par exemple D-1041).",
  },
  {
    question: "Comment suis-je prévenu de la réponse de la pharmacie ?",
    answer:
      "La réponse apparaît dans votre suivi, sur la page Suivi de ce site. Pour être prévenu tout de suite, installez l'application puis activez les alertes : un son et une notification s'affichent dès que la pharmacie répond, même si l'application est fermée.",
  },
  {
    question: "Comment installer l'application sur mon téléphone ?",
    answer:
      "Depuis la page Suivi, touchez « Installer l'application » sur Android (ou le menu du navigateur → « Installer l'application »). Sur iPhone, ouvrez le site dans Safari, touchez Partager puis « Sur l'écran d'accueil ». L'application s'ouvre alors comme une application classique.",
  },
  {
    question: "Quels produits exigent une ordonnance ?",
    answer:
      "Les fiches portant la mention « Ordonnance requise » nécessitent la photo lisible de votre ordonnance pour envoyer la demande. La photo est conservée de façon privée, consultée uniquement par la pharmacie, et supprimée automatiquement après 15 jours.",
  },
  {
    question: "Pourquoi certains médicaments ne sont-ils pas sur le site ?",
    answer:
      "Les antibiotiques, psychotropes et autres médicaments à statut réglementé ne sont jamais publiés en ligne. Rendez-vous au comptoir ou contactez la pharmacie pour ces produits.",
  },
  {
    question: "Comment retirer, recevoir et payer mon produit ?",
    answer:
      "Aucun paiement n'est effectué sur le site. Une fois la réponse de la pharmacie reçue, présentez votre numéro de suivi au comptoir : le règlement et la remise du produit se font sur place. La livraison est possible : la pharmacie vous indique les modalités dans sa réponse.",
  },
  {
    question: "Ma demande a-t-elle disparu ?",
    answer:
      "Les demandes et leurs réponses sont supprimées automatiquement après 15 jours. Si vous changez de téléphone, retrouvez une demande avec votre numéro de suivi et votre numéro de téléphone depuis la page Suivi.",
  },
  {
    question: "Que faites-vous de mes données ?",
    answer:
      "Votre nom, votre téléphone et votre message servent uniquement à traiter votre demande. Ils ne sont jamais affichés publiquement ni utilisés à d'autres fins. Consultez la politique de confidentialité pour le détail.",
  },
];

export default function FaqPage() {
  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">FAQ</p>
          <h1>Questions fréquentes</h1>
          <p className="page-hero__text">
            Tout ce qu&apos;il faut savoir sur les demandes de prix, les ordonnances, le suivi et
            les notifications.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container container--narrow">
          <div className="faq-list">
            {FAQ_ITEMS.map((item) => (
              <details key={item.question} className="faq-item">
                <summary>{item.question}</summary>
                <p>{item.answer}</p>
              </details>
            ))}
          </div>

          <div className="faq-cta">
            <p>Vous ne trouvez pas votre réponse ?</p>
            <div className="faq-cta__actions">
              <ButtonLink href="/demande" variant="primary">
                Faire une demande
                <ArrowRightIcon width={16} height={16} />
              </ButtonLink>
              <ButtonLink href="/contact" variant="ghost">
                Nous contacter
              </ButtonLink>
            </div>
            <p className="aside-note">
              Voir aussi la <Link href="/confidentialite">politique de confidentialité</Link>.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
