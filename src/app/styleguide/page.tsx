import type { Metadata } from "next";
import { Button, ButtonLink } from "@/components/Button";
import { Field } from "@/components/Field";
import { Footer } from "@/components/Footer";
import { DEFAULT_SETTINGS } from "@/lib/site/seed";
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
  { token: "--brand-900", hex: "#06291f", label: "Vert profond (bandeaux, pied de page, titres)" },
  { token: "--brand-700", hex: "#0e5c45", label: "Accent unique (boutons, liens, focus)" },
  { token: "--brand-100", hex: "#e3f0eb", label: "Pastille d'icône, fond teinté discret" },
  { token: "--bg", hex: "#f5f2e7", label: "Fond général ivoire" },
  { token: "--surface", hex: "#fffdf8", label: "Surfaces et cartes" },
  { token: "--ink", hex: "#14211c", label: "Texte principal (encre)" },
  { token: "--muted", hex: "#51625b", label: "Texte secondaire (conforme AA)" },
  { token: "--line", hex: "#d8d2c0", label: "Filets et bordures" },
] as const;

export default function StyleguidePage() {
  return (
    <>
      <section className="section" style={{ paddingBottom: "1rem" }}>
        <div className="container">
          <span className="badge">Guide de style</span>
          <h1 style={{ marginTop: "0.75rem" }}>Guide de style</h1>
          <p style={{ maxWidth: "46rem", color: "var(--muted)" }}>
            Fond ivoire, encre, un seul accent vert profond. Polices Instrument Serif (titres),
            Manrope (texte courant) et IBM Plex Mono (numéros de suivi, repères), auto-hébergées via{" "}
            <code>next/font</code>. Aucun prix n&apos;apparaît dans les composants produits : le bouton
            « Demander le prix » le remplace.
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
            <p>Titres en Instrument Serif (400), texte courant en Manrope (400/600/700), repères chiffrés en IBM Plex Mono.</p>
          </div>
          <div className="sg-panel">
            <span className="badge">Badge d&apos;information</span>{" "}
            <span className="pill pill--wait">En attente</span>{" "}
            <span className="pill pill--ok">Réponse reçue</span>
            <h1 style={{ marginTop: "1rem" }}>Titre de niveau 1 — h1</h1>
            <h2>Titre de niveau 2 — h2</h2>
            <h3 style={{ fontSize: "1.25rem" }}>Titre de niveau 3 — h3</h3>
            <p>
              Texte courant en Manrope : parapharmacie, cosmétique, diagnostic et premiers secours. Les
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
              Bouton favori de 44×44 px avec <code>aria-pressed</code>, mentions « Ordonnance requise »
              et « Exemple », lien « Demander le prix » vers <code>/demande?produit=…</code>. Aucun
              prix, aucune mention de rupture. Les 3 objets ci-dessous illustrent uniquement les états
              de la carte.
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
          <Footer settings={DEFAULT_SETTINGS} />
        </section>

        <section className="sg-section" aria-labelledby="sg-hero">
          <div className="sg-section-head">
            <h2 id="sg-hero">9. Bandeau ordonnance et page d&apos;accueil</h2>
            <p>
              La page d&apos;accueil utilise <code>.home-hero</code>, <code>.home-dept</code>,{" "}
              <code>.strip-promises</code>, <code>.steps-band</code>, <code>.rx-band</code> et{" "}
              <code>.pharma-band</code> ; la page <code>/shop-by-department</code> utilise{" "}
              <code>.dept-grid</code>. Aperçu du bandeau ordonnance :
            </p>
          </div>
          <div className="rx-band">
            <div className="rx-band__icon" aria-hidden="true">
              <ShieldCheckIcon width={28} height={28} />
            </div>
            <div className="rx-band__copy">
              <p className="eyebrow">Produits sur ordonnance</p>
              <h2>Certains produits ne partent jamais sans ordonnance</h2>
              <p>
                Photo exigée pour les produits signalés, conservée en privé et supprimée après 15
                jours. Les médicaments réglementés ne sont jamais publiés sur le site.
              </p>
            </div>
          </div>
        </section>

        <div style={{ height: "3rem" }} />
      </div>
    </>
  );
}
