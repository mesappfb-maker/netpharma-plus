"""Cycle de vie d'une caisse : ouverture, mouvements, dépenses et clôture justifiée."""

import hashlib
import threading
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.utils import timezone

from audit.models import AuditAction
from audit.services import record_audit
from cash.models import CashKind, CashMovement, CashRegister, CashSession, Expense
from core.exceptions import BusinessRuleViolation
from core.models import quantize_money

_SESSION_LOCKS = [threading.RLock() for _ in range(64)]
_REGISTER_LOCKS = [threading.RLock() for _ in range(64)]
_MAX_BALANCE = Decimal("999999999999.99")


def _sub_key(idempotency_key, suffix):
    if not idempotency_key:
        return None
    candidate = f"{idempotency_key}{suffix}"
    if len(candidate) <= 64:
        return candidate
    digest = hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()[:48]
    return f"{digest}{suffix}"


def _same_movement(existing, session, kind, amount):
    return (
        existing.session_id == session.pk
        and existing.company_id == session.company_id
        and existing.branch_id == session.branch_id
        and existing.kind == kind
        and existing.amount == amount
    )


def _sync_caller_session(caller, locked):
    for field in ("expected_fund", "difference", "amended_at", "amendment_note", "status"):
        setattr(caller, field, getattr(locked, field))


@transaction.atomic
def _movement(session, kind, amount, *, reason="", reference_type="", reference_id="", created_by=None,
              idempotency_key=None, request=None, allow_closed=False):
    """Appends one signed row and keeps session.expected_fund in step.

    `allow_closed` is reserved for the offline catch-up: a sale taken in cash while the network
    was down is booked on the session that was open at that moment, even if it has since been
    closed. The theoretical amount then moves after closure, so the difference is recomputed and
    the session is stamped as amended for the manager to see it.
    """
    caller = session
    idempotency_key = idempotency_key or None
    lock = _SESSION_LOCKS[(session.pk or 0) % 64]
    with lock:
        session = CashSession.objects.select_for_update().get(pk=session.pk)
        amount = quantize_money(amount, 2)
        if idempotency_key:
            existing = CashMovement.objects.filter(idempotency_key=idempotency_key).first()
            if existing is not None:
                if _same_movement(existing, session, kind, amount):
                    _sync_caller_session(caller, session)
                    return existing
                raise BusinessRuleViolation(
                    "Cette clé d'idempotence a déjà été utilisée pour un autre mouvement de caisse."
                )
        if amount == 0:
            raise BusinessRuleViolation("Le montant d'un mouvement de caisse ne peut pas être nul.")
        if not session.is_open and not allow_closed:
            raise BusinessRuleViolation("La séance de caisse est clôturée : aucun mouvement possible.")
        balance = quantize_money(session.expected_fund + amount, 2)
        if abs(balance) > _MAX_BALANCE:
            raise BusinessRuleViolation("Le montant du mouvement de caisse dépasse la limite autorisée.")
        if balance < 0 and kind not in {CashKind.CHANGE_GIVEN}:
            symbol = f" {session.company.base_currency.symbol}" if session.company.base_currency_id else ""
            raise BusinessRuleViolation(
                f"La caisse descendrait sous zéro ({balance}{symbol}) : vérifiez le montant."
            )
        try:
            with transaction.atomic():
                movement = CashMovement.objects.create(
                    company=session.company,
                    branch=session.branch,
                    session=session,
                    kind=kind,
                    amount=amount,
                    balance_after=balance,
                    reason=(reason or "").strip()[:255],
                    reference_type=(reference_type or "")[:32],
                    reference_id=str(reference_id or "")[:64],
                    idempotency_key=idempotency_key,
                    created_by=created_by,
                )
        except IntegrityError:
            existing = (
                CashMovement.objects.filter(idempotency_key=idempotency_key).first()
                if idempotency_key
                else None
            )
            if existing is None:
                raise
            if not _same_movement(existing, session, kind, amount):
                raise BusinessRuleViolation(
                    "Cette clé d'idempotence a déjà été utilisée pour un autre mouvement de caisse."
                ) from None
            _sync_caller_session(caller, session)
            return existing

        session.expected_fund = balance
        fields = ["expected_fund", "updated_at"]
        if not session.is_open:
            expected = session.recomputed_expected()
            session.expected_fund = expected
            if session.physical_fund is not None:
                session.difference = quantize_money(session.physical_fund - expected, 2)
                fields.append("difference")
            session.amended_at = timezone.now()
            session.amendment_note = (
                f"Vente hors-ligne rattachée après clôture : théorique ramené à {expected}, "
                f"écart recalculé à {session.difference}."
            )
            fields += ["amended_at", "amendment_note"]
        session.save(update_fields=fields)
        _sync_caller_session(caller, session)
        return movement


@transaction.atomic
def ensure_branch_register(branch, user=None):
    """Renvoie un tiroir libre de la branche, ou en crée un pour l'ouverture directe.

    Une branche sans tiroir (ou dont tous les tiroirs sont déjà ouverts) ne doit pas bloquer la
    caisse : on fabrique le tiroir manquant avec un fond à zéro, que le gérant pourra ajuster.
    """
    registers = list(
        CashRegister.objects.filter(branch=branch, status=CashRegister.Status.ACTIVE).order_by("name")
    )
    for register in registers:
        if register.open_session is None:
            return register
    number = len(registers) + 1
    while CashRegister.objects.filter(branch=branch, code__iexact=f"C{number}").exists():
        number += 1
    return CashRegister.objects.create(
        company=branch.company,
        branch=branch,
        name=f"Caisse {number}",
        code=f"C{number}",
        opening_float=Decimal("0"),
        created_by=user if getattr(user, "pk", None) else None,
    )


@transaction.atomic
def open_session(register, user, opening_fund, request=None):
    """Opens the till; one open session per register at a time.

    Un tiroir peut démarrer sans fond — le gérant qui n'a rien laissé dans la caisse du jour ouvre à
    zéro. La ligne d'ouverture n'est écrite que s'il y a de l'argent à compter : le journal reste
    ainsi fidèle à ce que la personne a réellement mis dans le tiroir.
    """
    with _REGISTER_LOCKS[(register.pk or 0) % 64]:
        register = CashRegister.objects.select_for_update().get(pk=register.pk)
        if register.open_session is not None:
            raise BusinessRuleViolation(
                f"{register.name} est déjà ouverte depuis {register.open_session.opened_at:%d/%m/%Y}."
            )
        fund = quantize_money(opening_fund or 0, 2)
        if fund < 0:
            raise BusinessRuleViolation("Le fond de caisse initial ne peut pas être négatif.")
        session = CashSession.objects.create(
            company=register.company, branch=register.branch, register=register, opening_fund=fund, opened_by=user
        )
        session.expected_fund = Decimal("0")
        if fund > 0:
            _movement(session, CashKind.OPENING, fund, reason="Fond de caisse initial", created_by=user)
        else:
            session.save(update_fields=["expected_fund", "updated_at"])
        record_audit(
            action=AuditAction.CASH_OPEN,
            request=request,
            user=user,
            company=register.company,
            branch=register.branch,
            model_name="CashSession",
            object_id=session.pk,
            reason=f"Ouverture de {register.name}",
            changes={"opening_fund": str(fund)},
        )
        return session


@transaction.atomic
def close_session(session, user, physical_fund, reason="", request=None, blind=False):
    """Closes the till; any difference must be explained.

    ``blind=True`` : le caissier qui n'a pas la vue gérant clôture sans connaître le fond attendu.
    Aucun message ne doit alors révéler l'écart : le motif par défaut est posé côté serveur et le
    gérant lit l'écart réel dans le rapport et l'audit.
    """
    with _SESSION_LOCKS[(session.pk or 0) % 64]:
        CashSession.objects.select_for_update().get(pk=session.pk)
        session.refresh_from_db()
        if not session.is_open:
            raise BusinessRuleViolation("Cette séance est déjà clôturée.")
        physical = quantize_money(physical_fund, 2)
        if physical < 0:
            raise BusinessRuleViolation("Le comptage physique ne peut pas être négatif.")
        expected = session.recomputed_expected()
        session.expected_fund = expected
        difference = quantize_money(physical - expected, 2)
        reason = (reason or "").strip()
        if difference != 0 and not reason:
            if not blind:
                symbol = f" {session.company.base_currency.symbol}" if session.company.base_currency_id else ""
                raise BusinessRuleViolation(
                    f"Écart de {difference}{symbol} entre le comptage et le théorique : un motif est obligatoire."
                )
            reason = "Écart constaté à la clôture à l'aveugle"
        session.status = CashSession.Status.CLOSED
        session.physical_fund = physical
        session.difference = difference
        session.closing_reason = reason[:255]
        session.closed_by = user
        session.closed_at = timezone.now()
        session.save(update_fields=[
            "status", "expected_fund", "physical_fund", "difference", "closing_reason",
            "closed_by", "closed_at", "updated_at",
        ])
        record_audit(
            action=AuditAction.CASH_CLOSE,
            request=request,
            user=user,
            company=session.company,
            branch=session.branch,
            model_name="CashSession",
            object_id=session.pk,
            reason=reason or "Clôture de caisse",
            changes={"expected": str(expected), "physical": str(physical), "difference": str(difference)},
        )
        if difference != 0:
            record_audit(
                action=AuditAction.CASH_DISCREPANCY,
                request=request,
                user=user,
                company=session.company,
                branch=session.branch,
                model_name="CashSession",
                object_id=session.pk,
                reason=reason,
                changes={"difference": str(difference)},
            )
        return session


@transaction.atomic
def record_entry(session, user, amount, reason, **kwargs):
    return _movement(
        session, CashKind.ENTRY, quantize_money(amount, 2), reason=reason, created_by=user, **kwargs
    )


@transaction.atomic
def record_exit(session, user, amount, reason, **kwargs):
    return _movement(
        session, CashKind.EXIT, -abs(quantize_money(amount, 2)), reason=reason, created_by=user, **kwargs
    )


@transaction.atomic
def record_sale_cash(session, user, tendered, change, sale_id, idempotency_key=None, allow_closed=False):
    """Books the cash handed over and the change given back, as two ledger rows."""
    rows = [
        _movement(
            session,
            CashKind.SALE_CASH,
            quantize_money(tendered, 2),
            reason="Vente espèces",
            reference_type="Sale",
            reference_id=sale_id,
            created_by=user,
            idempotency_key=_sub_key(idempotency_key, "-tendered"),
            allow_closed=allow_closed,
        )
    ]
    change = quantize_money(change, 2)
    if change > 0:
        rows.append(
            _movement(
                session,
                CashKind.CHANGE_GIVEN,
                -change,
                reason="Monnaie rendue",
                reference_type="Sale",
                reference_id=sale_id,
                created_by=user,
                idempotency_key=_sub_key(idempotency_key, "-change"),
                allow_closed=allow_closed,
            )
        )
    return rows


@transaction.atomic
def register_expense(expense, request=None):
    """Books an expense and drains the till when it was paid in cash."""
    expense.amount = quantize_money(expense.amount, 2)
    if expense.amount <= 0:
        raise BusinessRuleViolation("Le montant d'une dépense doit être positif.")
    if expense.payment_method == Expense.Method.CASH:
        session = expense.session or expense.branch.cash_sessions.filter(status=CashSession.Status.OPEN).first()
        if session is None:
            raise BusinessRuleViolation("Aucune caisse ouverte pour payer cette dépense en espèces.")
        if session.branch_id != expense.branch_id:
            raise BusinessRuleViolation("Cette séance de caisse n'appartient pas à la branche de la dépense.")
        expense.session = session
    expense.save()
    movement = None
    if expense.payment_method == Expense.Method.CASH:
        movement = _movement(
            expense.session,
            CashKind.EXPENSE,
            -expense.amount,
            reason=f"{expense.label} · {expense.reason}",
            reference_type="Expense",
            reference_id=expense.pk,
            created_by=expense.created_by,
        )
    record_audit(
        action=AuditAction.CREATE,
        request=request,
        user=expense.created_by,
        company=expense.company,
        branch=expense.branch,
        model_name="Expense",
        object_id=expense.pk,
        reason=expense.reason,
        changes={
            "amount": str(expense.amount),
            "payment_method": expense.payment_method,
            "cash_movement": movement.pk if movement is not None else None,
        },
    )
    return expense
