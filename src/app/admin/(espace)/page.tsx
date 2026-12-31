import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRightIcon, BellIcon, MapPinIcon, PackageIcon } from "@/components/icons";
import {
  countRequestArticles,
  formatDateTimeFr,
  formatPhoneDisplay,
  summarizeRequestItems,
} from "@/lib/site/requests";
import { getPublicCategories, getPublicProducts } from "@/lib/site/rules";
import { listRequests, readSiteData } from "@/lib/site/store";
import type { RequestStatus } from "@/lib/site/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Vue d'ensemble" };

const STATUS_LABEL: Record<RequestStatus, string> = {
  nouvelle: "Nouvelle",
  repondue: "Répondue",
  traitee: "Traitée",
};

export default async function AdminHomePage() {
  const [data, requests] = await Promise.all([readSiteData(), listRequests()]);
  const { settings } = data;
  const fresh = requests.filter((record) => record.status === "nouvelle");
  const answered = requests.filter((record) => record.status === "repondue");
  const treated = requests.filter((record) => record.status === "traitee");
  const publicProducts = getPublicProducts(data);
  const publicCategories = getPublicCategories(data);
  const latest = requests.slice(0, 5);

  const missing: { label: string }[] = [];
  if (!settings.phone) missing.push({ label: "téléphone" });
  if (!settings.whatsapp) missing.push({ label: "WhatsApp" });
  if (!settings.address) missing.push({ label: "adresse" });
  if (!settings.openingHours) missing.push({ label: "horaires" });
  if (!settings.itineraryUrl) missing.push({ label: "lien d'itinéraire" });

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="eyebrow">Espace de gestion</p>
          <h1>Vue d&apos;ensemble</h1>
          <p className="admin-head__text">
            Suivez les demandes des clients, répondez-leur en privé et tenez à jour le contenu du
            site.
          </p>
        </div>
        <div className="admin-head__actions">
          <Link href="/admin/demandes" className="text-link">
            Toutes les demandes
            <ArrowRightIcon width={16} height={16} />
          </Link>
        </div>
      </header>

      {missing.length > 0 ? (
        <div className="admin-flash admin-flash--warn" role="status">
          <MapPinIcon width={18} height={18} />
          <p>
            Coordonnées à compléter pour le site public : {missing.map((item) => item.label).join(", ")}.{" "}
            <Link href="/admin/coordonnees">Les renseigner maintenant</Link>
          </p>
        </div>
      ) : null}

      <div className="admin-cards">
        <Link href="/admin/demandes?statut=nouvelle" className="stat-card stat-card--accent">
          <span className="stat-card__label">Nouvelles demandes</span>
          <strong className="stat-card__value">{fresh.length}</strong>
          <span className="stat-card__hint">À traiter et à recevoir une réponse</span>
        </Link>
        <Link href="/admin/demandes?statut=repondue" className="stat-card">
          <span className="stat-card__label">Réponses envoyées</span>
          <strong className="stat-card__value">{answered.length}</strong>
          <span className="stat-card__hint">En attente de remise (comptoir ou livraison)</span>
        </Link>
        <Link href="/admin/demandes?statut=traitee" className="stat-card">
          <span className="stat-card__label">Traitées</span>
          <strong className="stat-card__value">{treated.length}</strong>
          <span className="stat-card__hint">Demandes clôturées</span>
        </Link>
        <Link href="/admin/produits" className="stat-card">
          <span className="stat-card__label">Produits publiés</span>
          <strong className="stat-card__value">
            {publicProducts.length}
            <span className="stat-card__sub">/{data.products.length}</span>
          </strong>
          <span className="stat-card__hint">
            {publicCategories.length} catégorie{publicCategories.length > 1 ? "s" : ""} active
            {publicCategories.length > 1 ? "s" : ""} sur le site
          </span>
        </Link>
      </div>

      <section className="admin-panel" aria-labelledby="admin-latest-titre">
        <div className="admin-panel__head">
          <h2 id="admin-latest-titre">Dernières demandes</h2>
          <p className="admin-panel__hint">
            Les demandes et leurs réponses sont supprimées automatiquement après 15 jours.
          </p>
        </div>
        {latest.length > 0 ? (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Suivi</th>
                  <th scope="col">Reçue le</th>
                  <th scope="col">Client</th>
                  <th scope="col">Produit</th>
                  <th scope="col">Statut</th>
                  <th scope="col">
                    <span className="visually-hidden">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {latest.map((record) => (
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
            <BellIcon width={24} height={24} />
            <h3>Aucune demande pour le moment</h3>
            <p>
              Dès qu&apos;un client envoie une demande depuis le site, elle apparaîtra ici avec
              son numéro de suivi.
            </p>
          </div>
        )}
      </section>

      <div className="admin-quick">
        <Link href="/admin/produits/nouveau" className="admin-quick__item">
          <PackageIcon width={18} height={18} />
          <span>
            <strong>Ajouter un produit</strong>
            Publiez un nouveau produit dans la boutique sans prix.
          </span>
          <ArrowRightIcon width={16} height={16} />
        </Link>
        <Link href="/admin/contenu" className="admin-quick__item">
          <BellIcon width={18} height={18} />
          <span>
            <strong>Modifier la page d&apos;accueil</strong>
            Textes, boutons principaux et sélection mise en avant.
          </span>
          <ArrowRightIcon width={16} height={16} />
        </Link>
        <Link href="/admin/coordonnees" className="admin-quick__item">
          <MapPinIcon width={18} height={18} />
          <span>
            <strong>Mettre à jour les coordonnées</strong>
            Téléphone, WhatsApp, adresse, horaires et itinéraire.
          </span>
          <ArrowRightIcon width={16} height={16} />
        </Link>
      </div>
    </>
  );
}
