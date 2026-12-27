"""Régression : le stock initial ne doit jamais renvoyer 500 après avoir écrit le stock."""

from decimal import Decimal

import pytest

from core import permission_codes as pc
from core.permissions import has_permission_code
from inventory.models import Stock, StockMovement

pytestmark = pytest.mark.django_db


def test_stock_initial_api_renvoie_201_avec_les_quantites(login, super_admin, branch, variant):
    client = login(super_admin, branch)
    resp = client.post(
        "/api/v1/stock/initial/",
        {"variant": variant.id, "quantity": "25", "mode": "delta", "reason": "Stock d'ouverture", "branch": branch.id},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    assert Decimal(str(resp.data["quantity"])) == Decimal("25")
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("25.000")


def test_stock_initial_annule_tout_si_la_serialization_echoue(login, super_admin, branch, variant, monkeypatch):
    import inventory.views as views

    def _boom(*args, **kwargs):
        raise RuntimeError("audit indisponible")

    monkeypatch.setattr(views, "record_audit", _boom)
    client = login(super_admin, branch)
    resp = client.post(
        "/api/v1/stock/initial/",
        {"variant": variant.id, "quantity": "25", "mode": "delta", "reason": "Stock d'ouverture", "branch": branch.id},
        format="json",
    )
    assert resp.status_code >= 400
    stock = Stock.objects.filter(branch=branch, variant=variant).first()
    assert stock is None or stock.quantity == Decimal("0")
    assert StockMovement.objects.filter(variant=variant).count() == 0


def test_has_permission_code_sans_utilisateur_renvoie_false():
    assert has_permission_code(None, pc.STOCK_QUANTITY) is False
    assert has_permission_code(None, pc.PRODUCT_COST) is False
