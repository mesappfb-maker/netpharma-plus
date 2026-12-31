"""Catalogue de référence pharmaceutique 1.0.7 : import sans doublon, majuscules, dossier produit."""

from __future__ import annotations

import io
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework import status

from audit.models import AuditLog
from products import documents as document_rules
from products.csv_import import import_products
from products.models import Category, Product, ProductDocument, ProductVariant
from products.reference_catalog import (
    catalog_meta,
    catalog_products,
    compact_key,
    import_reference_catalog,
)
from products.services import ensure_default_variant

pytestmark = pytest.mark.django_db

PDF_BYTES = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"


def _catalog_items(n=3, *, verified=False):
    rows = [
        item
        for item in catalog_products()
        if item["barcode"]
        and item["dci"]
        and item["dosage"]
        and item["form"]
        and (not verified or item["verification"] == "verifie")
    ]
    return rows[:n]


# --- Catalogue de référence embarqué ----------------------------------------------------------


def test_le_catalogue_embarque_est_dedoublonne_en_majuscules_et_sans_prix():
    meta = catalog_meta()
    rows = catalog_products()
    assert meta["total"] == len(rows) == 8094
    assert meta["duplicates_merged"] == 73
    assert meta["verified"] == 6983
    assert meta["to_confirm"] == 1111
    assert sum(category["count"] for category in meta["categories"]) == len(rows)
    assert meta["prices_included"] is False
    assert meta["clinical_content_included"] is False
    assert len({item["id"] for item in rows}) == len(rows)
    assert all(item["name"] == item["name"].upper() for item in rows)
    # Formes galéniques abrégées : les libellés de facture restent courts.
    assert all(len(item["form"]) <= 12 for item in rows if item["form"])
    assert all(item["form"] != "Poudre pour solution injectable" for item in rows)
    assert all("defaultUnitPrice" not in item and "defaultBoxCost" not in item for item in rows)
    # Aucun doublon résiduel à champs égaux (nom, dosage, forme, conditionnement normalisés).
    keys = {
        (
            compact_key(item["name"]),
            compact_key(item["dosage"]),
            compact_key(item["form"]),
            compact_key(item["packaging"]),
        )
        for item in rows
    }
    assert len(keys) == len(rows)
    assert meta["with_amm"] == 37


def test_api_catalogue_reference_recherche_filtre_et_compte(login, manager, branch):
    client = login(manager, branch)
    response = client.get(
        "/api/v1/reference-catalog/",
        {"category": "Antibiotiques", "verification": "verifie", "page_size": 10},
    )
    assert response.status_code == status.HTTP_200_OK, response.data
    data = response.data
    assert data["counts"]["all"] == 8094
    assert data["counts"]["filtered"] == data["pagination"]["total"]
    assert data["pagination"]["page_size"] == 10
    assert len(data["results"]) == 10
    assert data["meta"]["company"] == branch.company_id
    assert all(row["category"] == "Antibiotiques" for row in data["results"])
    assert all(row["verification"] == "verifie" for row in data["results"])
    assert all(row["name"] == row["name"].upper() for row in data["results"])
    assert all(row["imported"] is False for row in data["results"])

    searched = client.get("/api/v1/reference-catalog/", {"search": "paracetamol 500", "page_size": 10})
    assert searched.status_code == status.HTTP_200_OK
    assert searched.data["pagination"]["total"] >= 1
    assert all("PARAC" in row["name"] and "500" in row["name"] for row in searched.data["results"])

    with_amm = client.get("/api/v1/reference-catalog/", {"has_amm": "true", "page_size": 40})
    assert with_amm.status_code == status.HTTP_200_OK
    assert with_amm.data["pagination"]["total"] == 37
    assert all(row["amm"] for row in with_amm.data["results"])


def test_import_catalogue_reference_apercu_puis_commit_sans_doublon(
    login, manager, branch, company, django_capture_on_commit_callbacks
):
    items = _catalog_items(3)
    ids = [item["id"] for item in items]
    client = login(manager, branch)

    preview = client.post(
        "/api/v1/reference-catalog/", {"ids": ids, "dry_run": True}, format="json"
    )
    assert preview.status_code == status.HTTP_200_OK, preview.data
    assert preview.data["dry_run"] is True
    assert preview.data["summary"]["created"] == 3
    assert preview.data["summary"]["updated"] == 0
    assert preview.data["summary"]["errors"] == 0
    assert Product.objects.count() == 0, "l'aperçu ne doit rien écrire"
    assert AuditLog.objects.filter(model_name="ReferenceCatalog").count() == 0

    with django_capture_on_commit_callbacks(execute=True):
        committed = client.post(
            "/api/v1/reference-catalog/", {"ids": ids, "dry_run": False}, format="json"
        )
    assert committed.status_code == status.HTTP_200_OK, committed.data
    assert committed.data["summary"]["created"] == 3
    assert committed.data["summary"]["skipped"] == 0
    assert Product.objects.count() == 3
    assert AuditLog.objects.filter(model_name="ReferenceCatalog", action="create").count() == 1

    for item in items:
        product = Product.objects.get(reference_id=item["id"])
        assert product.name == item["name"].upper()
        assert product.dci == item["dci"]
        assert product.dosage == item["dosage"]
        assert product.form == item["form"]
        assert product.packaging == item["packaging"]
        expected_verification = "verifie" if item["verification"] == "verifie" else "a-confirmer"
        assert product.verification_status == expected_verification
        assert product.sale_price == 0 and product.cost_price == 0
        variant = product.variants.get(is_default=True)
        assert variant.barcode == item["barcode"]
        assert variant.price == 0 and variant.cost == 0

    relance = client.post(
        "/api/v1/reference-catalog/", {"ids": ids, "dry_run": True}, format="json"
    )
    assert relance.status_code == status.HTTP_200_OK
    assert relance.data["summary"]["created"] == 0
    assert relance.data["summary"]["updated"] == 0
    assert relance.data["summary"]["skipped"] == 3
    assert relance.data["skipped"][0]["reason"].startswith("Déjà à jour")

    with django_capture_on_commit_callbacks(execute=True):
        again = client.post(
            "/api/v1/reference-catalog/", {"ids": ids, "dry_run": False}, format="json"
        )
    assert again.status_code == status.HTTP_200_OK
    assert again.data["summary"]["created"] == 0
    assert again.data["summary"]["updated"] == 0
    assert again.data["summary"]["skipped"] == 3
    assert Product.objects.count() == 3

    listed = client.get("/api/v1/reference-catalog/", {"imported": "yes", "page_size": 10})
    assert listed.status_code == status.HTTP_200_OK
    assert listed.data["pagination"]["total"] == 3
    assert all(row["imported"] and row["product_id"] for row in listed.data["results"])


def test_import_catalogue_reference_rattache_un_produit_existant_par_nom_ou_code_barres(
    company, currency, manager
):
    by_id = {item["id"]: item for item in catalog_products()}
    first, second = by_id["REF-00001"], by_id["REF-00517"]
    assert first["name"] == "PARACÉTAMOL 500 MG"
    assert first["barcode"] and second["barcode"] and first["barcode"] != second["barcode"]

    by_name = Product.objects.create(
        company=company,
        name="Paracétamol 500 mg",
        sale_price=Decimal("1500"),
        cost_price=Decimal("900"),
        currency=currency,
    )
    ensure_default_variant(by_name)

    by_barcode = Product.objects.create(
        company=company,
        name="Ancien nom commercial",
        sale_price=Decimal("2000"),
        cost_price=Decimal("1200"),
        currency=currency,
    )
    variant = ensure_default_variant(by_barcode)
    variant.barcode = second["barcode"]
    variant.save(update_fields=["barcode"])

    report = import_reference_catalog(
        company=company,
        user=manager,
        ids=[first["id"], second["id"]],
        dry_run=False,
    )
    assert report["summary"]["created"] == 0, report
    assert report["summary"]["updated"] == 2
    assert report["summary"]["errors"] == 0
    assert Product.objects.count() == 2

    by_name.refresh_from_db()
    assert by_name.reference_id == first["id"]
    assert by_name.name == "PARACÉTAMOL 500 MG"
    assert by_name.dci == first["dci"]
    assert by_name.sale_price == Decimal("1500"), "un produit existant garde ses prix"
    assert by_name.variants.get(is_default=True).barcode in {first["barcode"], ""}

    by_barcode.refresh_from_db()
    assert by_barcode.reference_id == second["id"]
    assert by_barcode.name == "ANCIEN NOM COMMERCIAL"
    assert by_barcode.dci == second["dci"]
    assert by_barcode.sale_price == Decimal("2000")


def test_import_catalogue_reference_est_reserve_a_la_permission_import(login, manager, cashier, branch):
    ids = [item["id"] for item in _catalog_items(1)]
    reader = login(cashier, branch)
    assert reader.get("/api/v1/reference-catalog/").status_code == status.HTTP_200_OK
    denied = reader.post("/api/v1/reference-catalog/", {"ids": ids, "dry_run": False}, format="json")
    assert denied.status_code == status.HTTP_403_FORBIDDEN
    assert Product.objects.count() == 0


# --- Fiche produit enrichie, majuscules et dédoublonnage --------------------------------------


def _product_payload(company, category, vat, currency, **overrides):
    data = {
        "company": company.id,
        "category": category.id,
        "name": "Nouveau sirop",
        "type": "simple",
        "base_unit": "unit",
        "tax": vat.id,
        "currency": currency.id,
        "sale_price": "4800.00",
        "cost_price": "3900.00",
        "min_stock": "25",
    }
    data.update(overrides)
    return data


def test_api_produit_range_le_nom_en_majuscules_et_refuse_les_doublons(
    login, super_admin, branch, company, category, vat, currency
):
    client = login(super_admin, branch)
    created = client.post(
        "/api/v1/products/",
        _product_payload(
            company,
            category,
            vat,
            currency,
            name="nouveau sirop",
            dci="Paracétamol",
            dosage="500 mg",
            form="Sirop",
            packaging="Flacon de 100 ml",
            verification_status="verifie",
        ),
        format="json",
    )
    assert created.status_code == status.HTTP_201_CREATED, created.data
    assert created.data["name"] == "NOUVEAU SIROP"
    assert created.data["dci"] == "Paracétamol"
    assert created.data["verification_status"] == "verifie"
    assert Product.objects.get(pk=created.data["id"]).name == "NOUVEAU SIROP"

    duplicate = client.post(
        "/api/v1/products/",
        _product_payload(company, category, vat, currency, name="  Nouveau   sirop "),
        format="json",
    )
    assert duplicate.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert Product.objects.count() == 1

    renamed = client.patch(
        f"/api/v1/products/{created.data['id']}/", {"name": "autre designation"}, format="json"
    )
    assert renamed.status_code == status.HTTP_200_OK, renamed.data
    assert renamed.data["name"] == "AUTRE DESIGNATION"


def test_import_csv_range_en_majuscules_et_remplit_la_fiche_pharmaceutique(company, currency):
    texte = (
        "name;sku;barcode;dci;dosage;forme;conditionnement;amm;verification;price;cost;category\n"
        "Paracétamol;PARA-500;6211000492014;Paracétamol;500 mg;Comprimé;Boîte de 20;"
        "ACRP/2026/001;vérifié;1500;900;Antalgiques\n"
    )
    report = import_products(file_stream=io.StringIO(texte), company=company)
    assert report["summary"]["created"] == 1, report
    assert report["summary"]["errors"] == 0
    product = Product.objects.get()
    assert product.name == "PARACÉTAMOL 500 MG CPR"
    assert product.dci == "Paracétamol"
    assert product.dosage == "500 mg"
    assert product.form == "CPR"
    assert product.packaging == "Boîte de 20"
    assert product.amm_number == "ACRP/2026/001"
    assert product.verification_status == "verifie"
    assert product.category.name == "Antalgiques"

    # Relance sans SKU, casse et accents différents : même produit mis à jour, aucun doublon.
    second = import_products(
        file_stream=io.StringIO(
            "name;price;cost\nparacétamol 500 mg cpr;1600;950\n"
        ),
        company=company,
    )
    assert second["summary"]["created"] == 0, second
    assert second["summary"]["updated"] == 1
    assert Product.objects.count() == 1
    variant = ProductVariant.objects.get()
    assert variant.price == Decimal("1600")
    assert variant.cost == Decimal("950")


def test_formes_galeniques_abregees_sans_allonger_les_libelles(company):
    from products.equivalents import _form_key
    from products.presentations import abbreviate_form, canonical_form, shorten_presentation_text

    assert abbreviate_form("Poudre pour solution injectable") == "PDR INJ"
    assert abbreviate_form("Comprimé pelliculé") == "CPR PELL"
    assert abbreviate_form("Sirop") == "SIROP"
    assert abbreviate_form("forme inconnue") == "forme inconnue"
    assert canonical_form("CPR PELL") == "Comprimé pelliculé"
    assert _form_key("CPR PELL") == _form_key("Comprimé pelliculé")
    assert (
        shorten_presentation_text("AMOXICILLINE 500 MG POUDRE POUR SOLUTION INJECTABLE")
        == "AMOXICILLINE 500 MG PDR INJ"
    )

    # Une forme déjà écrite en toutes lettres dans le libellé n'est pas répétée en abréviation.
    report = import_products(
        file_stream=io.StringIO(
            "name;forme;price\nAmoxicilline 1 g poudre pour suspension buvable;"
            "Poudre pour suspension buvable;1500\n"
        ),
        company=company,
    )
    assert report["summary"]["created"] == 1, report
    product = Product.objects.get()
    assert product.name == "AMOXICILLINE 1 G POUDRE POUR SUSPENSION BUVABLE"
    assert product.form == "PDR SUSP BUV"


def test_import_csv_evite_les_doublons_dans_le_meme_fichier_sans_sku(company):
    report = import_products(
        file_stream=io.StringIO("name,price,cost\nSirop toux,1000,500\nSIROP TOUX,1100,550\n"),
        company=company,
    )
    assert report["summary"]["created"] == 1
    assert report["summary"]["skipped"] == 1
    assert report["skipped"][0]["reason"] == "Doublon dans le fichier."
    assert Product.objects.count() == 1


# --- Dossier documentaire et fiche A4 ---------------------------------------------------------


def _upload_document(client, product_id, content=PDF_BYTES, filename="notice.pdf", **fields):
    data = {"file": SimpleUploadedFile(filename, content, content_type="application/pdf"), **fields}
    return client.post(f"/api/v1/products/{product_id}/documents/", data, format="multipart")


def test_dossier_produit_ajout_liste_telechargement_suppression_et_audit(
    login, manager, branch, product, django_capture_on_commit_callbacks
):
    client = login(manager, branch)
    with django_capture_on_commit_callbacks(execute=True):
        uploaded = _upload_document(
            client,
            product.id,
            title="Notice Paracétamol",
            doc_type="notice",
            source_reference="Notice fabricant 2026",
            notes="Document validé par le pharmacien.",
        )
    assert uploaded.status_code == status.HTTP_201_CREATED, uploaded.data
    document_id = uploaded.data["id"]
    assert uploaded.data["doc_type"] == "notice"
    assert uploaded.data["original_name"] == "notice.pdf"
    assert uploaded.data["mime_type"] == "application/pdf"
    assert uploaded.data["size"] == len(PDF_BYTES)
    assert uploaded.data["uploaded_by_name"]

    record = ProductDocument.objects.get(pk=document_id)
    assert record.file.name.startswith(f"produits/documents/{product.company_id}/{product.id}/")
    assert record.file.name.endswith(".pdf")
    assert AuditLog.objects.filter(model_name="ProductDocument", action="create", object_id=str(document_id)).exists()

    listed = client.get(f"/api/v1/products/{product.id}/documents/")
    assert listed.status_code == status.HTTP_200_OK
    assert [row["id"] for row in listed.data] == [document_id]

    detail = client.get(f"/api/v1/products/{product.id}/").data
    assert detail["document_count"] == 1
    assert detail["documentation_status"] == "documente"

    downloaded = client.get(f"/api/v1/product-documents/{document_id}/download/")
    assert downloaded.status_code == status.HTTP_200_OK
    assert "attachment" in downloaded["Content-Disposition"]
    assert downloaded["X-Content-Type-Options"] == "nosniff"
    assert b"".join(downloaded.streaming_content) == PDF_BYTES

    with django_capture_on_commit_callbacks(execute=True):
        removed = client.delete(f"/api/v1/product-documents/{document_id}/")
    assert removed.status_code == status.HTTP_204_NO_CONTENT
    assert not ProductDocument.objects.filter(pk=document_id).exists()
    assert not record.file.storage.exists(record.file.name)
    assert AuditLog.objects.filter(model_name="ProductDocument", action="delete", object_id=str(document_id)).exists()
    assert client.get(f"/api/v1/products/{product.id}/").data["document_count"] == 0


def test_dossier_produit_refuse_les_fichiers_invalides_ou_trop_lourds(
    login, manager, branch, product, monkeypatch
):
    client = login(manager, branch)
    text = _upload_document(client, product.id, content=b"#!/bin/sh\necho non\n", filename="script.pdf")
    assert text.status_code == status.HTTP_400_BAD_REQUEST
    assert text.data["error"]["code"] == "invalid_file"
    assert ProductDocument.objects.count() == 0

    missing = client.post(f"/api/v1/products/{product.id}/documents/", {}, format="multipart")
    assert missing.status_code == status.HTTP_400_BAD_REQUEST
    assert missing.data["error"]["code"] == "missing_file"

    monkeypatch.setattr(document_rules, "DOCUMENT_MAX_BYTES", 16)
    heavy = _upload_document(client, product.id)
    assert heavy.status_code == status.HTTP_400_BAD_REQUEST
    assert heavy.data["error"]["code"] == "file_too_large"
    assert ProductDocument.objects.count() == 0


def test_dossier_produit_est_protege_par_les_permissions(login, manager, cashier, branch, product):
    manager_client = login(manager, branch)
    uploaded = _upload_document(manager_client, product.id, title="AMM")
    assert uploaded.status_code == status.HTTP_201_CREATED
    document_id = uploaded.data["id"]

    cashier_client = login(cashier, branch)
    assert cashier_client.get(f"/api/v1/products/{product.id}/documents/").status_code == status.HTTP_200_OK
    denied = _upload_document(cashier_client, product.id, title="Interdit")
    assert denied.status_code == status.HTTP_403_FORBIDDEN
    denied_delete = cashier_client.delete(f"/api/v1/product-documents/{document_id}/")
    assert denied_delete.status_code == status.HTTP_403_FORBIDDEN
    assert ProductDocument.objects.count() == 1


def test_la_fiche_produit_est_un_pdf_imprimable_meme_sans_document(login, manager, branch, product):
    client = login(manager, branch)
    response = client.get(f"/api/v1/products/{product.id}/fiche/")
    assert response.status_code == status.HTTP_200_OK
    assert response["Content-Type"] == "application/pdf"
    assert response.content.startswith(b"%PDF-")
    assert "attachment" in response["Content-Disposition"]
    assert len(response.content) > 1200


def test_catalogue_reference_tri_alphabetique_et_filtre_par_lettre(login, manager, branch):
    from products.reference_catalog import catalog_letter_key, catalog_sort_key

    client = login(manager, branch)
    ascending = client.get("/api/v1/reference-catalog/", {"page_size": 100})
    assert ascending.status_code == status.HTTP_200_OK, ascending.data
    assert ascending.data["filters"]["sort"] == "name"
    names = [normalize_catalog_name(row["name"]) for row in ascending.data["results"]]
    assert names == sorted(names), names[:10]
    assert ascending.data["pagination"]["pages"] > 1
    assert ascending.data["counts"]["letters"]["A"] > 0
    assert ascending.data["counts"]["letters"]["#"] == 22

    descending = client.get("/api/v1/reference-catalog/", {"sort": "-name", "page_size": 50})
    assert descending.status_code == status.HTTP_200_OK
    down_names = [normalize_catalog_name(row["name"]) for row in descending.data["results"]]
    assert down_names == sorted(down_names, reverse=True)

    letter = client.get("/api/v1/reference-catalog/", {"letter": "b", "page_size": 100})
    assert letter.status_code == status.HTTP_200_OK
    assert letter.data["results"], "la lettre B doit contenir des références"
    assert all(catalog_letter_key(row) == "B" for row in letter.data["results"])
    assert letter.data["counts"]["filtered"] == letter.data["counts"]["letters"]["B"]

    digits = client.get("/api/v1/reference-catalog/", {"letter": "#", "page_size": 100})
    assert digits.status_code == status.HTTP_200_OK
    assert digits.data["counts"]["filtered"] == 22
    assert all(catalog_letter_key(row) == "#" for row in digits.data["results"])

    source_order = client.get("/api/v1/reference-catalog/", {"sort": "ref", "page_size": 20})
    assert source_order.status_code == status.HTTP_200_OK
    assert [row["id"] for row in source_order.data["results"]][:2] == ["REF-00001", "REF-00002"]

    for bad_params in ({"letter": "AB"}, {"letter": "?"}, {"sort": "prix"}):
        refused = client.get("/api/v1/reference-catalog/", bad_params)
        assert refused.status_code == status.HTTP_400_BAD_REQUEST, refused.data

    preview = client.post(
        "/api/v1/reference-catalog/",
        {"all": True, "letter": "Z", "dry_run": True},
        format="json",
    )
    assert preview.status_code == status.HTTP_200_OK, preview.data
    assert preview.data["summary"]["selected"] == letter_expected_count("Z")
    assert Product.objects.count() == 0


def normalize_catalog_name(value):
    from products.reference_catalog import normalize_text

    return normalize_text(value)


def letter_expected_count(letter):
    from products.reference_catalog import catalog_letter_key, catalog_products

    return sum(1 for item in catalog_products() if catalog_letter_key(item) == letter)
