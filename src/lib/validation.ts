import { z } from "zod";

const CONGO_DRC_DIGITS = /^(?:0|00243|243)?([89]\d{8})$/;

export function normalizePhoneCd(input: string): string | null {
  const compact = input.replace(/[\s().-]/g, "");
  const plusStripped = compact.startsWith("+") ? compact.slice(1) : compact;
  if (!/^\d+$/.test(plusStripped)) return null;
  const match = CONGO_DRC_DIGITS.exec(plusStripped);
  if (!match || !match[1]) return null;
  return `+243${match[1]}`;
}

export const phoneCdSchema = z
  .string({ error: "Le numéro de téléphone est obligatoire." })
  .trim()
  .min(1, "Le numéro de téléphone est obligatoire.")
  .refine((value) => normalizePhoneCd(value) !== null, {
    error: "Saisissez un numéro congolais valide, par exemple 081 234 5678 ou +243 81 234 5678.",
  })
  .transform((value) => normalizePhoneCd(value) as string);

export const contactFormSchema = z.object({
  phone: phoneCdSchema,
  topic: z.enum(["commande", "ordonnance", "conseil", "autre"], {
    error: "Choisissez un motif de contact.",
  }),
  message: z
    .string({ error: "Le message est obligatoire." })
    .trim()
    .min(10, "Le message doit contenir au moins 10 caractères.")
    .max(1000, "Le message ne doit pas dépasser 1 000 caractères."),
});

export type ContactFormInput = z.input<typeof contactFormSchema>;
