"""Non-régression des failles RBAC/IDOR F1–F4 de l'audit red team."""

from decimal import Decimal

import pytest

from accounts.models import Role, User, UserRole
from conftest import PASSWORD
from customers.models import Customer
from purchases.models import PurchaseOrder, PurchaseOrderLine, Supplier
from transfers.models import StockTransfer

pytestmark = pytest.mark.django_db


def _user_with_role(company, branch, email, permissions, slug):
    user = User.objects.create_user(email, PASSWORD, full_name=email.split("@")[0], default_branch=branch)
    user.branches.set([branch])
    role = Role.objects.create(company=company, slug=slug, name=slug, permissions=permissions)
    UserRole.objects.create(user=user, role=role)
    return user


def _fields(response):
    return {item["field"] for item in response.data.get("error", {}).get("details", [])}


def test_f1_creation_produit_et_variante_sans_permission_prix_refusee(login, company, branch, product):
    keeper = _user_with_role(
        company, branch, "keeper@soleil.ci", ["product.view", "product.manage", "product.cost"], "keeper_no_price"
    )
    client = login(keeper, branch)

    denied_product = client.post(
        "/api/v1/products/",
        {
            "company": company.id,
            "name": "Produit prix interdit",
            "type": "simple",
            "base_unit": "unit",
            "sale_price": "999",
        },
        format="json",
    )
    assert denied_product.status_code == 422
    assert "sale_price" in _fields(denied_product)

    free_product = client.post(
        "/api/v1/products/",
        {
            "company": company.id,
            "name": "Produit sans prix defini",
            "type": "simple",
            "base_unit": "unit",
            "sale_price": "0",
        },
        format="json",
    )
    assert free_product.status_code == 201, free_product.data

    denied_variant = client.post(
        "/api/v1/variants/",
        {
            "product": product.id,
            "name": "Promo cachee",
            "sku": "PROMO-F1-1",
            "price": "100",
            "cost": "50",
        },
        format="json",
    )
    assert denied_variant.status_code == 422
    assert "price" in _fields(denied_variant)


def test_f2_cashier_ne_peut_pas_modifier_plafond_credit(login, cashier, branch, company):
    customer = Customer.objects.create(
        company=company, name="Client Crédit", code="CLI-F2", credit_limit=Decimal("10000")
    )
    client = login(cashier, branch)
    denied = client.patch(
        f"/api/v1/customers/{customer.id}/", {"credit_limit": "5000000"}, format="json"
    )
    assert denied.status_code == 422, denied.data
    assert "credit_limit" in _fields(denied)
    customer.refresh_from_db()
    assert customer.credit_limit == Decimal("10000")

    unchanged = client.patch(
        f"/api/v1/customers/{customer.id}/",
        {"notes": "Note mise à jour", "credit_limit": "10000.00"},
        format="json",
    )
    assert unchanged.status_code == 200, unchanged.data

    created = client.post(
        "/api/v1/customers/",
        {"company": company.id, "name": "Nouveau Client Cashier", "credit_limit": "0"},
        format="json",
    )
    assert created.status_code == 201, created.data


def test_f3_couts_commandes_masques_sans_permission_cout(login, company, branch, variant):
    supplier = Supplier.objects.create(company=company, code="FOU-F3", name="Fournisseur F3")
    order = PurchaseOrder.objects.create(
        company=company, branch=branch, supplier=supplier, reference="BC-F3-1", status="ordered"
    )
    PurchaseOrderLine.objects.create(
        order=order, variant=variant, quantity=Decimal("4"), unit_cost=Decimal("500")
    )
    order.recalculate_totals()

    viewer_role = Role.objects.create(
        company=company, slug="viewer-f3", name="Viewer F3", permissions=["product.view", "report.view"]
    )
    viewer_user = User.objects.create_user(
        "viewer-f3@soleil.ci", PASSWORD, full_name="Viewer F3", default_branch=branch
    )
    viewer_user.branches.set([branch])
    UserRole.objects.create(user=viewer_user, role=viewer_role)

    response = login(viewer_user, branch).get("/api/v1/purchase-orders/")
    assert response.status_code == 200
    row = next(item for item in response.data["results"] if item["id"] == order.id)
    assert row["total"] is None and row["cost_total"] is None and row["benefit_total"] is None
    assert row["lines"][0]["unit_cost"] is None and row["lines"][0]["unit_landed_cost"] is None
    assert row["lines"][0]["line_total"] is None and row["lines"][0]["expected_benefit"] is None

    exported = login(viewer_user, branch).get("/api/v1/purchase-orders/export/")
    assert exported.status_code == 200
    body = exported.content.decode("utf-8-sig")
    assert "total" not in body.splitlines()[0].split(",")

    doc = login(viewer_user, branch).get(f"/api/v1/purchase-orders/{order.id}/document/")
    assert doc.status_code == 403

    privileged = login(
        _user_with_role(company, branch, "achats-f3@soleil.ci", ["purchase.manage", "product.cost"], "achats-f3"),
        branch,
    ).get(f"/api/v1/purchase-orders/{order.id}/document/")
    assert privileged.status_code == 200
    assert privileged.data["lines"][0]["unit_cost"] is not None


def test_f4_transferts_hors_perimetre_branche_interdits(login, manager, branch, branch2, variant):
    keeper = _user_with_role(
        branch.company,
        branch2,
        "keeper-b2@soleil.ci",
        ["transfer.view", "transfer.manage"],
        "keeper_branch2_only",
    )
    transfer = StockTransfer.objects.create(
        company=branch.company,
        source_branch=branch,
        target_branch=branch2,
        reference="TR-F4-1",
        status="draft",
    )
    client = login(keeper, branch2)
    listed = client.get("/api/v1/transfers/")
    ids = [row["id"] for row in listed.data.get("results", listed.data)]
    assert transfer.id in ids  # cible dans le périmètre du dépositaire de branch2

    # Un transfert entre deux autres branches sans rapport avec branch2 doit être invisible et inactionnable.
    branch3 = branch.company.branches.create(name="Annexe hors périmètre", code="EXT99")
    foreign = StockTransfer.objects.create(
        company=branch.company,
        source_branch=branch,
        target_branch=branch3,
        reference="TR-F4-2",
        status="draft",
    )
    listed2 = client.get("/api/v1/transfers/")
    ids2 = [row["id"] for row in listed2.data.get("results", listed2.data)]
    assert foreign.id not in ids2
    assert client.get(f"/api/v1/transfers/{foreign.id}/").status_code == 404
    assert client.post(f"/api/v1/transfers/{foreign.id}/cancel/").status_code in (403, 404)

    # Le dépositaire de branch2 (cible) ne peut pas expédier à la place de branch1 (source).
    assert client.post(f"/api/v1/transfers/{transfer.id}/dispatch/").status_code == 403
    assert client.post(f"/api/v1/transfers/{transfer.id}/cancel/").status_code == 403
