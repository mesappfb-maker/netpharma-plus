import type { Metadata } from "next";
import { CoordonneesForm } from "@/app/admin/_components/CoordonneesForm";
import { readSiteData } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Coordonnées" };

export default async function AdminCoordonneesPage() {
  const data = await readSiteData();

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">La pharmacie</p>
          <h1>Coordonnées</h1>
          <p className="admin-head__text">
            Ces informations alimentent l&apos;en-tête, le pied de page, la page contact et le
            bouton WhatsApp envoyé aux clients. Laissez un champ vide pour le masquer.
          </p>
        </div>
      </header>

      <section className="admin-panel">
        <CoordonneesForm settings={data.settings} />
      </section>
    </>
  );
}
