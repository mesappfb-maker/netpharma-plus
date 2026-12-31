"""Réquisition des produits : fréquence de vente, couverture du stock et quantités à commander."""

import math
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import F, Max, Sum

from core.exceptions import InvalidPeriod
from inventory.models import Stock
from products.models import ProductVariant
from purchases.models import PurchaseOrder, PurchaseOrderLine, StockRequest
from sales.models import Sale, SaleLine

PERIODS = {"day": 1, "week": 7, "month": 30}
MAX_HORIZON = 120
DEFAULT_HORIZON = 14
MAX_RANGE_DAYS = 370
DEFAULT_TZ = "UTC"


def _shop_timezone(branch):
    for candidate in (branch.timezone, branch.company.timezone):
        if candidate:
            try:
                ZoneInfo(candidate)
                return candidate
            except Exception:
                continue
    return DEFAULT_TZ


def _parse_date(raw, name):
    raw = (raw or "").strip()
    if not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise InvalidPeriod(f"Le paramètre « {name} » doit s'écrire AAAA-MM-JJ.")


def resolve_period(params, today):
    period = (params.get("period") or "week").strip().lower()
    if period == "custom":
        debut = _parse_date(params.get("date_from"), "date_from")
        fin = _parse_date(params.get("date_to"), "date_to")
        if debut is None or fin is None:
            raise InvalidPeriod("La période personnalisée exige une date de début et une date de fin.")
        if fin < debut:
            raise InvalidPeriod("La date de fin précède la date de début.")
        if (fin - debut).days + 1 > MAX_RANGE_DAYS:
            raise InvalidPeriod("La période personnalisée ne peut pas dépasser un an.")
        return "custom", debut, fin
    days = PERIODS.get(period)
    if days is None:
        raise InvalidPeriod("Période inconnue : choisissez jour, semaine, mois ou personnalisé.")
    return period, today - timedelta(days=days - 1), today


def _horizon(params):
    raw = (params.get("horizon") or "").strip()
    if not raw:
        return DEFAULT_HORIZON
    try:
        value = int(raw)
    except ValueError:
        raise InvalidPeriod("L'horizon de couverture doit être un nombre de jours.")
    if value < 1 or value > MAX_HORIZON:
        raise InvalidPeriod(f"L'horizon de couverture doit être compris entre 1 et {MAX_HORIZON} jours.")
    return value


def _qty(value):
    return str(Decimal(value).quantize(Decimal("0.001")))


def _money(value):
    return str(Decimal(value).quantize(Decimal("0.01")))


def _float(value):
    return float(Decimal(value).quantize(Decimal("0.001")))


def _label(variant):
    product_name = variant.product.name
    variant_name = (variant.name or "").strip()
    if variant_name and variant_name.lower() not in ("standard", "par défaut", "defaut"):
        return product_name, variant_name, f"{product_name} · {variant_name}"
    return product_name, variant_name, product_name


def _last_suppliers(branch, variant_ids):
    """Fournisseur du dernier bon passé sur la branche pour chaque variante (hors annulés)."""
    found = {}
    rows = (
        PurchaseOrderLine.objects.filter(
            variant_id__in=variant_ids,
            order__branch=branch,
            order__company=branch.company,
        )
        .exclude(order__status=PurchaseOrder.Status.CANCELLED)
        .select_related("order__supplier")
        .order_by("variant_id", "-order__order_date", "-order__created_at", "-id")
    )
    for line in rows:
        if line.variant_id in found:
            continue
        supplier = line.order.supplier
        found[line.variant_id] = {
            "id": supplier.id,
            "name": supplier.name,
            "code": supplier.code,
            "order_date": line.order.order_date.isoformat(),
            "unit_cost": _money(line.unit_cost),
        }
    return found


def build_requisition(branch, params, *, can_quantity: bool = True, can_cost: bool = True):
    tz_name = _shop_timezone(branch)
    today = datetime.now(ZoneInfo(tz_name)).date()
    period, debut, fin = resolve_period(params, today)
    horizon = _horizon(params)
    days = (fin - debut).days + 1

    zone = ZoneInfo(tz_name)
    t0 = datetime.combine(debut, time.min, tzinfo=zone)
    t1 = datetime.combine(fin, time.max, tzinfo=zone)

    sold_rows = (
        SaleLine.objects.filter(
            sale__branch=branch,
            sale__occurred_at__gte=t0,
            sale__occurred_at__lte=t1,
            variant__isnull=False,
        )
        .exclude(sale__status=Sale.Status.VOIDED)
        .values("variant_id")
        .annotate(units=Sum(F("quantity") - F("returned_quantity")), last_sale=Max("sale__occurred_at"))
    )
    sold_map = {row["variant_id"]: row for row in sold_rows if (row["units"] or 0) > 0}

    # Demandes « en rupture » saisies au comptoir (Alt+R) : elles remontent même si le produit n'a pas été vendu.
    request_map = {}
    for request in StockRequest.objects.filter(
        branch=branch, status=StockRequest.Status.OPEN
    ).select_related("variant__product"):
        entry = request_map.setdefault(request.variant_id, {"quantity": Decimal("0"), "notes": []})
        entry["quantity"] += request.quantity
        note = (request.note or "").strip()
        if note and note not in entry["notes"]:
            entry["notes"].append(note)

    variant_ids = list(sold_map.keys()) + [vid for vid in request_map if vid not in sold_map]

    variant_rows = {}
    if variant_ids:
        for variant in (
            ProductVariant.objects.filter(id__in=variant_ids)
            .select_related("product", "product__category")
        ):
            variant_rows[variant.id] = variant

    stock_rows = (
        Stock.objects.filter(branch=branch, variant_id__in=variant_ids)
        .values("variant_id")
        .annotate(quantity=Sum("quantity"))
    )
    stock_map = {row["variant_id"]: (row["quantity"] or Decimal("0")) for row in stock_rows}
    suppliers = _last_suppliers(branch, variant_ids) if variant_ids else {}

    supplier_filter = (params.get("supplier") or "").strip()
    search = (params.get("search") or "").strip().lower()
    only_to_order = str(params.get("only", "")).lower() in ("1", "true", "yes", "on")

    items = []
    total_cost = Decimal("0")
    total_units = Decimal("0")
    sort_avg: dict[int, float] = {}
    for variant_id in variant_ids:
        variant = variant_rows.get(variant_id)
        if variant is None:
            continue
        sold_entry = sold_map.get(variant_id)
        units = Decimal(sold_entry["units"] or 0) if sold_entry else Decimal("0")
        avg = units / Decimal(days)
        stock_qty = stock_map.get(variant_id, Decimal("0"))
        cover = (stock_qty / avg) if avg > 0 else None
        target = avg * Decimal(horizon)
        missing = target - stock_qty
        suggested = int(math.ceil(missing)) if missing > 0 else 0
        request_entry = request_map.get(variant_id)
        requested_qty = request_entry["quantity"] if request_entry else Decimal("0")
        requested_ceiling = int(math.ceil(requested_qty))
        if requested_ceiling > suggested:
            suggested = requested_ceiling
        product_name, variant_name, label = _label(variant)
        category_name = variant.product.category.name if variant.product.category_id else ""
        unit_cost = variant.cost if variant.cost is not None else Decimal("0")
        estimated = Decimal(suggested) * unit_cost
        last_supplier = suppliers.get(variant_id)
        if last_supplier is not None and not can_cost:
            # Le dernier prix d'achat est une donnée de coût : il ne sort pas sans `product.cost`.
            last_supplier = {key: value for key, value in last_supplier.items() if key != "unit_cost"}

        if supplier_filter:
            if supplier_filter == "none":
                if last_supplier is not None:
                    continue
            elif not last_supplier or str(last_supplier["id"]) != supplier_filter:
                continue
        if (
            search
            and search not in label.lower()
            and search not in (variant.sku or "").lower()
            and search not in (variant.barcode or "").lower()
        ):
            continue
        if only_to_order and suggested <= 0:
            continue

        total_cost += estimated
        total_units += Decimal(suggested)
        sort_avg[variant.id] = _float(avg)
        items.append(
            {
                "variant": variant.id,
                "sku": variant.sku,
                "name": label,
                "product_name": product_name,
                "variant_name": variant_name,
                "category": category_name,
                "barcode": variant.barcode,
                # Le droit `stock.quantity` garde les quantités exactes ; `product.cost` garde les
                # coûts et la valorisation estimée. Sans eux, la réquisition reste utilisable pour
                # savoir quoi commander sans exposer le stock ni les marges.
                "sold": _qty(units) if can_quantity else None,
                "avg_per_day": _qty(avg) if can_quantity else None,
                "avg_per_day_value": _float(avg) if can_quantity else None,
                "stock": _qty(stock_qty) if can_quantity else None,
                "stock_value": _float(stock_qty) if can_quantity else None,
                "coverage_days": _float(cover) if cover is not None and can_quantity else None,
                "suggested": suggested,
                "unit_cost": _money(unit_cost) if can_cost else None,
                "price": _money(variant.price or Decimal("0")),
                "estimated_cost": _money(estimated) if can_cost else None,
                "last_sale_at": sold_entry["last_sale"].isoformat() if sold_entry and sold_entry["last_sale"] else None,
                "last_supplier": last_supplier,
                "requested": _qty(requested_qty) if can_quantity else None,
                "request_note": " · ".join(request_entry["notes"])[:255] if request_entry else "",
            }
        )

    items.sort(key=lambda row: (-row["suggested"], -sort_avg.get(row["variant"], 0.0), row["name"].lower()))

    return {
        "period": period,
        "date_from": debut.isoformat(),
        "date_to": fin.isoformat(),
        "days": days,
        "horizon_days": horizon,
        "today": today.isoformat(),
        "timezone": tz_name,
        "perimetre": {
            "branch_id": branch.id,
            "branch_name": branch.name,
            "branch_code": branch.code,
        },
        "items": items,
        "totals": {
            "items": len(items),
            "to_order": sum(1 for row in items if row["suggested"] > 0),
            "suggested_units": _qty(total_units) if can_quantity else None,
            "estimated_cost": _money(total_cost) if can_cost else None,
        },
    }
