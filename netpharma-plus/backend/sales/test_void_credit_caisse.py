"""Régression #SIM-2 : annuler une vente à crédit ne doit jamais créer d'espèces en tiroir."""

from decimal import Decimal

import pytest

from cash.models import CashMovement, CashSession
from cash import services as cash_services
from core.exceptions import BusinessRuleViolation
from customers import services as customer_services
from customers.models import CreditDirection, CreditMovement, Customer
from sales import services
from sales.models import PaymentMethod, Sale

pytestmark = pytest.mark.django_db


@pytest.fixture
def till(branch, company, manager):
    from cash.models import CashRegister

    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse crédit", code="CCR")
    session = cash_services.open_session(register, manager, Decimal("50000"))
    return register, session


@pytest.fixture
def debtor(company, branch):
    return Customer.objects.create(
        company=company, name="Client crédit", phone="0999000111", credit_limit=Decimal("500000")
    )


def _lines(variant, quantity="2"):
    return [{"variant": variant.id, "quantity": Decimal(quantity), "discount_total": Decimal("0")}]


def test_annulation_vente_credit_ne_cree_aucune_entree_especes(
    branch, variant, stocked, till, manager, debtor
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=debtor,
        lines=_lines(variant),
        payments=[{"method": PaymentMethod.CREDIT, "amount": Decimal("1200")}],
        register=register,
        session=session,
    )
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50000.00")
    assert sale.cash_total == Decimal("0.00")
    assert sale.credit_amount == Decimal("1200.00")

    services.void_sale(sale, manager, "Vente à crédit saisie par erreur")

    session.refresh_from_db()
    debtor.refresh_from_db()
    sale.refresh_from_db()
    assert sale.status == Sale.Status.VOIDED
    assert debtor.credit_balance == Decimal("0.00")
    assert session.expected_fund == Decimal("50000.00"), "annuler une dette impayée ne met pas d'argent dans le tiroir"
    assert not CashMovement.objects.filter(session=session, reference_type="Repayment").exists()
    reversal = CreditMovement.objects.filter(customer=debtor).order_by("id").last()
    assert reversal.amount == Decimal("-1200.00")
    assert reversal.direction != CreditDirection.REPAYMENT
    assert reversal.reference_type == "Sale"
    assert reversal.reference_id == str(sale.pk)


def test_annulation_vente_mixte_rembourse_uniquement_lespeces(
    branch, variant, stocked, till, manager, debtor
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=debtor,
        lines=_lines(variant),
        payments=[
            {"method": PaymentMethod.CASH, "amount": Decimal("500"), "tendered": Decimal("500")},
            {"method": PaymentMethod.CREDIT, "amount": Decimal("700")},
        ],
        register=register,
        session=session,
    )
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50500.00")

    services.void_sale(sale, manager, "Vente mixte annulée")

    session.refresh_from_db()
    debtor.refresh_from_db()
    assert debtor.credit_balance == Decimal("0.00")
    assert session.expected_fund == Decimal("50000.00")


def test_annulation_credit_apres_remboursement_partiel_refusee_sans_toucher_caisse(
    branch, variant, stocked, till, manager, debtor
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=debtor,
        lines=_lines(variant),
        payments=[{"method": PaymentMethod.CREDIT, "amount": Decimal("1200")}],
        register=register,
        session=session,
    )
    customer_services.record_repayment(
        debtor, Decimal("500"), branch=branch, reason="Acompte client", created_by=manager
    )
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50500.00")

    with pytest.raises(BusinessRuleViolation):
        services.void_sale(sale, manager, "Annulation après remboursement")

    sale.refresh_from_db()
    debtor.refresh_from_db()
    session.refresh_from_db()
    assert sale.status == Sale.Status.COMPLETED
    assert debtor.credit_balance == Decimal("700.00")
    assert session.expected_fund == Decimal("50500.00")
    assert session.status == CashSession.Status.OPEN
