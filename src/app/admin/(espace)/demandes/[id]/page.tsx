import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button, ButtonLink } from "@/components/Button";
import { ConfirmSubmit } from "@/app/admin/_components/ConfirmSubmit";
import { ReplyForm } from "@/app/admin/_components/ReplyForm";
import { markRequestStatusAction } from "@/app/admin/actions";
import {
  ArrowRightIcon,
  CheckIcon,
  ClockIcon,
  ExternalIcon,
  MapPinIcon,
  PhoneIcon,
  PhotoIcon,
  ShieldCheckIcon,
} from "@/components/icons";
import { formatDistanceKm, haversineKm, mapsPointUrl, parseGeoPoint } from "@/lib/site/geo";
import {
  buildGmailReplyUrl,
  buildWhatsAppUrl,
  countRequestArticles,
  formatDateTimeFr,
  formatPhoneDisplay,
  telephoneHref,
} from "@/lib/site/requests";
import { getRequest, readSiteData } from "@/lib/site/store";
import type { RequestStatus } from "@/lib/site/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Demande" };

const STATUS_LABEL: Record<RequestStatus, string> = {
  nouvelle: "Nouvelle",
  repondue: "Répondue",
  traitee: "Traitée",
};

export default async function AdminDemandeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const record = await getRequest(id);
  if (!record) {
    notFound();
  }
  const data = await readSiteData();
  const { settings } = data;
  const phoneHref = telephoneHref(record.phone);
  const clientWhatsApp = buildWhatsAppUrl(settings.whatsapp, record.pickupNo, settings.pharmacyName);
  const clientEmail = record.email ?? "";
  const gmailReplyUrl =
    clientEmail && record.reply
      ? buildGmailReplyUrl(clientEmail, record.pickupNo, record.reply, settings.pharmacyName)
      : null;
  const repliedAtLabel = record.repliedAt ? formatDateTimeFr(record.repliedAt) : undefined;
  const sharedPoint = record.location ?? null;
  const pharmacyPoint = parseGeoPoint(settings.latitude, settings.longitude);
  const distanceKm = sharedPoint && pharmacyPoint ? haversineKm(sharedPoint, pharmacyPoint) : null;

  return (
    <>
      <header className="admin-head">
        <div>
          <p className="admin-back">
            <Link href="/admin/demandes">
              <ArrowRightIcon width={15} height={15} className="icon-flip" />
              Toutes les demandes
            </Link>
          </p>
          <h1>
            Demande <span className="mono">{record.pickupNo}</span>
          </h1>
          <p className="admin-head__text">
            Reçue le {formatDateTimeFr(record.createdAt)} · Statut :{" "}
            <span className={`pill ${record.status === "nouvelle" ? "pill--wait" : "pill--ok"}`}>
              {STATUS_LABEL[record.status]}
            </span>
          </p>
        </div>
        {record.status !== "traitee" ? (
          <div className="admin-head__actions">
            <form action={markRequestStatusAction}>
              <input type="hidden" name="id" value={record.id} />
              <input type="hidden" name="status" value="traitee" />
              <Button type="submit" variant="ghost" size="sm">
                <CheckIcon width={16} height={16} />
                Marquer comme traitée
              </Button>
            </form>
          </div>
        ) : null}
      </header>

      <div className="admin-detail-grid">
        <section className="admin-panel" aria-labelledby="client-titre">
          <div className="admin-panel__head">
            <h2 id="client-titre">Client</h2>
          </div>
          <dl className="admin-facts">
            <div>
              <dt>Nom</dt>
              <dd>{record.name}</dd>
            </div>
            <div>
              <dt>
                <PhoneIcon width={15} height={15} />
                Téléphone
              </dt>
              <dd>
                {phoneHref ? <a href={phoneHref}>{formatPhoneDisplay(record.phone)}</a> : record.phone}
              </dd>
            </div>
            {clientWhatsApp ? (
              <div>
                <dt>WhatsApp</dt>
                <dd>
                  <a href={clientWhatsApp} target="_blank" rel="noopener noreferrer">
                    Ouvrir la conversation
                    <ExternalIcon width={14} height={14} />
                  </a>
                  <p className="admin-table__sub">
                    WhatsApp n&apos;est pas vérifiable automatiquement : ouvrir la conversation
                    indique si le numéro possède bien un compte.
                  </p>
                </dd>
              </div>
            ) : null}
            {sharedPoint ? (
              <div>
                <dt>
                  <MapPinIcon width={15} height={15} />
                  Position partagée (livraison)
                </dt>
                <dd>
                  <p>
                    <strong>
                      {distanceKm !== null
                        ? `À environ ${formatDistanceKm(distanceKm)} de la pharmacie`
                        : "Position partagée par le client"}
                    </strong>
                    {sharedPoint.accuracy ? ` (précision ± ${Math.round(sharedPoint.accuracy)} m)` : ""}
                  </p>
                  <a href={mapsPointUrl(sharedPoint)} target="_blank" rel="noopener noreferrer">
                    Voir sur Google Maps
                    <ExternalIcon width={14} height={14} />
                  </a>
                  {distanceKm === null ? (
                    <p className="admin-table__sub">
                      Renseignez les coordonnées GPS de la pharmacie dans « Coordonnées » pour
                      calculer la distance.
                    </p>
                  ) : null}
                </dd>
              </div>
            ) : null}
            {clientEmail ? (
              <div>
                <dt>E-mail (Gmail)</dt>
                <dd>
                  <a href={`mailto:${clientEmail}`}>{clientEmail}</a>
                </dd>
              </div>
            ) : null}
            <div>
              <dt>Message du client</dt>
              <dd>
                {record.note ? (
                  <p className="admin-quote">{record.note}</p>
                ) : (
                  <span className="admin-table__sub">Aucun message</span>
                )}
              </dd>
            </div>
          </dl>
        </section>

        <section className="admin-panel" aria-labelledby="produit-titre">
          <div className="admin-panel__head">
            <h2 id="produit-titre">
              Produit{record.items.length > 1 ? "s" : ""} demandé{record.items.length > 1 ? "s" : ""}
            </h2>
            <span className="pill">
              {countRequestArticles(record.items)} article
              {countRequestArticles(record.items) > 1 ? "s" : ""}
            </span>
          </div>
          <ul className="admin-items">
            {record.items.map((item, index) => (
              <li key={`${item.productId}-${index}`} className="admin-items__row">
                <div className="admin-items__info">
                  <p className="admin-items__name">
                    {item.productName}
                    {item.free ? <span className="badge">Demande libre</span> : null}
                    {item.requiresPrescription ? (
                      <span className="badge badge--rx">Ordonnance</span>
                    ) : null}
                  </p>
                  <p className="admin-items__meta">
                    {item.free ? "Produit introuvable décrit par le client" : `Référence : ${item.productSlug}`}
                  </p>
                </div>
                <span className="admin-items__qty">× {item.quantity}</span>
              </li>
            ))}
          </ul>
          <dl className="admin-facts">
            <div>
              <dt>Ordonnance</dt>
              <dd>
                {record.requiresPrescription ? (
                  record.hasPrescriptionPhoto ? (
                    <span className="pill pill--ok">Photo fournie</span>
                  ) : (
                    <span className="pill pill--wait">Exigée — absente</span>
                  )
                ) : (
                  <span className="admin-table__sub">Non requise</span>
                )}
              </dd>
            </div>
          </dl>
          <p className="admin-note">
            <ShieldCheckIcon width={15} height={15} />
            Les demandes et les photos d&apos;ordonnance sont supprimées automatiquement 15 jours
            après leur réception. Ne diffusez pas l&apos;ordonnance.
          </p>
        </section>
      </div>

      {record.hasPrescriptionPhoto ? (
        <section className="admin-panel" aria-labelledby="ordonnance-titre">
          <div className="admin-panel__head">
            <h2 id="ordonnance-titre">
              <PhotoIcon width={18} height={18} />
              Photo d&apos;ordonnance
            </h2>
            <p className="admin-panel__hint">
              Document privé, visible uniquement dans cet espace de gestion.
            </p>
          </div>
          <a
            href={`/admin/ordonnance/${record.id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="admin-rx-link"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/admin/ordonnance/${record.id}`}
              alt={`Ordonnance jointe à la demande ${record.pickupNo}`}
              className="admin-rx-photo"
            />
            <span className="text-link">
              Ouvrir en grand
              <ExternalIcon width={15} height={15} />
            </span>
          </a>
        </section>
      ) : null}

      <ReplyForm
        requestId={record.id}
        initialReply={record.reply ?? ""}
        repliedAtLabel={repliedAtLabel}
        alreadyTreated={record.status === "traitee"}
      />

      {gmailReplyUrl ? (
        <section className="admin-panel" aria-labelledby="gmail-titre">
          <div className="admin-panel__head">
            <h2 id="gmail-titre">Réponse par Gmail (facultatif)</h2>
            <p className="admin-panel__hint">
              Le client a laissé l&apos;adresse {clientEmail}. Ouvre Gmail avec la réponse déjà
              rédigée : il reste à cliquer sur Envoyer depuis votre compte Gmail.
            </p>
          </div>
          <div className="admin-form__actions">
            <ButtonLink
              href={gmailReplyUrl}
              variant="ghost"
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalIcon width={15} height={15} />
              Répondre par Gmail à {clientEmail}
            </ButtonLink>
          </div>
        </section>
      ) : null}

      <section className="admin-panel" aria-labelledby="gestion-titre">
        <div className="admin-panel__head">
          <h2 id="gestion-titre">Clôture</h2>
          <p className="admin-panel__hint">
            Une fois le produit remis (au comptoir ou livré) et réglé, marquez la demande comme
            traitée.
          </p>
        </div>
        <div className="admin-form__actions">
          {record.status !== "traitee" ? (
            <form action={markRequestStatusAction}>
              <input type="hidden" name="id" value={record.id} />
              <input type="hidden" name="status" value="traitee" />
              <Button type="submit" variant="primary">
                <CheckIcon width={16} height={16} />
                Marquer comme traitée
              </Button>
            </form>
          ) : (
            <>
              <p className="form-success" role="status">
                <CheckIcon width={16} height={16} />
                Demande traitée.
              </p>
              <form action={markRequestStatusAction}>
                <input type="hidden" name="id" value={record.id} />
                <input type="hidden" name="status" value="repondue" />
                <ConfirmSubmit
                  className="link-btn"
                  message="Rouvrir cette demande comme « Répondue » ?"
                >
                  <ClockIcon width={15} height={15} />
                  Rouvrir la demande
                </ConfirmSubmit>
              </form>
            </>
          )}
        </div>
      </section>
    </>
  );
}
