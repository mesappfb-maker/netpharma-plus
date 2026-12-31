"""Commandes en ligne : vitrine publique, persistance, transitions et cloisonnement."""

import json
from decimal import Decimal
from io import BytesIO

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image
from rest_framework.test import APIClient

from core.models import Notification
from inventory.services import initial_stock
from products.models import Product
from products.services import ensure_default_variant
from sales.models import OnlineOrder, OnlineOrderEvent, OnlineOrderLine
from sales.online_orders import get_or_create_storefront

pytestmark = pytest.mark.django_db


def _make_product(company, category, vat, currency, name, price="600.00", cost="420.00", track_stock=True):
    product = Product.objects.create(
        company=company,
        category=category,
        name=name,
        type="simple",
        base_unit="unit",
        tax=vat,
        sale_price=Decimal(price),
        cost_price=Decimal(cost),
        track_stock=track_stock,
        currency=currency,
    )
    variant = ensure_default_variant(product)
    return product, variant


def _png_upload():
    buffer = BytesIO()
    Image.new("RGB", (12, 12), (200, 30, 30)).save(buffer, format="PNG")
    return SimpleUploadedFile("ordonnance.png", buffer.getvalue(), content_type="image/png")


def _storefront(branch):
    storefront = get_or_create_storefront(branch)
    if not storefront.is_enabled:
        storefront.is_enabled = True
        storefront.save(update_fields=["is_enabled"])
    return storefront


def test_vitrine_publique_expose_le_catalogue_sans_couts_ni_rupture(
    api, branch, company, category, vat, currency, manager
):
    storefront = get_or_create_storefront(branch)
    assert storefront.is_enabled is False
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/").status_code == 404
    storefront.is_enabled = True
    storefront.save(update_fields=["is_enabled"])
    product, variant = _make_product(company, category, vat, currency, "Produit disponible")
    initial_stock(branch, variant, Decimal("5"), created_by=manager)
    _out_product, _out_variant = _make_product(company, category, vat, currency, "Produit en rupture")

    config = api.get(f"/api/v1/public/storefront/{storefront.slug}/")
    assert config.status_code == 200, config.content
    assert config.data["slug"] == storefront.slug
    assert config.data["branch"]["id"] == branch.id

    catalog = api.get(f"/api/v1/public/storefront/{storefront.slug}/catalog/")
    assert catalog.status_code == 200, catalog.content
    assert catalog.data["count"] == 1
    row = catalog.data["results"][0]
    assert row["id"] == variant.id
    assert row["price"] == "600.00"
    for forbidden in ("cost", "cost_price", "margin", "purchase_price", "stock", "supplier"):
        assert forbidden not in row
    assert row["max_quantity"] is not None

    storefront.is_enabled = False
    storefront.save(update_fields=["is_enabled"])
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/").status_code == 404
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/catalog/").status_code == 404


def test_creation_commande_recalcule_les_prix_et_cree_notification_et_evenement(
    api, branch, company, category, vat, currency, manager
):
    storefront = _storefront(branch)
    storefront.delivery_fee = Decimal("5000")
    storefront.save(update_fields=["delivery_fee"])
    _product, variant = _make_product(company, category, vat, currency, "Produit commande")
    initial_stock(branch, variant, Decimal("10"), created_by=manager)

    payload = {
        "customer_name": "Client Site",
        "phone": "+243 899 000 111",
        "fulfillment": "delivery",
        "address": "12 avenue Kasa-Vubu, Gombe",
        "payment_method": "mobile_money",
        "notes": "Sonnez à l'interphone",
        "lines": [{"variant": variant.id, "quantity": "2", "unit_price": "1.00"}],
    }
    response = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        payload,
        format="json",
        HTTP_IDEMPOTENCY_KEY="commande-test-0001",
    )
    assert response.status_code == 201, response.content
    data = response.data
    assert data["number"] == "CMD-0001"
    assert data["subtotal"] == "1200.00"
    assert data["delivery_fee"] == "5000.00"
    assert data["total"] == "6200.00"
    assert data["lines"][0]["unit_price"] == "600.00"
    assert data["tracking_token"]
    assert OnlineOrder.objects.count() == 1
    order = OnlineOrder.objects.get()
    assert OnlineOrderLine.objects.get(order=order).unit_price == Decimal("600.00")
    assert Notification.objects.filter(branch=branch, title__contains="CMD-0001").count() == 1
    assert OnlineOrderEvent.objects.filter(order=order, status="new").count() == 1

    replay = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        payload,
        format="json",
        HTTP_IDEMPOTENCY_KEY="commande-test-0001",
    )
    assert replay.status_code == 200
    assert replay.data["number"] == "CMD-0001"
    assert OnlineOrder.objects.count() == 1

    track = api.get(f"/api/v1/public/storefront/{storefront.slug}/orders/{data['tracking_token']}/")
    assert track.status_code == 200
    assert track.data["status"] == "new"
    assert track.data["total"] == "6200.00"
    assert "phone" not in track.data and "address" not in track.data and "notes" not in track.data
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/orders/jeton-inconnu-123456/").status_code == 404


def test_creation_refuse_stock_insuffisant(api, branch, company, category, vat, currency, manager):
    storefront = _storefront(branch)
    _product, variant = _make_product(company, category, vat, currency, "Produit unique")
    initial_stock(branch, variant, Decimal("1"), created_by=manager)
    response = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        {
            "customer_name": "Client",
            "phone": "+243 899 000 222",
            "fulfillment": "pickup",
            "payment_method": "cash_on_handover",
            "lines": [{"variant": variant.id, "quantity": "2"}],
        },
        format="json",
    )
    assert response.status_code == 400, response.content
    assert "Stock insuffisant" in str(response.data)
    assert OnlineOrder.objects.count() == 0


def test_cycle_staff_synchronise_et_respecte_permissions_et_branches(
    api, login, manager, cashier, super_admin, branch, branch2, company, category, vat, currency
):
    storefront = _storefront(branch)
    _product, variant = _make_product(company, category, vat, currency, "Produit cycle")
    initial_stock(branch, variant, Decimal("10"), created_by=manager)
    response = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        {
            "customer_name": "Client Cycle",
            "phone": "+243 899 000 333",
            "fulfillment": "pickup",
            "payment_method": "cash_on_handover",
            "lines": [{"variant": variant.id, "quantity": "2"}],
        },
        format="json",
    )
    order_id = OnlineOrder.objects.get(number=response.data["number"]).id

    staff = login(cashier, branch)
    listing = staff.get("/api/v1/online-orders/")
    assert listing.status_code == 200, listing.content
    assert listing.data["orders"][0]["number"] == response.data["number"]
    assert listing.data["storefront"]["slug"] == storefront.slug
    assert "server_time" in listing.data

    confirmed = staff.post(
        f"/api/v1/online-orders/{order_id}/confirm/",
        {"lines": [{"id": OnlineOrderLine.objects.get(order_id=order_id).id, "confirmed_quantity": "1"}]},
        format="json",
    )
    assert confirmed.status_code == 200, confirmed.content
    assert confirmed.data["status"] == "confirmed"
    assert confirmed.data["total"] == "600.00"
    assert confirmed.data["version"] == 2
    assert staff.post(f"/api/v1/online-orders/{order_id}/confirm/", {}, format="json").status_code == 400

    ready = staff.post(f"/api/v1/online-orders/{order_id}/ready/", {"version": 2}, format="json")
    assert ready.status_code == 200
    assert ready.data["status"] == "ready"
    complete = staff.post(f"/api/v1/online-orders/{order_id}/complete/", {"version": 3}, format="json")
    assert complete.status_code == 200
    assert complete.data["status"] == "completed"
    assert complete.data["completed_at"]

    # Autre branche : le manager n'y voit pas la commande de la branche 1.
    other = login(manager, branch2)
    assert other.get("/api/v1/online-orders/").data["orders"] == []
    assert other.get(f"/api/v1/online-orders/{order_id}/").status_code == 404
    assert other.post(f"/api/v1/online-orders/{order_id}/reopen/", {}, format="json").status_code == 404

    # Réglages de vitrine : caissier refusé, gérant autorisé sur sa branche.
    assert staff.patch(
        "/api/v1/online-orders/settings/", {"delivery_fee": "2500"}, format="json"
    ).status_code == 403
    owner = login(super_admin, branch2)
    updated = owner.patch(
        "/api/v1/online-orders/settings/",
        {"delivery_fee": "2500", "pickup_enabled": False},
        format="json",
    )
    assert updated.status_code == 200, updated.content
    assert updated.data["delivery_fee"] == "2500.00"
    assert updated.data["pickup_enabled"] is False


@override_settings(LICENSE_GATE_ENABLED=True)
def test_vitrine_publique_accessible_sans_jeton_de_licence_mais_pas_l_api_interne(api, branch):
    storefront = _storefront(branch)
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/").status_code == 200
    refused = api.get("/api/v1/online-orders/")
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "license_required"


def test_refus_reouverture_et_ordonnance_privee(
    api, login, manager, cashier, branch, company, category, vat, currency
):
    storefront = _storefront(branch)
    _product, variant = _make_product(company, category, vat, currency, "Produit ordonnance")
    initial_stock(branch, variant, Decimal("3"), created_by=manager)
    response = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        {
            "customer_name": "Client Ordonnance",
            "phone": "+243 899 000 444",
            "fulfillment": "pickup",
            "payment_method": "mobile_money",
            "lines": json.dumps([{"variant": variant.id, "quantity": "1"}]),
            "prescription": _png_upload(),
        },
        format="multipart",
    )
    assert response.status_code == 201, response.content
    order = OnlineOrder.objects.get(number=response.data["number"])
    assert order.prescription_file.startswith("private/online_orders/")
    assert api.get(f"/media/{order.prescription_file}").status_code == 404

    staff = login(cashier, branch)
    detail = staff.get(f"/api/v1/online-orders/{order.id}/")
    assert detail.status_code == 200
    assert detail.data["has_prescription"] is True
    assert detail.data["prescription_url"].startswith("/online-orders/")
    assert detail.data["lines"][0]["stock_quantity"] == "3.000"
    file_response = staff.get(f"/api/v1{detail.data['prescription_url']}")
    assert file_response.status_code == 200
    assert file_response["Content-Type"] == "image/png"

    rejected = staff.post(
        f"/api/v1/online-orders/{order.id}/reject/", {"reason": "Ordonnance illisible"}, format="json"
    )
    assert rejected.status_code == 200
    assert rejected.data["status"] == "rejected"
    assert staff.post(f"/api/v1/online-orders/{order.id}/ready/", {}, format="json").status_code == 400
    reopened = staff.post(f"/api/v1/online-orders/{order.id}/reopen/", {}, format="json")
    assert reopened.status_code == 200
    assert reopened.data["status"] == "new"
    assert reopened.data["reject_reason"] == ""


def test_vitrine_fermee_par_defaut_et_modes_de_reception_controles(
    api, login, super_admin, manager, branch, company, category, vat, currency
):
    storefront = get_or_create_storefront(branch)
    assert storefront.is_enabled is False
    owner = login(super_admin, branch)
    settings = owner.get("/api/v1/online-orders/settings/")
    assert settings.status_code == 200, settings.content
    assert settings.data["is_enabled"] is False
    opened = owner.patch("/api/v1/online-orders/settings/", {"is_enabled": True}, format="json")
    assert opened.status_code == 200, opened.content
    assert opened.data["is_enabled"] is True

    # Au moins un mode de r?ception reste actif.
    refused = owner.patch(
        "/api/v1/online-orders/settings/",
        {"pickup_enabled": False, "delivery_enabled": False},
        format="json",
    )
    assert refused.status_code == 400

    _product, variant = _make_product(company, category, vat, currency, "Produit mode")
    initial_stock(branch, variant, Decimal("4"), created_by=manager)
    owner.patch("/api/v1/online-orders/settings/", {"delivery_enabled": False}, format="json")
    payload = {
        "customer_name": "Client Mode",
        "phone": "+243 899 000 555",
        "payment_method": "cash_on_handover",
        "lines": [{"variant": variant.id, "quantity": "1"}],
    }
    delivery = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        {**payload, "fulfillment": "delivery", "address": "Avenue de la Livraison 8"},
        format="json",
    )
    assert delivery.status_code == 400, delivery.content
    assert "livraison" in str(delivery.data).lower()
    pickup = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        {**payload, "fulfillment": "pickup"},
        format="json",
    )
    assert pickup.status_code == 201, pickup.content

    # Fermer la vitrine coupe imm?diatement le catalogue et le suivi public.
    token = pickup.data["tracking_token"]
    owner.patch("/api/v1/online-orders/settings/", {"is_enabled": False}, format="json")
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/catalog/").status_code == 404
    assert api.get(f"/api/v1/public/storefront/{storefront.slug}/orders/{token}/").status_code == 404


def test_synchronisation_delta_et_limite(api, login, manager, cashier, branch, company, category, vat, currency):
    storefront = _storefront(branch)
    _product, variant = _make_product(company, category, vat, currency, "Produit delta")
    initial_stock(branch, variant, Decimal("10"), created_by=manager)
    first = api.post(
        f"/api/v1/public/storefront/{storefront.slug}/orders/",
        {
            "customer_name": "Client Delta 1",
            "phone": "+243 899 000 666",
            "fulfillment": "pickup",
            "payment_method": "cash_on_handover",
            "lines": [{"variant": variant.id, "quantity": "1"}],
        },
        format="json",
    )
    assert first.status_code == 201, first.content
    staff = login(cashier, branch)
    initial = staff.get("/api/v1/online-orders/")
    assert initial.status_code == 200
    cursor = initial.data["server_time"]
    order_id = initial.data["orders"][0]["id"]
    # La commande en attente ne réserve pas le stock : il est recontrôlé à la confirmation.
    assert initial.data["orders"][0]["lines"][0]["stock_quantity"] == "10.000"

    # Rien de neuf avec le curseur : la r?ponse delta est vide.
    delta = staff.get("/api/v1/online-orders/", {"updated_after": cursor})
    assert delta.status_code == 200
    assert delta.data["orders"] == []

    confirmed = staff.post(
        f"/api/v1/online-orders/{order_id}/confirm/",
        {"lines": [{"id": initial.data["orders"][0]["lines"][0]["id"], "confirmed_quantity": "1"}]},
        format="json",
    )
    assert confirmed.status_code == 200
    delta2 = staff.get("/api/v1/online-orders/", {"updated_after": cursor})
    assert delta2.status_code == 200
    assert [row["id"] for row in delta2.data["orders"]] == [order_id]
    assert delta2.data["orders"][0]["status"] == "confirmed"
    assert staff.get("/api/v1/online-orders/", {"updated_after": "pas-une-date"}).status_code == 400
    assert staff.get("/api/v1/online-orders/", {"status": "inconnu"}).status_code == 400
    assert staff.get("/api/v1/online-orders/", {"limit": "1"}).data["orders"] != []
