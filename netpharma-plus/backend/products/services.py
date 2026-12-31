"""Catalogue services: default variant, automatic variant matrix, SKU/barcode."""

import re
from decimal import Decimal, ROUND_HALF_UP
from itertools import product as cartesian

from django.db import transaction
from django.db.models import Case, DecimalField, F, OuterRef, Subquery, Value, When
from django.db.models.functions import Round

from products.models import GeneratedVariantRequest, Product, ProductVariant

NON_ALNUM = re.compile(r"[^A-Z0-9]+")


def slugify_code(value):
    return NON_ALNUM.sub("-", str(value).upper()).strip("-")[:24] or "VAR"


def unique_sku(company, base):
    """Return a SKU that is free inside the company, suffixing on collision."""
    candidate = base[:60]
    suffix = 1
    while ProductVariant.objects.filter(company=company, sku__iexact=candidate).exists():
        suffix += 1
        candidate = f"{base[:56]}-{suffix}"
    return candidate


def ean13_checksum(digits12):
    total = sum(int(d) * (1 if i % 2 == 0 else 3) for i, d in enumerate(digits12))
    return (10 - total % 10) % 10


def make_ean13(prefix):
    body = "".join(ch for ch in str(prefix) if ch.isdigit()).ljust(12, "0")[:12]
    return body + str(ean13_checksum(body))


@transaction.atomic
def ensure_default_variant(product):
    """A product without any variant would be unsellable at the POS."""
    if product.variants.exists():
        return product.variants.filter(is_default=True).first() or product.variants.first()
    return ProductVariant.objects.create(
        product=product,
        company=product.company,
        name="Standard",
        sku=unique_sku(product.company, slugify_code(product.name)[:12] or f"P{product.pk}"),
        barcode="",
        attributes={},
        price=product.sale_price or Decimal("0"),
        cost=product.cost_price or Decimal("0"),
        currency=product.currency,
        is_default=True,
        min_stock=product.min_stock,
    )


@transaction.atomic
def generate_variants(product, created_by=None):
    """Build the cartesian matrix of the product's attributes."""
    links = list(product.attribute_links.filter(generate_variants=True).select_related("attribute"))
    axes = [(link.attribute.name.lower(), [str(v) for v in (link.values or []) if str(v)]) for link in links]
    axes = [(name, values) for name, values in axes if values]
    if not axes:
        return [], []

    created, skipped = [], []
    for combination in cartesian(*(values for _, values in axes)):
        attributes = dict(zip([name for name, _ in axes], combination))
        label = " / ".join(combination)
        base_sku = f"{slugify_code(product.name)[:10]}-{slugify_code('-'.join(combination))}"
        if ProductVariant.objects.filter(company=product.company, product=product, name=label).exists():
            skipped.append(base_sku)
            continue
        variant = ProductVariant.objects.create(
            product=product,
            company=product.company,
            name=label,
            sku=unique_sku(product.company, base_sku),
            attributes=attributes,
            price=product.sale_price,
            cost=product.cost_price,
            currency=product.currency,
            min_stock=product.min_stock,
        )
        created.append(variant.sku)

    if created or skipped:
        GeneratedVariantRequest.objects.create(
            product=product, created_by=created_by, created_skus=created, skipped_skus=skipped
        )
    return created, skipped


_MONEY = DecimalField(max_digits=18, decimal_places=4)
_MARGIN_STEP = Decimal("0.1")


def reference_pricing(product, variants=None):
    """Coût et prix réellement pratiqués en caisse : ceux de la variante active par défaut (ou première
    active), avec repli sur la fiche produit quand la variante n'a pas de coût ou de prix.

    Les entrées en stock mettent à jour ``variant.cost`` et ``variant.price`` sans toucher à
    ``product.cost_price`` / ``product.sale_price`` : filtrer ou recalculer sur la seule fiche
    produit manquerait des articles après achat.
    """
    if variants is None:
        cached = getattr(product, "_prefetched_objects_cache", {}).get("variants")
        variants = list(cached) if cached is not None else list(
            product.variants.filter(status=ProductVariant.Status.ACTIVE)
        )
    active = [v for v in variants if v.status == ProductVariant.Status.ACTIVE]
    default = next((v for v in active if v.is_default), None) or (active[0] if active else None)
    product_cost = product.cost_price or Decimal("0")
    product_price = product.sale_price or Decimal("0")
    if default is not None:
        cost = default.cost if default.cost and default.cost > 0 else product_cost
        price = default.price if default.price and default.price > 0 else product_price
    else:
        cost, price = product_cost, product_price
    return cost, price


def margin_percent(cost, price):
    """Marge en % du coût, ou None quand le coût est nul ou absent."""
    cost = Decimal(cost or 0)
    price = Decimal(price or 0)
    if cost <= 0:
        return None
    return (price - cost) / cost * Decimal("100")


def format_margin(value):
    if value is None:
        return None
    return str(Decimal(value).quantize(_MARGIN_STEP, rounding=ROUND_HALF_UP))


def margin_range_filter(queryset, margin_min=None, margin_max=None):
    """Restreint aux produits dont la marge actuelle (arrondie à 0,1 %, comme affichée) est dans la plage.

    Les bornes inclusives s'appliquent sur la marge de la variante active par défaut (repli fiche produit).
    Les produits sans coût sont exclus dès qu'une borne est fournie.
    """
    if margin_min is None and margin_max is None:
        return queryset
    default_variant = (
        ProductVariant.objects.filter(product_id=OuterRef("pk"), status=ProductVariant.Status.ACTIVE)
        .order_by("-is_default", "pk")
    )
    inner = (
        Product.objects.all()
        .annotate(
            _mv_cost=Subquery(default_variant.values("cost")[:1], output_field=_MONEY),
            _mv_price=Subquery(default_variant.values("price")[:1], output_field=_MONEY),
        )
        .annotate(
            _mc_cost=Case(
                When(_mv_cost__gt=0, then=F("_mv_cost")),
                default=F("cost_price"),
                output_field=_MONEY,
            ),
            _mc_price=Case(
                When(_mv_price__gt=0, then=F("_mv_price")),
                default=F("sale_price"),
                output_field=_MONEY,
            ),
        )
        .filter(_mc_cost__gt=0)
        .annotate(
            _m_round=Round(
                (F("_mc_price") - F("_mc_cost")) * Value(Decimal("100")) / F("_mc_cost"),
                1,
                output_field=_MONEY,
            )
        )
    )
    if margin_min is not None:
        inner = inner.filter(_m_round__gte=margin_min)
    if margin_max is not None:
        inner = inner.filter(_m_round__lte=margin_max)
    return queryset.filter(pk__in=Subquery(inner.values("pk")))
