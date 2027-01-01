"""Commandes en ligne : vitrine publique, persistance serveur et API interne synchronisée.

Le site client n'utilise que les endpoints ``/api/v1/public/storefront/<slug>/...`` (exemptés
du verrou de licence, sans authentification staff) et ne voit jamais les coûts, le stock exact,
ni les autres branches. Tous les prix, frais et totaux sont recalculés ici à partir de la base :
le navigateur ne fixe jamais un montant. Les commandes sont conservées dans le serveur, ce qui
rend la cloche, la sonnerie et les actions multi-postes réellement synchronisées.
"""

from __future__ import annotations

import base64
import json
import mimetypes
import re
import uuid
from decimal import Decimal, InvalidOperation

from django.core.exceptions import PermissionDenied
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import IntegrityError, transaction
from django.db.models import DecimalField, F, OuterRef, Prefetch, Q, Subquery
from django.db.models.functions import Coalesce
from django.http import FileResponse, Http404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.utils.text import slugify
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from audit.models import AuditAction
from audit.services import record_audit
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, resolve_active_branch
from core.exceptions import BusinessRuleViolation, InsufficientPermissions, OutOfStock
from core.fields import LocalDecimalField
from core.mixins import ScopedQuerysetMixin
from core.models import Notification, quantize_money
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code
from core.sequences import next_formatted
from core.uploads import read_image
from inventory.models import Stock
from products.models import Product, ProductVariant
from sales.models import OnlineOrder, OnlineOrderEvent, OnlineOrderLine, OnlineStorefront

_QUANTITY = DecimalField(max_digits=14, decimal_places=3)
_PRIVATE_PREFIX = "private/online_orders/"
_RECEIPT_PATH_RE = re.compile(r"^private/online_orders/[0-9a-f]{32}\.(png|jpg|jpeg)$", re.I)
_PHONE_RE = re.compile(r"^[0-9+\s().-]{6,30}$")


# -- helpers -------------------------------------------------------------------------------------


def _money(value) -> str:
    return str(quantize_money(value or 0))


_GENERIC_VARIANT_NAMES = {"standard", "default", "défaut", "defaut", "unité", "unite", "unites", "unités"}


def _display_variant_name(product, variant) -> str:
    """Nom de variante utile au client : « Standard » ou le nom du produit ne s'affiche pas."""
    name = " ".join((variant.name or "").split()).strip()
    product_name = " ".join((product.name or "").split()).strip()
    if not name:
        return ""
    if name.casefold() in _GENERIC_VARIANT_NAMES:
        return ""
    if name.casefold() == product_name.casefold():
        return ""
    return name


def _currency_payload(currency):
    if currency is None:
        return {"code": "CDF", "symbol": "FC", "name": "Franc congolais", "decimal_places": 2}
    return {
        "code": currency.code,
        "symbol": currency.symbol or currency.code,
        "name": currency.name,
        "decimal_places": currency.decimal_places,
    }


def _currency_of_branch(branch):
    return branch.effective_currency or branch.company.base_currency


def _public_media_url(storefront: OnlineStorefront, value: str | None) -> str | None:
    raw = (value or "").strip()
    if not raw:
        return None
    if raw.startswith(("http://", "https://")):
        return raw
    if raw.startswith("/media/logos/"):
        return f"/api/v1/public/storefront/{storefront.slug}/logo/"
    if raw.startswith("/media/produits/"):
        return None
    return None


def _safe_media_path(raw: str, prefix: str) -> str | None:
    path = (raw or "").strip()
    if path.startswith("/media/"):
        path = path[len("/media/"):]
    path = path.lstrip("/").replace("\\", "/")
    if ".." in path or not path.startswith(prefix):
        return None
    return path


def _serve_media_path(path: str | None) -> FileResponse:
    if not path or not default_storage.exists(path):
        raise Http404
    try:
        handle = default_storage.open(path, "rb")
    except (FileNotFoundError, OSError):
        raise Http404
    content_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
    response = FileResponse(handle, content_type=content_type)
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "private, max-age=300"
    return response


def get_or_create_storefront(branch) -> OnlineStorefront:
    existing = OnlineStorefront.objects.filter(branch=branch).first()
    if existing is not None:
        return existing
    base = slugify(branch.code) or f"branche-{branch.id}"
    slug = base[:56]
    suffix = 1
    while OnlineStorefront.objects.filter(slug=slug).exists():
        suffix += 1
        slug = f"{base[:48]}-{branch.id}" + (f"-{suffix}" if suffix > 1 else "")
    try:
        return OnlineStorefront.objects.create(branch=branch, slug=slug)
    except IntegrityError:
        existing = OnlineStorefront.objects.filter(branch=branch).first()
        if existing is not None:
            return existing
        raise


def storefront_by_slug(slug: str) -> OnlineStorefront:
    storefront = (
        OnlineStorefront.objects.select_related(
            "branch", "branch__company", "branch__company__base_currency", "branch__currency"
        )
        .filter(slug__iexact=(slug or "").strip(), is_enabled=True, branch__is_active=True)
        .first()
    )
    if storefront is None:
        raise Http404
    return storefront


def storefront_payload(storefront: OnlineStorefront) -> dict:
    branch = storefront.branch
    company = branch.company
    currency = _currency_of_branch(branch)
    return {
        "slug": storefront.slug,
        "public_path": f"/#/commander/{storefront.slug}",
        "is_enabled": storefront.is_enabled,
        "pickup_enabled": storefront.pickup_enabled,
        "delivery_enabled": storefront.delivery_enabled,
        "delivery_fee": _money(storefront.delivery_fee),
        "mobile_money_number": storefront.mobile_money_number,
        "instructions": storefront.instructions,
        "branch": {
            "id": branch.id,
            "name": branch.name,
            "code": branch.code,
            "city": branch.city,
            "phone": branch.phone,
        },
        "company": {
            "name": company.name,
            "logo_url": _public_media_url(storefront, company.logo),
        },
        "currency": _currency_payload(currency),
        "currency_symbol": (currency.symbol if currency else "") or "FC",
    }


def public_catalog(storefront: OnlineStorefront) -> dict:
    branch = storefront.branch
    # Disponible = quantité − réservé, exactement la règle appliquée au moment de commander.
    stock_quantity = Coalesce(
        Subquery(
            Stock.objects.filter(branch=branch, variant=OuterRef("pk"))
            .annotate(available=F("quantity") - F("reserved"))
            .values("available")[:1],
            output_field=_QUANTITY,
        ),
        Decimal("0"),
        output_field=_QUANTITY,
    )
    variants = (
        ProductVariant.objects.filter(
            company_id=branch.company_id,
            status=ProductVariant.Status.ACTIVE,
            product__status=Product.Status.ACTIVE,
            product__company_id=branch.company_id,
        )
        .select_related("product", "product__category")
        .annotate(stock_qty=stock_quantity)
        .order_by("product__name", "name", "id")
    )
    currency = _currency_of_branch(branch)
    results = []
    categories: dict[int, dict] = {}
    for variant in variants:
        product = variant.product
        tracked = bool(product.track_stock)
        available = variant.stock_qty or Decimal("0")
        if tracked and available <= 0:
            continue
        price = variant.price if variant.price is not None else product.sale_price
        if price is None or price <= 0:
            continue
        image = _public_media_url(storefront, (product.image_urls or [None])[0])
        if image is None and product.image_urls:
            image = f"/api/v1/public/storefront/{storefront.slug}/products/{variant.id}/image/"
        max_quantity = None
        if tracked:
            max_quantity = min(max(1, int(available)), 50)
        category = product.category
        if category is not None:
            categories[category.id] = {"id": category.id, "name": category.name}
        results.append(
            {
                "id": variant.id,
                "product_id": product.id,
                "name": product.name,
                "variant_name": _display_variant_name(product, variant),
                "sku": variant.sku,
                "category_id": category.id if category else None,
                "category_name": category.name if category else "",
                "unit": product.base_unit,
                "price": _money(price),
                "image": image,
                "track_stock": tracked,
                "is_weighted": bool(product.is_weighted),
                "max_quantity": max_quantity,
            }
        )
    return {
        "count": len(results),
        "currency": _currency_payload(currency),
        "categories": sorted(categories.values(), key=lambda item: item["name"].lower()),
        "results": results,
    }


def _serialize_line(
    line: OnlineOrderLine,
    *,
    public: bool = False,
    order_branch_id: int | None = None,
    stock_map: dict[tuple[int, int], Decimal] | None = None,
) -> dict:
    payload = {
        "id": line.id,
        "variant": line.variant_id,
        "product_name": line.product_name,
        "variant_name": line.variant_name,
        "sku": line.sku,
        "unit_price": _money(line.unit_price),
        "requested_quantity": str(line.requested_quantity),
        "confirmed_quantity": str(line.confirmed_quantity),
        "quantity": str(line.confirmed_quantity if line.confirmed_quantity else line.requested_quantity),
        "line_total": _money(line.line_total),
    }
    if not public:
        product = line.variant.product if line.variant_id and line.variant else None
        tracked = bool(product.track_stock) if product is not None else False
        available = stock_map.get((order_branch_id, line.variant_id)) if stock_map is not None else None
        if available is None:
            available = Decimal("0")
        payload.update(
            {
                "unit": product.base_unit if product is not None else "",
                "is_weighted": bool(product.is_weighted) if product is not None else False,
                "track_stock": tracked,
                "stock_quantity": str(quantize_money(available, places=3)) if tracked else None,
                "stock_state": "untracked" if not tracked else ("in" if available > 0 else "out"),
            }
        )
    return payload


def _stock_map_for_orders(orders) -> dict[tuple[int, int], Decimal]:
    pairs = {(order.branch_id, line.variant_id) for order in orders for line in order.lines.all()}
    if not pairs:
        return {}
    branch_ids = {branch_id for branch_id, _ in pairs}
    variant_ids = {variant_id for _, variant_id in pairs}
    result: dict[tuple[int, int], Decimal] = {}
    rows = Stock.objects.filter(branch_id__in=branch_ids, variant_id__in=variant_ids).values_list(
        "branch_id", "variant_id", "quantity", "reserved"
    )
    for branch_id, variant_id, quantity, reserved in rows:
        result[(branch_id, variant_id)] = Decimal(quantity or 0) - Decimal(reserved or 0)
    return result


def _serialize_events(order: OnlineOrder, *, public: bool = False) -> list[dict]:
    rows = []
    for event in order.events.all():
        row = {
            "status": event.status,
            "status_label": OnlineOrder.Status(event.status).label if event.status in OnlineOrder.Status.values else event.status,
            "label": event.label,
            "created_at": event.created_at.isoformat(),
        }
        if not public:
            row["actor_id"] = event.actor_id
            row["actor_name"] = event.actor.full_name if event.actor_id and event.actor else ""
        rows.append(row)
    return rows


def serialize_public_order(order: OnlineOrder, *, include_token: bool = False) -> dict:
    payload = {
        "number": order.number,
        "status": order.status,
        "status_label": order.get_status_display(),
        "fulfillment": order.fulfillment,
        "fulfillment_label": order.get_fulfillment_display(),
        "payment_method": order.payment_method,
        "payment_method_label": order.get_payment_method_display(),
        "customer_name": order.customer_name,
        "delivery_fee": _money(order.delivery_fee),
        "subtotal": _money(order.subtotal),
        "total": _money(order.total),
        "currency": _currency_payload(order.currency),
        "reject_reason": order.reject_reason if order.status == OnlineOrder.Status.REJECTED else "",
        "lines": [_serialize_line(line, public=True) for line in order.lines.all()],
        "events": _serialize_events(order, public=True),
        "created_at": order.created_at.isoformat(),
        "updated_at": order.updated_at.isoformat(),
    }
    if include_token:
        payload["tracking_token"] = order.tracking_token
        payload["tracking_url"] = f"/api/v1/public/storefront/{order.branch.online_storefront.slug}/orders/{order.tracking_token}/"
    return payload


def serialize_staff_order(order: OnlineOrder, stock_map: dict[tuple[int, int], Decimal] | None = None) -> dict:
    if stock_map is None:
        stock_map = _stock_map_for_orders([order])
    return {
        "id": order.id,
        "number": order.number,
        "branch": order.branch_id,
        "branch_name": order.branch.name,
        "status": order.status,
        "status_label": order.get_status_display(),
        "customer_name": order.customer_name,
        "phone": order.phone,
        "fulfillment": order.fulfillment,
        "fulfillment_label": order.get_fulfillment_display(),
        "address": order.address,
        "payment_method": order.payment_method,
        "payment_method_label": order.get_payment_method_display(),
        "payment_reference": order.payment_reference,
        "notes": order.notes,
        "has_prescription": bool(order.prescription_file),
        "prescription_url": f"/online-orders/{order.id}/prescription/" if order.prescription_file else None,
        "delivery_fee": _money(order.delivery_fee),
        "subtotal": _money(order.subtotal),
        "total": _money(order.total),
        "currency": _currency_payload(order.currency),
        "reject_reason": order.reject_reason,
        "version": order.version,
        "completed_at": order.completed_at.isoformat() if order.completed_at else None,
        "created_at": order.created_at.isoformat(),
        "updated_at": order.updated_at.isoformat(),
        "lines": [
            _serialize_line(line, order_branch_id=order.branch_id, stock_map=stock_map)
            for line in order.lines.all()
        ],
        "events": _serialize_events(order),
    }


# -- validation ----------------------------------------------------------------------------------


class PublicOrderLineInputSerializer(serializers.Serializer):
    variant = serializers.IntegerField(min_value=1)
    quantity = LocalDecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"), max_value=Decimal("9999"))


class PublicOrderInputSerializer(serializers.Serializer):
    customer_name = serializers.CharField(max_length=120)
    phone = serializers.CharField(max_length=30)
    fulfillment = serializers.ChoiceField(choices=OnlineOrder.Fulfillment.choices)
    address = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    payment_method = serializers.ChoiceField(choices=OnlineOrder.OnlinePaymentMethod.choices)
    payment_reference = serializers.CharField(max_length=128, required=False, allow_blank=True, default="")
    notes = serializers.CharField(max_length=1000, required=False, allow_blank=True, default="")
    lines = PublicOrderLineInputSerializer(many=True)

    def validate_customer_name(self, value):
        clean = " ".join(str(value or "").split()).strip()
        if len(clean) < 2:
            raise serializers.ValidationError("Indiquez votre nom (2 caractères minimum).")
        return clean

    def validate_phone(self, value):
        clean = " ".join(str(value or "").split()).strip()
        if not _PHONE_RE.fullmatch(clean):
            raise serializers.ValidationError("Numéro de téléphone invalide.")
        return clean

    def validate(self, attrs):
        lines = attrs.get("lines") or []
        if not lines:
            raise serializers.ValidationError({"lines": "Ajoutez au moins un produit."})
        if len(lines) > 30:
            raise serializers.ValidationError({"lines": "Une commande ne peut pas dépasser 30 lignes."})
        seen = set()
        for line in lines:
            if line["variant"] in seen:
                raise serializers.ValidationError({"lines": "Un même produit ne peut apparaître qu'une fois."})
            seen.add(line["variant"])
        if attrs.get("fulfillment") == OnlineOrder.Fulfillment.DELIVERY and len((attrs.get("address") or "").strip()) < 5:
            raise serializers.ValidationError({"address": "Indiquez l'adresse de livraison."})
        attrs["address"] = (attrs.get("address") or "").strip()
        attrs["payment_reference"] = (attrs.get("payment_reference") or "").strip()
        attrs["notes"] = (attrs.get("notes") or "").strip()
        return attrs


class StorefrontSettingsInputSerializer(serializers.Serializer):
    is_enabled = serializers.BooleanField(required=False)
    pickup_enabled = serializers.BooleanField(required=False)
    delivery_enabled = serializers.BooleanField(required=False)
    delivery_fee = LocalDecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0"), required=False)
    mobile_money_number = serializers.CharField(max_length=32, required=False, allow_blank=True)
    instructions = serializers.CharField(max_length=255, required=False, allow_blank=True)


# -- services ------------------------------------------------------------------------------------


def _variant_map_for_order(branch, lines_data):
    variant_ids = [line["variant"] for line in lines_data]
    variants = {
        variant.id: variant
        for variant in ProductVariant.objects.select_related("product", "product__category").filter(
            id__in=variant_ids,
            company_id=branch.company_id,
            status=ProductVariant.Status.ACTIVE,
            product__status=Product.Status.ACTIVE,
            product__company_id=branch.company_id,
        )
    }
    if len(variants) != len(set(variant_ids)):
        raise BusinessRuleViolation("Un ou plusieurs produits ne sont plus disponibles.")
    return variants


def _check_stock(branch, variant, quantity: Decimal) -> None:
    product = variant.product
    if not product.track_stock:
        return
    stock = Stock.objects.filter(branch=branch, variant=variant).first()
    available = stock.available if stock is not None else Decimal("0")
    if available <= 0:
        raise OutOfStock(f"{product.name} est en rupture de stock.")
    if quantity > available:
        raise OutOfStock(f"Stock insuffisant pour {product.name} (disponible : {available}).")


def create_public_order(
    *,
    storefront: OnlineStorefront,
    data: dict,
    idempotency_key: str | None,
    prescription_upload=None,
    request=None,
) -> tuple[OnlineOrder, bool]:
    branch = storefront.branch
    if data["fulfillment"] == OnlineOrder.Fulfillment.PICKUP and not storefront.pickup_enabled:
        raise BusinessRuleViolation("Le retrait au comptoir n'est pas proposé par cette pharmacie.")
    if data["fulfillment"] == OnlineOrder.Fulfillment.DELIVERY and not storefront.delivery_enabled:
        raise BusinessRuleViolation("La livraison n'est pas proposée par cette pharmacie.")
    key = (idempotency_key or "").strip()[:64] or None
    if key:
        existing = (
            OnlineOrder.objects.select_related("branch", "branch__online_storefront", "currency")
            .prefetch_related("lines", "events__actor")
            .filter(branch=branch, idempotency_key=key)
            .first()
        )
        if existing is not None:
            if existing.phone == data.get("phone"):
                return existing, False
            raise BusinessRuleViolation("Cette clé d'idempotence a déjà été utilisée.")
    variants = _variant_map_for_order(branch, data["lines"])
    prescription_path = ""
    if prescription_upload is not None:
        extension, error, content = read_image(prescription_upload, "prescription")
        if error is not None:
            raise serializers.ValidationError({"prescription": error[1]})
        prescription_path = default_storage.save(
            f"private/online_orders/{uuid.uuid4().hex}{extension}", ContentFile(content)
        )
    try:
        with transaction.atomic():
            lines = []
            subtotal = Decimal("0")
            for raw in data["lines"]:
                variant = variants[raw["variant"]]
                product = variant.product
                quantity = Decimal(raw["quantity"])
                _check_stock(branch, variant, quantity)
                price = variant.price if variant.price is not None else product.sale_price
                if price is None or price <= 0:
                    raise BusinessRuleViolation(f"{product.name} n'est pas en vente.")
                unit_price = quantize_money(price)
                line_total = quantize_money(unit_price * quantity)
                subtotal += line_total
                lines.append(
                    {
                        "variant": variant,
                        "product_name": product.name,
                        "variant_name": _display_variant_name(product, variant),
                        "sku": variant.sku,
                        "unit_price": unit_price,
                        "requested_quantity": quantity,
                        "confirmed_quantity": quantity,
                        "line_total": line_total,
                    }
                )
            delivery_fee = (
                quantize_money(storefront.delivery_fee)
                if data["fulfillment"] == OnlineOrder.Fulfillment.DELIVERY
                else Decimal("0")
            )
            subtotal = quantize_money(subtotal)
            total = quantize_money(subtotal + delivery_fee)
            currency = _currency_of_branch(branch)
            number = next_formatted(
                f"online-order:{branch.id}",
                "CMD-",
                4,
                lambda: OnlineOrder.objects.filter(branch=branch, number__startswith="CMD-").values_list(
                    "number", flat=True
                ),
            )
            order = OnlineOrder.objects.create(
                company=branch.company,
                branch=branch,
                number=number,
                status=OnlineOrder.Status.NEW,
                customer_name=data["customer_name"],
                phone=data["phone"],
                fulfillment=data["fulfillment"],
                address=data.get("address", ""),
                payment_method=data["payment_method"],
                payment_reference=data.get("payment_reference", ""),
                notes=data.get("notes", ""),
                prescription_file=prescription_path,
                delivery_fee=delivery_fee,
                subtotal=subtotal,
                total=total,
                currency=currency,
                idempotency_key=key,
            )
            for line in lines:
                OnlineOrderLine.objects.create(order=order, **line)
            order.event("Commande reçue", status=OnlineOrder.Status.NEW)
            currency_symbol = (currency.symbol if currency else "") or "FC"
            Notification.objects.create(
                company=branch.company,
                branch=branch,
                title=f"Nouvelle commande en ligne · {order.number}"[:120],
                message=(
                    f"{order.customer_name} · {order.lines.count()} ligne(s) · "
                    f"{_money(order.total)} {currency_symbol} · {order.get_fulfillment_display()}."
                ),
                level=Notification.Level.WARNING,
                is_active=True,
            )
            record_audit(
                action=AuditAction.CREATE,
                request=request,
                user=None,
                company=branch.company,
                branch=branch,
                model_name="OnlineOrder",
                object_id=order.pk,
                reason=f"Nouvelle commande en ligne {order.number}",
                changes={"total": str(order.total), "lines": len(lines), "fulfillment": order.fulfillment},
            )
            order = (
                OnlineOrder.objects.select_related("branch", "branch__online_storefront", "currency")
                .prefetch_related("lines", "events__actor")
                .get(pk=order.pk)
            )
            return order, True
    except Exception:
        if prescription_path:
            try:
                default_storage.delete(prescription_path)
            except OSError:
                pass
        raise


def _locked_order(order_id: int) -> OnlineOrder:
    try:
        return (
            OnlineOrder.objects.select_for_update()
            .select_related("branch", "branch__online_storefront", "currency")
            .prefetch_related("lines__variant__product", "events__actor")
            .get(pk=order_id)
        )
    except OnlineOrder.DoesNotExist:
        raise Http404


def _check_version(order: OnlineOrder, raw_version):
    if raw_version in (None, ""):
        return
    try:
        expected = int(raw_version)
    except (TypeError, ValueError):
        raise BusinessRuleViolation("Version de commande invalide.")
    if expected != order.version:
        raise BusinessRuleViolation(
            "Cette commande a été modifiée sur un autre poste. Rechargez-la avant de réessayer."
        )


def _audit_order(order: OnlineOrder, action, request, reason: str, changes: dict | None = None):
    record_audit(
        action=action,
        request=request,
        user=getattr(request, "user", None) if getattr(request, "user", None) and request.user.is_authenticated else None,
        company=order.company,
        branch=order.branch,
        model_name="OnlineOrder",
        object_id=order.pk,
        reason=reason,
        changes=changes or {},
    )


def confirm_order(order: OnlineOrder, data: dict, request) -> OnlineOrder:
    with transaction.atomic():
        locked = _locked_order(order.pk)
        if locked.status != OnlineOrder.Status.NEW:
            raise BusinessRuleViolation("Cette commande n'est plus nouvelle : rechargez la liste.")
        _check_version(locked, data.get("version"))
        raw_lines = data.get("lines")
        if raw_lines is not None:
            if not isinstance(raw_lines, list) or not raw_lines:
                raise BusinessRuleViolation("La confirmation doit contenir au moins une ligne.")
            by_id = {line.id: line for line in locked.lines.all()}
            seen = set()
            for raw in raw_lines:
                if not isinstance(raw, dict):
                    raise BusinessRuleViolation("Ligne de confirmation invalide.")
                try:
                    line_id = int(raw.get("id") or raw.get("line") or raw.get("line_id"))
                    quantity = Decimal(str(raw.get("confirmed_quantity", raw.get("quantity"))))
                except (TypeError, ValueError, InvalidOperation):
                    raise BusinessRuleViolation("Quantité confirmée invalide.")
                line = by_id.get(line_id)
                if line is None:
                    raise BusinessRuleViolation("Cette ligne n'appartient pas à la commande.")
                if line_id in seen:
                    raise BusinessRuleViolation("Ligne de confirmation en double.")
                seen.add(line_id)
                if quantity < 0 or quantity > line.requested_quantity:
                    raise BusinessRuleViolation("La quantité confirmée doit rester entre 0 et la quantité demandée.")
                _check_stock(locked.branch, line.variant, quantity) if quantity > 0 else None
                line.confirmed_quantity = quantity
                line.save(update_fields=["confirmed_quantity"])
            if not any(line.confirmed_quantity > 0 for line in locked.lines.all()):
                raise BusinessRuleViolation("Confirmez au moins un article de la commande.")
        subtotal = Decimal("0")
        for line in locked.lines.all():
            if line.confirmed_quantity > 0:
                _check_stock(locked.branch, line.variant, line.confirmed_quantity)
                line.line_total = quantize_money(line.unit_price * line.confirmed_quantity)
            else:
                line.line_total = Decimal("0")
            line.save(update_fields=["confirmed_quantity", "line_total"])
            subtotal += line.line_total
        locked.subtotal = quantize_money(subtotal)
        delivery_fee = locked.delivery_fee if locked.fulfillment == OnlineOrder.Fulfillment.DELIVERY else Decimal("0")
        locked.delivery_fee = quantize_money(delivery_fee)
        locked.total = quantize_money(locked.subtotal + locked.delivery_fee)
        if "payment_reference" in data and data.get("payment_reference") is not None:
            locked.payment_reference = str(data.get("payment_reference")).strip()[:128]
        locked.status = OnlineOrder.Status.CONFIRMED
        locked.version += 1
        locked.save()
        locked.event("Commande confirmée", actor=request.user, status=locked.status)
        _audit_order(locked, AuditAction.UPDATE, request, "Commande en ligne confirmée", {"total": str(locked.total)})
        return _reload_order(locked.pk)


def _reload_order(pk: int) -> OnlineOrder:
    return (
        OnlineOrder.objects.select_related("branch", "branch__online_storefront", "currency")
        .prefetch_related("lines__variant__product", "events__actor")
        .get(pk=pk)
    )


def reject_order(order: OnlineOrder, data: dict, request) -> OnlineOrder:
    reason = (data.get("reason") or "").strip()
    if not reason:
        raise BusinessRuleViolation("Indiquez le motif du refus.")
    with transaction.atomic():
        locked = _locked_order(order.pk)
        if locked.status not in (OnlineOrder.Status.NEW, OnlineOrder.Status.CONFIRMED):
            raise BusinessRuleViolation("Cette commande ne peut plus être refusée.")
        _check_version(locked, data.get("version"))
        locked.status = OnlineOrder.Status.REJECTED
        locked.reject_reason = reason[:255]
        locked.version += 1
        locked.save()
        locked.event(f"Commande refusée : {reason[:160]}", actor=request.user, status=locked.status)
        _audit_order(locked, AuditAction.UPDATE, request, "Commande en ligne refusée", {"reason": locked.reject_reason})
        return _reload_order(locked.pk)


def ready_order(order: OnlineOrder, data: dict, request) -> OnlineOrder:
    with transaction.atomic():
        locked = _locked_order(order.pk)
        if locked.status != OnlineOrder.Status.CONFIRMED or locked.fulfillment != OnlineOrder.Fulfillment.PICKUP:
            raise BusinessRuleViolation("Seule une commande confirmée en retrait au comptoir peut être marquée prête.")
        _check_version(locked, data.get("version"))
        locked.status = OnlineOrder.Status.READY
        locked.version += 1
        locked.save()
        locked.event("Commande prête au comptoir", actor=request.user, status=locked.status)
        _audit_order(locked, AuditAction.UPDATE, request, "Commande en ligne prête au comptoir")
        return _reload_order(locked.pk)


def delivery_order(order: OnlineOrder, data: dict, request) -> OnlineOrder:
    with transaction.atomic():
        locked = _locked_order(order.pk)
        if locked.status != OnlineOrder.Status.CONFIRMED or locked.fulfillment != OnlineOrder.Fulfillment.DELIVERY:
            raise BusinessRuleViolation("Seule une commande confirmée en livraison peut partir en livraison.")
        _check_version(locked, data.get("version"))
        locked.status = OnlineOrder.Status.IN_DELIVERY
        locked.version += 1
        locked.save()
        locked.event("Commande en cours de livraison", actor=request.user, status=locked.status)
        _audit_order(locked, AuditAction.UPDATE, request, "Commande en ligne en livraison")
        return _reload_order(locked.pk)


def complete_order(order: OnlineOrder, data: dict, request) -> OnlineOrder:
    with transaction.atomic():
        locked = _locked_order(order.pk)
        if locked.status not in (OnlineOrder.Status.READY, OnlineOrder.Status.IN_DELIVERY):
            raise BusinessRuleViolation("La commande doit être prête ou en livraison avant d'être encaissée.")
        _check_version(locked, data.get("version"))
        if data.get("payment_reference") is not None:
            locked.payment_reference = str(data.get("payment_reference")).strip()[:128]
        locked.status = OnlineOrder.Status.COMPLETED
        locked.completed_at = timezone.now()
        locked.version += 1
        locked.save()
        locked.event("Commande encaissée", actor=request.user, status=locked.status)
        _audit_order(locked, AuditAction.UPDATE, request, "Commande en ligne encaissée", {"total": str(locked.total)})
        return _reload_order(locked.pk)


def reopen_order(order: OnlineOrder, data: dict, request) -> OnlineOrder:
    with transaction.atomic():
        locked = _locked_order(order.pk)
        if locked.status != OnlineOrder.Status.REJECTED:
            raise BusinessRuleViolation("Seule une commande refusée peut être réouverte.")
        _check_version(locked, data.get("version"))
        locked.status = OnlineOrder.Status.NEW
        locked.reject_reason = ""
        locked.version += 1
        locked.save()
        locked.event("Commande réouverte", actor=request.user, status=locked.status)
        _audit_order(locked, AuditAction.UPDATE, request, "Commande en ligne réouverte")
        return _reload_order(locked.pk)


def _decode_base64_prescription(raw) -> bytes | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    clean = raw.strip()
    if clean.startswith("data:"):
        _, _, clean = clean.partition(",")
    # Refuser avant décodage : un corps de plusieurs dizaines de Mo ne doit pas être alloué.
    if len(clean) > 3 * 1024 * 1024:
        raise serializers.ValidationError({"prescription": "Ordonnance trop volumineuse (2 Mo max)."})
    try:
        content = base64.b64decode(clean, validate=True)
    except (ValueError, TypeError):
        raise serializers.ValidationError({"prescription": "Image d'ordonnance invalide."})
    if len(content) > 2 * 1024 * 1024:
        raise serializers.ValidationError({"prescription": "Ordonnance trop volumineuse (2 Mo max)."})
    from django.core.files.uploadedfile import SimpleUploadedFile

    return SimpleUploadedFile("ordonnance.jpg", content)


# -- public views --------------------------------------------------------------------------------


class PublicStorefrontView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_catalog"

    def get(self, request, slug):
        storefront = storefront_by_slug(slug)
        return Response(storefront_payload(storefront))


class PublicCatalogView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_catalog"

    def get(self, request, slug):
        storefront = storefront_by_slug(slug)
        return Response(public_catalog(storefront))


class PublicLogoView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_catalog"

    def get(self, request, slug):
        storefront = storefront_by_slug(slug)
        company = storefront.branch.company
        path = _safe_media_path(company.logo, "logos/")
        return _serve_media_path(path)


class PublicProductImageView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_catalog"

    def get(self, request, slug, variant_id):
        storefront = storefront_by_slug(slug)
        variant = (
            ProductVariant.objects.select_related("product")
            .filter(pk=variant_id, company_id=storefront.branch.company_id, product__status=Product.Status.ACTIVE)
            .first()
        )
        if variant is None:
            raise Http404
        product = variant.product
        if not product.image_urls:
            raise Http404
        path = _safe_media_path(product.image_urls[0], "produits/")
        return _serve_media_path(path)


class PublicOrderCreateView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_orders"
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def post(self, request, slug):
        storefront = storefront_by_slug(slug)
        raw = request.data
        prescription_upload = request.FILES.get("prescription")
        if request.content_type and request.content_type.startswith("multipart/"):
            payload = {}
            for field in (
                "customer_name",
                "phone",
                "fulfillment",
                "address",
                "payment_method",
                "payment_reference",
                "notes",
                "idempotency_key",
            ):
                value = raw.get(field)
                if value is not None:
                    payload[field] = value
            lines_raw = raw.get("lines")
            if isinstance(lines_raw, str):
                try:
                    lines_raw = json.loads(lines_raw)
                except ValueError:
                    raise serializers.ValidationError({"lines": "Format des lignes invalide."})
            payload["lines"] = lines_raw
            if raw.get("prescription_base64"):
                prescription_upload = _decode_base64_prescription(raw.get("prescription_base64"))
        else:
            payload = raw
            if isinstance(payload, dict) and payload.get("prescription_base64"):
                prescription_upload = _decode_base64_prescription(payload.get("prescription_base64"))
        serializer = PublicOrderInputSerializer(data=payload)
        serializer.is_valid(raise_exception=True)
        key = request.headers.get("Idempotency-Key") or (payload.get("idempotency_key") if isinstance(payload, dict) else None)
        order, created = create_public_order(
            storefront=storefront,
            data=serializer.validated_data,
            idempotency_key=str(key) if key else None,
            prescription_upload=prescription_upload,
            request=request,
        )
        return Response(
            serialize_public_order(order, include_token=True),
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class PublicOrderTrackView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_tracking"

    def get(self, request, slug, token):
        storefront = storefront_by_slug(slug)
        if not token or len(token) > 64 or not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", token):
            raise Http404
        order = (
            OnlineOrder.objects.select_related("branch", "branch__online_storefront", "currency")
            .prefetch_related("lines", "events__actor")
            .filter(branch=storefront.branch, tracking_token=token)
            .first()
        )
        if order is None:
            raise Http404
        return Response(serialize_public_order(order, include_token=False))


# -- staff viewset -------------------------------------------------------------------------------


class OnlineOrderViewSet(ScopedQuerysetMixin, viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SALE_VIEW, "*": pc.SALE_CREATE}
    queryset = (
        OnlineOrder.objects.select_related("branch", "branch__online_storefront", "currency")
        .prefetch_related("lines__variant__product", "events__actor")
        .order_by("-created_at", "-id")
    )
    scope_field = "branch_id"
    http_method_names = ["get", "post", "patch", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        active = resolve_active_branch(self.request)
        if active is not None:
            qs = qs.filter(branch=active)
        elif not self.request.user.is_super_admin:
            qs = qs.filter(branch_id__in=get_allowed_branch_ids(self.request.user))
        return qs

    def _filtered_queryset(self):
        qs = self.get_queryset()
        params = self.request.query_params
        status_value = (params.get("status") or "").strip()
        if status_value:
            if status_value not in OnlineOrder.Status.values:
                raise BusinessRuleViolation("Statut de commande inconnu.")
            qs = qs.filter(status=status_value)
        updated_after = (params.get("updated_after") or "").strip()
        if updated_after:
            parsed = parse_datetime(updated_after)
            if parsed is None:
                raise BusinessRuleViolation("Date de synchronisation invalide.")
            if timezone.is_naive(parsed):
                parsed = timezone.make_aware(parsed, timezone.get_current_timezone())
            qs = qs.filter(updated_at__gt=parsed)
        return qs

    def list(self, request):
        branch = resolve_active_branch(request)
        try:
            limit = int(request.query_params.get("limit") or 200)
        except ValueError:
            raise BusinessRuleViolation("Limite invalide.")
        limit = max(1, min(limit, 500))
        # Horodatage pris AVANT la lecture : une commande modifiée pendant la requête sera revue
        # au battement suivant (au pire un doublon idempotent), jamais sautée.
        server_time = timezone.now()
        qs = self._filtered_queryset()
        rows = list(qs[:limit])
        stock_map = _stock_map_for_orders(rows)
        storefront = None
        if branch is not None:
            storefront = storefront_payload(get_or_create_storefront(branch))
        return Response(
            {
                "server_time": server_time.isoformat(),
                "orders": [serialize_staff_order(order, stock_map) for order in rows],
                "storefront": storefront,
                "new_count": sum(1 for order in rows if order.status == OnlineOrder.Status.NEW),
            }
        )

    def retrieve(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(order))

    @action(
        detail=False,
        methods=["get", "post", "patch"],
        url_path="settings",
        required_permissions={"GET": pc.SALE_VIEW, "POST": pc.SETTINGS_MANAGE, "PATCH": pc.SETTINGS_MANAGE},
    )
    def storefront_settings(self, request):
        branch = resolve_active_branch(request)
        if branch is None:
            raise BusinessRuleViolation("Sélectionnez une branche active pour gérer la vitrine.")
        storefront = get_or_create_storefront(branch)
        if request.method in ("POST", "PATCH"):
            serializer = StorefrontSettingsInputSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
            before = {
                "is_enabled": storefront.is_enabled,
                "pickup_enabled": storefront.pickup_enabled,
                "delivery_enabled": storefront.delivery_enabled,
                "delivery_fee": str(storefront.delivery_fee),
                "mobile_money_number": storefront.mobile_money_number,
                "instructions": storefront.instructions,
            }
            for field in (
                "is_enabled",
                "pickup_enabled",
                "delivery_enabled",
                "delivery_fee",
                "mobile_money_number",
                "instructions",
            ):
                if field in data:
                    setattr(storefront, field, data[field])
            if not storefront.pickup_enabled and not storefront.delivery_enabled:
                raise BusinessRuleViolation("Gardez au moins un mode de réception : retrait ou livraison.")
            storefront.save()
            after = {
                "is_enabled": storefront.is_enabled,
                "pickup_enabled": storefront.pickup_enabled,
                "delivery_enabled": storefront.delivery_enabled,
                "delivery_fee": str(storefront.delivery_fee),
                "mobile_money_number": storefront.mobile_money_number,
                "instructions": storefront.instructions,
            }
            record_audit(
                action=AuditAction.UPDATE,
                request=request,
                user=request.user,
                company=branch.company,
                branch=branch,
                model_name="OnlineStorefront",
                object_id=storefront.pk,
                reason="Réglages de la vitrine commandes en ligne",
                changes={k: {"before": before[k], "after": after[k]} for k in after if before[k] != after[k]},
            )
        return Response(storefront_payload(storefront))

    @action(detail=True, methods=["get"])
    def prescription(self, request, pk=None):
        order = self.get_object()
        path = order.prescription_file
        if not path or not _RECEIPT_PATH_RE.fullmatch(path):
            raise Http404
        try:
            handle = default_storage.open(path, "rb")
        except (FileNotFoundError, OSError):
            raise Http404
        content_type = "image/png" if path.lower().endswith(".png") else "image/jpeg"
        response = FileResponse(handle, content_type=content_type, filename=f"ordonnance-{order.number}.jpg")
        response["Cache-Control"] = "private, no-store"
        response["X-Content-Type-Options"] = "nosniff"
        return response

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_CREATE)
    def confirm(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(confirm_order(order, request.data, request)))

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_CREATE)
    def reject(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(reject_order(order, request.data, request)))

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_CREATE)
    def ready(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(ready_order(order, request.data, request)))

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_CREATE)
    def delivery(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(delivery_order(order, request.data, request)))

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_CREATE)
    def complete(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(complete_order(order, request.data, request)))

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_CREATE)
    def reopen(self, request, pk=None):
        order = self.get_object()
        return Response(serialize_staff_order(reopen_order(order, request.data, request)))
