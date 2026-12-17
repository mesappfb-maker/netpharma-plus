"""Stock engine: the only sanctioned way to change a quantity."""

from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from core.exceptions import OutOfStock
from inventory.models import ADJUSTMENT_TYPES, MovementType, Stock, StockMovement


class DuplicateMovement(Exception):
    def __init__(self, movement):
        self.movement = movement
        super().__init__("Ce mouvement a déjà été enregistré.")


def get_stock(branch, variant, lock=False):
    qs = Stock.objects.filter(branch=branch, variant=variant)
    if lock:
        qs = qs.select_for_update()
    stock = qs.first()
    if stock is None:
        stock, _ = Stock.objects.get_or_create(
            branch=branch, variant=variant, defaults={"company": branch.company, "min_qty": variant.min_stock}
        )
    return stock


def available_quantity(branch, variant):
    stock = Stock.objects.filter(branch=branch, variant=variant).first()
    if stock is None:
        return Decimal("0")
    return stock.available


@transaction.atomic
def apply_movement(
    *,
    branch,
    variant,
    quantity,
    movement_type,
    reason="",
    reference_type="",
    reference_id="",
    created_by=None,
    unit_cost=None,
    allow_negative=False,
    idempotency_key=None,
    lot=None,
):
    """Apply a signed quantity to one branch/variant and write the ledger row.

    The stock row is locked for the duration of the transaction so two concurrent
    sales of the last unit cannot both succeed.
    """
    quantity = Decimal(quantity)
    if quantity == 0:
        raise ValueError("La quantité d'un mouvement de stock ne peut pas être nulle.")
    if movement_type in ADJUSTMENT_TYPES and not (reason or "").strip():
        raise ValueError("Un ajustement de stock exige un motif.")

    if idempotency_key:
        existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
        if existing:
            raise DuplicateMovement(existing)

    stock = get_stock(branch, variant, lock=True)
    new_quantity = stock.quantity + quantity
    if new_quantity < 0 and not allow_negative:
        raise OutOfStock(
            f"Stock insuffisant pour {variant.sku} à {branch.code} "
            f"(disponible {stock.quantity}, demandé {abs(quantity)})."
        )

    stock.quantity = new_quantity
    stock.last_movement_at = timezone.now()
    stock.save(update_fields=["quantity", "last_movement_at", "updated_at"])

    movement = StockMovement.objects.create(
        company=branch.company,
        branch=branch,
        variant=variant,
        lot=lot,
        movement_type=movement_type,
        quantity=quantity,
        balance_after=new_quantity,
        unit_cost=Decimal(unit_cost if unit_cost is not None else variant.cost),
        reason=(reason or "").strip(),
        reference_type=reference_type,
        reference_id=str(reference_id or ""),
        idempotency_key=idempotency_key,
        created_by=created_by,
    )

    if lot is not None:
        lot.quantity = max(lot.quantity + quantity, Decimal("0"))
        lot.save(update_fields=["quantity", "updated_at"])

    return movement


def initial_stock(branch, variant, quantity, created_by=None, reason="Stock initial"):
    return apply_movement(
        branch=branch,
        variant=variant,
        quantity=quantity,
        movement_type=MovementType.INITIAL,
        reason=reason,
        created_by=created_by,
    )


def adjust_stock(branch, variant, delta, reason, created_by=None, movement_type=MovementType.ADJUSTMENT,
                 allow_negative=False):
    return apply_movement(
        branch=branch,
        variant=variant,
        quantity=delta,
        movement_type=movement_type,
        reason=reason,
        created_by=created_by,
        allow_negative=allow_negative,
    )


def set_stock(
    branch,
    variant,
    counted_quantity,
    reason,
    created_by=None,
    *,
    reference_type="",
    reference_id="",
    idempotency_key=None,
):
    """Inventory count: write the delta as a gain/loss movement."""
    counted = Decimal(counted_quantity)
    stock = get_stock(branch, variant, lock=True)
    delta = counted - stock.quantity
    if delta == 0:
        return None
    movement_type = MovementType.INVENTORY_GAIN if delta > 0 else MovementType.INVENTORY_LOSS
    return apply_movement(
        branch=branch,
        variant=variant,
        quantity=delta,
        movement_type=movement_type,
        reason=reason,
        reference_type=reference_type,
        reference_id=reference_id,
        idempotency_key=idempotency_key,
        created_by=created_by,
    )


def next_count_number(branch):
    """Numéro lisible et unique d'une session d'inventaire tournant."""
    import uuid

    return f"INV-{branch.code}-{timezone.localtime():%Y%m%d}-{uuid.uuid4().hex[:6].upper()}"


@transaction.atomic
def record_count_line(session, variant, counted_quantity, user=None):
    """Ajoute ou met à jour le comptage d'une variante dans une session en brouillon."""
    from core.exceptions import BusinessRuleViolation
    from inventory.models import StockCountLine, StockCountSession

    locked = StockCountSession.objects.select_for_update().get(pk=session.pk)
    if locked.status != StockCountSession.Status.DRAFT:
        raise BusinessRuleViolation("Cet inventaire est clôturé : impossible de modifier ses lignes.")
    counted = Decimal(counted_quantity)
    if counted < 0:
        raise BusinessRuleViolation("La quantité comptée ne peut pas être négative.")
    line, _ = StockCountLine.objects.update_or_create(
        session=locked,
        variant=variant,
        defaults={
            "counted_quantity": counted,
            "counted_by": user if getattr(user, "is_authenticated", False) else None,
            "counted_at": timezone.now(),
        },
    )
    return line


@transaction.atomic
def validate_count_session(session, user):
    """Valide un inventaire tournant : le stock réel du moment devient la quantité comptée.

    Renvoie ``(session, adjustments)`` où chaque ajustement contient la ligne, l'ancien stock,
    le compté, l'écart et le mouvement créé (``None`` si l'écart est nul).
    """
    from core.exceptions import BusinessRuleViolation
    from inventory.models import StockCountSession

    locked = StockCountSession.objects.select_for_update().get(pk=session.pk)
    if locked.status != StockCountSession.Status.DRAFT:
        raise BusinessRuleViolation("Cet inventaire a déjà été validé ou annulé.")
    lines = list(locked.lines.select_related("variant").order_by("id"))
    if not lines:
        raise BusinessRuleViolation("Aucune quantité comptée : impossible de valider cet inventaire.")
    adjustments = []
    for line in lines:
        stock = Stock.objects.filter(branch=locked.branch, variant=line.variant).first()
        before = stock.quantity if stock is not None else Decimal("0")
        counted = Decimal(line.counted_quantity)
        delta = counted - before
        base_reason = f"Inventaire tournant {locked.number}"
        if locked.note:
            base_reason = f"{base_reason} — {locked.note}"
        movement = None
        if delta != 0:
            movement = set_stock(
                locked.branch,
                line.variant,
                counted,
                reason=base_reason[:255],
                created_by=user,
                reference_type="StockCount",
                reference_id=str(locked.pk),
                idempotency_key=f"stock-count-{locked.pk}-{line.variant_id}",
            )
        line.system_quantity = before
        line.variance = delta
        line.save(update_fields=["system_quantity", "variance", "updated_at"])
        adjustments.append(
            {
                "line": line,
                "before": before,
                "counted": counted,
                "delta": delta,
                "movement": movement,
                "reason": base_reason,
            }
        )
    locked.status = StockCountSession.Status.VALIDATED
    locked.validated_by = user
    locked.validated_at = timezone.now()
    locked.save(update_fields=["status", "validated_by", "validated_at", "updated_at"])
    return locked, adjustments


def valuation(branch=None, company=None, branch_ids=None):
    """Cost and retail value of everything currently in stock."""
    qs = Stock.objects.select_related("variant")
    if branch is not None:
        qs = qs.filter(branch=branch)
    if company is not None:
        qs = qs.filter(company=company)
    if branch_ids is not None:
        qs = qs.filter(branch_id__in=branch_ids)
    cost_value = Decimal("0")
    retail_value = Decimal("0")
    quantity_units = Decimal("0")
    low_stock = 0
    out_of_stock = 0
    for stock in qs:
        quantity_units += stock.quantity
        cost_value += stock.quantity * stock.variant.cost
        retail_value += stock.quantity * stock.variant.price
        if stock.quantity <= 0:
            out_of_stock += 1
        elif stock.is_low:
            low_stock += 1
    return {
        "cost_value": cost_value.quantize(Decimal("0.01")),
        "retail_value": retail_value.quantize(Decimal("0.01")),
        "potential_margin": (retail_value - cost_value).quantize(Decimal("0.01")),
        "total_units": quantity_units,
        "low_stock_count": low_stock,
        "out_of_stock_count": out_of_stock,
    }


def build_snapshot_lines(branch):
    """Freeze every stock line of a branch into a list of dicts for archiving."""
    stocks = (
        Stock.objects.filter(branch=branch)
        .select_related("variant", "variant__product")
        .order_by("variant__sku")
    )
    lines = []
    total_units = Decimal("0")
    cost_value = Decimal("0")
    retail_value = Decimal("0")
    for stock in stocks:
        quantity = stock.quantity
        line_cost = quantity * stock.variant.cost
        line_retail = quantity * stock.variant.price
        total_units += quantity
        cost_value += line_cost
        retail_value += line_retail
        lines.append(
            {
                "variant": stock.variant_id,
                "sku": stock.variant.sku,
                "barcode": stock.variant.barcode,
                "product_name": stock.variant.product.name,
                "variant_name": stock.variant.name,
                "quantity": str(quantity),
                "min_qty": str(stock.min_qty),
                "unit_cost": str(stock.variant.cost),
                "unit_price": str(stock.variant.price),
                "cost_value": str(line_cost.quantize(Decimal("0.01"))),
                "retail_value": str(line_retail.quantize(Decimal("0.01"))),
            }
        )
    return {
        "lines": lines,
        "total_items": len(lines),
        "total_units": total_units,
        "cost_value": cost_value.quantize(Decimal("0.01")),
        "retail_value": retail_value.quantize(Decimal("0.01")),
    }
