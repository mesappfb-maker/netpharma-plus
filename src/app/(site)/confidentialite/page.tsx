import type { Metadata } from "next";
import Link from "next/link";
import { SITE_CONFIG } from "@/lib/site/brand";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Politique de confidentialité",
  description: `Comment la pharmacie ${SITE_CONFIG.pharmacyName} traite vos données de demande de prix, vos photos d'ordonnance et vos notifications.`,
};

export default async function ConfidentialitePage() {
  const data = await readSiteData();
  const { settings } = data;

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Confidentialité</p>
          <h1>Politique de confidentialité</h1>
          <p className="page-hero__text">
            Ce site ne vend rien en ligne et n&apos;affiche aucun prix. Il sert uniquement à
            recevoir votre demande et à vous transmettre la réponse de la pharmacie.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container container--narrow prose">
          <h2>1. Responsable du traitement</h2>
          <p>
            Les demandes envoyées depuis ce site sont traitées par {settings.pharmacyName}
            {settings.address ? `, ${settings.address}` : ""}. Pour toute question sur vos
            données, utilisez la page <Link href="/contact">Contact</Link>
            {settings.email ? (
              <>
                {" "}
                ou écrivez à <a href={`mailto:${settings.email}`}>{settings.email}</a>
              </>
            ) : null}
            .
          </p>

          <h2>2. Données collectées lors d&apos;une demande</h2>
          <ul>
            <li>votre nom et votre numéro de téléphone ;</li>
            <li>le produit, la quantité et votre message éventuel ;</li>
            <li>
              lorsque le produit l&apos;exige, la photo de votre ordonnance ;
            </li>
            <li>
              si vous choisissez de partager votre position, vos coordonnées GPS (uniquement
              pour estimer la distance et organiser une livraison) ;
            </li>
            <li>la date et l&apos;heure de la demande, ainsi qu&apos;un numéro de suivi ;</li>
            <li>
              si vous créez un compte client facultatif, votre nom, votre téléphone, votre
              e-mail éventuel et un mot de passe conservé uniquement sous forme d&apos;empreinte
              chiffrée (jamais en clair).
            </li>
          </ul>
          <p>
            Le compte client est entièrement facultatif : vous pouvez envoyer une demande sans
            compte. Le compte sert uniquement à retrouver vos demandes et les réponses de la
            pharmacie dans un même espace personnel.
          </p>
          <p>
            Le partage de position est toujours facultatif : il n&apos;est demandé qu&apos;après
            votre accord explicite et vous pouvez envoyer votre demande sans le faire.
          </p>
          <p>
            Un identifiant technique aléatoire est également créé pour permettre le suivi de votre
            demande depuis ce téléphone.
          </p>

          <h2>3. Finalité</h2>
          <p>
            Ces données servent exclusivement à répondre à votre demande : établir le prix,
            vérifier l&apos;ordonnance lorsque cela est requis, vous communiquer la réponse et
            organiser le retrait au comptoir ou la livraison. Elles ne sont ni vendues, ni
            utilisées à des fins publicitaires, ni communiquées à des tiers.
          </p>

          <h2>4. Aucun prix public</h2>
          <p>
            Les prix et les réponses de la pharmacie ne sont jamais publiés sur le site. Ils
            s&apos;affichent uniquement dans votre suivi personnel, protégé par une clé secrète
            conservée sur votre appareil, ou après vérification de votre numéro de suivi et de
            votre téléphone.
          </p>

          <h2>5. Photo d&apos;ordonnance</h2>
          <p>
            La photo d&apos;ordonnance est stockée de façon privée. Elle n&apos;est consultée que
            par la pharmacie dans son espace de gestion et n&apos;est jamais accessible
            publiquement. Elle est supprimée automatiquement en même temps que la demande, au
            bout de 15 jours.
          </p>

          <h2>6. Durée de conservation</h2>
          <p>
            Les demandes, leurs réponses, les photos d&apos;ordonnance et les abonnements aux
            notifications sont supprimés automatiquement <strong>15 jours</strong> après leur
            création. Vous pouvez aussi retirer une demande de votre suivi à tout moment depuis
            la page <Link href="/suivi">Suivi</Link>.
          </p>

          <h2>7. Notifications et application</h2>
          <p>
            Si vous installez l&apos;application et activez les alertes, votre navigateur crée un
            abonnement technique (adresse de service de notification et clés de chiffrement)
            enregistré pour vos demandes en cours. Il sert uniquement à vous prévenir
            lorsqu&apos;une réponse est disponible. Vous pouvez refuser ou désactiver les
            notifications à tout moment dans les réglages de votre téléphone ; l&apos;abonnement
            expire automatiquement avec la demande.
          </p>

          <h2>8. Stockage local</h2>
          <p>
            Votre appareil conserve localement la liste de vos demandes (numéro de suivi, clé
            d&apos;accès, produit) pour vous permettre de revenir sur votre suivi. Ces
            informations ne quittent pas votre appareil et peuvent être effacées en retirant
            vos demandes ou en vidant les données du site.
          </p>

          <h2>9. Sécurité</h2>
          <p>
            Les échanges avec le site sont chiffrés (HTTPS). Les réponses et les données de
            suivi ne sont accessibles qu&apos;avec la clé secrète de votre appareil ou
            l&apos;association de votre numéro de suivi et de votre téléphone. L&apos;espace de
            gestion de la pharmacie est protégé par un mot de passe.
          </p>

          <h2>10. Vos droits</h2>
          <p>
            Vous pouvez demander l&apos;accès, la rectification ou la suppression de vos données
            en contactant la pharmacie via la page <Link href="/contact">Contact</Link>. Si vous
            avez créé un compte client, vous pouvez modifier vos informations ou supprimer
            définitivement votre compte à tout moment depuis la page{" "}
            <Link href="/mon-compte">Mon compte</Link>. La suppression automatique des demandes
            intervient au plus tard 15 jours après leur envoi.
          </p>
        </div>
      </section>
    </>
  );
}
