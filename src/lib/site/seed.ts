import type { SiteCategory, SiteData, SiteProduct, SiteSettings } from "./types";
import { SITE_CONFIG } from "./brand";

export const SEED_CREATED_AT = "2026-12-29T00:00:00.000Z";

export const DEFAULT_SETTINGS: SiteSettings = {
  pharmacyName: SITE_CONFIG.pharmacyName,
  baseline: SITE_CONFIG.baseline,
  heroEyebrow: "Parapharmacie · Cosmétique · Matériel de soin",
  heroTitle: "Le soin juste, à portée de main.",
  heroText:
    "Une sélection courte et exigeante de parapharmacie, de cosmétique et de matériel de santé. Le prix et la disponibilité de chaque produit vous sont communiqués en privé, sur simple demande.",
  heroImageUrl: "/ambiances/accueil.jpg",
  heroImageOnly: false,
  ctaPrimary: { label: "Découvrir la boutique", href: "/boutique", style: "primary" },
  ctaSecondary: { label: "Faire une demande", href: "/demande", style: "ghost" },
  featuredTitle: "La sélection du moment",
  featuredIntro:
    "Des essentiels du quotidien, choisis pour leur qualité et leur simplicité d'usage.",
  phone: "",
  whatsapp: "",
  email: "",
  address: "",
  openingHours: "",
  itineraryUrl: "",
  latitude: "",
  longitude: "",
};

export const SEED_CATEGORIES: SiteCategory[] = [
  {
    id: "cat-diagnostic",
    slug: "diagnostic",
    name: "Diagnostic & mesure",
    description: "Tensiomètres, oxymètres et thermomètres pour suivre votre santé à la maison.",
    allowedOnSite: true,
  },
  {
    id: "cat-secours",
    slug: "premiers-secours",
    name: "Premiers secours",
    description: "Trousses et pansements pour les petits soins du quotidien.",
    allowedOnSite: true,
  },
  {
    id: "cat-cosmetique",
    slug: "cosmetique",
    name: "Cosmétique",
    description: "Soins du visage et du corps, textures douces et formules essentielles.",
    allowedOnSite: true,
  },
  {
    id: "cat-hygiene",
    slug: "hygiene",
    name: "Hygiène & protection",
    description: "Lavage des mains, protection et hygiène pour toute la famille.",
    allowedOnSite: true,
  },
  {
    id: "cat-bebe",
    slug: "bebe",
    name: "Bébé & maternité",
    description: "Le change et la toilette des tout-petits, en douceur.",
    allowedOnSite: true,
  },
  {
    id: "cat-complements",
    slug: "complements",
    name: "Compléments & bien-être",
    description: "Vitamines et minéraux pour accompagner votre équilibre.",
    allowedOnSite: true,
  },
  {
    id: "cat-orthopedie",
    slug: "orthopedie",
    name: "Orthopédie & mobilité",
    description: "Attelles et soutiens pour protéger et accompagner vos mouvements.",
    allowedOnSite: true,
  },
  {
    id: "cat-medicaments",
    slug: "medicaments",
    name: "Médicaments",
    description: "Catégorie réglementée : jamais publiée sur le site, délivrance au comptoir.",
    allowedOnSite: false,
  },
  {
    id: "cat-antibiotiques",
    slug: "antibiotiques",
    name: "Antibiotiques",
    description: "Catégorie réglementée : jamais publiée sur le site, délivrance sur ordonnance.",
    allowedOnSite: false,
  },
  {
    id: "cat-psychotropes",
    slug: "psychotropes",
    name: "Psychotropes",
    description: "Catégorie réglementée : jamais publiée sur le site, délivrance sur ordonnance.",
    allowedOnSite: false,
  },
];

interface SeedProductInput {
  slug: string;
  name: string;
  categoryId: string;
  summary: string;
  description: string;
  unit: string;
  featured?: boolean;
  prescriptionRequired?: boolean;
}

const PRODUCTS: SeedProductInput[] = [
  {
    slug: "tensiometre-electronique",
    name: "Tensiomètre électronique au bras",
    categoryId: "cat-diagnostic",
    summary: "Mesure tensionnelle automatisée et confortable à la maison.",
    description:
      "Un tensiomètre au bras simple à utiliser au quotidien, avec un brassard confortable et une lecture claire du résultat. Idéal pour suivre sa tension à la maison et partager les mesures avec son médecin.",
    unit: "Appareil et brassard",
    featured: true,
  },
  {
    slug: "oxymetre-de-pouls",
    name: "Oxymètre de pouls digital",
    categoryId: "cat-diagnostic",
    summary: "Saturation en oxygène et pouls, en un clin d'œil.",
    description:
      "Un appareil compact à pince, posé sur le bout du doigt, qui affiche la saturation en oxygène et le pouls sur un écran lumineux. Pratique pour surveiller sa respiration au quotidien.",
    unit: "Appareil digital",
    featured: true,
  },
  {
    slug: "thermometre-infrarouge",
    name: "Thermomètre infrarouge frontal",
    categoryId: "cat-diagnostic",
    summary: "Relevé sans contact, lecture instantanée.",
    description:
      "Prise de température sans contact sur le front, avec un signal sonore clair dès que la mesure est prête. Confortable pour les enfants comme pour les adultes.",
    unit: "Appareil digital",
  },
  {
    slug: "trousse-premiers-secours",
    name: "Trousse de premiers secours",
    categoryId: "cat-secours",
    summary: "Les essentiels du petit soin, réunis dans une trousse compacte.",
    description:
      "Une trousse zippée qui rassemble les indispensables pour les petites blessures du quotidien : compresses, bandes et premiers soins. À garder à la maison, en voiture ou en voyage.",
    unit: "Trousse zippée",
    featured: true,
  },
  {
    slug: "compresses-steriles",
    name: "Compresses stériles",
    categoryId: "cat-secours",
    summary: "Le pansement du quotidien, en format pratique.",
    description:
      "Compresses stériles en sachets individuels, pour nettoyer et protéger les petites plaies. Format pratique à glisser dans une trousse ou une pharmacie de voyage.",
    unit: "Boîte de 10",
  },
  {
    slug: "bande-elastique",
    name: "Bande élastique de maintien",
    categoryId: "cat-secours",
    summary: "Maintien souple et durable.",
    description:
      "Bande élastique qui maintient un pansement ou soulage une articulation sollicitée. Se coupe et s'ajuste facilement à la taille voulue.",
    unit: "Lot de 2",
  },
  {
    slug: "creme-hydratante",
    name: "Crème hydratante visage",
    categoryId: "cat-cosmetique",
    summary: "Hydratation quotidienne, texture fondante.",
    description:
      "Une crème onctueuse pour les peaux normales à sèches, qui hydrate toute la journée sans film gras. À appliquer matin et soir sur un visage propre.",
    unit: "Pot de 50 ml",
    featured: true,
  },
  {
    slug: "serum-visage",
    name: "Sérum visage éclat",
    categoryId: "cat-cosmetique",
    summary: "Un soin concentré, fini non gras.",
    description:
      "Un sérum léger à appliquer avant la crème hydratante pour aider la peau à retrouver éclat et souplesse. Quelques gouttes suffisent, matin ou soir.",
    unit: "Flacon de 30 ml",
    featured: true,
  },
  {
    slug: "creme-solaire",
    name: "Crème solaire SPF 50",
    categoryId: "cat-cosmetique",
    summary: "Protection haute, toucher léger.",
    description:
      "Une crème solaire à protection très haute, qui protège la peau des UV sans laisser de fini collant. À renouveler toutes les deux heures en exposition.",
    unit: "Tube de 50 ml",
    featured: true,
  },
  {
    slug: "gel-nettoyant",
    name: "Gel nettoyant doux",
    categoryId: "cat-cosmetique",
    summary: "Nettoie sans dessécher.",
    description:
      "Un gel lavant pour le visage et le corps, adapté aux peaux sensibles, qui élimine les impuretés en respectant la peau. À rincer à l'eau claire.",
    unit: "Flacon pompe de 200 ml",
  },
  {
    slug: "eau-micellaire",
    name: "Eau micellaire apaisante",
    categoryId: "cat-cosmetique",
    summary: "Démaquille et rafraîchit en un geste.",
    description:
      "Une eau micellaire tout-en-un qui retire maquillage et impuretés du visage et des yeux, sans rinçage. Convient aux peaux sensibles.",
    unit: "Flacon de 250 ml",
  },
  {
    slug: "gel-hydroalcoolique",
    name: "Gel hydroalcoolique",
    categoryId: "cat-hygiene",
    summary: "L'hygiène des mains, à la maison comme en déplacement.",
    description:
      "Un gel hydroalcoolique en format pompe pour désinfecter les mains en quelques secondes, sans eau. À disposer dans l'entrée ou sur le bureau.",
    unit: "Flacon pompe de 250 ml",
  },
  {
    slug: "masques-protection",
    name: "Masques de protection",
    categoryId: "cat-hygiene",
    summary: "Une boîte pratique pour toute la famille.",
    description:
      "Masques jetables à trois plis, avec élastiques confortables, à porter dans les lieux fréquentés. Boîte refermable facile à ranger.",
    unit: "Boîte de 50",
  },
  {
    slug: "savon-doux",
    name: "Savon doux surgras",
    categoryId: "cat-hygiene",
    summary: "Le lavage doux de toute la famille.",
    description:
      "Un pain de savon surgras qui nettoie le visage et les mains sans les dessécher. Il convient aux peaux sensibles, y compris celles des enfants.",
    unit: "Pain de 100 g",
  },
  {
    slug: "liniment",
    name: "Liniment oléo-calcaire",
    categoryId: "cat-bebe",
    summary: "Le soin de change, tout en douceur.",
    description:
      "Un liniment à base d'huile d'olive et d'eau de chaux, utilisé à chaque change pour nettoyer la peau fragile des nourrissons. À appliquer sur un coton, sans rincer.",
    unit: "Flacon de 250 ml",
  },
  {
    slug: "serum-physiologique",
    name: "Sérum physiologique",
    categoryId: "cat-bebe",
    summary: "Unidoses stériles pour la toilette du nourrisson.",
    description:
      "Sérum physiologique en unidoses stériles pour laver les yeux, le nez et le visage de bébé en toute sécurité. Prêt à l'emploi, à usage unique.",
    unit: "Boîte de 20 unidoses",
  },
  {
    slug: "creme-change",
    name: "Crème de change",
    categoryId: "cat-bebe",
    summary: "Apaise et protège la peau fragile.",
    description:
      "Une crème pour le change qui protège la peau du siège contre les rougeurs et apaise les irritations. À appliquer en couche fine après chaque change.",
    unit: "Tube de 75 ml",
  },
  {
    slug: "vitamine-c",
    name: "Vitamine C 1000 mg",
    categoryId: "cat-complements",
    summary: "Un coup de pouce pour la vitalité.",
    description:
      "Un complément en vitamine C à libération prolongée pour soutenir l'immunité et réduire la fatigue. À prendre le matin avec un verre d'eau.",
    unit: "Pot de 30 comprimés",
  },
  {
    slug: "magnesium",
    name: "Magnésium + vitamine B6",
    categoryId: "cat-complements",
    summary: "Équilibre nerveux et récupération.",
    description:
      "Association de magnésium et de vitamine B6 pour aider à réduire la fatigue et favoriser la détente musculaire. À prendre pendant les repas.",
    unit: "Flacon de 60 gélules",
  },
  {
    slug: "omega-3",
    name: "Oméga 3",
    categoryId: "cat-complements",
    summary: "Huile de poisson concentrée en EPA et DHA.",
    description:
      "Un complément d'acides gras essentiels issus de l'huile de poisson, pour la santé du cœur et du cerveau. À prendre au cours d'un repas.",
    unit: "Flacon de 60 capsules",
  },
  {
    slug: "attelle-poignet",
    name: "Attelle de poignet réglable",
    categoryId: "cat-orthopedie",
    summary: "Maintien articulaire ajustable.",
    description:
      "Une attelle qui maintient le poignet en position de repos, avec bandes réglables et fermeture velcro. Sur présentation d'une ordonnance : joignez sa photo à votre demande.",
    unit: "Taille unique",
    prescriptionRequired: true,
  },
  {
    slug: "genouillere",
    name: "Genouillère de maintien",
    categoryId: "cat-orthopedie",
    summary: "Soutien souple pour l'effort.",
    description:
      "Une genouillère élastique qui soutient l'articulation pendant l'activité physique et rassure les genoux fragiles. Se porte sous un pantalon, sans gêner le mouvement.",
    unit: "Taille M",
  },
  {
    slug: "chevillere",
    name: "Chevillère élastique",
    categoryId: "cat-orthopedie",
    summary: "Maintien de la cheville au quotidien.",
    description:
      "Une chevillère en tissu élastique qui maintient la cheville en douceur, en cas de légère gêne ou pour la reprise de la marche. Se glisse facilement sous une chaussette.",
    unit: "Taille unique",
  },
];

function buildProducts(): SiteProduct[] {
  return PRODUCTS.map((item) => ({
    id: `prod-${item.slug}`,
    slug: item.slug,
    name: item.name,
    categoryId: item.categoryId,
    summary: item.summary,
    description: item.description,
    unit: item.unit,
    imageUrl: `/produits/${item.slug}.jpg`,
    imageAlt: `${item.name}, sur fond clair`,
    published: true,
    featured: item.featured === true,
    prescriptionRequired: item.prescriptionRequired === true,
    demo: true,
    createdAt: SEED_CREATED_AT,
  }));
}

export function createSeedData(): SiteData {
  return {
    version: 1,
    settings: {
      ...DEFAULT_SETTINGS,
      ctaPrimary: { ...DEFAULT_SETTINGS.ctaPrimary },
      ctaSecondary: { ...DEFAULT_SETTINGS.ctaSecondary },
    },
    categories: SEED_CATEGORIES.map((category) => ({ ...category })),
    products: buildProducts(),
  };
}

export const SEED_PRODUCT_COUNT = PRODUCTS.length;
export const SEED_PRODUCT_IDS: ReadonlySet<string> = new Set(
  PRODUCTS.map((item) => `prod-${item.slug}`)
);
export const SEED_CATEGORY_PREFIX = "cat-";
