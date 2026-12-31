"""Historique complet d'un produit : arrivées, ventes, lots et mouvements en un seul endroit."""

from datetime import date, timedelta
from decimal import Decimal

from django.db.models import DecimalField, F, Q, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from core import permission_codes as pc
from core.exceptions import InvalidPeriod
from core.permissions import has_permission_code
from inventory.models import Lot, MovementType, Stock, StockMovement
from inventory.serializers import StockMovementSerializer
from products.models import ProductVariant
from purchases.models import PurchaseOrder
from sales.models import Return, Sale, SaleLine

ARRIVAL_TYPES = (
    MovementType.INITIAL,
    MovementType.PURCHASE_IN,
    MovementType.TRANSFER_IN,
    MovementType.INVENTORY_GAIN,
)
EXPIRY_SOON_DAYS = 30
DEFAULT_PAGE_SIZE = 25
MAX_PAGE_SIZE = 100


def _date_param(params, name):
    raw = (params.get(name) or params.get({"date_from": "debut", "date_to": "fin"}.get(name, name)) or "").strip()
    if not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise InvalidPeriod("Les dates doivent s'écrire AAAA-MM-JJ.")


def _int_param(params, name):
    raw = (params.get(name) or "").strip()
    if not raw:
        return None
    try:
        return int(raw)
    except ValueError:
        raise InvalidPeriod(f"Paramètre « {name} » invalide.")


def _qty(value, allowed):
    if not allowed or value is None:
        return None
    return str(Decimal(value).quantize(Decimal("0.001")))


def _money(value, allowed):
    if not allowed or value is None:
        return None
    return str(Decimal(value).quantize(Decimal("0.01")))


def _expiry_state(lot, today):
    if lot.quantity <= 0:
        return "empty"
    if lot.expiry_date is None:
        return "ok"
    if lot.expiry_date < today:
        return "expired"
    if lot.expiry_date <= today + timedelta(days=EXPIRY_SOON_DAYS):
        return "soon"
    return "ok"


def _sale_map(ids):
    if not ids:
        return {}
    return {
        sale.id: sale
        for sale in Sale.objects.filter(id__in=ids).select_related("customer").only(
            "id", "number", "status", "occurred_at", "customer__name"
        )
    }


def _return_map(ids):
    if not ids:
        return {}
    return {
        order.id: order
        for order in Return.objects.filter(id__in=ids).select_related("sale", "sale__customer").only(
            "id", "number", "sale__number", "sale__customer__name"
        )
    }


def _purchase_map(ids):
    if not ids:
        return {}
    return {
        order.id: order
        for order in PurchaseOrder.objects.filter(id__in=ids).select_related("supplier").only(
            "id", "reference", "supplier__name", "supplier_invoice_number"
        )
    }


def _document(movement, sales, returns, purchases):
    ref_type = movement.reference_type or ""
    try:
        ref_id = int(movement.reference_id) if (movement.reference_id or "").strip() else None
    except ValueError:
        ref_id = None
    if ref_type == "Sale" and ref_id in sales:
        sale = sales[ref_id]
        return {
            "kind": "sale",
            "label": f"Vente {sale.number}",
            "number": sale.number,
            "id": sale.id,
            "sale_id": sale.id,
            "sale_number": sale.number,
            "sale_status": sale.status,
            "customer_name": sale.customer.name if sale.customer_id else "",
            "occurred_at": sale.occurred_at.isoformat(),
        }
    if ref_type == "Return" and ref_id in returns:
        order = returns[ref_id]
        return {
            "kind": "return",
            "label": f"Retour {order.number}",
            "number": order.number,
            "id": order.id,
            "sale_id": order.sale_id,
            "sale_number": order.sale.number,
            "customer_name": order.sale.customer.name if order.sale.customer_id else "",
        }
    if ref_type == "PurchaseOrder" and ref_id in purchases:
        order = purchases[ref_id]
        return {
            "kind": "purchase",
            "label": f"Achat {order.reference} · {order.supplier.name}",
            "number": order.supplier_invoice_number or order.reference,
            "id": order.id,
            "supplier_name": order.supplier.name,
        }
    if ref_type == "StockTransfer":
        return {"kind": "transfer", "label": f"Transfert {movement.reference_id}", "id": ref_id}
    if movement.movement_type in ARRIVAL_TYPES:
        return {
            "kind": "arrival",
            "label": "Stock initial" if movement.movement_type == MovementType.INITIAL else movement.get_movement_type_display(),
            "id": None,
        }
    return {"kind": "other", "label": movement.get_movement_type_display(), "id": None}


def build_history(product, branch, request):
    if branch.company_id != product.company_id:
        raise PermissionDenied("Ce point de vente n'appartient pas à l'entreprise du produit.")
    params = request.query_params
    can_quantity = has_permission_code(request.user, pc.STOCK_QUANTITY)
    can_cost = has_permission_code(request.user, pc.PRODUCT_COST)

    variant_id = _int_param(params, "variant")
    variants_qs = ProductVariant.objects.filter(product=product)
    if variant_id is not None:
        variants_qs = variants_qs.filter(id=variant_id)
    variant_ids = list(variants_qs.values_list("id", flat=True))

    movements = StockMovement.objects.filter(branch=branch, variant__product=product).select_related(
        "branch", "variant", "variant__product", "lot", "created_by"
    )
    if variant_id is not None:
        movements = movements.filter(variant_id=variant_id)

    debut = _date_param(params, "date_from")
    fin = _date_param(params, "date_to")
    timeline = movements
    if debut:
        timeline = timeline.filter(created_at__date__gte=debut)
    if fin:
        timeline = timeline.filter(created_at__date__lte=fin)
    # « type » est déjà réservé au filtre du catalogue (simple, lot, service) : la nature du
    # mouvement se lit dans « nature ».
    nature = (params.get("nature") or "").strip()
    if nature:
        timeline = timeline.filter(movement_type=nature)
    lot_filter = (params.get("lot") or "").strip()
    if lot_filter:
        if lot_filter.isdigit():
            timeline = timeline.filter(Q(lot_id=int(lot_filter)) | Q(lot__code__iexact=lot_filter))
        else:
            timeline = timeline.filter(lot__code__iexact=lot_filter)
    timeline = timeline.order_by("-created_at", "-id")

    try:
        page = max(1, int(params.get("page") or 1))
    except ValueError:
        page = 1
    try:
        page_size = min(MAX_PAGE_SIZE, max(1, int(params.get("page_size") or DEFAULT_PAGE_SIZE)))
    except ValueError:
        page_size = DEFAULT_PAGE_SIZE
    total = timeline.count()
    rows = list(timeline[(page - 1) * page_size : page * page_size])

    sale_ids = {
        int(row.reference_id)
        for row in rows
        if row.reference_type == "Sale" and (row.reference_id or "").strip().isdigit()
    }
    return_ids = {
        int(row.reference_id)
        for row in rows
        if row.reference_type == "Return" and (row.reference_id or "").strip().isdigit()
    }
    purchase_ids = {
        int(row.reference_id)
        for row in rows
        if row.reference_type == "PurchaseOrder" and (row.reference_id or "").strip().isdigit()
    }
    sales = _sale_map(sale_ids)
    returns = _return_map(return_ids)
    purchases = _purchase_map(purchase_ids)

    serialized = StockMovementSerializer(rows, many=True, context={"request": request}).data
    journal = []
    for row, payload in zip(rows, serialized):
        entry = dict(payload)
        entry["variant_name"] = row.variant.name
        entry["lot_code"] = row.lot.code if row.lot_id and row.lot else ""
        entry["lot_expiry_date"] = (
            row.lot.expiry_date.isoformat() if row.lot_id and row.lot and row.lot.expiry_date else None
        )
        entry.update(_document(row, sales, returns, purchases))
        journal.append(entry)

    today = timezone.localdate()
    lots_qs = Lot.objects.filter(branch=branch, variant__product=product)
    if variant_id is not None:
        lots_qs = lots_qs.filter(variant_id=variant_id)
    lots_qs = lots_qs.select_related("variant").order_by(F("expiry_date").asc(nulls_last=True), "code")
    lots = []
    for lot in lots_qs:
        state = _expiry_state(lot, today)
        lots.append(
            {
                "id": lot.id,
                "variant": lot.variant_id,
                "variant_name": lot.variant.name,
                "sku": lot.variant.sku,
                "code": lot.code,
                "expiry_date": lot.expiry_date.isoformat() if lot.expiry_date else None,
                "days_to_expiry": (lot.expiry_date - today).days if lot.expiry_date else None,
                "quantity": _qty(lot.quantity, can_quantity),
                "unit_cost": _money(lot.unit_cost, can_cost),
                "supplier_reference": lot.supplier_reference,
                "state": state,
            }
        )

    # Résumé : les totaux du produit sur ce point de vente, indépendants des filtres du journal.
    stocks = Stock.objects.filter(branch=branch, variant_id__in=variant_ids)
    stock_total = sum((row.quantity for row in stocks), Decimal("0"))
    sale_lines = SaleLine.objects.filter(
        sale__branch=branch, variant_id__in=variant_ids
    ).exclude(sale__status=Sale.Status.VOIDED)
    sold = sale_lines.aggregate(
        units=Coalesce(
            Sum(F("quantity") - F("returned_quantity")),
            Decimal("0"),
            output_field=DecimalField(max_digits=16, decimal_places=3),
        )
    )["units"]
    sale_count = sale_lines.values("sale_id").distinct().count()

    last_sale_row = (
        sale_lines.select_related("sale", "sale__customer").order_by("-sale__occurred_at", "-id").first()
    )
    last_sale = None
    if last_sale_row is not None:
        last_sale = {
            "sale_id": last_sale_row.sale_id,
            "number": last_sale_row.sale.number,
            "occurred_at": last_sale_row.sale.occurred_at.isoformat(),
            "status": last_sale_row.sale.status,
            "quantity": _qty(last_sale_row.quantity, can_quantity),
            "returned_quantity": _qty(last_sale_row.returned_quantity, can_quantity),
            "customer_name": last_sale_row.sale.customer.name if last_sale_row.sale.customer_id else "",
            "variant_name": last_sale_row.variant_name,
            "sku": last_sale_row.sku,
        }

    arrival = (
        movements.filter(movement_type__in=ARRIVAL_TYPES, quantity__gt=0)
        .select_related("lot")
        .order_by("-created_at", "-id")
        .first()
    )
    last_arrival = None
    if arrival is not None:
        last_arrival = {
            "movement_id": arrival.id,
            "created_at": arrival.created_at.isoformat(),
            "movement_type": arrival.movement_type,
            "movement_type_label": arrival.get_movement_type_display(),
            "quantity": _qty(arrival.quantity, can_quantity),
            "reason": arrival.reason,
            "variant_name": arrival.variant.name,
            "sku": arrival.variant.sku,
            "lot_code": arrival.lot.code if arrival.lot_id and arrival.lot else "",
            "lot_expiry_date": (
                arrival.lot.expiry_date.isoformat() if arrival.lot_id and arrival.lot and arrival.lot.expiry_date else None
            ),
            "reference_type": arrival.reference_type,
            "reference_id": arrival.reference_id,
        }
        if arrival.reference_type == "PurchaseOrder" and (arrival.reference_id or "").isdigit():
            order = (
                PurchaseOrder.objects.filter(pk=int(arrival.reference_id))
                .select_related("supplier")
                .only("id", "reference", "supplier__name", "supplier_invoice_number")
                .first()
            )
            if order is not None:
                last_arrival["supplier_name"] = order.supplier.name
                last_arrival["document_number"] = order.supplier_invoice_number or order.reference

    active_lots = [lot for lot in lots if lot["state"] != "empty"]
    next_lot = next((lot for lot in active_lots if lot["expiry_date"]), None)
    last_movement = movements.order_by("-created_at", "-id").first()

    summary = {
        "stock_quantity": _qty(stock_total, can_quantity),
        "stock_value": _money(stock_total * (product.cost_price or Decimal("0")), can_quantity and can_cost),
        "total_sold": _qty(sold, can_quantity),
        "sale_count": sale_count,
        "last_sale": last_sale,
        "last_arrival": last_arrival,
        "last_movement_at": last_movement.created_at.isoformat() if last_movement else None,
        "lots_count": len(active_lots),
        "lots_expired": sum(1 for lot in active_lots if lot["state"] == "expired"),
        "lots_soon": sum(1 for lot in active_lots if lot["state"] == "soon"),
        "next_expiry": next_lot,
    }

    return {
        "product": {
            "id": product.id,
            "name": product.name,
            "base_unit": product.base_unit,
            "track_stock": product.track_stock,
            "has_lots": product.has_lots,
            "has_expiry": product.has_expiry,
        },
        "perimetre": {
            "branch_id": branch.id,
            "branch_name": branch.name,
            "branch_code": branch.code,
        },
        "summary": summary,
        "lots": lots,
        "movements": {
            "total": total,
            "page": page,
            "page_size": page_size,
            "results": journal,
        },
        "variants": [
            {"id": variant.id, "name": variant.name, "sku": variant.sku}
            for variant in variants_qs.order_by("sku")
        ],
        "today": today.isoformat(),
    }
