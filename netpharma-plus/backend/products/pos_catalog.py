"""Lignes plates du catalogue de caisse, partagées par /products/pos/ et les produits en relation."""

from decimal import Decimal

from django.db.models import DecimalField, OuterRef, Subquery, Value
from django.db.models.functions import Coalesce

from core.models import quantize_money
from inventory.models import Stock

QUANTITY = DecimalField(max_digits=18, decimal_places=3)

_POS_FIELDS = (
    "id",
    "product_id",
    "product__name",
    "product__category_id",
    "product__type",
    "name",
    "sku",
    "barcode",
    "price",
    "min_stock",
    "product__min_stock",
    "product__base_unit",
    "product__image_urls",
    "product__track_stock",
    "product__is_weighted",
    "product__sale_mode",
    "product__package_size",
    "product__has_lots",
    "product__has_expiry",
)


def build_pos_rows(queryset, *, branch, can_quantity, hide_out_of_stock=False):
    """Transforme des variantes (déjà cadrées entreprise) en lignes d'encaissement.

    Le stock lu est celui de la branche active ; sans droit sur les quantités il reste masqué
    tandis que la disponibilité (rupture / en stock / non suivi) demeure visible. Avec
    ``hide_out_of_stock=True`` (catalogue de caisse), les produits à stock suivi à zéro ou négatif
    sont retirés côté serveur ; services, produits sans suivi et quantités positives restent là.
    """
    if branch is not None:
        stock_quantity = Coalesce(
            Subquery(
                Stock.objects.filter(branch=branch, variant=OuterRef("pk")).values("quantity")[:1],
                output_field=QUANTITY,
            ),
            Decimal("0"),
            output_field=QUANTITY,
        )
    else:
        stock_quantity = Value(Decimal("0"), output_field=QUANTITY)
    rows = list(
        queryset.annotate(stock_qty=stock_quantity)
        .order_by("product__name", "name", "id")
        .values(*_POS_FIELDS, "stock_qty")
    )
    results = []
    for row in rows:
        tracked = bool(row["product__track_stock"])
        quantity = row["stock_qty"]
        stock_state = "untracked" if not tracked else ("in" if quantity is not None and quantity > 0 else "out")
        if hide_out_of_stock and tracked and (quantity is None or quantity <= 0):
            continue
        min_stock = row["min_stock"]
        if not min_stock and row["product__min_stock"] is not None:
            min_stock = row["product__min_stock"]
        images = row["product__image_urls"] or []
        results.append(
            {
                "id": row["id"],
                "product": row["product_id"],
                "product_name": row["product__name"],
                "variant_name": row["name"],
                "sku": row["sku"],
                "barcode": row["barcode"],
                "price": str(row["price"]),
                "stock": str(quantize_money(quantity or 0, places=3)) if can_quantity else None,
                "stock_state": stock_state,
                "min_stock": (
                    str(quantize_money(min_stock, places=3))
                    if can_quantity and min_stock is not None
                    else None
                ),
                "unit": row["product__base_unit"],
                "category": row["product__category_id"],
                "type": row["product__type"],
                "image": images[0] if images else "",
                "track_stock": tracked,
                "is_weighted": bool(row["product__is_weighted"]),
                "sale_mode": row["product__sale_mode"],
                "package_size": row["product__package_size"],
                "has_lots": bool(row["product__has_lots"]),
                "has_expiry": bool(row["product__has_expiry"]),
            }
        )
    return results


_POS_SELECT_FIELDS = (
    "id",
    "product_id",
    "product__name",
    "name",
    "sku",
    "barcode",
    "price",
)


def build_pos_select_rows(queryset):
    """Lignes minimales pour les sélecteurs (étiquettes, promotions) : ni stock ni fiche produit.

    Le catalogue complet embarque disponibilité, unité, image et attributs de vente : inutile
    (et lourd) pour une simple liste de choix.
    """
    rows = queryset.order_by("product__name", "name", "id").values(*_POS_SELECT_FIELDS)
    return [
        {
            "id": row["id"],
            "product": row["product_id"],
            "product_name": row["product__name"],
            "variant_name": row["name"],
            "sku": row["sku"],
            "barcode": row["barcode"],
            "price": str(row["price"]),
        }
        for row in rows
    ]
