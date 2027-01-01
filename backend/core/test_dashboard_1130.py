"""Tableau de bord 1.1.3.0 : ventes du caissier seul, ventilation par caissier pour le gérant."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from sales.models import Sale, SaleLine

pytestmark = pytest.mark.django_db


def _sale(branch, cashier, number, total, quantity=Decimal("1"), unit_price=None, sku="SKU-1"):
    unit_price = unit_price if unit_price is not None else total
    sale = Sale.objects.create(
        company=branch.company,
        branch=branch,
        cashier=cashier,
        number=number,
        occurred_at=timezone.now() - timedelta(minutes=1),
        grand_total=total,
        paid_total=total,
        cash_total=total,
        currency=branch.company.base_currency,
    )
    SaleLine.objects.create(
        sale=sale,
        variant=None,
        product_name="Paracétamol 500 mg",
        sku=sku,
        quantity=quantity,
        unit_price=unit_price,
        unit_cost=Decimal("500"),
        line_total=total,
        net_amount=total,
    )
    return sale


def _dashboard(client):
    response = client.get("/api/v1/dashboard/summary/")
    assert response.status_code == 200, response.data
    return response.data


def test_le_caissier_ne_voit_que_ses_ventes_et_ses_produits(login, branch, cashier, manager, super_admin):
    for index in range(4):
        _sale(branch, cashier, f"CAISSE-{index}", Decimal("1000"))
    for index in range(6):
        _sale(branch, manager, f"GERANT-{index}", Decimal("2000"))
    for index in range(3):
        _sale(branch, super_admin, f"ADMIN-{index}", Decimal("3000"))

    data = _dashboard(login(cashier, branch))

    assert data["sales"]["scope"] == "own"
    assert data["kpis"]["sales_count_today"] == 4
    assert Decimal(data["kpis"]["sales_today"]) == Decimal("4000")
    assert Decimal(data["kpis"]["units_sold_today"]) == Decimal("4")
    assert [row["cashier"] for row in data["sales"]["by_cashier"]] == [cashier.id]
    assert data["sales"]["by_cashier"][0]["tickets"] == 4
    assert len(data["sales"]["today_products"]) == 1
    assert Decimal(data["sales"]["today_products"][0]["units"]) == Decimal("4")
    # Le caissier ne reçoit aucun indicateur financier global ni les tickets des autres.
    assert data["kpis"]["cash_today"] == "0.00"
    assert data["kpis"]["expenses_today"] == "0.00"


def test_le_gerant_voit_les_13_tickets_et_la_ventilation_par_caissier(login, branch, cashier, manager, super_admin):
    for index in range(4):
        _sale(branch, cashier, f"CAISSE-{index}", Decimal("1000"))
    for index in range(6):
        _sale(branch, manager, f"GERANT-{index}", Decimal("2000"))
    for index in range(3):
        _sale(branch, super_admin, f"ADMIN-{index}", Decimal("3000"))

    data = _dashboard(login(manager, branch))

    assert data["sales"]["scope"] == "all"
    assert data["kpis"]["sales_count_today"] == 13
    assert Decimal(data["kpis"]["sales_today"]) == Decimal("25000")
    par_caissier = {row["cashier"]: row for row in data["sales"]["by_cashier"]}
    assert par_caissier[cashier.id]["tickets"] == 4
    assert par_caissier[manager.id]["tickets"] == 6
    assert par_caissier[super_admin.id]["tickets"] == 3
    assert sum(row["tickets"] for row in par_caissier.values()) == 13
    assert sum(Decimal(row["total"]) for row in par_caissier.values()) == Decimal("25000")


def test_le_gerant_a_le_droit_de_modifier_les_prix_de_vente_et_d_achat(login, manager, branch):
    from core import permission_codes as pc
    from products.models import Product

    client = login(manager, branch)
    assert branch.company.products.exists() is False
    product = Product.objects.create(
        company=branch.company,
        name="Prix test",
        type="simple",
        base_unit="unit",
        sale_price=Decimal("1000"),
        cost_price=Decimal("600"),
    )
    from products.services import ensure_default_variant

    ensure_default_variant(product)
    response = client.patch(
        f"/api/v1/products/{product.id}/",
        {"sale_price": "1500", "cost_price": "900"},
        format="json",
    )
    assert response.status_code == 200, response.data
    product.refresh_from_db()
    assert product.sale_price == Decimal("1500")
    assert product.cost_price == Decimal("900")
    assert manager.has_permission_code(pc.PRODUCT_PRICE)
