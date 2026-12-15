"""Import du catalogue depuis Excel (.xlsx) ou CSV, avec aperçu sans écriture.

L'import définitif doit pouvoir être relancé sur le même fichier sans dupliquer le catalogue :
une ligne est rattachée à la variante existante par son SKU, ou à défaut par le nom du produit.
"""

from decimal import Decimal, InvalidOperation

from django.db import transaction

from core.csv_io import EXTRA_KEY, ROW_KEY, check_required_columns, table_reader
from products.models import UNIT_CHOICES, Category, Product, ProductVariant
from products.services import ensure_default_variant, unique_sku

REQUIRED_COLUMNS = {"name"}
MAX_ROWS = 20000
CATEGORY_SEPARATOR = "/"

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
    "unite": "unit",
    "type_de_produit": "type",
    "type_produit": "type",
    "stock_mini": "min_stock",
    "stock_min": "min_stock",
    "seuil": "min_stock",
    "seuil_d_alerte": "min_stock",
}

VALID_UNITS = {code.lower() for code, _ in UNIT_CHOICES}
UNIT_LABELS = {label.lower(): code for code, label in UNIT_CHOICES}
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
        return Decimal(str(value).replace(" ", "").replace(",", "."))
    except InvalidOperation:
        errors.append({"row": row_number, "field": field, "message": "Valeur numérique invalide."})
        return None


def _unit_code(raw, row_number, errors):
    """Le code interne, ou « unit » par défaut ; une unité inconnue est une erreur de ligne."""
    value = (raw or "").strip().lower()
    if not value:
        return "unit"
    if value in VALID_UNITS:
        return value
    if value in UNIT_LABELS:
        return UNIT_LABELS[value]
    known = ", ".join(sorted(VALID_UNITS))
    errors.append(
        {
            "row": row_number,
            "field": "unit",
            "message": f"Unité inconnue « {value} ». Valeurs possibles : {known}. "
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
        forme = (row.get("forme") or "").strip()
        if base_name and (dosage or forme):
            # P-Connect sépare le libellé, le dosage et la forme. La caisse affiche
            # « ACLAV 1G/125MG SACH » : le comptoir retrouve le bon conditionnement.
            suffixes = [value for value in (dosage, forme) if value and value.lower() not in base_name.lower()]
            name = " ".join([base_name, *suffixes])[:160].strip()
        else:
            name = base_name[:160].strip()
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

        existing = None
        if sku:
            existing = (
                ProductVariant.objects.filter(company=company, sku__iexact=sku)
                .select_related("product")
                .first()
            )
        if existing is None and not sku:
            # Sans SKU, le nom du produit évite la duplication à la deuxième exécution.
            # Avec un SKU, le code fait foi : deux codes distincts restent deux fiches,
            # même si le libellé et le conditionnement se ressemblent.
            product_by_name = (
                Product.objects.filter(company=company, name__iexact=name, status=Product.Status.ACTIVE)
                .prefetch_related("variants")
                .first()
            )
            if product_by_name is not None:
                existing = (
                    product_by_name.variants.filter(is_default=True).first() or product_by_name.variants.first()
                )

        if dry_run:
            (updated if existing else created).append({"row": index, "name": name, "sku": sku})
            continue

        barcode = (row.get("barcode") or "").strip()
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
            if brand:
                product.brand = brand
                changed.append("brand")
            if category is not None:
                product.category = category
                changed.append("category")
            if changed:
                product.save(update_fields=[*changed, "updated_at"])
            updated.append({"row": index, "name": name, "sku": variant.sku})
            continue

        product = Product.objects.create(
            company=company,
            category=category,
            name=name,
            brand=(row.get("brand") or "").strip(),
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
