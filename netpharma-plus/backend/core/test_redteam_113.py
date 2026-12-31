"""Red team 1.1.3 : cloisonnement coût/marge et pistes d'inférence."""

from decimal import Decimal

import pytest

from accounts.models import Role, User, UserRole
from conftest import PASSWORD
from inventory.services import initial_stock
from purchases import requisition
from purchases.models import StockRequest
from purchases.requisition import build_requisition

pytestmark = pytest.mark.django_db


def _user_with_permissions(company, branch, slug, permissions, email):
    role = Role.objects.create(
        company=company, slug=slug, name=slug.replace("_", " ").title(), permissions=permissions
    )
    user = User.objects.create_user(
        email=email, password=PASSWORD, full_name=slug.replace("_", " ").title(), default_branch=branch
    )
    user.branches.set([branch])
    UserRole.objects.create(user=user, role=role)
    return user


def test_filtre_marge_refuse_sans_product_cost(login, cashier, manager, branch, product):
    params = {"margin_min": "40", "margin_max": "45"}
    refus = login(cashier, branch).get("/api/v1/products/", params)
    assert refus.status_code == 403, refus.content
    assert "product.cost" in str(refus.data)

    autorise = login(manager, branch).get("/api/v1/products/", params)
    assert autorise.status_code == 200
    assert autorise.data["count"] >= 1


def test_requisition_masque_le_dernier_prix_achat_sans_product_cost(
    branch, variant, company, monkeypatch
):
    StockRequest.objects.create(company=company, branch=branch, variant=variant, quantity=Decimal("1"))
    monkeypatch.setattr(
        requisition,
        "_last_suppliers",
        lambda branch, ids: {
            variant.id: {
                "id": 1,
                "name": "Fournisseur Test",
                "code": "F001",
                "order_date": "2026-10-01",
                "unit_cost": "999.00",
            }
        },
    )

    masque = build_requisition(branch, {}, can_quantity=False, can_cost=False)
    item = next(row for row in masque["items"] if row["variant"] == variant.id)
    assert item["unit_cost"] is None
    assert "unit_cost" not in item["last_supplier"]

    visible = build_requisition(branch, {}, can_quantity=True, can_cost=True)
    item_visible = next(row for row in visible["items"] if row["variant"] == variant.id)
    assert item_visible["last_supplier"]["unit_cost"] == "999.00"


def test_bulk_margin_refuse_sans_product_cost(login, company, branch, product):
    user = _user_with_permissions(
        company,
        branch,
        "gestion_prix_sans_cout",
        ["product.view", "product.manage", "product.price"],
        "gestion-prix@soleil.ci",
    )
    client = login(user, branch)
    detail = client.get(f"/api/v1/products/{product.pk}/")
    assert detail.status_code == 200
    assert detail.data["cost_price"] is None

    response = client.post(
        "/api/v1/products/bulk-margin/",
        {"mode": "set", "value": 0, "dry_run": True, "ids": [product.pk]},
        format="json",
    )
    assert response.status_code == 403, response.content
    assert "product.cost" in str(response.data)


def test_pin_refuse_derriere_un_relais_distant(api):
    headers = {"HTTP_X_FORWARDED_FOR": "100.64.0.10"}
    operators = api.get("/api/v1/auth/pin-operators/", **headers)
    assert operators.status_code == 200
    assert operators.data["results"] == []
    login = api.post("/api/v1/auth/login-pin/", {"user": 1, "pin": "0000"}, format="json", **headers)
    assert login.status_code == 403


def test_rayons_valorisent_le_stock_de_la_branche_active(
    login, manager, branch, branch2, category, variant
):
    initial_stock(branch, variant, Decimal("2"), created_by=manager)
    initial_stock(branch2, variant, Decimal("5"), created_by=manager)

    def valeur(client):
        rows = client.get("/api/v1/categories/", {"page_size": 500}).data["results"]
        return next(row for row in rows if row["id"] == category.id)

    ici = valeur(login(manager, branch))
    assert Decimal(ici["stock_quantity"]) == Decimal("2")
    assert Decimal(ici["stock_value"]) == Decimal("2") * variant.cost

    ailleurs = valeur(login(manager, branch2))
    assert Decimal(ailleurs["stock_quantity"]) == Decimal("5")
    assert Decimal(ailleurs["stock_value"]) == Decimal("5") * variant.cost


def test_tri_snapshot_par_cout_refuse_sans_product_cost(login, company, branch):
    user = _user_with_permissions(
        company,
        branch,
        "stock_sans_cout",
        ["stock.view", "stock.quantity"],
        "stock-sans-cout@soleil.ci",
    )
    client = login(user, branch)
    assert client.get("/api/v1/stock-snapshots/", {"ordering": "cost_value"}).status_code == 403
    assert client.get("/api/v1/stock-snapshots/").status_code == 200
