"""Catalogue services: default variant, automatic variant matrix, SKU/barcode."""

import re
from decimal import Decimal
from itertools import product as cartesian

from django.db import transaction

from products.models import GeneratedVariantRequest, ProductVariant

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
