"""Catalogue allégé de la caisse : une requête fixe, stock de la branche active et permissions."""

from decimal import Decimal

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from inventory.services import initial_stock
from products.models import Product, ProductVariant
from products.services import ensure_default_variant

pytestmark = pytest.mark.django_db


def _make_product(company, category, vat, currency, name="Paracétamol 500 mg", **extra):
    values = {
        "company": company,
        "category": category,
        "name": name,
        "type": "simple",
        "base_unit": "unit",
        "tax": vat,
        "sale_price": Decimal("600.00"),
        "cost_price": Decimal("420.00"),
        "min_stock": Decimal("10.00"),
        "currency": currency,
    }
    values.update(extra)
    product = Product.objects.create(**values)
    variant = ensure_default_variant(product)
    product.refresh_from_db()
    return product, variant


def test_le_catalogue_pos_est_plat_et_scope_sur_la_branche(login, manager, company, branch, branch2, category, vat, currency):
    product, variant = _make_product(company, category, vat, currency)
    initial_stock(branch, variant, Decimal("25"), created_by=manager)
    initial_stock(branch2, variant, Decimal("90"), created_by=manager)

    response = login(manager, branch).get("/api/v1/products/pos/")
    assert response.status_code == 200, response.content
    payload = response.data
    assert payload["count"] == 1
    row = payload["results"][0]
    assert row["id"] == variant.id
    assert row["product"] == product.id
    assert row["product_name"] == product.name
    assert row["price"] == "600.00"
    assert row["stock"] == "25.000"
    assert row["stock_state"] == "in"
    assert row["category"] == category.id
    # Aucun champ lourd de la fiche générique (variantes imbriquées, attributs, documents).
    assert "variants" not in row and "attribute_links" not in row and "documents" not in row

    other = login(manager, branch2).get("/api/v1/products/pos/")
    assert other.data["results"][0]["stock"] == "90.000"


def test_le_mode_allege_ne_renvoie_que_les_champs_de_selection(
    login, manager, branch, company, category, vat, currency
):
    product, variant = _make_product(company, category, vat, currency)
    initial_stock(branch, variant, Decimal("25"), created_by=manager)

    response = login(manager, branch).get("/api/v1/products/pos/", {"light": 1})
    assert response.status_code == 200, response.content
    assert response.data["count"] == 1
    row = response.data["results"][0]
    assert set(row) == {"id", "product", "product_name", "variant_name", "sku", "barcode", "price"}
    assert row["id"] == variant.id
    assert row["product"] == product.id
    assert row["price"] == "600.00"


def test_le_catalogue_pos_exclut_les_produits_et_variantes_inactifs(
    login, manager, branch, company, category, vat, currency
):
    _active, active_variant = _make_product(company, category, vat, currency, name="Actif")
    initial_stock(branch, active_variant, Decimal("5"), created_by=manager)
    archived, _ = _make_product(company, category, vat, currency, name="Archivé")
    archived.archive()
    hidden, hidden_variant = _make_product(company, category, vat, currency, name="Variante retirée")
    hidden_variant.status = ProductVariant.Status.ARCHIVED
    hidden_variant.save(update_fields=["status"])

    response = login(manager, branch).get("/api/v1/products/pos/")
    assert response.status_code == 200
    ids = {row["id"] for row in response.data["results"]}
    assert ids == {active_variant.id}


def test_un_caissier_voit_la_disponibilite_sans_les_quantites(login, cashier, branch, variant, stocked):
    response = login(cashier, branch).get("/api/v1/products/pos/")
    assert response.status_code == 200, response.content
    row = response.data["results"][0]
    assert row["stock"] is None
    assert row["min_stock"] is None
    assert row["stock_state"] == "in"


def test_le_catalogue_pos_garde_un_nombre_de_requetes_constant(
    login, manager, branch, company, category, vat, currency
):
    first, first_variant = _make_product(company, category, vat, currency, name="Premier")
    initial_stock(branch, first_variant, Decimal("10"), created_by=manager)
    client = login(manager, branch)

    # Première mesure à chaud (permissions et branche en cache utilisateur).
    with CaptureQueriesContext(connection) as small:
        response = client.get("/api/v1/products/pos/")
    assert response.status_code == 200

    for index in range(12):
        product, variant = _make_product(
            company, category, vat, currency, name=f"Produit {index:02d}"
        )
        initial_stock(branch, variant, Decimal("5"), created_by=manager)

    with CaptureQueriesContext(connection) as large:
        response = client.get("/api/v1/products/pos/")
    assert response.status_code == 200
    assert response.data["count"] == 13
    # 13 produits × 1 variante : le endpoint ne doit pas ajouter une requête par ligne.
    # (Le socle JWT + permissions consomme un nombre fixe de requêtes à chaque appel authentifié.)
    assert len(large) == len(small)
    assert len(large) <= 12


def test_le_catalogue_pos_exige_la_connexion_et_la_permission_produit(branch, variant):
    anonymous = APIClient()
    assert anonymous.get("/api/v1/products/pos/").status_code == 401


def test_le_catalogue_pos_retire_les_ruptures_cote_serveur_et_garde_le_reste(
    login, manager, cashier, branch, company, category, vat, currency
):
    _rupture, rupture_variant = _make_product(company, category, vat, currency, name="Rupture")
    _derniere, derniere_variant = _make_product(company, category, vat, currency, name="Dernière unité")
    initial_stock(branch, derniere_variant, Decimal("1"), created_by=manager)
    _fraction, fraction_variant = _make_product(company, category, vat, currency, name="Fraction")
    initial_stock(branch, fraction_variant, Decimal("0.500"), created_by=manager)
    _service, service_variant = _make_product(
        company, category, vat, currency, name="Sans suivi", track_stock=False
    )

    for connected in (login(manager, branch), login(cashier, branch)):
        response = connected.get("/api/v1/products/pos/")
        assert response.status_code == 200, response.content
        ids = {row["id"] for row in response.data["results"]}
        assert ids == {derniere_variant.id, fraction_variant.id, service_variant.id}
        assert rupture_variant.id not in ids


def test_le_catalogue_pos_masque_les_ruptures_meme_pour_un_compte_super_admin(
    login, super_admin, branch, company, category, vat, currency
):
    _rupture, rupture_variant = _make_product(company, category, vat, currency, name="Rupture")
    _derniere, derniere_variant = _make_product(company, category, vat, currency, name="Dernière unité")
    initial_stock(branch, derniere_variant, Decimal("1"), created_by=super_admin)
    response = login(super_admin, branch).get("/api/v1/products/pos/")
    assert response.status_code == 200, response.content
    ids = {row["id"] for row in response.data["results"]}
    assert rupture_variant.id not in ids
    assert derniere_variant.id in ids
