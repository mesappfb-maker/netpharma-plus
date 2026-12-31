"""Promotions automatiques : calcul serveur, plafond de remise et API de gestion."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone
from rest_framework import status

from audit.models import AuditLog
from sales import services
from sales.models import Promotion, Sale

pytestmark = pytest.mark.django_db


@pytest.fixture
def till(branch, company, manager):
    from cash.models import CashRegister
    from cash import services as cash_services

    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="C1")
    session = cash_services.open_session(register, manager, Decimal("50000"))
    return register, session


def _promo(company, **extra):
    defaults = {
        "name": "Promo test",
        "kind": Promotion.Kind.PERCENT,
        "value": Decimal("10"),
        "scope": Promotion.Scope.ALL,
        "is_active": True,
    }
    defaults.update(extra)
    return Promotion.objects.create(company=company, **defaults)


def _sale(client, variant, *, quantity="2", discount="0", paid=None, **extra):
    payload = {
        "lines": [{"variant": variant.id, "quantity": quantity, "discount_total": discount}],
        "payments": [{"method": "cash", "amount": paid or "0"}],
        **extra,
    }
    return client.post("/api/v1/sales/", payload, format="json")


def test_une_promotion_active_est_calculee_par_le_serveur(
    company, branch, variant, stocked, till, cashier, manager, login, django_capture_on_commit_callbacks
):
    promotion = _promo(company, name="Été 10 %")
    client = login(cashier, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = _sale(client, variant, paid="1080")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["subtotal"] == "1200.00"
    assert response.data["discount_total"] == "120.00"
    assert response.data["promotion_discount"] == "120.00"
    assert response.data["grand_total"] == "1080.00"
    line = response.data["lines"][0]
    assert line["promotion"] == promotion.id
    assert line["promotion_name"] == "Été 10 %"
    assert line["promotion_discount"] == "120.00"
    assert line["discount_total"] == "120.00"

    entry = AuditLog.objects.get(action="discount", object_id=str(response.data["id"]))
    assert entry.changes["promotion"]["name"] == "Été 10 %"
    assert entry.changes["promotion_discount"] == "120.00"
    assert entry.changes["manual_discount_total"] == "0.00"
    assert entry.changes["needs_approval"] is False

    sale = Sale.objects.get(pk=response.data["id"])
    assert sale.promotion_discount == Decimal("120.00")
    assert sale.lines.get().promotion_id == promotion.id


def test_la_promotion_ne_pese_pas_sur_le_plafond_de_remise_manuelle(
    company, branch, variant, stocked, till, cashier, super_admin, login
):
    _promo(company, name="Coup de pouce 30 %", value=Decimal("30"))
    owner = login(super_admin, branch)
    rules = owner.put(
        "/api/v1/pos-rules/", {"discount_max_percent_without_approval": "0"}, format="json"
    )
    assert rules.status_code == status.HTTP_200_OK, rules.data

    client = login(cashier, branch)
    response = _sale(client, variant, paid="840")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["promotion_discount"] == "360.00"
    assert response.data["discount_total"] == "360.00"
    assert response.data["grand_total"] == "840.00"
    assert response.data["discount_approval"] is None
    assert not Sale.objects.get(pk=response.data["id"]).approvals.exists()

    # La moindre remise manuelle reste, elle, soumise au plafond à zéro.
    refused = _sale(client, variant, discount="10", paid="830")
    assert refused.status_code == status.HTTP_400_BAD_REQUEST
    assert "code du gérant" in refused.data["error"]["message"]


def test_la_meilleure_promotion_eligible_gagne(company, branch, variant, stocked, till, cashier, login):
    _promo(company, name="Toute la boutique 10 %", value=Decimal("10"))
    _promo(
        company,
        name="Fidélité 25 %",
        value=Decimal("25"),
        scope=Promotion.Scope.VARIANT,
        variant=variant,
        product=variant.product,
    )
    client = login(cashier, branch)
    response = _sale(client, variant, discount="60", paid="840")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["discount_total"] == "360.00"
    assert response.data["promotion_discount"] == "300.00"
    assert response.data["grand_total"] == "840.00"
    line = response.data["lines"][0]
    assert line["promotion_name"] == "Fidélité 25 %"
    assert line["promotion_discount"] == "300.00"
    assert line["discount_total"] == "360.00"


def test_la_promotion_est_plafonnee_par_ce_qui_reste_apres_la_remise_manuelle(company, variant):
    variant.refresh_from_db()
    rows = [
        {
            "variant": variant,
            "product": variant.product,
            "quantity": Decimal("2"),
            "gross": Decimal("1200.00"),
            "manual_discount": Decimal("60.00"),
            "tax_rate": Decimal("18"),
            "position": 0,
        }
    ]
    _promo(company, name="Tout offert", value=Decimal("100"))
    promotion, discounts = services.best_promotion(company, rows, Decimal("1200.00"))
    assert promotion.name == "Tout offert"
    assert discounts[variant.id] == Decimal("1140.00")


def test_les_promotions_hors_fenetre_inactives_ou_sous_le_minimum_sont_ignorees(
    company, branch, variant, stocked, till, cashier, login
):
    now = timezone.now()
    _promo(
        company,
        name="Expirée",
        value=Decimal("50"),
        starts_at=now - timedelta(days=3),
        ends_at=now - timedelta(days=1),
    )
    _promo(company, name="Future", value=Decimal("50"), starts_at=now + timedelta(days=1))
    _promo(company, name="Inactive", value=Decimal("50"), is_active=False)
    _promo(company, name="Panier 5 000", value=Decimal("50"), min_purchase=Decimal("5000"))

    client = login(cashier, branch)
    response = _sale(client, variant, paid="1200")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["discount_total"] == "0.00"
    assert response.data["promotion_discount"] == "0.00"
    assert response.data["lines"][0]["promotion"] is None
    assert not AuditLog.objects.filter(action="discount").exists()


def test_l_api_des_promotions_respecte_les_droits_l_entreprise_et_l_audit(
    company, other_company, branch, category, variant, manager, cashier, outsider, login,
    django_capture_on_commit_callbacks,
):
    cashier_client = login(cashier, branch)
    payload = {
        "name": "Boissons -15 %",
        "code": "boissons15",
        "kind": Promotion.Kind.PERCENT,
        "value": "150",
        "scope": Promotion.Scope.ALL,
    }
    assert (
        cashier_client.post("/api/v1/promotions/", payload, format="json").status_code
        == status.HTTP_403_FORBIDDEN
    )

    too_much = {**payload, "value": "150"}
    client = login(manager, branch)
    over = client.post("/api/v1/promotions/", too_much, format="json")
    assert over.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, over.data
    missing_category = {**payload, "value": "15", "scope": Promotion.Scope.CATEGORY}
    response = client.post("/api/v1/promotions/", missing_category, format="json")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert any(err["field"] == "category" for err in response.data["error"]["details"])

    foreign = Promotion.objects.create(
        company=other_company, name="Ailleurs", kind=Promotion.Kind.AMOUNT, value=Decimal("100")
    )
    from products.models import Category

    foreign_category = Category.objects.create(company=other_company, name="Ailleurs", code="AILLEURS")
    cross = client.post(
        "/api/v1/promotions/",
        {**payload, "value": "15", "scope": Promotion.Scope.CATEGORY, "category": foreign_category.id},
        format="json",
    )
    assert cross.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY, cross.data
    assert any(err["field"] == "category" for err in cross.data["error"]["details"])

    with django_capture_on_commit_callbacks(execute=True):
        created = client.post(
            "/api/v1/promotions/",
            {**payload, "value": "15", "scope": Promotion.Scope.CATEGORY, "category": category.id},
            format="json",
        )
    assert created.status_code == status.HTTP_201_CREATED, created.data
    assert created.data["company"] == company.id
    assert created.data["code"] == "BOISSONS15"
    assert created.data["category_name"] == category.name
    assert created.data["is_active"] is True
    promo_id = created.data["id"]
    assert AuditLog.objects.filter(action="create", model_name="Promotion", object_id=str(promo_id)).exists()

    active = cashier_client.get("/api/v1/promotions/active/")
    assert active.status_code == status.HTTP_200_OK
    assert active.data["count"] == 1
    assert active.data["results"][0]["name"] == "Boissons -15 %"

    other_client = login(outsider, outsider.default_branch)
    assert other_client.get(f"/api/v1/promotions/{promo_id}/").status_code == status.HTTP_404_NOT_FOUND
    listed = other_client.get("/api/v1/promotions/")
    assert listed.status_code == status.HTTP_200_OK
    assert [row["id"] for row in listed.data["results"]] == [foreign.id]

    with django_capture_on_commit_callbacks(execute=True):
        updated = client.patch(f"/api/v1/promotions/{promo_id}/", {"is_active": False}, format="json")
    assert updated.status_code == status.HTTP_200_OK, updated.data
    assert updated.data["is_active"] is False
    assert AuditLog.objects.filter(action="update", model_name="Promotion", object_id=str(promo_id)).exists()
    assert cashier_client.get("/api/v1/promotions/active/").data["count"] == 0

    with django_capture_on_commit_callbacks(execute=True):
        removed = client.delete(f"/api/v1/promotions/{promo_id}/")
    assert removed.status_code == status.HTTP_204_NO_CONTENT
    assert not Promotion.objects.filter(pk=promo_id).exists()
    assert AuditLog.objects.filter(action="delete", model_name="Promotion", object_id=str(promo_id)).exists()


def test_une_promotion_sur_une_autre_entreprise_ne_s_applique_pas(
    company, other_company, branch, variant, stocked, till, cashier, login
):
    _promo(other_company, name="Ailleurs -50 %", value=Decimal("50"))
    client = login(cashier, branch)
    response = _sale(client, variant, paid="1200")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["discount_total"] == "0.00"
    assert response.data["promotion_discount"] == "0.00"
