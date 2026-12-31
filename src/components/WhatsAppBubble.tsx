import { normalizeWhatsAppDigits } from "@/lib/site/requests";
import { WhatsAppIcon } from "./icons";

export interface WhatsAppBubbleProps {
  whatsapp?: string;
  phone?: string;
  pharmacyName?: string;
}

/**
 * Bulle flottante de contact direct sur WhatsApp.
 * Le numéro WhatsApp est prioritaire ; à défaut, le téléphone de la pharmacie.
 * Rien ne s'affiche tant qu'aucun numéro n'est renseigné dans l'admin.
 */
export function WhatsAppBubble({
  whatsapp = "",
  phone = "",
  pharmacyName = "la pharmacie",
}: WhatsAppBubbleProps) {
  const digits = normalizeWhatsAppDigits(whatsapp) || normalizeWhatsAppDigits(phone);
  if (!digits) return null;

  const message = `Bonjour ${pharmacyName}, je vous contacte depuis votre site.`;
  const href = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;

  return (
    <a
      className="wa-bubble"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Contacter ${pharmacyName} sur WhatsApp`}
    >
      <span className="wa-bubble__tip" aria-hidden="true">
        Besoin d&apos;un conseil ? Écrivez-nous sur WhatsApp
      </span>
      <span className="wa-bubble__label" aria-hidden="true">
        WhatsApp
      </span>
      <span className="wa-bubble__btn" aria-hidden="true">
        <WhatsAppIcon width={27} height={27} />
      </span>
    </a>
  );
}
