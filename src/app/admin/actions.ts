"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ZodError } from "zod";
import {
  adminAccountExists,
  assertAdmin,
  changeAdminPassword,
  endAdminSession,
  setupAdminPassword,
  startAdminSession,
  verifyAdminPassword,
} from "@/lib/site/auth";
import { notifyRequestReply } from "@/lib/site/notify";
import { isCatalogueProduct } from "@/lib/site/catalogue";
import { PASSWORD_MIN_LENGTH, randomHex } from "@/lib/site/password";
import { sha256Hex } from "@/lib/site/push";
import { checkRateLimit, getClientIp } from "@/lib/site/rateLimit";
import { sniffImageMime } from "@/lib/site/requests";
import {
  isCategoryAllowed,
  isPublicProduct,
  isRegulatedCategory,
  slugify,
  uniqueSlug,
} from "@/lib/site/rules";
import {
  deleteHeroImage,
  deleteProductImage,
  readSiteData,
  saveRequestReply,
  updateRequestStatus,
  writeHeroImage,
  writeLiaisonKeyHash,
  writeProductImage,
  writeSiteData,
} from "@/lib/site/store";
import {
  adminReplySchema,
  DEFAULT_HERO_IMAGE,
  siteCategorySchema,
  siteProductSchema,
  siteSettingsSchema,
} from "@/lib/site/types";
import type { SiteCategory, SiteData, SiteProduct } from "@/lib/site/types";
import type { ActionState } from "./action-state";

function readString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

function readChecked(formData: FormData, key: string): boolean {
  const value = formData.get(key);
  return value === "on" || value === "true" || value === "1";
}

function zodFieldErrors(error: ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.map(String).join(".") || "_form";
    if (!fields[key]) fields[key] = issue.message;
  }
  return fields;
}

function revalidateSite(): void {
  revalidatePath("/", "layout");
}

const HERO_IMAGE_MAX_BYTES = 3_000_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x4000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const password = readString(formData, "password");
  const confirm = readString(formData, "confirm");
  const requestHeaders = await headers();
  const ip = getClientIp(requestHeaders);
  const limit = checkRateLimit(`admin-login:${ip}`, 8, 10 * 60 * 1000);
  if (!limit.allowed) {
    return {
      ok: false,
      message: `Trop de tentatives. Réessayez dans ${limit.retryAfterSeconds} secondes.`,
    };
  }

  const exists = await adminAccountExists();

  if (!exists) {
    if (password.length < PASSWORD_MIN_LENGTH) {
      return {
        ok: false,
        fieldErrors: {
          password: `Choisissez au moins ${PASSWORD_MIN_LENGTH} caractères.`,
        },
      };
    }
    if (password !== confirm) {
      return {
        ok: false,
        fieldErrors: { confirm: "Les deux mots de passe ne correspondent pas." },
      };
    }
    const created = await setupAdminPassword(password);
    if (!created) {
      return {
        ok: false,
        message: "Le mot de passe n'a pas pu être enregistré car un compte existe déjà. Rechargez la page.",
      };
    }
    await startAdminSession();
    redirect("/admin");
  }

  if (!password) {
    return { ok: false, fieldErrors: { password: "Saisissez votre mot de passe." } };
  }
  const valid = await verifyAdminPassword(password);
  if (!valid) {
    return { ok: false, fieldErrors: { password: "Mot de passe incorrect." } };
  }
  await startAdminSession();
  redirect("/admin");
}

export async function logoutAction(): Promise<void> {
  await endAdminSession();
  redirect("/admin/connexion");
}

export async function changePasswordAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const requestHeaders = await headers();
  const ip = getClientIp(requestHeaders);
  const limit = checkRateLimit(`admin-password:${ip}`, 8, 10 * 60 * 1000);
  if (!limit.allowed) {
    return {
      ok: false,
      message: `Trop de tentatives. Réessayez dans ${limit.retryAfterSeconds} secondes.`,
    };
  }

  const currentPassword = readString(formData, "currentPassword");
  const newPassword = readString(formData, "newPassword");
  const confirmPassword = readString(formData, "confirmPassword");

  if (!currentPassword) {
    return { ok: false, fieldErrors: { currentPassword: "Saisissez votre mot de passe actuel." } };
  }
  if (newPassword.length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      fieldErrors: {
        newPassword: `Choisissez au moins ${PASSWORD_MIN_LENGTH} caractères.`,
      },
    };
  }
  if (newPassword !== confirmPassword) {
    return {
      ok: false,
      fieldErrors: { confirmPassword: "Les deux mots de passe ne correspondent pas." },
    };
  }
  if (newPassword === currentPassword) {
    return {
      ok: false,
      fieldErrors: { newPassword: "Choisissez un mot de passe différent de l'actuel." },
    };
  }

  const result = await changeAdminPassword(currentPassword, newPassword);
  if (result === "invalid-current") {
    return { ok: false, fieldErrors: { currentPassword: "Mot de passe actuel incorrect." } };
  }
  if (result === "weak") {
    return {
      ok: false,
      fieldErrors: { newPassword: `Choisissez au moins ${PASSWORD_MIN_LENGTH} caractères.` },
    };
  }
  if (result === "missing-account") {
    return {
      ok: false,
      message: "Aucun compte administrateur : reconnectez-vous pour le créer.",
    };
  }

  // Toutes les anciennes sessions sont révoquées ; on rouvre la session en cours.
  await startAdminSession();
  revalidatePath("/admin", "layout");
  return {
    ok: true,
    message: "Mot de passe modifié. Les autres appareils connectés ont été déconnectés.",
  };
}

export async function saveSettingsAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const data = await readSiteData();

  let heroImageUrl = data.settings.heroImageUrl;
  const heroFile = formData.get("heroImageFile");
  const heroChoice = readString(formData, "heroImageChoice");
  if (heroFile && typeof heroFile !== "string" && heroFile.size > 0) {
    if (heroFile.size > HERO_IMAGE_MAX_BYTES) {
      return {
        ok: false,
        message: "L'image de la bannière est trop lourde (3 Mo maximum).",
        fieldErrors: { heroImageFile: "Image trop lourde (3 Mo maximum)." },
      };
    }
    const bytes = new Uint8Array(await heroFile.arrayBuffer());
    const mime = sniffImageMime(bytes);
    if (!mime) {
      return {
        ok: false,
        message: "Choisissez une image JPEG, PNG ou WebP pour la bannière.",
        fieldErrors: { heroImageFile: "Format non reconnu (JPEG, PNG ou WebP)." },
      };
    }
    await writeHeroImage(`data:${mime};base64,${bytesToBase64(bytes)}`);
    heroImageUrl = `/api/media/hero?v=${Date.now()}`;
  } else if (heroChoice === "default") {
    await deleteHeroImage();
    heroImageUrl = DEFAULT_HERO_IMAGE;
  } else if (heroChoice === "comptoir") {
    await deleteHeroImage();
    heroImageUrl = "/ambiances/comptoir.jpg";
  }

  const candidate = {
    ...data.settings,
    heroEyebrow: readString(formData, "heroEyebrow"),
    heroTitle: readString(formData, "heroTitle"),
    heroText: readString(formData, "heroText"),
    heroImageUrl,
    heroImageOnly: readChecked(formData, "heroImageOnly"),
    ctaPrimary: {
      label: readString(formData, "ctaPrimaryLabel"),
      href: readString(formData, "ctaPrimaryHref"),
      style: readString(formData, "ctaPrimaryStyle"),
    },
    ctaSecondary: {
      label: readString(formData, "ctaSecondaryLabel"),
      href: readString(formData, "ctaSecondaryHref"),
      style: readString(formData, "ctaSecondaryStyle"),
    },
    featuredTitle: readString(formData, "featuredTitle"),
    featuredIntro: readString(formData, "featuredIntro"),
  };
  const parsed = siteSettingsSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      message: "Corrigez les champs signalés puis réessayez.",
      fieldErrors: zodFieldErrors(parsed.error),
    };
  }

  const featuredIds = new Set(formData.getAll("featured").map((value) => String(value)));
  const featuredProducts = data.products.filter(
    (product) => featuredIds.has(product.id) && isPublicProduct(product, data.categories)
  );
  if (featuredProducts.length > 8) {
    return {
      ok: false,
      message: "La sélection est limitée à 8 produits mis en avant.",
      fieldErrors: { featured: "Choisissez au maximum 8 produits." },
    };
  }
  const allowedFeatured = new Set(featuredProducts.map((product) => product.id));
  const nextData: SiteData = {
    ...data,
    settings: parsed.data,
    products: data.products.map((product) => ({
      ...product,
      featured: allowedFeatured.has(product.id),
    })),
  };
  await writeSiteData(nextData);
  revalidateSite();
  return {
    ok: true,
    message: "Page d'accueil enregistrée. Les changements sont visibles immédiatement sur le site.",
    savedAt: Date.now(),
  };
}

export async function saveLiaisonKeyAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const raw = readString(formData, "linkKey").trim();
  if (raw !== "" && (raw.length < 16 || raw.length > 128)) {
    return {
      ok: false,
      message: "La clé de liaison doit contenir entre 16 et 128 caractères.",
      fieldErrors: { linkKey: "16 caractères minimum, 128 maximum." },
    };
  }
  const secret = raw === "" ? randomHex(24) : raw;
  await writeLiaisonKeyHash(await sha256Hex(secret));
  revalidatePath("/admin", "layout");
  return {
    ok: true,
    message:
      "Clé de liaison enregistrée. Copiez-la maintenant dans NetPharma+ : elle ne sera plus affichée en entier.",
    secret,
    savedAt: Date.now(),
  };
}

export async function saveCoordonneesAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const data = await readSiteData();

  const candidate = {
    ...data.settings,
    pharmacyName: readString(formData, "pharmacyName"),
    baseline: readString(formData, "baseline"),
    phone: readString(formData, "phone"),
    whatsapp: readString(formData, "whatsapp"),
    email: readString(formData, "email"),
    address: readString(formData, "address"),
    openingHours: readString(formData, "openingHours"),
    itineraryUrl: readString(formData, "itineraryUrl"),
    latitude: readString(formData, "latitude"),
    longitude: readString(formData, "longitude"),
  };
  const parsed = siteSettingsSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      message: "Corrigez les champs signalés puis réessayez.",
      fieldErrors: zodFieldErrors(parsed.error),
    };
  }
  await writeSiteData({ ...data, settings: parsed.data });
  revalidateSite();
  return {
    ok: true,
    message: "Coordonnées enregistrées. Elles sont publiées sur le site (accueil, contact, pied de page).",
    savedAt: Date.now(),
  };
}

export async function saveProductAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const data = await readSiteData();
  const id = readString(formData, "id").trim();
  const existing = id ? data.products.find((product) => product.id === id) : undefined;
  if (id && !existing) {
    return { ok: false, message: "Ce produit est introuvable ou a été supprimé." };
  }

  const categoryId = readString(formData, "categoryId");
  const category = data.categories.find((item) => item.id === categoryId);
  const name = readString(formData, "name");
  const slug = existing
    ? existing.slug
    : uniqueSlug(
        slugify(name),
        data.products.map((product) => product.slug)
      );

  // Visuel téléversé depuis l'admin (facultatif) : remplace l'adresse du visuel.
  const imageFile = formData.get("imageFile");
  let uploadedImageDataUrl: string | null = null;
  if (imageFile && typeof imageFile !== "string" && imageFile.size > 0) {
    if (imageFile.size > HERO_IMAGE_MAX_BYTES) {
      return {
        ok: false,
        message: "L'image du produit est trop lourde (3 Mo maximum).",
        fieldErrors: { imageFile: "Image trop lourde (3 Mo maximum)." },
      };
    }
    const imageBytes = new Uint8Array(await imageFile.arrayBuffer());
    const imageMime = sniffImageMime(imageBytes);
    if (!imageMime) {
      return {
        ok: false,
        message: "Choisissez une image JPEG, PNG ou WebP pour le produit.",
        fieldErrors: { imageFile: "Format non reconnu (JPEG, PNG ou WebP)." },
      };
    }
    uploadedImageDataUrl = `data:${imageMime};base64,${bytesToBase64(imageBytes)}`;
  }

  const candidate = {
    id: existing?.id ?? `prod-${randomHex(6)}`,
    slug,
    name,
    categoryId,
    summary: readString(formData, "summary"),
    description: readString(formData, "description"),
    unit: readString(formData, "unit"),
    imageUrl: readString(formData, "imageUrl"),
    imageAlt: readString(formData, "imageAlt"),
    published: readChecked(formData, "published"),
    featured: readChecked(formData, "featured"),
    prescriptionRequired: readChecked(formData, "prescriptionRequired"),
    demo: readChecked(formData, "demo"),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };

  const parsed = siteProductSchema.safeParse(candidate);
  const fieldErrors = parsed.success ? {} : zodFieldErrors(parsed.error);
  if (!category) {
    fieldErrors.categoryId = "Choisissez une catégorie.";
  }
  if (Object.keys(fieldErrors).length > 0 || !parsed.success) {
    return {
      ok: false,
      message: "Corrigez les champs signalés puis réessayez.",
      fieldErrors,
    };
  }

  const categoryAllowed = isCategoryAllowed(category);
  let product: SiteProduct = parsed.data;
  let notice = "";
  if (!categoryAllowed) {
    product = { ...product, published: false, featured: false };
    notice =
      " Catégorie réglementée : le produit est enregistré comme brouillon et n'est jamais publié sur le site.";
  } else if (product.featured && !product.published) {
    product = { ...product, featured: false };
    notice = " Un produit non publié ne peut pas être mis en avant : la mise en avant a été retirée.";
  }

  if (uploadedImageDataUrl) {
    const stored = await writeProductImage(product.id, uploadedImageDataUrl);
    if (!stored) {
      return {
        ok: false,
        message: "L'image du produit n'a pas pu être enregistrée. Réessayez.",
        fieldErrors: { imageFile: "Enregistrement impossible." },
      };
    }
    product = {
      ...product,
      demo: false,
      imageUrl: `/api/media/produit/${product.id}?v=${Date.now()}`,
    };
  }

  const products = existing
    ? data.products.map((item) => (item.id === existing.id ? product : item))
    : [...data.products, product];
  await writeSiteData({ ...data, products });
  revalidateSite();

  if (!existing) {
    redirect(`/admin/produits/${product.id}?cree=1`);
  }
  return {
    ok: true,
    message: existing ? `Produit « ${product.name} » enregistré.${notice}` : `Produit créé.${notice}`,
    savedAt: Date.now(),
  };
}

export async function deleteProductAction(formData: FormData): Promise<void> {
  await assertAdmin();
  const id = readString(formData, "id");
  const data = await readSiteData();
  const exists = data.products.some((product) => product.id === id);
  if (!exists) {
    redirect("/admin/produits?introuvable=1");
  }
  await writeSiteData({
    ...data,
    products: data.products.filter((product) => product.id !== id),
  });
  await deleteProductImage(id);
  revalidateSite();
  redirect("/admin/produits?supprime=1");
}

export async function addCategoryAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const data = await readSiteData();
  const name = readString(formData, "name");
  const description = readString(formData, "description");
  const slug = uniqueSlug(
    slugify(name),
    data.categories.map((category) => category.slug)
  );
  const idCandidate = `cat-${slug}`;
  const id = data.categories.some((category) => category.id === idCandidate)
    ? `cat-${randomHex(4)}`
    : idCandidate;
  const regulated = isRegulatedCategory({ slug, name });
  const parsed = siteCategorySchema.safeParse({
    id,
    slug,
    name,
    description,
    allowedOnSite: !regulated,
    hidden: false,
  });
  if (!parsed.success) {
    return {
      ok: false,
      message: "Corrigez le nom ou la description.",
      fieldErrors: zodFieldErrors(parsed.error),
    };
  }
  const nextData: SiteData = {
    ...data,
    categories: [...data.categories, parsed.data],
  };
  await writeSiteData(nextData);
  revalidateSite();
  return {
    ok: true,
    message: regulated
      ? `Catégorie « ${parsed.data.name} » créée et verrouillée : les catégories réglementées ne sont jamais publiées sur le site.`
      : `Catégorie « ${parsed.data.name} » créée. Ajoutez-lui des produits pour qu'elle apparaisse sur le site.`,
    savedAt: Date.now(),
  };
}

export async function toggleCategoryAction(formData: FormData): Promise<void> {
  await assertAdmin();
  const id = readString(formData, "id");
  const data = await readSiteData();
  const target = data.categories.find((category) => category.id === id);
  if (!target) {
    redirect("/admin/categories?introuvable=1");
  }
  const nextAllowed = !target.allowedOnSite;
  if (nextAllowed && isRegulatedCategory(target)) {
    redirect("/admin/categories?reglementee=1");
  }
  const categories: SiteCategory[] = data.categories.map((category) =>
    category.id === target.id
      ? { ...category, allowedOnSite: nextAllowed, hidden: false }
      : category
  );
  let products = data.products;
  if (!nextAllowed) {
    products = data.products.map((product) =>
      product.categoryId === target.id
        ? { ...product, published: false, featured: false }
        : product
    );
  } else {
    products = data.products.map((product) =>
      product.categoryId === target.id && isCatalogueProduct(product)
        ? { ...product, published: true }
        : product
    );
  }
  await writeSiteData({ ...data, categories, products });
  revalidateSite();
  redirect(
    nextAllowed
      ? "/admin/categories?autorisee=1"
      : "/admin/categories?bloquee=1"
  );
}

/**
 * Masque une catégorie des menus, rayons et listes sans la dépublier : ses produits
 * restent accessibles via la recherche et les liens directs.
 */
export async function toggleCategoryMenuAction(formData: FormData): Promise<void> {
  await assertAdmin();
  const id = readString(formData, "id");
  const data = await readSiteData();
  const target = data.categories.find((category) => category.id === id);
  if (!target) {
    redirect("/admin/categories?introuvable=1");
  }
  if (isRegulatedCategory(target)) {
    redirect("/admin/categories?reglementee=1");
  }
  if (!target.allowedOnSite) {
    redirect("/admin/categories?bloquee=1");
  }
  const nextHidden = target.hidden !== true;
  const categories: SiteCategory[] = data.categories.map((category) =>
    category.id === target.id ? { ...category, hidden: nextHidden } : category
  );
  await writeSiteData({ ...data, categories });
  revalidateSite();
  redirect(nextHidden ? "/admin/categories?menu=masque" : "/admin/categories?menu=affiche");
}

export async function replyToRequestAction(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  await assertAdmin();
  const id = readString(formData, "id");
  const parsedReply = adminReplySchema.safeParse(readString(formData, "reply"));
  if (!parsedReply.success) {
    return {
      ok: false,
      fieldErrors: {
        reply: parsedReply.error.issues[0]?.message ?? "Réponse invalide.",
      },
    };
  }
  const updated = await saveRequestReply(id, parsedReply.data);
  if (!updated) {
    return {
      ok: false,
      message: "Demande introuvable ou expirée (les demandes sont supprimées après 15 jours).",
    };
  }

  let notifyText = "";
  try {
    const result = await notifyRequestReply(updated);
    if (result.sent > 0) {
      notifyText = ` Notification envoyée sur ${result.sent} appareil${result.sent > 1 ? "s" : ""}.`;
    }
  } catch {
    notifyText = "";
  }

  revalidatePath("/admin", "layout");
  return {
    ok: true,
    message: `Réponse enregistrée : le client la voit dans son suivi.${notifyText}`,
    savedAt: Date.now(),
  };
}

export async function markRequestStatusAction(formData: FormData): Promise<void> {
  await assertAdmin();
  const id = readString(formData, "id");
  const status = readString(formData, "status");
  if (status !== "traitee" && status !== "nouvelle" && status !== "repondue") {
    redirect(`/admin/demandes/${id}`);
  }
  await updateRequestStatus(id, status);
  revalidatePath("/admin", "layout");
  redirect(`/admin/demandes/${id}`);
}
