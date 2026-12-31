"""Régression #SIM-3 : retours sur tickets à crédit — pas de double perte ni de dette oubliée."""

from decimal import Decimal

import pytest

from cash import services as cash_services
from cash.models import CashMovement, CashRegister
from core.exceptions import BusinessRuleViolation
from customers import services as customer_services
from customers.models import CreditDirection, CreditMovement, Customer
from inventory.models import Stock
from sales import services
from sales.models import PaymentMethod, Return, Sale

pytestmark = pytest.mark.django_db


@pytest.fixture
def till(branch, company, manager):
    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse retour", code="CRT")
    session = cash_services.open_session(register, manager, Decimal("50000"))
    return register, session


@pytest.fixture
def debtor(company):
    return Customer.objects.create(
        company=company, name="Cliente retour", phone="0999000222", credit_limit=Decimal("500000")
    )


def _lines(variant, quantity="2"):
    return [{"variant": variant.id, "quantity": Decimal(quantity), "discount_total": Decimal("0")}]


def _credit_sale(branch, manager, debtor, variant, till, quantity="2"):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=debtor,
        lines=_lines(variant, quantity),
        payments=[{"method": PaymentMethod.CREDIT, "amount": _expected_amount(branch, variant, quantity)}],
        register=register,
        session=session,
    )
    return sale


def _expected_amount(branch, variant, quantity):
    from sales.services import _fiscal_rules, _line_total, _tax_split
    from decimal import Decimal as D

    profile, includes = _fiscal_rules(branch.company)
    gross, net = _line_total(variant, D(quantity), D("0"))
    rate = D(variant.product.tax.rate) if variant.product.tax_id and branch.company.tax_enabled else D("0")
    base, tax = _tax_split(net, rate, includes)
    return base + tax


def test_retour_credit_reduit_dette_sans_toucher_tiroir(branch, variant, stocked, till, manager, debtor):
    sale = _credit_sale(branch, manager, debtor, variant, till)
    line = sale.lines.first()
    session = till[1]

    ret, created = services.create_return(
        sale,
        lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
        reason="Produit rendu non entamé",
        user=manager,
        refund=True,
        refund_method=PaymentMethod.CREDIT,
    )

    assert created is True
    assert ret.refund_method == PaymentMethod.CREDIT
    expected_refund = (line.line_total * Decimal("1") / line.quantity).quantize(Decimal("0.01"))
    assert ret.refund_amount == expected_refund

    session.refresh_from_db()
    debtor.refresh_from_db()
    sale.refresh_from_db()
    assert session.expected_fund == Decimal("50000.00")
    assert debtor.credit_balance == (line.line_total - expected_refund).quantize(Decimal("0.01"))
    assert sale.status == Sale.Status.PARTIALLY_RETURNED
    assert not CashMovement.objects.filter(reference_type="Return", reference_id=str(ret.pk)).exists()
    mov = CreditMovement.objects.filter(reference_type="Return", reference_id=str(ret.pk)).get()
    assert mov.direction == CreditDirection.ADJUSTMENT
    assert mov.amount == -expected_refund


def test_retour_mode_par_defaut_intelligent_selon_ticket(branch, variant, stocked, till, manager, debtor, login):
    credit_sale = _credit_sale(branch, manager, debtor, variant, till)
    line = credit_sale.lines.first()
    ret, _ = services.create_return(
        credit_sale,
        lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
        reason="Retour défaut intelligent",
        user=manager,
        refund=True,
    )
    assert ret.refund_method == PaymentMethod.CREDIT
    assert not CashMovement.objects.filter(reference_type="Return", reference_id=str(ret.pk)).exists()

    cash_sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=[{"method": PaymentMethod.CASH, "amount": _expected_amount(branch, variant, "1")}],
        register=till[0],
        session=till[1],
    )
    cash_line = cash_sale.lines.first()
    expected_fund_before = till[1].expected_fund
    ret_cash, _ = services.create_return(
        cash_sale,
        lines=[{"sale_line": cash_line.id, "quantity": Decimal("1")}],
        reason="Retour espèces comptant",
        user=manager,
        refund=True,
    )
    assert ret_cash.refund_method == PaymentMethod.CASH
    till[1].refresh_from_db()
    assert till[1].expected_fund == expected_fund_before - ret_cash.refund_amount

    # Parcours API sans refund_method : sérialiseur laisse None et le service choisit « credit ».
    credit_sale2 = _credit_sale(branch, manager, debtor, variant, till, "3")
    line2 = credit_sale2.lines.first()
    client = login(manager, branch)
    resp = client.post(
        "/api/v1/sales-returns/",
        {
            "sale": credit_sale2.id,
            "lines": [{"sale_line": line2.id, "quantity": "1"}],
            "reason": "Retour via API sans mode précisé",
            "refund": True,
        },
        format="json",
    )
    assert resp.status_code == 201, resp.data
    assert resp.data["refund_method"] == PaymentMethod.CREDIT


def test_retour_especes_sur_credit_impaye_refuse_sans_perte(branch, variant, stocked, till, manager, debtor):
    sale = _credit_sale(branch, manager, debtor, variant, till)
    line = sale.lines.first()
    stock_before = Stock.objects.get(branch=branch, variant=variant).quantity

    with pytest.raises(BusinessRuleViolation):
        services.create_return(
            sale,
            lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
            reason="Remboursement espèces alors que dette due",
            user=manager,
            refund=True,
            refund_method=PaymentMethod.CASH,
        )

    till[1].refresh_from_db()
    debtor.refresh_from_db()
    sale.refresh_from_db()
    line.refresh_from_db()
    assert till[1].expected_fund == Decimal("50000.00")
    assert debtor.credit_balance == line.line_total
    assert sale.status == Sale.Status.COMPLETED
    assert line.returned_quantity == Decimal("0")
    assert Return.objects.count() == 0
    assert Stock.objects.get(branch=branch, variant=variant).quantity == stock_before


def test_retour_credit_quand_dette_deja_soldee_rollback_atomique(branch, variant, stocked, till, manager, debtor):
    sale = _credit_sale(branch, manager, debtor, variant, till)
    line = sale.lines.first()
    debtor.refresh_from_db()
    customer_services.record_repayment(
        debtor, debtor.credit_balance, branch=branch, reason="Règlement intégral", created_by=manager,
        payment_method="bank",
    )
    debtor.refresh_from_db()
    assert debtor.credit_balance == Decimal("0.00")
    stock_before = Stock.objects.get(branch=branch, variant=variant).quantity

    with pytest.raises(BusinessRuleViolation):
        services.create_return(
            sale,
            lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
            reason="Avoir sur dette déjà remboursée",
            user=manager,
            refund=True,
            refund_method=PaymentMethod.CREDIT,
        )

    sale.refresh_from_db()
    line.refresh_from_db()
    assert Return.objects.count() == 0
    assert sale.status == Sale.Status.COMPLETED
    assert line.returned_quantity == Decimal("0")
    assert Stock.objects.get(branch=branch, variant=variant).quantity == stock_before
    assert not CashMovement.objects.filter(reference_type="Return").exists()


def test_retour_especes_refuse_caisse_autre_branche(
    branch, branch2, variant, stocked, till, manager, debtor, company
):
    register2 = CashRegister.objects.create(company=company, branch=branch2, name="Caisse B2", code="CRB2")
    session2 = cash_services.open_session(register2, manager, Decimal("80000"))
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=[{"method": PaymentMethod.CASH, "amount": _expected_amount(branch, variant, "1")}],
        register=till[0],
        session=till[1],
    )
    line = sale.lines.first()

    with pytest.raises(BusinessRuleViolation):
        services.create_return(
            sale,
            lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
            reason="Caisse d'une autre branche",
            user=manager,
            session=session2,
            refund=True,
            refund_method=PaymentMethod.CASH,
        )

    session2.refresh_from_db()
    assert session2.expected_fund == Decimal("80000.00")
    assert Return.objects.count() == 0
