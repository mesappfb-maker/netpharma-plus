"""Import du catalogue depuis Excel (.xlsx) ou CSV, avec aperçu sans écriture.

L'import définitif doit pouvoir être relancé sur le même fichier sans dupliquer le catalogue :
une ligne est rattachée à la variante existante par son SKU, ou à défaut par le nom du produit.
"""

import re
import unicodedata
from decimal import Decimal, InvalidOperation

from django.db import transaction

from core.csv_io import EXTRA_KEY, ROW_KEY, check_required_columns, table_reader
from core.fields import normalize_decimal_text
from products.models import UNIT_CHOICES, Category, Product, ProductVariant
from products.presentations import abbreviate_form
from products.services import ensure_default_variant, unique_sku

REQUIRED_COLUMNS = {"name"}
MAX_ROWS = 20000
CATEGORY_SEPARATOR = "/"

NON_ALNUM = re.compile(r"[^A-Z0-9]+")


def _upper_name(value) -> str:
    """Les désignations du catalogue sont affichées et rangées en majuscules."""
    return " ".join(str(value or "").split()).strip().upper()


def _dedupe_key(value) -> str:
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    return NON_ALNUM.sub("", text.upper())


def _verification_code(raw) -> str:
    value = (raw or "").strip().lower()
    if value in {"verifie", "vérifié", "verifiee", "vérifiée", "verified"}:
        return Product.Verification.VERIFIED
    if value in {"a-confirmer", "à confirmer", "a confirmer", "to-confirm"}:
        return Product.Verification.TO_CONFIRM
    if value in {"non-verifie", "non vérifié", "non-verifiee", "not-verified"}:
        return Product.Verification.NOT_VERIFIED
    return ""

# Colonnes françaises (modèle P-Connect et listes préparées à la main) ramenées aux
# clés internes. L'en-tête est déjà normalisé par le lecteur : « Stock mini » arrive
# ici sous la forme « stock_mini ».
COLUMN_ALIASES = {
    "code": "sku",
    "code_interne": "sku",
    "reference": "sku",
    "ref": "sku",
    "libelle": "name",
    "designation": "name",
    "designation_du_produit": "name",
    "nom": "name",
    "nom_du_produit": "name",
    "produit": "name",
    "code_barres": "barcode",
    "code_barre": "barcode",
    "ean": "barcode",
    "prix": "price",
    "prix_de_vente": "price",
    "prix_vente": "price",
    "pv": "price",
    "pa": "cost",
    "prix_achat": "cost",
    "prix_d_achat": "cost",
    "cout": "cost",
    "categorie": "category",
    "categorie_rayon": "category",
    "rayon": "category",
    "famille": "category",
    "marque": "brand",
    "laboratoire": "brand",
    "marque_laboratoire": "brand",
    "dci": "dci",
    "denomination_commune_internationale": "dci",
    "dosage": "dosage",
    "forme": "form",
    "forme_galenique": "form",
    "conditionnement": "packaging",
    "presentation": "packaging",
    "amm": "amm_number",
    "numero_amm": "amm_number",
    "amm_document": "amm_document",
    "verification": "verification",
    "statut_de_verification": "verification",
    "unite": "unit",
    "type_de_produit": "type",
    "type_produit": "type",
    "stock_mini": "min_stock",
    "stock_min": "min_stock",
    "seuil": "min_stock",
    "seuil_d_alerte": "min_stock",
}

def _fold_label(value) -> str:
    folded = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode("ascii")
    return " ".join(folded.strip().lower().split())


VALID_UNITS = {_fold_label(code) for code, _ in UNIT_CHOICES}
UNIT_LABELS = {_fold_label(label): code for code, label in UNIT_CHOICES}
UNIT_ALIASES = {
    "boites": "boite",
    "comprimes": "comprime",
    "gelules": "gelule",
    "capsule": "gelule",
    "capsules": "gelule",
    "plaquettes": "plaquette",
    "plaquette thermoformee": "plaquette",
    "ampoules": "ampoule",
    "flacons": "flacon",
    "sachets": "sachet",
    "tubes": "tube",
    "suppositoires": "suppositoire",
    "gouttes": "goutte",
    "seringues": "seringue",
    "colis": "colis",
    "pieces": "pc",
    "unites": "unit",
}
VALID_TYPES = {code.lower() for code, _ in Product.Type.choices}
TYPE_LABELS = {label.lower(): code for code, label in Product.Type.choices}
TYPE_ALIASES = {
    "lot": Product.Type.BATCH,
    "péremption": Product.Type.BATCH,
    "peremption": Product.Type.BATCH,
    "pesé": Product.Type.WEIGHTED,
    "pese": Product.Type.WEIGHTED,
    "service": Product.Type.SERVICE,
    "ensemble": Product.Type.COMBO,
}


def _to_decimal(value, field, row_number, errors):
    if value in (None, ""):
        return Decimal("0")
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return Decimal(str(value))
        return Decimal(normalize_decimal_text(str(value)))
    except (InvalidOperation, ValueError):
        errors.append({"row": row_number, "field": field, "message": "Valeur numérique invalide."})
        return None


def _unit_code(raw, row_number, errors):
    """Le code interne, ou « unit » par défaut ; une unité inconnue est une erreur de ligne."""
    value = _fold_label(raw)
    if not value:
        return "unit"
    if value in VALID_UNITS:
        return value
    if value in UNIT_LABELS:
        return UNIT_LABELS[value]
    if value in UNIT_ALIASES:
        return UNIT_ALIASES[value]
    known = ", ".join(sorted(set(VALID_UNITS) | set(UNIT_LABELS)))
    errors.append(
        {
            "row": row_number,
            "field": "unit",
            "message": f"Unité inconnue « {str(raw or '').strip()} ». Valeurs possibles : {known}. "
            "(Si un nom de produit contient une virgule, il doit être entre guillemets dans le CSV.)",
        }
    )
    return None


def _product_type(raw, row_number, errors):
    value = (raw or "").strip().lower()
    if not value:
        return None
    if value in VALID_TYPES:
        return value
    if value in TYPE_LABELS:
        return TYPE_LABELS[value]
    if value in TYPE_ALIASES:
        return TYPE_ALIASES[value]
    known = ", ".join(sorted(VALID_TYPES))
    errors.append(
        {
            "row": row_number,
            "field": "type",
            "message": f"Type inconnu « {value} ». Valeurs possibles : {known}.",
        }
    )
    return None


def _check_header(fieldnames):
    return check_required_columns(fieldnames, REQUIRED_COLUMNS)


def _resolve_category(path, company, cache, dry_run, created_names):
    """« Alimentation / Boissons » crée (ou retrouve) la parente puis l'enfant."""
    parts = [p.strip() for p in path.split(CATEGORY_SEPARATOR) if p.strip()]
    if not parts:
        return None
    parent_id = None
    node = None
    for depth, name in enumerate(parts):
        key = (parent_id, name.lower())
        node = cache.get(key)
        if node is None:
            if dry_run:
                # L'aperçu ne peut pas connaître l'identifiant d'une catégorie à créer :
                # un objet non enregistré suffit, seule son existence compte pour le rapport.
                node = Category(company_id=company.id, name=name, parent_id=parent_id)
                created_names.add(" / ".join(parts[: depth + 1]))
            else:
                node = Category.objects.create(company=company, name=name, parent_id=parent_id)
                created_names.add(" / ".join(parts[: depth + 1]))
            cache[key] = node
        parent_id = node.pk
    return node


@transaction.atomic
def import_products(*, file_stream, company, user=None, dry_run=False):
    reader = table_reader(file_stream, restkey=EXTRA_KEY)
    header_map = {
        name: COLUMN_ALIASES.get(name, name) for name in (reader.fieldnames or []) if name
    }
    _check_header(header_map.values())
    fieldnames = set(reader.fieldnames or [])
    # Le modèle P-Connect ne porte pas de colonne « type » : ses listes sont des
    # catalogues de pharmacie, donc les produits sont créés avec le suivi lot/péremption.
    p_connect = {"libelle", "pa", "pv", "stock_mini"} <= fieldnames

    errors, created, updated, skipped = [], [], [], []
    observed_prices, observed_costs = set(), set()
    categories = {}
    for existing in Category.objects.filter(company=company).select_related("parent"):
        categories[(existing.parent_id, existing.name.lower())] = existing
    categories_created = set()
    seen_skus = set()
    seen_names = set()
    # Index de dédoublonnage : SKU, code-barres puis nom normalisé (sans accents ni casse).
    variants_by_sku: dict[str, ProductVariant] = {}
    variants_by_name: dict[str, ProductVariant] = {}
    variants_by_barcode: dict[str, ProductVariant] = {}
    for variant in ProductVariant.objects.filter(company=company).select_related("product").order_by("id"):
        variants_by_sku.setdefault(variant.sku.upper(), variant)
        if variant.barcode:
            variants_by_barcode.setdefault(variant.barcode.strip(), variant)
        key = _dedupe_key(variant.product.name)
        current = variants_by_name.get(key)
        if current is None or (variant.is_default and not current.is_default):
            variants_by_name[key] = variant

    for position, raw_row in enumerate(reader, start=2):
        index = raw_row.pop(ROW_KEY, position)
        row = {
            header_map.get(key, key): value for key, value in raw_row.items() if key is not None
        }
        if index - 2 > MAX_ROWS:
            errors.append({"row": index, "field": "file", "message": f"Trop de lignes (max {MAX_ROWS})."})
            break

        base_name = (row.get("name") or "").strip()
        dosage = (row.get("dosage") or "").strip()
        raw_form = (row.get("form") or row.get("forme") or "").strip()
        forme = abbreviate_form(raw_form)
        if base_name and (dosage or forme):
            # P-Connect sépare le libellé, le dosage et la forme. La caisse affiche
            # « ACLAV 1G/125MG SACH » : le comptoir retrouve le bon conditionnement.
            # Les formes sont abrégées (CPR, PDR INJ…) pour ne pas allonger la facture ;
            # une forme déjà écrite en toutes lettres dans le libellé n'est pas répétée.
            base_key = _dedupe_key(base_name)
            suffixes = []
            for raw, short in ((dosage, dosage), (raw_form, forme)):
                if not short or _dedupe_key(short) in base_key:
                    continue
                if raw and raw != short and _dedupe_key(raw) in base_key:
                    continue
                suffixes.append(short)
            name = " ".join([base_name, *suffixes])[:160].strip()
        else:
            name = base_name[:160].strip()
        name = _upper_name(name)
        if not name:
            errors.append(
                {"row": index, "field": "name", "message": "Nom manquant (colonne « Libellé » ou « name »)."}
            )
            continue

        if row.get(EXTRA_KEY):
            errors.append(
                {
                    "row": index,
                    "field": "ligne",
                    "message": "Ligne plus longue que l'en-tête : une virgule dans un nom doit être "
                    "dans un champ entre guillemets, sinon toutes les colonnes se décalent.",
                }
            )
            continue

        price = _to_decimal(row.get("price"), "price", index, errors)
        cost = _to_decimal(row.get("cost"), "cost", index, errors)
        raw_unit = (row.get("unit") or "").strip()
        unit = _unit_code(raw_unit, index, errors)
        raw_type = (row.get("type") or "").strip()
        product_type = (
            _product_type(raw_type, index, errors)
            if raw_type
            else (Product.Type.BATCH if p_connect else None)
        )
        raw_min_stock = (row.get("min_stock") or "").strip()
        min_stock = _to_decimal(raw_min_stock, "min_stock", index, errors) if raw_min_stock else Decimal("0")
        if min_stock is not None and min_stock < 0:
            errors.append({"row": index, "field": "min_stock", "message": "Le seuil ne peut pas être négatif."})
            min_stock = None
        # Un type absent n'est pas une erreur : le produit reste simple. Seul un type fourni
        # mais inconnu a déjà ajouté une erreur de ligne et doit écarter la ligne.
        if price is None or cost is None or unit is None or min_stock is None:
            continue
        if raw_type and product_type is None:
            continue
        observed_prices.add(price)
        observed_costs.add(cost)

        category_name = (row.get("category") or "").strip()
        category = (
            _resolve_category(category_name, company, categories, dry_run, categories_created)
            if category_name
            else None
        )

        sku = (row.get("sku") or "").strip().upper()
        if sku and sku in seen_skus:
            skipped.append({"row": index, "name": name, "sku": sku, "reason": "Doublon dans le fichier."})
            continue
        if sku:
            seen_skus.add(sku)

        barcode = (row.get("barcode") or "").strip()
        dci = (row.get("dci") or "").strip()
        packaging = (row.get("packaging") or "").strip()
        amm_number = (row.get("amm_number") or "").strip()
        amm_document = (row.get("amm_document") or "").strip()
        verification = _verification_code(row.get("verification"))

        existing = None
        if sku:
            existing = variants_by_sku.get(sku)
        else:
            # Sans SKU, code-barres puis nom normalisé évitent la duplication à la deuxième
            # exécution (majuscules, accents et ponctuation indifférents).
            name_key = _dedupe_key(name)
            if name_key in seen_names:
                skipped.append({"row": index, "name": name, "reason": "Doublon dans le fichier."})
                continue
            seen_names.add(name_key)
            if barcode:
                existing = variants_by_barcode.get(barcode)
            if existing is None:
                existing = variants_by_name.get(name_key)

        if dry_run:
            (updated if existing else created).append({"row": index, "name": name, "sku": sku})
            continue

        if existing is not None:
            variant = existing
            variant.price = price
            variant.cost = cost
            if barcode and not ProductVariant.objects.filter(company=company, barcode=barcode).exclude(
                pk=variant.pk
            ).exists():
                variant.barcode = barcode
            variant.save()
            # Une relance du même fichier met aussi à jour la fiche produit. On ne touche
            # qu'aux colonnes réellement fournies : un fichier sans « type » ne doit pas
            # transformer un produit pharmaceutique suivi par lot en produit simple.
            product = variant.product
            changed = []
            if product.name != name:
                product.name = name
                changed.append("name")
            if raw_unit:
                product.base_unit = unit
                changed.append("base_unit")
            if raw_type:
                product.type = product_type
                product.has_lots = product_type == Product.Type.BATCH
                product.has_expiry = product_type == Product.Type.BATCH
                product.is_weighted = product_type == Product.Type.WEIGHTED
                product.track_stock = product_type != Product.Type.SERVICE
                changed.extend(["type", "has_lots", "has_expiry", "is_weighted", "track_stock"])
            if raw_min_stock:
                product.min_stock = min_stock
                changed.append("min_stock")
            brand = (row.get("brand") or "").strip()
            if brand and product.brand != brand:
                product.brand = brand
                changed.append("brand")
            if category is not None:
                product.category = category
                changed.append("category")
            for field, value in (
                ("dci", dci),
                ("dosage", dosage),
                ("form", forme),
                ("packaging", packaging),
                ("amm_number", amm_number),
                ("amm_document", amm_document),
            ):
                if value and getattr(product, field) != value:
                    setattr(product, field, value)
                    changed.append(field)
            if verification and product.verification_status != verification:
                product.verification_status = verification
                changed.append("verification_status")
            if changed:
                product.save(update_fields=[*changed, "updated_at"])
            updated.append({"row": index, "name": name, "sku": variant.sku})
            continue

        product = Product.objects.create(
            company=company,
            category=category,
            name=name,
            brand=(row.get("brand") or "").strip(),
            dci=dci,
            dosage=dosage,
            form=forme,
            packaging=packaging,
            amm_number=amm_number,
            amm_document=amm_document,
            verification_status=verification or Product.Verification.NOT_VERIFIED,
            type=product_type or Product.Type.SIMPLE,
            base_unit=unit,
            track_stock=product_type != Product.Type.SERVICE,
            is_weighted=product_type == Product.Type.WEIGHTED,
            has_lots=product_type == Product.Type.BATCH,
            has_expiry=product_type == Product.Type.BATCH,
            min_stock=min_stock,
            sale_price=price,
            cost_price=cost,
            created_by=user,
        )
        variant = ensure_default_variant(product)
        if sku:
            variant.sku = unique_sku(company, sku)
        if barcode and not ProductVariant.objects.filter(company=company, barcode=barcode).exists():
            variant.barcode = barcode
        variant.price = price
        variant.cost = cost
        variant.save()
        created.append({"row": index, "name": name, "sku": variant.sku})

    warnings = []
    if (
        (created or updated)
        and observed_prices == {Decimal("1000")}
        and observed_costs <= {Decimal("0")}
    ):
        warnings.append(
            "Prix provisoires : tous les prix de vente sont à 1 000 FC et les prix d’achat à 0. "
            "Corrigez-les dans le catalogue avant la première vente réelle."
        )

    return {
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "warnings": warnings,
        "summary": {
            "created": len(created),
            "updated": len(updated),
            "skipped": len(skipped),
            "errors": len(errors),
            "categories": len(categories_created),
        },
    }
