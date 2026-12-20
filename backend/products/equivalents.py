"""Produits en relation : équivalents proposés au comptoir quand un produit manque.

Deux sources se complètent :
- le rapprochement automatique par DCI (principe actif), tolérant aux synonymes et aux sels
  (« Fumarate ferreux » = « Fer », « Cyanocabalamine » = « Vitamine B12 ») ;
- les associations manuelles de l'équipe (``ProductRelation``), indispensables quand la fiche
  n'a pas de DCI ou que l'équivalence relève d'un choix de la pharmacie.
"""

from collections import Counter
from dataclasses import dataclass
import re
import unicodedata

from django.db.models import Q

from products.models import Product, ProductRelation, ProductVariant
from products.pos_catalog import build_pos_rows
from products.presentations import canonical_form

MAX_EQUIVALENTS = 12
MIN_COVERAGE = 0.5


def _fold(text):
    decomposed = unicodedata.normalize("NFKD", str(text or ""))
    plain = "".join(char for char in decomposed if not unicodedata.combining(char))
    return plain.lower()


def _norm(text):
    return " ".join(_fold(text).replace("-", " ").split())


# Clés normalisées (minuscules, sans accents) → jeton canonique du principe actif.
_ALIASES = {
    "fer": "fer",
    "ferreux": "fer",
    "ferrique": "fer",
    "fer ferreux": "fer",
    "fer ferrique": "fer",
    "fer elemental": "fer",
    "fer elementaire": "fer",
    "fer carbonyle": "fer",
    "fumarate ferreux": "fer",
    "fumarate de fer": "fer",
    "sulfate ferreux": "fer",
    "sulfate de fer": "fer",
    "gluconate ferreux": "fer",
    "gluconate de fer": "fer",
    "bisglycinate ferreux": "fer",
    "bisglycinate de fer": "fer",
    "pyrophosphate ferrique": "fer",
    "acide folique": "acide_folique",
    "folate": "acide_folique",
    "vitamine b9": "acide_folique",
    "acide folinique": "acide_folinique",
    "cyanocobalamine": "vitamine_b12",
    "cyanocabalamine": "vitamine_b12",
    "hydroxocobalamine": "vitamine_b12",
    "vitamine b12": "vitamine_b12",
    "acide ascorbique": "vitamine_c",
    "ascorbate": "vitamine_c",
    "vitamine c": "vitamine_c",
    "thiamine": "vitamine_b1",
    "vitamine b1": "vitamine_b1",
    "riboflavine": "vitamine_b2",
    "vitamine b2": "vitamine_b2",
    "nicotinamide": "vitamine_b3",
    "vitamine b3": "vitamine_b3",
    "acide pantothenique": "vitamine_b5",
    "vitamine b5": "vitamine_b5",
    "pyridoxine": "vitamine_b6",
    "vitamine b6": "vitamine_b6",
    "biotine": "vitamine_b8",
    "vitamine b8": "vitamine_b8",
    "tocopherol": "vitamine_e",
    "vitamine e": "vitamine_e",
    "acetaminophene": "paracetamol",
    "acide acetylsalicylique": "aspirine",
    "acetylsalicylique": "aspirine",
    "chlorhydrate": "",
    "sodium": "",
}

_LABELS = {
    "fer": "Fer",
    "acide_folique": "Acide folique",
    "acide_folinique": "Acide folinique",
    "vitamine_b12": "Vitamine B12",
    "vitamine_c": "Vitamine C",
    "vitamine_b1": "Vitamine B1",
    "vitamine_b2": "Vitamine B2",
    "vitamine_b3": "Vitamine B3",
    "vitamine_b5": "Vitamine B5",
    "vitamine_b6": "Vitamine B6",
    "vitamine_b8": "Vitamine B8",
    "vitamine_e": "Vitamine E",
    "paracetamol": "Paracétamol",
    "ibuprofene": "Ibuprofène",
    "amoxicilline": "Amoxicilline",
    "aspirine": "Aspirine",
    "zinc": "Zinc",
    "calcium": "Calcium",
    "magnesium": "Magnésium",
}

_ALIAS_PATTERN = re.compile(
    r"\b(?:" + "|".join(re.escape(key) for key in sorted(_ALIASES, key=len, reverse=True)) + r")\b"
)
_SEPARATOR = re.compile(r"[^a-z0-9_]+")
_STOPWORDS = {
    # Mots de liaison et de dosage
    "de", "du", "des", "d", "la", "le", "les", "et", "avec", "sans", "a", "au", "aux", "en",
    "pour", "par", "dans", "mg", "mcg", "g", "ml", "ui", "meq", "mm", "eq", "pourcent",
    # Formes, conditionnements et qualificatifs : jamais des principes actifs
    "comprime", "comprimes", "pellicule", "pellicules", "enrobe", "enrobes", "quadrisecable",
    "secable", "gelule", "gelules", "capsule", "capsules", "sirop", "sirops", "solution",
    "solutions", "buvable", "injectable", "injectables", "poudre", "suspension", "pommade",
    "creme", "cremes", "lotion", "collyre", "gouttes", "dragee", "dragees", "drag",
    "effervescent", "effervescents", "enfant", "enfants", "adulte", "adultes", "nourrisson",
    "flacon", "flacons", "boite", "boites", "tube", "tubes", "unite", "unites", "kit", "kits",
    "test", "tests", "usp", "sterile", "steriles", "sachet", "sachets", "ampoule", "ampoules",
    "suppositoire", "suppositoires", "ovule", "ovules", "vaginal", "vaginale", "oral", "orale",
    "oraux", "cutanee", "ophtalmique", "nasal", "nasale", "auriculaire", "luer", "verre",
    "accessoire", "accessoires", "aiguille", "aiguilles", "seringue", "seringues", "bande",
    "bandes", "eau", "alcool", "talc", "jour", "nuit", "matin", "soir", "actif", "complexe",
    # Sels et formes chimiques : le principe actif est le jeton voisin
    "anhydre", "monohydrate", "dihydrate", "hydrate", "trihydratee", "fumarate", "sulfate",
    "gluconate", "citrate", "maleate", "mesilate", "tartrate", "chlorhydrate", "dichlorhydrate",
    "hydrochloride", "chlorure", "sodique", "phosphate", "acetate", "benzoate", "succinate",
    "propionate", "nitrate", "sel", "sels", "base", "elementaire", "carbonyle",
    # Mots trop génériques : « acide » ou « vitamine » seuls ne prouvent aucune équivalence
    "acide", "vitamine", "iii", "ii",
}


def ingredient_tokens(dci):
    """Jetons canoniques des principes actifs d'une DCI (« Fer, Acide folique » → {fer, acide_folique})."""
    folded = _norm(dci)
    if not folded:
        return frozenset()
    marked = _ALIAS_PATTERN.sub(lambda match: f" {_ALIASES[match.group(0)]} ", folded)
    tokens = set()
    for raw in _SEPARATOR.split(marked):
        if not raw or raw in _STOPWORDS:
            continue
        if "_" not in raw:
            # Un dosage (« 500 », « b12 ») n'est pas un principe actif ; les codes canoniques,
            # eux, gardent leur underscore même quand ils contiennent un chiffre (vitamine_b12).
            if any(char.isdigit() for char in raw) or len(raw) < 3:
                continue
        tokens.add(raw)
    return frozenset(tokens)


def token_label(token):
    return _LABELS.get(token) or token.replace("_", " ").capitalize()


def _form_key(form):
    folded = _norm(canonical_form(form))
    if not folded:
        return ""
    folded = re.sub(r"\b(comprimes?|cp|tab|tabs|tablettes?|tablette)\b", "comprime", folded)
    folded = re.sub(r"\b(sirop|sirops|suspension buvable|susp buvable|susp)\b", "sirop", folded)
    folded = re.sub(r"\b(gelules?|capsules?|caps?)\b", "gelule", folded)
    folded = re.sub(r"\b(sachets?)\b", "sachet", folded)
    folded = re.sub(r"\b(ampoules?|inj|injectable)\b", "ampoule", folded)
    return folded.strip()


@dataclass(frozen=True)
class EquivalentCandidate:
    product_id: int
    score: float
    match: str
    reason: str


def _clean_dci(dci):
    return " ".join(str(dci or "").replace(" ,", ",").split()).strip(" ,;")


TRUSTED_MIN_PRODUCTS = 5


def _find_auto_equivalents(target):
    """Rapproche par principes actifs communs, sans jamais se fier à un jeton douteux.

    Un jeton n'est retenu que s'il désigne un principe actif connu (lexique) ou s'il revient
    dans au moins ``TRUSTED_MIN_PRODUCTS`` fiches de l'entreprise : un nom de marque recopié
    par erreur dans la DCI (« Hemoforce Forte ») ou un mot de forme galénique ne peut donc pas
    créer une fausse équivalence.
    """
    target_tokens = ingredient_tokens(target.dci)
    if not target_tokens:
        return []
    stream = (
        Product.objects.filter(company_id=target.company_id, status=Product.Status.ACTIVE)
        .exclude(pk=target.pk)
        .exclude(dci="")
        .values_list("id", "dci", "form")
    )
    tokenized = []
    frequency = Counter()
    for product_id, dci, form in stream.iterator(chunk_size=1000):
        tokens = ingredient_tokens(dci)
        if not tokens:
            continue
        tokenized.append((product_id, tokens, form, dci))
        frequency.update(tokens)
    trusted = set(_LABELS) | {token for token, count in frequency.items() if count >= TRUSTED_MIN_PRODUCTS}
    target_tokens = target_tokens & trusted
    if not target_tokens:
        return []
    target_form = _form_key(target.form)
    candidates = []
    for product_id, tokens, form, dci in tokenized:
        tokens = tokens & trusted
        common = target_tokens & tokens
        if not common:
            continue
        coverage = len(common) / len(target_tokens)
        if coverage < MIN_COVERAGE:
            continue
        jaccard = len(common) / len(target_tokens | tokens)
        score = coverage * 60 + jaccard * 40
        if target_form and target_form == _form_key(form):
            score += 8
        if coverage == 1 and jaccard == 1:
            match = "same"
            reason = f"Même formule : {_clean_dci(dci)}"
        else:
            match = "close"
            shared = ", ".join(token_label(token) for token in target_tokens if token in common)
            reason = f"Formule proche : {shared} en commun"
        candidates.append(EquivalentCandidate(product_id=product_id, score=round(score, 1), match=match, reason=reason))
    candidates.sort(key=lambda item: (-item.score, item.product_id))
    return candidates


def manual_relations_for(target):
    """{id du produit associé: id de la relation}, dans les deux sens."""
    rows = (
        ProductRelation.objects.filter(company_id=target.company_id)
        .filter(Q(product_id=target.pk) | Q(related_id=target.pk))
        .values_list("id", "product_id", "related_id")
    )
    mapping = {}
    for relation_id, product_id, related_id in rows:
        other_id = related_id if product_id == target.pk else product_id
        if other_id != target.pk:
            mapping[other_id] = relation_id
    return mapping


def _sort_key(row, *, manual, score):
    return (
        1 if row["stock_state"] == "out" else 0,
        0 if manual else 1,
        -(score or 0),
        row["product_name"],
        row["variant_name"],
    )


def equivalents_for(target, *, branch, can_quantity):
    """Produits en relation, une ligne par produit (variante en stock privilégiée)."""
    manual = manual_relations_for(target)
    auto = _find_auto_equivalents(target)
    product_ids = set(manual) | {candidate.product_id for candidate in auto}
    product_ids.discard(target.pk)
    if not product_ids:
        return []

    variants = ProductVariant.objects.filter(
        company_id=target.company_id,
        product_id__in=product_ids,
        status=ProductVariant.Status.ACTIVE,
        product__status=Product.Status.ACTIVE,
    )
    rows_by_product = {}
    for row in build_pos_rows(variants, branch=branch, can_quantity=can_quantity):
        current = rows_by_product.get(row["product"])
        if current is None or (current["stock_state"] == "out" and row["stock_state"] != "out"):
            rows_by_product[row["product"]] = row

    meta = {
        row["id"]: row
        for row in Product.objects.filter(pk__in=product_ids)
        .values("id", "dci", "dosage", "form", "brand")
        .iterator()
    }
    collected = []
    for product_id, relation_id in manual.items():
        row = rows_by_product.get(product_id)
        if row is None:
            continue
        info = meta.get(product_id, {})
        row.update(
            {
                "dci": info.get("dci", ""),
                "dosage": info.get("dosage", ""),
                "form": info.get("form", ""),
                "brand": info.get("brand", ""),
                "match": "manual",
                "reason": "Association établie par l'équipe",
                "relation_id": relation_id,
            }
        )
        collected.append((_sort_key(row, manual=True, score=None), row))
    for candidate in auto:
        if candidate.product_id in manual:
            continue
        row = rows_by_product.get(candidate.product_id)
        if row is None:
            continue
        info = meta.get(candidate.product_id, {})
        row.update(
            {
                "dci": info.get("dci", ""),
                "dosage": info.get("dosage", ""),
                "form": info.get("form", ""),
                "brand": info.get("brand", ""),
                "match": candidate.match,
                "reason": candidate.reason,
                "relation_id": None,
            }
        )
        collected.append((_sort_key(row, manual=False, score=candidate.score), row))
    collected.sort(key=lambda pair: pair[0])
    return [row for _, row in collected[:MAX_EQUIVALENTS]]


def product_summary(product):
    images = product.image_urls or []
    return {
        "id": product.pk,
        "name": product.name,
        "brand": product.brand,
        "dci": product.dci,
        "dosage": product.dosage,
        "form": product.form,
        "category": product.category_id,
        "image": images[0] if images else "",
    }


def link_products(product, other, *, user=None):
    """Association symétrique : la paire est rangée du plus petit identifiant vers le plus grand."""
    low, high = sorted((product.pk, other.pk))
    creator = user if user is not None and getattr(user, "is_authenticated", False) else None
    return ProductRelation.objects.get_or_create(
        company_id=product.company_id,
        product_id=low,
        related_id=high,
        defaults={"created_by": creator},
    )


def unlink_products(product, other):
    low, high = sorted((product.pk, other.pk))
    deleted, _details = ProductRelation.objects.filter(
        company_id=product.company_id, product_id=low, related_id=high
    ).delete()
    return deleted > 0
