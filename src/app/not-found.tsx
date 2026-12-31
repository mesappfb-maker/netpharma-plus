import Link from "next/link";
import { ButtonLink } from "@/components/Button";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import {
  ArrowRightIcon,
  BagIcon,
  CompassIcon,
  InboxIcon,
  MessageCircleIcon,
  SearchIcon,
  ShieldCheckIcon,
} from "@/components/icons";
import { getPublicCategories } from "@/lib/site/rules";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";
import { readSiteData } from "@/lib/site/store";

const QUICK_LINKS = [
  {
    href: "/boutique",
    label: "Boutique",
    text: "Parcourir tout le catalogue par rayon ou par recherche.",
    icon: BagIcon,
  },
  {
    href: "/shop-by-department",
    label: "Départements",
    text: "Retrouver un rayon précis en un coup d'œil.",
    icon: CompassIcon,
  },
  {
    href: "/demande",
    label: "Faire une demande",
    text: "Demander un prix ou la disponibilité d'un produit.",
    icon: InboxIcon,
  },
  {
    href: "/suivi",
    label: "Suivre ma demande",
    text: "Consulter la réponse de la pharmacie avec votre numéro.",
    icon: SearchIcon,
  },
] as const;

export default async function NotFound() {
  let settings = DEFAULT_SETTINGS;
  let categories: { name: string; slug: string }[] = [];
  try {
    const data = await readSiteData();
    settings = data.settings;
    categories = getPublicCategories(data).map((category) => ({
      name: category.name,
      slug: category.slug,
    }));
  } catch {
    // Repli sur l'identité par défaut si le stockage n'est pas joignable.
  }

  return (
    <>
      <a href="#contenu-principal" className="skip-link">
        Aller au contenu principal
      </a>
      <Header
        pharmacyName={settings.pharmacyName}
        baseline={settings.baseline}
        categories={categories.slice(0, 5)}
      />
      <main id="contenu-principal">
        <section className="nf">
          <div className="container nf__inner">
            <div className="nf__hero">
              <p className="nf__code" aria-hidden="true">
                4<span>0</span>4
              </p>
              <p className="eyebrow">Page introuvable</p>
              <h1>Cette page n&apos;existe pas ou plus.</h1>
              <p className="nf__text">
                Le lien que vous avez suivi est peut-être incomplet, ou le produit n&apos;est plus en
                ligne. Retrouvez les produits dans la boutique ou faites directement votre demande
                à la pharmacie : elle vous répond en privé.
              </p>
              <div className="nf__actions">
                <ButtonLink href="/" variant="primary">
                  Retour à l&apos;accueil
                </ButtonLink>
                <ButtonLink href="/boutique" variant="ghost">
                  Voir la boutique
                </ButtonLink>
                <ButtonLink href="/demande" variant="ghost">
                  <MessageCircleIcon width={17} height={17} />
                  Faire une demande
                </ButtonLink>
              </div>
              <p className="nf__trust">
                <ShieldCheckIcon width={15} height={15} />
                Aucun prix public : la pharmacie vous répond personnellement.
              </p>
            </div>

            <div className="nf__panel">
              <h2>Vous cherchez peut-être…</h2>
              <ul className="nf__links">
                {QUICK_LINKS.map(({ href, label, text, icon: Icon }) => (
                  <li key={href}>
                    <Link href={href} className="nf__link">
                      <span className="nf__link-ico" aria-hidden="true">
                        <Icon width={19} height={19} />
                      </span>
                      <span className="nf__link-body">
                        <strong>{label}</strong>
                        <span>{text}</span>
                      </span>
                      <ArrowRightIcon width={16} height={16} className="nf__link-arrow" />
                    </Link>
                  </li>
                ))}
              </ul>

              {categories.length > 0 ? (
                <div className="nf__cats">
                  <p className="nf__cats-title">Rayons populaires</p>
                  <div className="nf__chips">
                    {categories.slice(0, 7).map((category) => (
                      <Link
                        key={category.slug}
                        href={`/boutique?categorie=${category.slug}`}
                        className="nf__chip"
                      >
                        {category.name}
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </main>
      <Footer settings={settings} categories={categories.slice(0, 7)} />
    </>
  );
}
