"""Moteur des transferts : expédition, réception et annulation, journalisés."""

from decimal import Decimal

from django.db import transaction

from audit.services import record_audit
from core.exceptions import BusinessRuleViolation
from inventory.models import MovementType
from inventory.services import apply_movement
from transfers.models import StockTransfer


@transaction.atomic
def dispatch_transfer(transfer, user, request=None):
    """Décrémente le stock de la source et place le transfert en « expédié »."""
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status != StockTransfer.Status.PENDING:
        raise BusinessRuleViolation("Seul un transfert en attente peut être expédié.")
    for line in transfer.lines.select_for_update().select_related("variant"):
        apply_movement(
            branch=transfer.source_branch,
            variant=line.variant,
            quantity=-line.quantity,
            movement_type=MovementType.TRANSFER_OUT,
            reason=f"Transfert {transfer.reference} → {transfer.target_branch.code}",
            reference_type="StockTransfer",
            reference_id=transfer.pk,
            created_by=user,
            idempotency_key=f"transfer-{transfer.id}-out-{line.id}",
        )
    transfer.status = StockTransfer.Status.PREPARED
    transfer.approved_by = user
    transfer.save(update_fields=["status", "approved_by", "updated_at"])
    record_audit(
        request=request,
        user=user,
        action="transfer_dispatch",
        company=transfer.company,
        branch=transfer.source_branch,
        model_name="StockTransfer",
        object_id=transfer.pk,
        reason=f"Expédition du transfert {transfer.reference}",
    )
    return transfer


@transaction.atomic
def receive_transfer(transfer, user, received_map=None, request=None, reasons_map=None):
    """Incrémente le stock de la destination pour chaque ligne réceptionnée.

    Une ligne reçue en quantité inférieure à la quantité expédiée (réception partielle) exige un
    motif : il est conservé sur la ligne et repris dans le journal d'audit. Une ligne absente de
    ``received_map`` est réputée reçue intégralement, comme avant.
    """
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status != StockTransfer.Status.PREPARED:
        raise BusinessRuleViolation("Seul un transfert expédié peut être réceptionné.")
    reasons = reasons_map or {}
    audit_lines = []
    for line in transfer.lines.select_for_update().select_related("variant"):
        quantity = line.quantity
        if received_map is not None:
            quantity = Decimal(received_map.get(line.id, line.quantity))
        if quantity < 0:
            raise BusinessRuleViolation("Une quantité réceptionnée ne peut pas être négative.")
        if quantity > line.quantity:
            raise BusinessRuleViolation(f"Réception supérieure à la quantité expédiée pour {line.variant.sku}.")
        gap = line.quantity - quantity
        reason = str(reasons.get(line.id, line.variance_reason) or "").strip()[:255]
        if gap > 0 and not reason:
            raise BusinessRuleViolation(
                f"Motif obligatoire pour l'écart sur {line.variant.sku} "
                f"(reçu {quantity} sur {line.quantity})."
            )
        line.received_quantity = quantity
        line.variance_reason = reason if gap > 0 else ""
        line.save(update_fields=["received_quantity", "variance_reason"])
        audit_lines.append(
            {
                "line": line.id,
                "sku": line.variant.sku,
                "sent": str(line.quantity),
                "received": str(quantity),
                "gap": str(gap),
                "reason": line.variance_reason,
            }
        )
        if quantity == 0:
            continue
        apply_movement(
            branch=transfer.target_branch,
            variant=line.variant,
            quantity=quantity,
            movement_type=MovementType.TRANSFER_IN,
            reason=f"Réception du transfert {transfer.reference}"
            + (f" — écart : {reason}" if gap > 0 else ""),
            reference_type="StockTransfer",
            reference_id=transfer.pk,
            created_by=user,
            unit_cost=line.variant.cost,
            idempotency_key=f"transfer-{transfer.id}-in-{line.id}",
        )
    transfer.status = StockTransfer.Status.RECEIVED
    transfer.received_by = user
    transfer.save(update_fields=["status", "received_by", "updated_at"])
    gaps = [row for row in audit_lines if Decimal(row["gap"]) > 0]
    record_audit(
        request=request,
        user=user,
        action="transfer_receive",
        company=transfer.company,
        branch=transfer.target_branch,
        model_name="StockTransfer",
        object_id=transfer.pk,
        reason=f"Réception du transfert {transfer.reference}"
        + (f" avec {len(gaps)} écart(s) motivé(s)" if gaps else ""),
        changes={"lines": audit_lines},
    )
    return transfer


@transaction.atomic
def cancel_transfer(transfer, user, request=None):
    """Annule un transfert ; si déjà expédié, la marchandise revient à la source."""
    transfer = StockTransfer.objects.select_for_update().get(pk=transfer.pk)
    if transfer.status == StockTransfer.Status.CANCELLED:
        raise BusinessRuleViolation("Ce transfert est déjà annulé.")
    if transfer.status == StockTransfer.Status.RECEIVED:
        raise BusinessRuleViolation("Un transfert réceptionné ne peut plus être annulé.")
    if transfer.status == StockTransfer.Status.PREPARED:
        for line in transfer.lines.select_for_update().select_related("variant"):
            apply_movement(
                branch=transfer.source_branch,
                variant=line.variant,
                quantity=line.quantity,
                movement_type=MovementType.TRANSFER_IN,
                reason=f"Annulation du transfert {transfer.reference}",
                reference_type="StockTransfer",
                reference_id=transfer.pk,
                created_by=user,
                idempotency_key=f"transfer-{transfer.id}-cancel-{line.id}",
            )
    transfer.status = StockTransfer.Status.CANCELLED
    transfer.save(update_fields=["status", "updated_at"])
    record_audit(
        request=request,
        user=user,
        action="transfer_cancel",
        company=transfer.company,
        branch=transfer.source_branch,
        model_name="StockTransfer",
        object_id=transfer.pk,
        reason=f"Annulation du transfert {transfer.reference}",
    )
    return transfer
