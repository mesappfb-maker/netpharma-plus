"""Moteur des achats : réception de commande, stock entrant et statut."""

from decimal import Decimal

from django.db import transaction

from audit.services import record_audit
from cash.models import CashSession, Expense
from cash.services import register_expense
from core.exceptions import BusinessRuleViolation
from inventory.models import Lot, MovementType
from inventory.services import apply_movement
from purchases.models import GoodsReceipt, GoodsReceiptLine, PurchaseOrder


def _normalize_lines(received_lines):
    if received_lines is None:
        return None
    return {int(key): Decimal(value) for key, value in received_lines.items()}


def _lot_for(line, *, branch, unit_cost, receipt, supplier_reference):
    """Le lot physique décrit sur la facture du fournisseur, créé à la première réception.

    Sans date de péremption ni numéro de lot saisi, on ne fabrique pas de lot : la plupart des
    articles d'une boutique n'en ont pas, et un lot vide encombrerait les alertes de péremption.
    La quantité est portée par le mouvement de stock, ici on ne fixe que ce qui est écrit sur
    la pièce (péremption, coût réel, référence fournisseur).
    """
    if not (line.expiry_date or line.lot_code):
        return None
    code = (line.lot_code or f"{receipt.reference}-{line.id}").strip()[:64]
    lot, _ = Lot.objects.get_or_create(
        branch=branch,
        variant=line.variant,
        code=code,
        defaults={
            "company": branch.company,
            "expiry_date": line.expiry_date,
            "quantity": Decimal("0"),
            "unit_cost": unit_cost,
            "supplier_reference": supplier_reference,
        },
    )
    fields = []
    if lot.expiry_date is None and line.expiry_date is not None:
        lot.expiry_date = line.expiry_date
        fields.append("expiry_date")
    if lot.unit_cost != unit_cost:
        lot.unit_cost = unit_cost
        fields.append("unit_cost")
    if lot.supplier_reference != supplier_reference:
        lot.supplier_reference = supplier_reference
        fields.append("supplier_reference")
    if fields:
        lot.save(update_fields=fields + ["updated_at"])
    return lot


@transaction.atomic
def cancel_received_order(order, user, reason="", request=None):
    """Annule une entrée déjà reçue : sort du stock ce qui était entré et retire les frais liés.

    Les mouvements de stock d'origine restent immuables : l'annulation écrit des mouvements
    ``purchase_in`` négatifs (même clé d'idempotence par mouvement d'origine), ce qui neutralise
    l'achat dans le grand livre et dans les rapports. Refusée si la marchandise a déjà été vendue
    (stock insuffisant), pour ne jamais rendre un stock négatif.
    """
    from django.utils import timezone
    from inventory.models import MovementType, StockMovement
    from inventory.services import apply_movement

    order = (
        PurchaseOrder.objects.select_for_update()
        .select_related("company", "branch", "supplier")
        .get(pk=order.pk)
    )
    if order.status == PurchaseOrder.Status.CANCELLED:
        raise BusinessRuleViolation("Cette entrée est déjà annulée.")
    if not order.receipts.exists():
        raise BusinessRuleViolation("Cette commande ne comporte aucune entrée validée à annuler.")
    movements = list(
        StockMovement.objects.filter(
            reference_type="PurchaseOrder",
            reference_id=str(order.pk),
            movement_type=MovementType.PURCHASE_IN,
        )
        .select_related("variant", "lot")
        .order_by("id")
    )
    if not movements:
        raise BusinessRuleViolation("Aucun mouvement de stock rattaché à cette entrée.")
    motif = (reason or "").strip()[:200] or "Annulation de l'entrée"
    reversed_ids = []
    for movement in movements:
        if movement.quantity <= 0:
            continue
        apply_movement(
            branch=order.branch,
            variant=movement.variant,
            quantity=-movement.quantity,
            movement_type=MovementType.PURCHASE_IN,
            reason=f"Annulation entrée {order.reference} — {motif}",
            reference_type="PurchaseOrderCancel",
            reference_id=order.pk,
            created_by=user,
            unit_cost=movement.unit_cost,
            lot=movement.lot,
            idempotency_key=f"po-{order.pk}-cancel-{movement.id}",
        )
        reversed_ids.append(movement.id)
    Expense.objects.filter(
        branch=order.branch,
        category__in=["transport", "manutention"],
        label__endswith=f"— Entrée {order.reference}",
    ).delete()
    before_status = order.status
    order.status = PurchaseOrder.Status.CANCELLED
    order.save(update_fields=["status", "updated_at"])
    record_audit(
        request=request,
        user=user,
        action="purchase_cancel",
        company=order.company,
        branch=order.branch,
        model_name="PurchaseOrder",
        object_id=order.pk,
        reason=f"Annulation de l'entrée {order.reference} — {motif}",
        changes={
            "status": {"before": before_status, "after": order.status},
            "reason": motif,
            "movements_reversed": reversed_ids,
            "cancelled_at": timezone.now().isoformat(),
        },
    )
    return order


def record_entry_expenses(order, user, request=None):
    """Enregistre les frais de transport et de manutention d'une entrée comme dépenses du rapport.

    Si une caisse est ouverte sur la branche, la dépense sort du tiroir (mouvement de caisse) ;
    sinon elle reste une dépense comptable de la branche (payée hors tiroir) pour ne jamais
    bloquer l'enregistrement de l'entrée.
    """
    created = []
    entries = (
        ("Transport", "transport", order.transport_cost),
        ("Manutention", "manutention", order.handling_cost),
    )
    for label, category, raw_amount in entries:
        amount = Decimal(raw_amount or 0)
        if amount <= 0:
            continue
        expense = Expense(
            company=order.company,
            branch=order.branch,
            label=f"{label} — Entrée {order.reference}",
            category=category,
            amount=amount,
            reason=f"Frais de {label.lower()} pour l'entrée {order.reference}",
            payment_method=Expense.Method.CASH,
            created_by=user,
        )
        session = order.branch.cash_sessions.filter(status=CashSession.Status.OPEN).first()
        if session is not None:
            expense.session = session
        else:
            expense.payment_method = Expense.Method.BANK
        created.append(register_expense(expense, request=request))
    return created


@transaction.atomic
def receive_purchase_order(order, user, received_lines=None, request=None, note=""):
    """Enregistre une réception : mouvement PURCHASE_IN positif vers la branche de destination.

    C'est ici que l'entrée d'achat devient comptable : le stock entre à son coût réel (remise du
    fournisseur déduite), la fiche produit reprend ce coût et — si une marge a été choisie — le prix
    de vente que le gérant a décidé, et le lot portant la date de péremption est créé.
    """
    order = (
        PurchaseOrder.objects.select_for_update()
        .select_related("company", "branch", "supplier")
        .get(pk=order.pk)
    )
    if order.status in (PurchaseOrder.Status.RECEIVED, PurchaseOrder.Status.CANCELLED):
        raise BusinessRuleViolation("Cette commande ne peut plus être réceptionnée.")

    wanted = _normalize_lines(received_lines)
    # Les lignes sont verrouillées elles aussi : deux réceptions simultanées de la même commande
    # (deux postes, double clic) ne doivent pas comptabiliser deux fois la même quantité restante.
    lines = list(order.lines.select_for_update().select_related("variant__product__tax"))
    supplier_reference = (order.supplier_invoice_number or order.reference)[:64]
    receipt = None
    repriced = []

    for line in lines:
        remaining = line.quantity - line.received_quantity
        quantity = remaining if wanted is None else wanted.get(line.id, Decimal("0"))
        if quantity <= 0:
            continue
        if quantity > remaining:
            raise BusinessRuleViolation(
                f"Réception supérieure à la quantité commandée pour {line.variant.sku}."
            )
        if receipt is None:
            receipt = GoodsReceipt.objects.create(order=order, received_by=user, note=note)

        landed_cost = line.unit_landed_cost
        lot = _lot_for(
            line,
            branch=order.branch,
            unit_cost=landed_cost,
            receipt=receipt,
            supplier_reference=supplier_reference,
        )

        apply_movement(
            branch=order.branch,
            variant=line.variant,
            quantity=quantity,
            movement_type=MovementType.PURCHASE_IN,
            reason=f"Entrée {receipt.reference} — commande {order.reference}",
            reference_type="PurchaseOrder",
            reference_id=order.pk,
            created_by=user,
            unit_cost=landed_cost,
            lot=lot,
            idempotency_key=f"po-{order.id}-{line.id}-{line.receipt_lines.count() + 1}",
        )

        # La fiche produit suit l'achat réel : un coût qui reste à l'ancienne valeur fausse
        # toutes les marges affichées au tableau de bord.
        new_price = line.suggested_sale_price
        fields = ["cost"]
        line.variant.cost = landed_cost
        if new_price is not None and new_price != line.variant.price:
            line.variant.price = new_price
            fields.append("price")
            repriced.append({"sku": line.variant.sku, "price": str(new_price)})
        line.variant.save(update_fields=fields + ["updated_at"])

        GoodsReceiptLine.objects.create(receipt=receipt, order_line=line, quantity=quantity)
        line.received_quantity = line.received_quantity + quantity
        line.save(update_fields=["received_quantity"])

    if receipt is None:
        raise BusinessRuleViolation("Aucune quantité reçue à enregistrer.")

    fully_received = all(
        line.received_quantity >= line.quantity
        for line in order.lines.select_related("variant")
    )
    order.status = (
        PurchaseOrder.Status.RECEIVED if fully_received else PurchaseOrder.Status.PARTIALLY_RECEIVED
    )
    order.save(update_fields=["status", "updated_at"])

    record_audit(
        request=request,
        user=user,
        action="purchase_receive",
        company=order.company,
        branch=order.branch,
        model_name="PurchaseOrder",
        object_id=order.pk,
        reason=f"Entrée {receipt.reference} — {order.get_status_display()} de la commande {order.reference}",
        changes={
            "receipt_id": receipt.id,
            "reference": receipt.reference,
            "status": order.status,
            "supplier_invoice_number": order.supplier_invoice_number,
            "repriced": repriced,
        },
    )
    return receipt
