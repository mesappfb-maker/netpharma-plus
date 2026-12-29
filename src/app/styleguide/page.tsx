import type { Metadata } from "next";
import { Button, ButtonLink } from "@/components/Button";
import { Field } from "@/components/Field";
import { Footer } from "@/components/Footer";
import { HeartIcon, ShieldCheckIcon } from "@/components/icons";
import {
  InteractiveFieldDemo,
  LoadingButtonDemo,
  MobileMenuShowcase,
  ProductShowcase,
} from "./Showcase";

export const metadata: Metadata = {
  title: "Guide de style",
  description: "Tokens, typographie, boutons, champs, cartes produit, en-tête, menu mobile et pied de page.",
  robots: { index: false, follow: false },
};

const SWATCHES = [
  { token: "--brand-900", hex: "#06291f", label: "Vert profond (titres accents, pied de page)" },
  { token: "--brand-700", hex: "#0e5c45", label: "Accent unique (boutons, liens, focus)" },
  { token: "--brand-100", hex: "#e3f0eb", label: "Fond teinté doux, badges" },
  { token: "--bg", hex: "#f7f9f8", label: "Fond général de page" },
  { token: "--surface", hex: "#ffffff", label: "Surfaces et cartes" },
  { token: "--ink", hex: "#14211c", label: "Texte principal (contraste élevé)" },
  { token: "--muted", hex: "#51625b", label: "Texte secondaire (conforme AA)" },
  { token: "--line", hex: "#dce5e1", label: "Bordures discrètes" },
] as const;

export default function StyleguidePage() {
  return (
    <>
      <section className="section" style={{ paddingBottom: "1rem" }}>
        <div className="container">
          <span className="badge">Étape 1 — Fondations et design</span>
          <h1 style={{ marginTop: "0.75rem" }}>Guide de style</h1>
          <p style={{ maxWidth: "46rem", color: "var(--muted)" }}>
            Tokens repris de la section 4 du cahier des charges, polices Catamaran et Poppins
            auto-hébergées via <code>next/font</code>, fond clair et un seul accent vert profond. Aucun
            prix n&apos;apparaît dans les composants produits : le bouton « Demander le prix » le remplace.
          </p>
        </div>
      </section>

      <div className="container">
        <section className="sg-section" aria-labelledby="sg-couleurs">
          <div className="sg-section-head">
            <h2 id="sg-couleurs">1. Palette et tokens CSS</h2>
            <p>Couleurs d&apos;interface et rayons/bordures définis dans <code>src/app/globals.css</code>.</p>
          </div>
          <div className="swatches">
            {SWATCHES.map((swatch) => (
              <div className="swatch" key={swatch.token}>
                <div
                  className="swatch__chip"
                  style={{ background: swatch.hex, borderBottom: "1px solid var(--line)" }}
                />
                <div className="swatch__meta">
                  <strong>{swatch.token}</strong>
                  <code>{swatch.hex}</code>
                  <p style={{ margin: "0.35rem 0 0", fontSize: "0.78rem", color: "var(--muted)" }}>
                    {swatch.label}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="sg-section" aria-labelledby="sg-typo">
          <div className="sg-section-head">
            <h2 id="sg-typo">2. Typographie</h2>
            <p>Titres en Catamaran (graisse 700/800), texte courant en Poppins (400/500/600).</p>
          </div>
          <div className="sg-panel">
            <span className="badge">Badge d&apos;information</span>{" "}
            <span className="badge badge--neutral">Disponible</span>{" "}
            <span className="badge badge--out">Indisponible</span>
            <h1 style={{ marginTop: "1rem" }}>Titre de niveau 1 — h1</h1>
            <h2>Titre de niveau 2 — h2</h2>
            <h3 style={{ fontSize: "1.25rem" }}>Titre de niveau 3 — h3</h3>
            <p>
              Texte courant en Poppins : parapharmacie, cosmétique, diagnostic et premiers secours. Les
              liens dans un texte sont toujours soulignés et restent <a href="#sg-typo">faciles à repérer</a>.
            </p>
            <p className="price-ask">
              Texte d&apos;appoint (classe .price-ask) : Prix communiqué en privé, uniquement à vous.
            </p>
          </div>
        </section>

        <section className="sg-section" aria-labelledby="sg-boutons">
          <div className="sg-section-head">
            <h2 id="sg-boutons">3. Button et ButtonLink</h2>
            <p>
              Variantes <code>primary</code> et <code>ghost</code> (plein et contour), tailles, pleine largeur,
              désactivé et chargement. Survolez ou utilisez la touche Tab pour vérifier les états.
            </p>
          </div>

          <div className="sg-block">
            <h3>Variantes et tailles</h3>
            <div className="sg-row">
              <Button variant="primary">Action principale</Button>
              <Button variant="ghost">Action secondaire</Button>
              <Button variant="primary" size="sm">
                Petit bouton
              </Button>
              <Button variant="ghost" size="sm">
                Petit contour
              </Button>
              <ButtonLink href="#sg-boutons" variant="primary">
                Lien bouton (next/link)
              </ButtonLink>
              <ButtonLink href="#sg-boutons" variant="ghost">
                Lien contour
              </ButtonLink>
            </div>
          </div>

          <div className="sg-block">
            <h3>États désactivé, chargement et pleine largeur</h3>
            <div className="sg-row">
              <Button variant="primary" disabled>
                Désactivé (primaire)
              </Button>
              <Button variant="ghost" disabled>
                Désactivé (contour)
              </Button>
              <LoadingButtonDemo />
            </div>
            <div style={{ maxWidth: "22rem", marginTop: "1rem", display: "grid", gap: "0.6rem" }}>
              <Button variant="primary" fullWidth>
                Bouton pleine largeur (fullWidth)
              </Button>
              <Button variant="ghost" fullWidth>
                Contour pleine largeur
              </Button>
            </div>
          </div>
        </section>

        <section className="sg-section" aria-labelledby="sg-champs">
          <div className="sg-section-head">
            <h2 id="sg-champs">4. Field (champs de formulaire)</h2>
            <p>
              Étiquette toujours visible associée par <code>htmlFor</code>, texte d&apos;aide et erreur reliés
              par <code>aria-describedby</code>, <code>aria-invalid</code> et validation Zod.
            </p>
          </div>

          <div className="sg-block">
            <h3>États statiques</h3>
            <div className="sg-grid-3">
              <Field
                id="sg-static-normal"
                name="demo_normal"
                label="Champ normal (avec aide)"
                placeholder="Exemple de saisie"
                hint="Texte d'aide lisible sous le champ."
              />
              <Field
                id="sg-static-error"
                name="demo_error"
                label="Champ en erreur"
                defaultValue="123"
                error="Saisissez un numéro congolais valide, par exemple 081 234 5678."
                required
              />
              <Field
                kind="select"
                id="sg-static-select"
                name="demo_select"
                label="Liste déroulante (select)"
                defaultValue="order"
                hint="Sélecteur natif, confortable sur téléphone."
                options={[
                  { value: "order", label: "Commande" },
                  { value: "prescription", label: "Ordonnance" },
                  { value: "info", label: "Information" },
                ]}
              />
            </div>
          </div>

          <div className="sg-panel">
            <h3>Formulaire interactif (validation Zod)</h3>
            <InteractiveFieldDemo />
          </div>
        </section>

        <section className="sg-section" id="produits" aria-labelledby="sg-produits">
          <div className="sg-section-head">
            <h2 id="sg-produits">5. ProductCard (sans aucun prix)</h2>
            <p>
              Grille <code>.grid-products</code> : 2 colonnes sur téléphone, 3 dès 768 px, 4 dès 1100 px.
              Bouton favori de 44×44 px avec <code>aria-pressed</code>, badge de disponibilité et bouton
              « Demander le prix ». Les 3 objets ci-dessous illustrent uniquement les états de la carte.
            </p>
          </div>
          <ProductShowcase />
        </section>

        <section className="sg-section" aria-labelledby="sg-promesses">
          <div className="sg-section-head">
            <h2 id="sg-promesses">6. Blocs d&apos;engagement et icônes</h2>
            <p>Grille <code>.promises</code> de la section 4, icônes SVG sobres (aucun emoji).</p>
          </div>
          <div className="promises">
            <div className="promise-item">
              <span className="promise-item__icon" aria-hidden="true">
                <ShieldCheckIcon />
              </span>
              <h3>Confidentialité</h3>
              <p>Icône linéaire dans une pastille <code>--brand-100</code>.</p>
            </div>
            <div className="promise-item">
              <span className="promise-item__icon" aria-hidden="true">
                <HeartIcon filled />
              </span>
              <h3>Favori actif</h3>
              <p>Le bouton cœur change de fond et remplit le contour quand <code>aria-pressed=true</code>.</p>
            </div>
          </div>
        </section>

        <section className="sg-section" aria-labelledby="sg-menu">
          <div className="sg-section-head">
            <h2 id="sg-menu">7. Menu mobile (tiroir modal et panneau)</h2>
            <p>
              Sur téléphone (&lt; 1024 px), le bouton « Menu » de l&apos;en-tête ouvre ce même tiroir.
              L&apos;aperçu ci-dessous montre le panneau à largeur fixe.
            </p>
          </div>
          <MobileMenuShowcase />
        </section>

        <section className="sg-section" aria-labelledby="sg-header-footer">
          <div className="sg-section-head">
            <h2 id="sg-header-footer">8. Header et Footer (présents sur toutes les pages)</h2>
            <p>
              L&apos;en-tête collant visible en haut de cette page et le pied de page vert profond en bas
              sont les vrais composants <code>Header</code> et <code>Footer</code>, montés dans{" "}
              <code>layout.tsx</code>. Aperçu supplémentaire du pied de page :
            </p>
          </div>
          <Footer />
        </section>

        <section className="sg-section" aria-labelledby="sg-hero">
          <div className="sg-section-head">
            <h2 id="sg-hero">9. Bloc Hero CSS de la section 4</h2>
            <p>
              Classes <code>.hero</code>, <code>.hero__content</code> de la section 4. La scène 3D
              React Three Fiber sera ajoutée à l&apos;étape 7, avec image de repli si WebGL est absent ou si
              l&apos;utilisateur préfère réduire les animations.
            </p>
          </div>
          <div className="hero" style={{ minHeight: "52svh", borderRadius: "var(--radius)" }}>
            <div className="hero__content" style={{ margin: "1.5rem" }}>
              <span className="badge">Premiers secours et diagnostic</span>
              <h2 style={{ marginTop: "0.75rem" }}>Retrouvez le matériel essentiel en un geste.</h2>
              <p>Vérifiez la disponibilité avant de vous déplacer auprès de la pharmacie.</p>
              <div className="hero__actions">
                <ButtonLink href="#produits" variant="primary">
                  Voir les produits
                </ButtonLink>
                <ButtonLink href="#sg-champs" variant="ghost">
                  Envoyer mon ordonnance
                </ButtonLink>
              </div>
            </div>
          </div>
        </section>

        <div style={{ height: "3rem" }} />
      </div>
    </>
  );
}
