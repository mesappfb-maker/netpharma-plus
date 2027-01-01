"""Import d'une fiche d'entrée `.npentree` préparée sur un autre poste."""

from decimal import Decimal

import pytest

from inventory.models import Lot
from inventory.services import available_quantity
from products.models import Product
from products.services import ensure_default_variant
from purchases.models import PurchaseOrder, Supplier

pytestmark = pytest.mark.django_db

URL = "/api/v1/purchase-orders/import-entry/"


def build_file(variant, branch, *, file_id="fiche-test-0001", **entry_overrides):
    entry = {
        "branch_code": branch.code,
        "branch_name": branch.name,
        "supplier": {
            "code": "FRS-IMP",
            "name": "Grossiste Import",
            "phone": "+22501020304",
            "email": "",
        },
        "order_date": "2026-12-30",
        "invoice_date": "2026-12-30",
        "supplier_invoice_number": "fac-import-001",
        "notes": "Fiche préparée sur un autre poste",
        "lines": [
            {
                "sku": variant.sku,
                "product_name": variant.product.name,
                "variant_name": variant.name,
                "quantity": "12",
                "unit_cost": "500.00",
                "discount_percent": "0",
                "margin_type": "percent",
                "margin_value": "20",
                "expiry_date": "2027-06-30",
                "lot_code": "LOT-IMP",
            }
        ],
    }
    entry.update(entry_overrides)
    return {
        "format": "netpharma.entree",
        "version": 1,
        "file_id": file_id,
        "exported_at": "2026-12-31T10:00:00.000Z",
        "app": "NetPharma+",
        "source": {"branch_code": branch.code, "branch_name": branch.name},
        "entry": entry,
    }


def unknown_line(sku="SKU-INCONNU", quantity="4", unit_cost="800.00"):
    return {
        "sku": sku,
        "product_name": "Produit inconnu",
        "variant_name": "Boîte",
        "quantity": quantity,
        "unit_cost": unit_cost,
        "discount_percent": "0",
        "margin_type": "percent",
        "margin_value": "25",
        "expiry_date": "2027-12-31",
        "lot_code": "LOT-INCONNU",
    }


def make_unknown_product(company, vat, currency, sku="SKU-INCONNU"):
    product = Product.objects.create(
        company=company,
        name="Produit inconnu",
        type="simple",
        base_unit="unit",
        tax=vat,
        currency=currency,
        sale_price=Decimal("1000"),
        cost_price=Decimal("800"),
        min_stock=Decimal("0"),
    )
    variant = ensure_default_variant(product)
    variant.sku = sku
    variant.save(update_fields=["sku"])
    return variant


def test_import_fiche_cree_fournisseur_et_entree_en_stock(login, super_admin, branch, variant):
    client = login(super_admin, branch)
    response = client.post(URL, {"payload": build_file(variant, branch), "receive": True}, format="json")

    assert response.status_code == 201, response.data
    assert response.data["import_duplicate"] is False
    assert response.data["supplier_created"] is True
    assert response.data["imported_skus"] == [variant.sku]
    assert response.data["unknown_lines"] == []
    order = response.data["order"]
    assert order["status"] == "received"
    assert order["receipts"][0]["reference"].startswith("ENT-")
    assert order["supplier_invoice_number"] == "FAC-IMPORT-001"

    supplier = Supplier.objects.get(company=branch.company, code="FRS-IMP")
    saved = PurchaseOrder.objects.get(import_ref__startswith="fiche-test-0001#")
    assert saved.supplier_id == supplier.id
    assert saved.branch_id == branch.id
    assert available_quantity(branch, variant) == Decimal("12.000")
    variant.refresh_from_db()
    assert variant.cost == Decimal("500.00")

    lot = Lot.objects.get(branch=branch, variant=variant, code="LOT-IMP")
    assert lot.expiry_date.isoformat() == "2027-06-30"
    assert lot.quantity == Decimal("12.000")


def test_import_idempotent_ne_double_pas_le_stock(login, super_admin, branch, variant):
    client = login(super_admin, branch)
    body = {"payload": build_file(variant, branch, file_id="fiche-double-0001"), "receive": True}
    first = client.post(URL, body, format="json")
    assert first.status_code == 201, first.data

    again = client.post(URL, body, format="json")
    assert again.status_code == 200, again.data
    assert again.data["import_duplicate"] is True
    assert again.data["order"]["id"] == first.data["order"]["id"]
    assert again.data["unknown_lines"] == []
    assert again.data["imported_skus"] == []
    assert variant.sku.upper() in again.data["already_imported_skus"]
    assert available_quantity(branch, variant) == Decimal("12.000")
    assert PurchaseOrder.objects.filter(import_ref__startswith="fiche-double-0001").count() == 1


def test_import_partiel_importe_les_skus_connus_et_liste_les_inconnus(
    login, super_admin, company, branch, variant, vat, currency
):
    client = login(super_admin, branch)
    payload = build_file(variant, branch, file_id="fiche-partielle-0001")
    payload["entry"]["lines"].append(unknown_line())
    body = {"payload": payload, "receive": True}

    first = client.post(URL, body, format="json")
    assert first.status_code == 201, first.data
    assert first.data["import_duplicate"] is False
    assert first.data["imported_skus"] == [variant.sku]
    assert len(first.data["unknown_lines"]) == 1
    unknown = first.data["unknown_lines"][0]
    assert unknown["sku"] == "SKU-INCONNU"
    assert unknown["quantity"] == "4.000"
    assert unknown["unit_cost"] == "800.00"
    assert unknown["margin_value"] == "25.00"
    assert first.data["order"]["lines"][0]["variant_sku"] == variant.sku
    assert available_quantity(branch, variant) == Decimal("12.000")
    assert PurchaseOrder.objects.count() == 1
    assert Supplier.objects.filter(code="FRS-IMP").count() == 1

    # L'importateur crée le produit manquant, puis relance la même fiche.
    missing_variant = make_unknown_product(company, vat, currency)
    second = client.post(URL, body, format="json")
    assert second.status_code == 201, second.data
    assert second.data["import_duplicate"] is False
    assert second.data["imported_skus"] == ["SKU-INCONNU"]
    assert second.data["unknown_lines"] == []
    assert variant.sku.upper() in second.data["already_imported_skus"]
    assert "SKU-INCONNU" not in second.data["already_imported_skus"]
    assert second.data["order"]["lines"][0]["variant_sku"] == "SKU-INCONNU"
    assert second.data["order"]["supplier"] == first.data["order"]["supplier"]
    assert second.data["supplier_created"] is False
    assert PurchaseOrder.objects.count() == 2
    assert available_quantity(branch, variant) == Decimal("12.000")
    assert available_quantity(branch, missing_variant) == Decimal("4.000")

    # Relance après import complet : aucun doublon, aucun mouvement de stock.
    third = client.post(URL, body, format="json")
    assert third.status_code == 200, third.data
    assert third.data["import_duplicate"] is True
    assert third.data["unknown_lines"] == []
    assert PurchaseOrder.objects.count() == 2
    assert available_quantity(branch, variant) == Decimal("12.000")
    assert available_quantity(branch, missing_variant) == Decimal("4.000")


def test_import_entierement_inconnu_ne_cree_ni_fournisseur_ni_commande(
    login, super_admin, branch, variant
):
    client = login(super_admin, branch)
    payload = build_file(variant, branch, file_id="fiche-inconnue-0001")
    payload["entry"]["lines"] = [unknown_line("SKU-SEUL")]
    response = client.post(URL, {"payload": payload, "receive": True}, format="json")

    assert response.status_code == 200, response.data
    assert response.data["order"] is None
    assert response.data["imported_skus"] == []
    assert [line["sku"] for line in response.data["unknown_lines"]] == ["SKU-SEUL"]
    assert Supplier.objects.filter(code="FRS-IMP").count() == 0
    assert PurchaseOrder.objects.count() == 0
    assert available_quantity(branch, variant) == Decimal("0.000")


def test_import_par_un_gerant_sans_droit_de_reception_cree_un_bon_en_attente(
    login, manager, branch, variant
):
    client = login(manager, branch)
    payload = build_file(variant, branch, file_id="fiche-bon-0001")

    refused = client.post(URL, {"payload": payload, "receive": True}, format="json")
    assert refused.status_code in (400, 403)
    assert PurchaseOrder.objects.count() == 0

    created = client.post(URL, {"payload": payload, "receive": False}, format="json")
    assert created.status_code == 201, created.data
    assert created.data["order"]["status"] == "draft"
    assert created.data["order"]["receipts"] == []
    assert available_quantity(branch, variant) == Decimal("0.000")


def test_import_refuse_une_branche_hors_perimetre(login, outsider, branch, variant):
    client = login(outsider, outsider.default_branch)
    payload = build_file(variant, branch, file_id="fiche-hors-0001")
    response = client.post(URL, {"payload": payload, "receive": True}, format="json")

    assert response.status_code in (400, 422)
    assert PurchaseOrder.objects.count() == 0


def test_import_refuse_un_format_inconnu(login, super_admin, branch, variant):
    client = login(super_admin, branch)
    payload = build_file(variant, branch)
    payload["format"] = "autre.format"
    response = client.post(URL, {"payload": payload}, format="json")
    assert response.status_code == 422, response.data

    payload = build_file(variant, branch)
    payload["entry"]["lines"] = []
    response = client.post(URL, {"payload": payload}, format="json")
    assert response.status_code == 422, response.data


def test_import_refuse_les_doublons_de_sku_dans_la_fiche(login, super_admin, branch, variant):
    client = login(super_admin, branch)
    payload = build_file(variant, branch)
    payload["entry"]["lines"].append(dict(payload["entry"]["lines"][0]))
    response = client.post(URL, {"payload": payload}, format="json")
    assert response.status_code == 422, response.data
    assert PurchaseOrder.objects.count() == 0
