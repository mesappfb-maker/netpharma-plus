import { ButtonLink } from "@/components/Button";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";

export default function NotFound() {
  return (
    <>
      <a href="#contenu-principal" className="skip-link">
        Aller au contenu principal
      </a>
      <Header
        pharmacyName={DEFAULT_SETTINGS.pharmacyName}
        baseline={DEFAULT_SETTINGS.baseline}
      />
      <main id="contenu-principal">
        <section className="notfound">
          <div className="container notfound__inner">
            <p className="eyebrow">Erreur 404</p>
            <h1>Cette page n&apos;existe pas ou plus.</h1>
            <p>
              Le lien que vous avez suivi est peut-être incomplet. Retrouvez les produits dans la
              boutique ou envoyez directement votre demande.
            </p>
            <div className="notfound__actions">
              <ButtonLink href="/" variant="primary">
                Retour à l&apos;accueil
              </ButtonLink>
              <ButtonLink href="/boutique" variant="ghost">
                Voir la boutique
              </ButtonLink>
            </div>
          </div>
        </section>
      </main>
      <Footer settings={DEFAULT_SETTINGS} />
    </>
  );
}
