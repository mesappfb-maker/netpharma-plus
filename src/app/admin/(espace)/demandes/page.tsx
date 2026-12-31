import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRightIcon, InboxIcon, PhotoIcon } from "@/components/icons";
import {
  countRequestArticles,
  formatDateTimeFr,
  formatPhoneDisplay,
  summarizeRequestItems,
} from "@/lib/site/requests";
import { listRequests } from "@/lib/site/store";
import type { RequestStatus } from "@/lib/site/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Demandes" };

const STATUS_LABEL: Record<RequestStatus, string> = {
  nouvelle: "Nouvelle",
  repondue: "Répondue",
  traitee: "Traitée",
};

const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "Toutes" },
  { value: "nouvelle", label: "Nouvelles" },
  { value: "repondue", label: "Répondues" },
  { value: "traitee", label: "Traitées" },
];

export default async function AdminDemandesPage({
  searchParams,
}: {
  searchParams: Promise<{ statut?: string }>;
}) {
  const params = await searchParams;
  const requests = await listRequests();
  const activeStatus = FILTERS.some((filter) => filter.value === params.statut)
    ? (params.statut ?? "")
    : "";
  const counts: Record<string, number> = {
    "": requests.length,
    nouvelle: requests.filter((record) => record.status === "nouvelle").length,
    repondue: requests.filter((record) => record.status === "repondue").length,
    traitee: requests.filter((record) => record.status === "traitee").length,
  };
  const visible = activeStatus
    ? requests.filter((record) => record.status === activeStatus)
    : requests;

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Suivi client</p>
          <h1>Demandes</h1>
          <p className="admin-head__text">
            Chaque demande reçoit une réponse privée, visible uniquement dans le suivi du client et
            envoyée en notification s&apos;il a activé les alertes.
          </p>
        </div>
      </header>

      <nav className="chips admin-chips" aria-label="Filtrer les demandes par statut">
        {FILTERS.map((filter) => {
          const isActive = activeStatus === filter.value;
          const href = filter.value ? `/admin/demandes?statut=${filter.value}` : "/admin/demandes";
          return (
            <Link
              key={filter.value || "toutes"}
              href={href}
              className={`chip${isActive ? " chip--active" : ""}`}
              aria-current={isActive ? "page" : undefined}
            >
              {filter.label}
              <span className="chip__count">{counts[filter.value] ?? 0}</span>
            </Link>
          );
        })}
      </nav>

      <section className="admin-panel">
        {visible.length > 0 ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Suivi</th>
                  <th scope="col">Reçue le</th>
                  <th scope="col">Client</th>
                  <th scope="col">Produit</th>
                  <th scope="col">Ordonnance</th>
                  <th scope="col">Statut</th>
                  <th scope="col">
                    <span className="visually-hidden">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((record) => (
                  <tr key={record.id}>
                    <td className="mono">{record.pickupNo}</td>
                    <td>{formatDateTimeFr(record.createdAt)}</td>
                    <td>
                      {record.name}
                      <span className="admin-table__sub">{formatPhoneDisplay(record.phone)}</span>
                    </td>
                    <td>
                      {summarizeRequestItems(record.items)}
                      <span className="admin-table__sub">
                        {countRequestArticles(record.items)} article
                        {countRequestArticles(record.items) > 1 ? "s" : ""}
                      </span>
                    </td>
                    <td>
                      {record.hasPrescriptionPhoto ? (
                        <span className="badge badge--rx">
                          <PhotoIcon width={13} height={13} />
                          Photo jointe
                        </span>
                      ) : record.requiresPrescription ? (
                        <span className="admin-table__sub">Exigée (absente)</span>
                      ) : (
                        <span className="admin-table__sub">—</span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`pill ${record.status === "nouvelle" ? "pill--wait" : "pill--ok"}`}
                      >
                        {STATUS_LABEL[record.status]}
                      </span>
                    </td>
                    <td>
                      <Link
                        href={`/admin/demandes/${record.id}`}
                        className="text-link"
                        aria-label={`Ouvrir la demande ${record.pickupNo}`}
                      >
                        Ouvrir
                        <ArrowRightIcon width={15} height={15} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state empty-state--compact">
            <InboxIcon width={24} height={24} />
            <h2>Aucune demande dans cette vue</h2>
            <p>
              {activeStatus
                ? "Changez de filtre pour voir les autres demandes."
                : "Les demandes envoyées depuis le site apparaîtront ici."}
            </p>
          </div>
        )}
      </section>
    </>
  );
}
