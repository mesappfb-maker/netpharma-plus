"""Stock engine: the only sanctioned way to change a quantity."""

import hashlib
import threading
from decimal import Decimal, InvalidOperation

from django.db import IntegrityError, transaction
from django.db.models import Case, F, Value, When
from django.utils import timezone

from core.exceptions import BusinessRuleViolation, OutOfStock
from inventory.models import ADJUSTMENT_TYPES, Lot, MovementType, Stock, StockMovement

_STOCK_LOCKS = [threading.RLock() for _ in range(128)]
_MAX_QTY = Decimal("99999999999.999")
_MAX_UNIT_COST = Decimal("9999999999.99")
_QTY_PLACES = Decimal("0.001")


class DuplicateMovement(Exception):
    def __init__(self, movement):
        self.movement = movement
        super().__init__("Ce mouvement a déjà été enregistré.")


def _stock_lock(branch_id, variant_id):
    return _STOCK_LOCKS[(branch_id * 31 + variant_id) % 128]


def _safe_key(idempotency_key):
    if not idempotency_key:
        return None
    if len(idempotency_key) <= 64:
        return idempotency_key
    return hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()


def _check_scope(existing, branch, variant):
    if (
        existing.company_id != branch.company_id
        or existing.branch_id != branch.id
        or existing.variant_id != variant.id
    ):
        raise BusinessRuleViolation(
            "Cette clé d'idempotence a déjà été utilisée pour un autre mouvement de stock."
        )


def _parse_quantity(value):
    try:
        quantity = Decimal(str(value)).quantize(_QTY_PLACES)
    except (InvalidOperation, ValueError) as exc:
        raise BusinessRuleViolation("La quantité du mouvement de stock est invalide.") from exc
    if not quantity.is_finite() or abs(quantity) > _MAX_QTY:
        raise BusinessRuleViolation("La quantité du mouvement de stock dépasse la limite autorisée.")
    return quantity


def get_stock(branch, variant, lock=False):
    qs = Stock.objects.filter(branch=branch, variant=variant)
    if lock:
        qs = qs.select_for_update()
    stock = qs.first()
    if stock is None:
        try:
            with transaction.atomic():
                stock = Stock.objects.create(
                    branch=branch, variant=variant, company=branch.company, min_qty=variant.min_stock
                )
        except IntegrityError:
            stock = qs.first()
            if stock is None:
                raise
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
    quantity = _parse_quantity(quantity)
    if quantity == 0:
        raise ValueError("La quantité d'un mouvement de stock ne peut pas être nulle.")
    if movement_type in ADJUSTMENT_TYPES and not (reason or "").strip():
        raise ValueError("Un ajustement de stock exige un motif.")
    idempotency_key = _safe_key(idempotency_key)
    cost_value = Decimal(str(unit_cost if unit_cost is not None else variant.cost))
    if not cost_value.is_finite() or abs(cost_value) > _MAX_UNIT_COST:
        raise BusinessRuleViolation("Le coût unitaire du mouvement dépasse la limite autorisée.")

    with _stock_lock(branch.id, variant.id):
        if idempotency_key:
            existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
            if existing is not None:
                _check_scope(existing, branch, variant)
                raise DuplicateMovement(existing)

        stock = get_stock(branch, variant, lock=True)
        new_quantity = stock.quantity + quantity
        if new_quantity < 0 and not allow_negative:
            raise OutOfStock(
                f"Stock insuffisant pour {variant.sku} à {branch.code} "
                f"(disponible {stock.quantity}, demandé {abs(quantity)})."
            )
        if abs(new_quantity) > _MAX_QTY:
            raise BusinessRuleViolation("Le stock résultant dépasse la quantité maximale autorisée.")

        now = timezone.now()
        try:
            with transaction.atomic():
                Stock.objects.filter(pk=stock.pk).update(
                    quantity=F("quantity") + quantity,
                    last_movement_at=now,
                    updated_at=now,
                )
                new_quantity = Stock.objects.values_list("quantity", flat=True).get(pk=stock.pk)
                movement = StockMovement.objects.create(
                    company_id=branch.company_id,
                    branch_id=branch.id,
                    variant_id=variant.id,
                    lot_id=lot.pk if lot is not None else None,
                    movement_type=movement_type,
                    quantity=quantity,
                    balance_after=new_quantity,
                    unit_cost=cost_value,
                    reason=(reason or "").strip()[:255],
                    reference_type=(reference_type or "")[:32],
                    reference_id=str(reference_id or "")[:64],
                    idempotency_key=idempotency_key,
                    created_by=created_by,
                )
                if lot is not None:
                    Lot.objects.filter(pk=lot.pk).update(
                        quantity=Case(
                            When(quantity__lte=-quantity, then=Value(Decimal("0"))),
                            default=F("quantity") + quantity,
                        ),
                        updated_at=now,
                    )
                    lot.refresh_from_db(fields=["quantity"])
        except IntegrityError:
            existing = (
                StockMovement.objects.filter(idempotency_key=idempotency_key).first()
                if idempotency_key
                else None
            )
            if existing is None:
                raise
            _check_scope(existing, branch, variant)
            raise DuplicateMovement(existing) from None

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


@transaction.atomic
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
    counted = _parse_quantity(counted_quantity)
    if counted < 0:
        raise BusinessRuleViolation("La quantité comptée ne peut pas être négative.")
    idempotency_key = _safe_key(idempotency_key)
    with _stock_lock(branch.id, variant.id):
        if idempotency_key:
            existing = StockMovement.objects.filter(idempotency_key=idempotency_key).first()
            if existing is not None:
                _check_scope(existing, branch, variant)
                raise DuplicateMovement(existing)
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
