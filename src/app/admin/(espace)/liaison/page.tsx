import type { Metadata } from "next";
import { headers } from "next/headers";
import { LiaisonForm } from "@/app/admin/_components/LiaisonForm";
import { SITE_HOST } from "@/lib/site/brand";
import { readCatalogueMeta, readLiaison } from "@/lib/site/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Liaison NetPharma+" };

export default async function AdminLiaisonPage() {
  const [liaison, catalogue] = await Promise.all([readLiaison(), readCatalogueMeta()]);
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? SITE_HOST;
  const isLocal = host.startsWith("127.0.0.1") || host.startsWith("localhost");
  const proto = requestHeaders.get("x-forwarded-proto") ?? (isLocal ? "http" : "https");
  const baseUrl = `${proto}://${host}`;

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Temps réel</p>
          <h1>Liaison NetPharma+</h1>
          <p className="admin-head__text">
            Reliez le site de la pharmacie à NetPharma+ : le catalogue de la branche alimente la
            boutique, les demandes des clients arrivent instantanément dans l&apos;application et
            déclenchent la cloche, et vos réponses mettent à jour l&apos;onglet Suivi du client
            sans rechargement.
          </p>
        </div>
      </header>

      <section className="admin-panel">
        <LiaisonForm
          configured={Boolean(liaison)}
          configuredAt={liaison?.createdAt ?? null}
          baseUrl={baseUrl}
          catalogue={catalogue}
        />
      </section>
    </>
  );
}
