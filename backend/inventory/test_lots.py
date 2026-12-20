"""Lots et péremption : API scopée branche, filtres de statut et alertes de stock."""

from datetime import timedelta
from decimal import Decimal

from django.utils import timezone

import pytest

from inventory.models import Lot

pytestmark = pytest.mark.django_db


def _lot(branch, variant, code, expiry, quantity="5"):
    return Lot.objects.create(
        company=branch.company,
        branch=branch,
        variant=variant,
        code=code,
        expiry_date=expiry,
        quantity=Decimal(quantity),
        unit_cost=Decimal("100"),
    )


def test_les_lots_sont_scopes_sur_la_branche_active_et_enrichis(
    login, manager, branch, branch2, variant, product
):
    today = timezone.localdate()
    mine = _lot(branch, variant, "LOT-A", today + timedelta(days=10))
    _lot(branch2, variant, "LOT-B", today + timedelta(days=10))

    response = login(manager, branch).get(f"/api/v1/lots/?branch={branch.id}")
    assert response.status_code == 200, response.content
    assert response.data["count"] == 1
    row = response.data["results"][0]
    assert row["id"] == mine.id
    assert row["branch_name"] == branch.name
    assert row["product_name"] == product.name
    assert row["variant_sku"] == variant.sku
    assert row["variant_name"] == variant.name
    assert row["status"] == "expiring"
    assert row["days_to_expiry"] == 10
    assert row["quantity"] == "5.000"

    # Le gérant peut viser l'autre branche explicitement.
    other = login(manager).get(f"/api/v1/lots/?branch={branch2.id}")
    assert other.status_code == 200
    assert [r["code"] for r in other.data["results"]] == ["LOT-B"]


def test_filtres_de_statut_des_lots(login, manager, branch, variant):
    today = timezone.localdate()
    _lot(branch, variant, "LOT-EXP", today - timedelta(days=1), "2")
    _lot(branch, variant, "LOT-SOON", today + timedelta(days=30), "3")
    _lot(branch, variant, "LOT-OK", today + timedelta(days=90), "4")
    _lot(branch, variant, "LOT-NONE", None, "5")
    client = login(manager, branch)

    expired = client.get("/api/v1/lots/?status=expired").data
    assert [r["code"] for r in expired["results"]] == ["LOT-EXP"]
    assert expired["results"][0]["status"] == "expired"
    expiring = client.get("/api/v1/lots/?status=expiring").data
    assert [r["code"] for r in expiring["results"]] == ["LOT-SOON"]
    ok = client.get("/api/v1/lots/?status=ok").data
    assert {r["code"] for r in ok["results"]} == {"LOT-OK", "LOT-NONE"}
    no_expiry = client.get("/api/v1/lots/?status=no_expiry").data
    assert [r["code"] for r in no_expiry["results"]] == ["LOT-NONE"]

    search = client.get("/api/v1/lots/?search=LOT-EXP").data
    assert search["count"] == 1
    by_variant = client.get(f"/api/v1/lots/?variant={variant.id}").data
    assert by_variant["count"] == 4


def test_les_quantites_de_lots_sont_masquees_sans_permission(login, cashier, branch, variant):
    today = timezone.localdate()
    _lot(branch, variant, "LOT-MASK", today + timedelta(days=5))
    response = login(cashier, branch).get("/api/v1/lots/")
    assert response.status_code == 200, response.content
    row = response.data["results"][0]
    assert row["quantity"] is None
    assert row["status"] == "expiring"


def test_un_utilisateur_hors_branche_ne_voit_pas_les_lots(login, outsider, branch, variant):
    _lot(branch, variant, "LOT-SECRET", timezone.localdate())
    response = login(outsider).get("/api/v1/lots/")
    assert response.status_code == 200
    assert response.data["count"] == 0


def test_les_alertes_exposent_les_lots_perimes_et_proches_de_peremption(
    login, manager, cashier, branch, branch2, variant
):
    today = timezone.localdate()
    _lot(branch, variant, "LOT-PERIME", today - timedelta(days=3), "6")
    _lot(branch, variant, "LOT-BIENTOT", today + timedelta(days=20), "7")
    _lot(branch, variant, "LOT-LOIN", today + timedelta(days=120), "8")
    _lot(branch, variant, "LOT-VIDE", today - timedelta(days=3), "0")
    _lot(branch2, variant, "LOT-AUTRE", today - timedelta(days=3), "9")

    response = login(manager, branch).get(f"/api/v1/stocks/alerts/?branch={branch.id}")
    assert response.status_code == 200, response.content
    expired = response.data["expired_lots"]
    expiring = response.data["expiring_lots"]
    assert [r["code"] for r in expired] == ["LOT-PERIME"]
    assert [r["code"] for r in expiring] == ["LOT-BIENTOT"]

    # Les alertes détaillées (quantités) restent réservées à la permission stock.quantity.
    denied = login(cashier, branch).get("/api/v1/stocks/alerts/")
    assert denied.status_code == 403
