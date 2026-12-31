import type { Metadata } from "next";
import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { DemandeForm } from "@/components/DemandeForm";
import { BellIcon, LockIcon, ShieldCheckIcon, StoreIcon } from "@/components/icons";
import { getCurrentClient } from "@/lib/site/clientAuth";
import { parseGeoPoint } from "@/lib/site/geo";
import { categoryById, getPublicProducts } from "@/lib/site/rules";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Faire une demande",
  description:
    "Composez votre sélection de produits et demandez leur prix : la pharmacie vous répond en privé dans votre suivi. Produit introuvable ? Décrivez-le. Photo d'ordonnance exigée pour les produits signalés.",
};

export default async function DemandePage({
  searchParams,
}: {
  searchParams: Promise<{ produit?: string }>;
}) {
  const params = await searchParams;
  const data = await readSiteData();
  const client = await getCurrentClient();
  const products = getPublicProducts(data).map((product) => ({
    slug: product.slug,
    name: product.name,
    categoryLabel: categoryById(data, product.categoryId)?.name ?? "Boutique",
    unit: product.unit,
    prescriptionRequired: product.prescriptionRequired,
  }));
  const defaultSlug =
    typeof params.produit === "string" && products.some((p) => p.slug === params.produit)
      ? params.produit
      : "";
  const pharmacyCoords = parseGeoPoint(data.settings.latitude, data.settings.longitude);

  return (
    <>
      <header className="page-hero">
        <div className="container">
          <p className="eyebrow">Demande privée</p>
          <h1>Faire ma demande de prix</h1>
          <p className="page-hero__text">
            Sélectionnez un ou plusieurs produits et leurs quantités, ou décrivez celui que vous
            recherchez. La pharmacie vous répond personnellement dans votre suivi — le prix
            n&apos;est jamais publié en ligne. Aucune inscription n&apos;est nécessaire : votre
            téléphone (obligatoire) et, si vous le souhaitez, votre e-mail Gmail.
          </p>
        </div>
      </header>

      <section className="section section--tight">
        <div className="container demande-layout">
          <div>
            <DemandeForm
              products={products}
              defaultSlug={defaultSlug}
              defaultName={client?.name ?? ""}
              defaultPhone={client?.phone ?? ""}
              defaultEmail={client?.email ?? ""}
              whatsapp={data.settings.whatsapp}
              pharmacyName={data.settings.pharmacyName}
              pharmacyCoords={pharmacyCoords}
            />
          </div>

          <aside className="demande-aside" aria-label="Informations pratiques">
            <div className="aside-card">
              <h2>Ce qui se passe ensuite</h2>
              <ol className="aside-steps">
                <li>
                  <span>1</span>
                  <p>
                    Vous recevez un <strong>numéro de suivi</strong> (ex. D-1041) à conserver.
                  </p>
                </li>
                <li>
                  <span>2</span>
                  <p>
                    La pharmacie examine votre demande et vous répond en privé : prix,
                    disponibilité et instructions de retrait ou de livraison.
                  </p>
                </li>
                <li>
                  <span>3</span>
                  <p>
                    Vous êtes prévenu par une <strong>alerte sonore</strong> et une notification
                    sur l&apos;application installée, et la réponse apparaît dans votre suivi.
                  </p>
                </li>
                <li>
                  <span>4</span>
                  <p>
                    Vous retirez et payez au comptoir en présentant votre numéro de suivi, ou
                    vous vous faites livrer : la livraison est possible.
                  </p>
                </li>
              </ol>
              <ButtonLink href="/suivi" variant="ghost" size="sm" fullWidth>
                <BellIcon width={16} height={16} />
                Ouvrir mon suivi
              </ButtonLink>
            </div>

            <div className="aside-card">
              <h2>Vos données</h2>
              <ul className="aside-list">
                <li>
                  <LockIcon width={16} height={16} />
                  <span>
                    Votre nom, votre téléphone et votre message ne sont jamais affichés
                    publiquement.
                  </span>
                </li>
                <li>
                  <ShieldCheckIcon width={16} height={16} />
                  <span>
                    La photo d&apos;ordonnance reste privée et est supprimée automatiquement après
                    15 jours.
                  </span>
                </li>
                <li>
                  <StoreIcon width={16} height={16} />
                  <span>Aucun paiement en ligne : tout se règle au comptoir ou à la livraison.</span>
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
