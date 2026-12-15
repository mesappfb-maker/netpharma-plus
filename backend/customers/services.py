"""Crédit client et fidélité : ces services sont la seule voie d'écriture autorisée."""

from decimal import Decimal

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from core.exceptions import BusinessRuleViolation
from core.models import quantize_money
from customers.models import CreditDirection, CreditMovement, Customer, LoyaltyAccrual, LoyaltyEntry


def _locked_customer(customer):
    """Re-read the row under lock so a balance is never computed from a stale payload."""
    return Customer.objects.select_for_update().get(pk=customer.pk)


def _same_company(branch, customer):
    if branch is not None and branch.company_id != customer.company_id:
        raise BusinessRuleViolation("La branche choisie n'appartient pas à l'entreprise de ce client.")


def _write_balance(locked, delta, balance_after):
    """Apply a balance change on a row the caller has already locked."""
    if balance_after == 0:
        # Sous SQLite la dette est un flottant : « credit_balance - montant » peut laisser un
        # résidu de 1e-11 sous zéro, ce que la contrainte CHECK refuse alors qu'un client solde
        # exactement sa facture. Écrire le zéro littéral règle le règlement intégral.
        Customer.objects.filter(pk=locked.pk).update(
            credit_balance=Decimal("0.00"), updated_at=timezone.now()
        )
        return
    Customer.objects.filter(pk=locked.pk).update(
        credit_balance=F("credit_balance") + delta, updated_at=timezone.now()
    )


def available_credit(customer):
    """Credit still usable by the client, never negative."""
    remaining = quantize_money(customer.credit_limit - customer.credit_balance, 2)
    return remaining if remaining > 0 else Decimal("0")


@transaction.atomic
def record_debt(customer, amount, *, branch=None, reason="", reference_type="Sale", reference_id="",
                created_by=None, idempotency_key=None):
    """Books a new debt for the client; the credit ceiling is enforced here, not by the client."""
    if idempotency_key:
        existing = CreditMovement.objects.filter(idempotency_key=idempotency_key).first()
        if existing:
            return existing
    amount = quantize_money(amount, 2)
    if amount <= 0:
        raise BusinessRuleViolation("Le montant d'une dette client doit être positif.")
    locked = _locked_customer(customer)
    _same_company(branch, locked)
    if locked.credit_balance + amount > locked.credit_limit:
        raise BusinessRuleViolation(
            f"Plafond de crédit dépassé pour {locked.name} : disponible {available_credit(locked)}, "
            f"demandé {amount}, plafond {locked.credit_limit}."
        )
    Customer.objects.filter(pk=locked.pk).update(
        credit_balance=F("credit_balance") + amount, updated_at=timezone.now()
    )
    balance_after = quantize_money(locked.credit_balance + amount, 2)
    return CreditMovement.objects.create(
        customer=locked,
        company_id=locked.company_id,
        branch=branch,
        direction=CreditDirection.SALE_DEBT,
        amount=amount,
        balance_after=balance_after,
        reason=(reason or "").strip()[:255],
        reference_type=reference_type,
        reference_id=str(reference_id or ""),
        idempotency_key=idempotency_key,
        created_by=created_by,
    )


@transaction.atomic
def record_repayment(customer, amount, *, branch=None, reason="", created_by=None, idempotency_key=None):
    """Registers a client payment; a repayment can never overshoot the debt."""
    if idempotency_key:
        existing = CreditMovement.objects.filter(idempotency_key=idempotency_key).first()
        if existing:
            return existing
    reason = (reason or "").strip()
    if not reason:
        raise BusinessRuleViolation("Un remboursement de crédit client exige un motif.")
    amount = quantize_money(amount, 2)
    if amount <= 0:
        raise BusinessRuleViolation("Le montant d'un remboursement doit être positif.")
    locked = _locked_customer(customer)
    _same_company(branch, locked)
    if amount > locked.credit_balance:
        raise BusinessRuleViolation(
            f"Le remboursement de {amount} dépasse la dette de {locked.name} ({locked.credit_balance})."
        )
    balance_after = quantize_money(locked.credit_balance - amount, 2)
    _write_balance(locked, -amount, balance_after)
    return CreditMovement.objects.create(
        customer=locked,
        company_id=locked.company_id,
        branch=branch,
        direction=CreditDirection.REPAYMENT,
        amount=-amount,
        balance_after=balance_after,
        reason=reason[:255],
        reference_type="Repayment",
        reference_id="",
        idempotency_key=idempotency_key,
        created_by=created_by,
    )


@transaction.atomic
def adjust_credit(customer, delta, reason, created_by=None, branch=None):
    """Manual correction of the balance; always justified, never below zero, never above the ceiling."""
    reason = (reason or "").strip()
    if not reason:
        raise BusinessRuleViolation("Un ajustement de crédit client exige un motif.")
    delta = quantize_money(delta, 2)
    if delta == 0:
        raise BusinessRuleViolation("Un ajustement de crédit doit être non nul.")
    locked = _locked_customer(customer)
    _same_company(branch, locked)
    balance_after = quantize_money(locked.credit_balance + delta, 2)
    if balance_after < 0:
        raise BusinessRuleViolation(
            f"L'ajustement de {delta} rendrait la dette de {locked.name} négative ({locked.credit_balance} dû)."
        )
    if balance_after > locked.credit_limit:
        raise BusinessRuleViolation(
            f"L'ajustement porterait la dette de {locked.name} à {balance_after}, au delà du plafond "
            f"{locked.credit_limit} : relevez d'abord le plafond de crédit."
        )
    _write_balance(locked, delta, balance_after)
    return CreditMovement.objects.create(
        customer=locked,
        company_id=locked.company_id,
        branch=branch,
        direction=CreditDirection.ADJUSTMENT,
        amount=delta,
        balance_after=balance_after,
        reason=reason[:255],
        reference_type="Adjustment",
        reference_id="",
        created_by=created_by,
    )


@transaction.atomic
def _points(customer, points, *, reason="", branch=None, created_by=None, kind=LoyaltyAccrual.MANUAL,
            reference_type="", reference_id=""):
    """Single internal writer for the points ledger: locks the row, then re-reads the balance."""
    points = int(points)
    if points == 0:
        raise BusinessRuleViolation("Le nombre de points doit être non nul.")
    reason = (reason or "").strip()
    if kind != LoyaltyAccrual.PURCHASE and not reason:
        raise BusinessRuleViolation("Une opération de fidélité exige un motif.")
    locked = _locked_customer(customer)
    _same_company(branch, locked)
    balance_after = locked.loyalty_points + points
    if balance_after < 0:
        raise BusinessRuleViolation(
            f"{locked.name} ne dispose que de {locked.loyalty_points} points : "
            f"demander {abs(points)} les ferait passer sous zéro."
        )
    Customer.objects.filter(pk=locked.pk).update(
        loyalty_points=F("loyalty_points") + points, updated_at=timezone.now()
    )
    return LoyaltyEntry.objects.create(
        customer=locked,
        company_id=locked.company_id,
        branch=branch,
        points=points,
        balance_after=balance_after,
        reason=reason[:255],
        accrual=kind,
        reference_type=reference_type,
        reference_id=str(reference_id or ""),
        created_by=created_by,
    )


@transaction.atomic
def add_points(customer, points, *, reason="", branch=None, created_by=None, kind=LoyaltyAccrual.MANUAL):
    if points <= 0:
        raise BusinessRuleViolation("Le nombre de points à créditer doit être positif.")
    return _points(
        customer,
        points,
        reason=reason,
        branch=branch,
        created_by=created_by,
        kind=kind,
    )


@transaction.atomic
def redeem_points(customer, points, *, reason="", branch=None, created_by=None, reference_type="",
                  reference_id=""):
    return _points(
        customer,
        -abs(int(points)),
        reason=reason,
        branch=branch,
        created_by=created_by,
        kind=LoyaltyAccrual.REDEMPTION,
        reference_type=reference_type,
        reference_id=reference_id,
    )
