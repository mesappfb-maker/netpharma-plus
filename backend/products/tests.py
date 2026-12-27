"""Catalogue : regles metier, unicite et archivage des produits."""

import io
from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test.utils import CaptureQueriesContext
from PIL import Image
from rest_framework import status

from inventory.models import Stock
from products.models import Category, Product, ProductVariant

pytestmark = pytest.mark.django_db


def create_payload(company, category, vat, currency, **overrides):
    data = {
        "company": company.id,
        "category": category.id,
        "name": "Riz parfumé 5 kg",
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


def test_une_variante_par_defaut_est_creee_a_la_creation(login, super_admin, branch, company, category, vat, currency):
    client = login(super_admin, branch)
    response = client.post("/api/v1/products/", create_payload(company, category, vat, currency), format="json")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    product = Product.objects.get(pk=response.data["id"])
    assert product.variants.count() == 1
    assert product.variants.first().is_default is True


def test_un_nom_de_produit_trop_court_est_refuse(login, manager, branch, company, category, vat, currency):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/products/", create_payload(company, category, vat, currency, name="A"), format="json"
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert response.data["error"]["code"] == "validation_error"


def test_un_code_barres_duplique_est_refuse(login, manager, branch, product, variant):
    variant.barcode = "6181000000001"
    variant.save(update_fields=["barcode"])
    client = login(manager, branch)
    response = client.post(
        "/api/v1/variants/",
        {
            "product": product.id,
            "name": "Seconde eau",
            "sku": "BOI-0001-B",
            "barcode": "6181000000001",
            "price": "600.00",
            "cost": "420.00",
            "currency": product.currency_id,
        },
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert any(detail["field"].endswith("barcode") for detail in response.data["error"]["details"])


def test_un_sku_trop_court_est_refuse(login, manager, branch, product):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/variants/",
        {
            "product": product.id,
            "name": "Trop court",
            "sku": "ab",
            "price": "1000.00",
            "cost": "500.00",
            "currency": product.currency_id,
        },
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY


def test_supprimer_un_produit_larchive_sans_le_detruire(login, manager, branch, product):
    client = login(manager, branch)
    response = client.delete(f"/api/v1/products/{product.id}/")
    assert response.status_code == status.HTTP_204_NO_CONTENT
    assert Product.objects.filter(pk=product.pk).exists(), "une donnée commerciale ne doit jamais disparaître"
    assert Product.objects.get(pk=product.pk).status == Product.Status.ARCHIVED


def test_le_scan_code_barres_ramene_la_variant(login, manager, branch, product, variant):
    variant.barcode = "6181009999999"
    variant.save(update_fields=["barcode"])
    client = login(manager, branch)
    response = client.get("/api/v1/variants/scan/?barcode=6181009999999")
    assert response.status_code == 200
    assert response.data["id"] == variant.id


def test_un_scan_inconnu_renvoie_un_404(login, manager, branch):
    client = login(manager, branch)
    response = client.get("/api/v1/variants/scan/?barcode=9999999999999")
    assert response.status_code == 404
    assert response.data["error"]["code"] == "not_found"


def test_le_produit_d_une_autre_entreprise_est_invisible(login, manager, branch, other_company):
    foreign = Product.objects.create(
        company=other_company, name="Produit voisin", sale_price=Decimal(1000), cost_price=Decimal(500)
    )
    client = login(manager, branch)
    assert client.get(f"/api/v1/products/{foreign.id}/").status_code == 404
    ids = [row["id"] for row in client.get("/api/v1/products/").data["results"]]
    assert foreign.id not in ids


def test_le_stock_affiche_suiv_la_branche_active(login, manager, branch, branch2, product, variant, stocked):
    with_first = login(manager, branch).get("/api/v1/variants/")
    with_second = login(manager, branch2).get("/api/v1/variants/")
    assert with_first.data["results"][0]["stock"] == "100.000"
    assert with_second.data["results"][0]["stock"] == "0.000"


def test_le_caissier_voit_la_disponibilite_sans_la_quantite_exacte(login, cashier, branch, product, variant, stocked):
    """Le caissier lit « en stock » ou « rupture », jamais la quantité exacte."""
    client = login(cashier, branch)
    response = client.get("/api/v1/variants/")
    assert response.status_code == 200
    row = response.data["results"][0]
    assert row["stock"] is None
    assert row["stock_state"] == "in"

    Stock.objects.filter(branch=branch, variant=variant).update(quantity=Decimal("0"))
    empty = client.get("/api/v1/variants/").data["results"][0]
    assert empty["stock"] is None
    assert empty["stock_state"] == "out"


def test_le_catalogue_se_filtre_par_unite_de_base(login, manager, branch, product):
    """Le gérant qui passe en « carton » veut la liste de ce qu'il compte en cartons."""
    client = login(manager, branch)
    Product.objects.create(
        company=product.company,
        name="Riz en sac",
        base_unit="carton",
        sale_price=Decimal(60000),
        cost_price=Decimal(45000),
    )
    names = [row["name"] for row in client.get("/api/v1/products/?base_unit=carton").data["results"]]
    assert names == ["Riz en sac"]


def test_un_cashier_ne_peut_pas_creer_de_produit(login, cashier, branch, company, category, vat, currency):
    client = login(cashier, branch)
    response = client.post("/api/v1/products/", create_payload(company, category, vat, currency), format="json")
    assert response.status_code == status.HTTP_403_FORBIDDEN


def test_en_tete_de_branche_hors_perimetre_refuse(login, cashier, branch, other_branch):
    api = login(cashier, target_branch=other_branch)
    response = api.get("/api/v1/variants/")
    assert response.status_code == status.HTTP_403_FORBIDDEN


# --- Import CSV du catalogue ------------------------------------------------------------------
# L'écran Produits ne doit plus rester bloqué sur l'aperçu : le même fichier, importé
# définitivement, crée produits, variantes et catégories — et un deuxième passage ne duplique rien.


def _import(company, text, **kwargs):
    from products.csv_import import import_products

    return import_products(file_stream=io.StringIO(text), company=company, **kwargs)


def _import_file(company, file_stream, **kwargs):
    from products.csv_import import import_products

    return import_products(file_stream=file_stream, company=company, **kwargs)


def test_import_csv_cree_le_produit_et_sa_categorie_hierarchique(company):
    report = _import(
        company,
        'name,sku,barcode,price,cost,category,brand,unit\n'
        '"Eau minérale 1,5 l",BOI-0001,6181000000001,1000,700,Boissons,Djibo,unit\n'
        "Sucre en poudre,ALI-0002,,900,650,Alimentation / Epicerie,Tanji,kg\n",
    )
    assert report["summary"] == {"created": 2, "updated": 0, "skipped": 0, "errors": 0, "categories": 3}
    sucre = Product.objects.get(name="SUCRE EN POUDRE")
    assert sucre.base_unit == "kg"
    assert sucre.brand == "Tanji"
    assert sucre.category.name == "Epicerie"
    assert sucre.category.parent.name == "Alimentation"
    assert Product.objects.get(name="EAU MINÉRALE 1,5 L").category.name == "Boissons"
    assert ProductVariant.objects.get(sku="BOI-0001").barcode == "6181000000001"


def test_import_csv_une_virgule_non_protegee_est_signalee_sans_importer_de_travers(company):
    """Excel écrit « Eau 1,5 l » sans guillemets : mieux vaut refuser la ligne que créer un
    produit nommé « Eau 1 » au prix d'un code-barres."""
    report = _import(
        company,
        "name,sku,price,cost,unit\nEau minérale 1,5 l,BOI-0001,1000,700,unit\n",
    )
    assert report["summary"]["created"] == 0
    assert report["errors"][0]["field"] == "ligne"
    assert Product.objects.count() == 0


def test_import_csv_definitif_peut_etre_relance_sans_dupliquer(company):
    texte = "name,sku,price,cost,category\nJavel 1 l,PRO-0001,800,500,Entretien\n"
    premier = _import(company, texte)
    second = _import(company, texte)
    assert premier["summary"]["created"] == 1
    assert second["summary"]["created"] == 0
    assert second["summary"]["updated"] == 1
    assert Product.objects.filter(name="JAVEL 1 L").count() == 1
    assert Category.objects.filter(name="Entretien").count() == 1


def test_l_apercu_ne_cree_rien(company):
    report = _import(company, "name,sku,price,cost,category\nLait concentré,LAI-0001,1500,1100,Epicerie\n", dry_run=True)
    assert [ligne["sku"] for ligne in report["created"]] == ["LAI-0001"]
    assert Product.objects.count() == 0
    assert Category.objects.count() == 0


def test_import_csv_double_meme_sku_signale_un_saut(company):
    report = _import(
        company,
        "name,sku,price,cost\nYaourt,DUP-0001,600,400\nYaourt,DUP-0001,600,400\n",
    )
    assert report["summary"]["created"] == 1
    assert report["summary"]["skipped"] == 1
    assert report["skipped"][0]["reason"] == "Doublon dans le fichier."


def test_import_csv_unite_inconnue_est_une_erreur_de_ligne(company):
    report = _import(company, "name,sku,price,cost,unit\nSac de riz,RIZ-0001,60000,45000,tonne\n")
    assert report["summary"]["errors"] == 1
    assert report["errors"][0]["field"] == "unit"
    assert "tonne" in report["errors"][0]["message"]
    assert Product.objects.count() == 0


def test_import_csv_accepteLes_unites_du_comptoir(company):
    """Carton, bidon : le fichier du magasin doit passer sans que le gérant recode ses unités."""
    _import(
        company,
        "name,sku,price,cost,unit\nSac de riz,RIZ-0001,60000,45000,carton\nHuile,HUI-0001,3000,2500,Bidon\n",
    )
    assert Product.objects.filter(base_unit="carton").count() == 1
    assert Product.objects.filter(base_unit="bidon").count() == 1


def test_import_csv_sans_sku_rattape_le_produit_par_son_nom(company):
    _import(company, "name,price,cost\nTomate fraiche,500,300\n")
    second = _import(company, "name,price,cost\nTomate fraiche,600,320\n")
    assert second["summary"]["updated"] == 1
    variante = ProductVariant.objects.get(product__name="TOMATE FRAICHE")
    assert variante.price == Decimal("600")
    assert variante.cost == Decimal("320")


def test_import_csv_accepte_le_point_virgule_et_les_colonnes_pharmacie(company):
    """Le modèle téléchargeable est en point-virgule (Excel français) et porte lot, seuil et type."""
    report = _import(
        company,
        "name;sku;price;cost;category;brand;unit;type;min_stock\n"
        "Paracétamol 500 mg boîte de 20;PARA-500;1500;900;Médicaments / Antalgiques;Générique;pack;batch;12\n",
    )
    assert report["summary"]["created"] == 1, report
    produit = Product.objects.get(name="PARACÉTAMOL 500 MG BOÎTE DE 20")
    assert produit.type == Product.Type.BATCH
    assert produit.has_lots is True
    assert produit.has_expiry is True
    assert produit.min_stock == Decimal("12.000")
    assert produit.base_unit == "pack"
    assert produit.category.parent.name == "Médicaments"


def test_import_csv_en_tete_invalide_renvoie_un_400_lisible(login, manager, branch, company):
    """Un mauvais fichier est un document refusé, pas une panne : la caisse doit afficher la raison."""
    fichier = SimpleUploadedFile("mauvais.csv", b"colonne_inconnue,autre_colonne\nRiz,4800\n", content_type="text/csv")
    client = login(manager, branch)
    response = client.post("/api/v1/products/import-csv/", {"file": fichier}, format="multipart")
    assert response.status_code == status.HTTP_400_BAD_REQUEST, response.data
    assert response.data["error"]["code"] == "invalid_csv"
    assert "name" in response.data["error"]["message"]


def test_import_csv_definitif_par_l_api_cree_le_catalogue(login, manager, branch, company):
    texte = "name,sku,price,cost,category\nSpaghetti 500 g,PAS-0001,850,600,Epicerie\n"
    fichier = SimpleUploadedFile("produits.csv", texte.encode("utf-8"), content_type="text/csv")
    client = login(manager, branch)
    response = client.post(
        "/api/v1/products/import-csv/", {"file": fichier, "dry_run": "false"}, format="multipart"
    )
    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["summary"]["created"] == 1
    assert Product.objects.filter(name="SPAGHETTI 500 G").exists()


def _classeur(rows, *, title="Produits"):
    """Fabrique un vrai .xlsx en mémoire, comme celui que le gérant remplit dans Excel."""
    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = title
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return SimpleUploadedFile(
        "produits.xlsx",
        buffer.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


def _classeur_p_connect(rows):
    """Fabrique un classeur au format P-Connect : « Origine » active, « Référentiel » à lire."""
    from openpyxl import Workbook

    workbook = Workbook()
    origine = workbook.active
    origine.title = "Origine"
    origine.append(["Code", "Désignation d'origine"])
    origine.append(["P0010", "ACLAV 1G/125MG SACH B/12 (FR)"])
    sheet = workbook.create_sheet("Référentiel")
    for row in rows:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return SimpleUploadedFile(
        "p-connect.xlsx",
        buffer.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


def test_import_p_connect_reprend_les_colonnes_du_referentiel(company):
    """La liste P-Connect est importée telle quelle : Code, Libellé, Dosage, Forme, PA, PV…"""
    lignes = [
        ["Code", "Libellé", "Dosage", "Forme", "Catégorie", "PA", "PV", "TVA", "Lot", "Péremption", "Stock mini"],
        ["P0010", "ACLAV", "1G/125MG", "SACH", "ANTIBIOTIQUE", 0, 1000, 0, "", "", 12],
        ["P0006", "ABAISSE LANGUE", "", "", "MATERIEL MEDICAL", 0, 1000, 0, "", "", ""],
    ]
    report = _import_file(company, _classeur_p_connect(lignes))

    assert report["summary"]["created"] == 2
    assert report["warnings"] and "provisoires" in report["warnings"][0]
    product = Product.objects.get(name="ACLAV 1G/125MG SACH")
    assert product.category.name == "ANTIBIOTIQUE"
    assert product.type == Product.Type.BATCH
    assert product.has_lots is True
    assert product.min_stock == Decimal("12.000")
    variant = ProductVariant.objects.get(sku="P0010")
    assert variant.price == Decimal("1000")
    assert variant.cost == Decimal("0")

    second = _import_file(company, _classeur_p_connect(lignes))
    assert second["summary"]["created"] == 0
    assert second["summary"]["updated"] == 2
    assert Product.objects.filter(name__in=["ACLAV 1G/125MG SACH", "ABAISSE LANGUE"]).count() == 2


def test_import_excel_xlsx_cree_le_catalogue_et_lit_les_nombres(company):
    """Le classeur du gérant arrive avec des prix numériques : ils doivent devenir des montants,
    pas des chaînes « 1500.0 ». Le code-barres numérique reste un code lisible."""
    fichier = _classeur(
        [
            ["name", "sku", "barcode", "price", "cost", "category", "brand", "unit", "type", "min_stock"],
            [
                "Paracétamol 500 mg boîte de 20",
                "PARA-500",
                6181000000012,
                1500,
                900,
                "Médicaments / Antalgiques",
                "Générique",
                "pack",
                "batch",
                12,
            ],
            [],
            [
                "Amoxicilline 500 mg gélules",
                "AMOX-500",
                6181000000013,
                2500.5,
                1800,
                "Médicaments / Antibiotiques",
                "Générique",
                "pack",
                "batch",
                10,
            ],
        ]
    )
    report = _import_file(company, fichier)

    assert report["summary"] == {"created": 2, "updated": 0, "skipped": 0, "errors": 0, "categories": 3}
    paracetamol = Product.objects.get(name="PARACÉTAMOL 500 MG BOÎTE DE 20")
    assert paracetamol.type == Product.Type.BATCH
    assert paracetamol.has_lots is True
    assert paracetamol.base_unit == "pack"
    assert paracetamol.min_stock == Decimal("12.000")
    variant = ProductVariant.objects.get(sku="PARA-500")
    assert variant.barcode == "6181000000012"
    assert variant.price == Decimal("1500")
    assert ProductVariant.objects.get(sku="AMOX-500").price == Decimal("2500.5")


def test_import_excel_signale_la_ligne_reelle_du_classeur(company):
    """Une ligne vide au milieu du classeur ne doit pas décaler le numéro affiché au gérant."""
    fichier = _classeur(
        [
            [],
            ["name", "sku", "price", "cost"],
            [],
            ["Riz parfumé 5 kg", "RIZ-0001", 4800, 3900],
            [],
            ["", "SANS-NOM", 100, 50],
        ]
    )
    report = _import_file(company, fichier)

    assert report["summary"]["created"] == 1
    assert report["summary"]["errors"] == 1
    assert report["errors"][0]["row"] == 6
    assert report["errors"][0]["field"] == "name"


def test_import_excel_par_l_api_cree_le_catalogue(login, manager, branch, company):
    fichier = _classeur(
        [
            ["name", "sku", "price", "cost", "category"],
            ["Sérum physiologique 10 ml", "SER-0001", 700, 450, "Médicaments / Solutions"],
        ]
    )
    client = login(manager, branch)
    response = client.post(
        "/api/v1/products/import-csv/", {"file": fichier, "dry_run": "false"}, format="multipart"
    )
    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["summary"]["created"] == 1
    assert Product.objects.filter(name="SÉRUM PHYSIOLOGIQUE 10 ML").exists()


def test_import_excel_corrompu_renvoie_un_400_lisible(login, manager, branch):
    fichier = SimpleUploadedFile("produits.xlsx", b"ceci n'est pas un classeur", content_type="application/octet-stream")
    client = login(manager, branch)
    response = client.post("/api/v1/products/import-csv/", {"file": fichier}, format="multipart")
    assert response.status_code == status.HTTP_400_BAD_REQUEST, response.data
    assert response.data["error"]["code"] == "invalid_csv"
    assert "Excel" in response.data["error"]["message"]


def test_une_categorie_expose_sa_couleur_et_les_chiffres_de_son_rayon(
    login, manager, branch, category, product, variant, stocked
):
    client = login(manager, branch)
    modify = client.patch(f"/api/v1/categories/{category.id}/", {"color": "f97316"}, format="json")
    assert modify.status_code == status.HTTP_200_OK, modify.data
    assert modify.data["color"] == "#F97316"

    ligne = [c for c in client.get("/api/v1/categories/").data["results"] if c["id"] == category.id][0]
    assert ligne["product_count"] == 1
    assert Decimal(ligne["stock_quantity"]) == Decimal("100")
    assert Decimal(ligne["stock_value"]) == Decimal("42000.00")
    # L'unité du rayon se lit à travers ses produits : c'est ce que la caisse compte ou pèse.
    assert ligne["base_units"] == ["unit"]


def test_le_nombre_de_requetes_des_rayons_ne_depend_pas_du_nombre_de_produits(
    login, manager, branch, company, category, product, stocked, vat, currency
):
    """10 000 produits importés ne doivent pas faire refaire une requête par produit."""
    client = login(manager, branch)
    client.get("/api/v1/categories/")
    with CaptureQueriesContext(connection) as avant:
        reponse = client.get("/api/v1/categories/")
    assert reponse.status_code == status.HTTP_200_OK

    for index in range(25):
        Product.objects.create(
            company=company,
            category=category,
            name=f"Produit importé {index}",
            type="simple",
            base_unit="pack",
            tax=vat,
            sale_price=Decimal(500),
            cost_price=Decimal(300),
            currency=currency,
        )
    with CaptureQueriesContext(connection) as apres:
        reponse = client.get("/api/v1/categories/")
    assert len(apres) == len(avant)
    ligne = [c for c in reponse.data["results"] if c["id"] == category.id][0]
    assert ligne["product_count"] == 26
    assert Decimal(ligne["stock_quantity"]) == Decimal("100")
    assert Decimal(ligne["stock_value"]) == Decimal("42000.00")
    assert ligne["base_units"] == ["unit", "pack"]


def test_un_couleur_de_categorie_invalide_est_refusee(login, manager, branch, category):
    client = login(manager, branch)
    response = client.patch(f"/api/v1/categories/{category.id}/", {"color": "rouge vif"}, format="json")
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY


def _png_bytes() -> bytes:
    """Une vraie image : la signature seule ne suffit plus, Pillow décode le fichier entier."""
    buffer = io.BytesIO()
    Image.new("RGB", (4, 4), (255, 255, 255)).save(buffer, format="PNG")
    return buffer.getvalue()


PNG_BYTES = _png_bytes()


def _upload_image(client, product_id, content, filename="vignette.png", content_type="image/png"):
    return client.post(
        f"/api/v1/products/{product_id}/image/",
        {"image": SimpleUploadedFile(filename, content, content_type=content_type)},
        format="multipart",
    )


def test_la_vignette_importee_rangait_le_produit(login, manager, branch, product, django_capture_on_commit_callbacks):
    """Le gérant choisit la photo sur son poste : elle est écrite sur le serveur de la boutique, pas dans le navigateur."""
    client = login(manager, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = _upload_image(client, product.id, PNG_BYTES)
    assert response.status_code == status.HTTP_200_OK, response.data
    assert [url for url in response.data["image_urls"] if "/media/produits/" in url]
    assert Product.objects.get(pk=product.pk).image_urls == response.data["image_urls"]


def test_une_vignette_importee_remplace_la_precedente(login, manager, branch, product, django_capture_on_commit_callbacks):
    client = login(manager, branch)
    with django_capture_on_commit_callbacks(execute=True):
        first = _upload_image(client, product.id, PNG_BYTES)
        second = _upload_image(client, product.id, PNG_BYTES)
    assert first.status_code == status.HTTP_200_OK
    assert second.status_code == status.HTTP_200_OK
    # Une fiche ne porte qu'une vignette : la caisse n'a jamais à deviner laquelle afficher.
    assert len(second.data["image_urls"]) == 1


def test_la_vignette_refuse_un_fichier_qui_n_est_pas_une_image(login, manager, branch, product):
    client = login(manager, branch)
    response = _upload_image(client, product.id, b"#!/bin/sh\nrm -rf /\n")
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["error"]["code"] == "invalid_image"


def test_la_vignette_refuse_une_image_de_plus_de_2_mo(login, manager, branch, product):
    client = login(manager, branch)
    response = _upload_image(client, product.id, PNG_BYTES + b"\x00" * (2 * 1024 * 1024))
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["error"]["code"] == "file_too_large"


def test_l_historique_du_produit_retrace_arrivees_ventes_lots_et_mouvements(login, manager, branch, product, variant):
    from cash import services as cash_services
    from cash.models import CashRegister
    from customers.models import Customer
    from inventory.models import Lot, MovementType
    from inventory.services import apply_movement
    from sales import services as sale_services
    from sales.models import PaymentMethod

    early = Lot.objects.create(
        company=branch.company, branch=branch, variant=variant, code="LOT-A",
        expiry_date=date.today() + timedelta(days=10), unit_cost=Decimal("400"),
    )
    late = Lot.objects.create(
        company=branch.company, branch=branch, variant=variant, code="LOT-B",
        expiry_date=date.today() + timedelta(days=200), unit_cost=Decimal("410"),
    )
    apply_movement(
        branch=branch, variant=variant, lot=early, quantity=Decimal("3"),
        movement_type=MovementType.PURCHASE_IN, created_by=manager, reason="Achat BC-001",
    )
    apply_movement(
        branch=branch, variant=variant, lot=late, quantity=Decimal("5"),
        movement_type=MovementType.PURCHASE_IN, created_by=manager, reason="Achat BC-001",
    )
    product.tax = None
    product.save(update_fields=["tax"])
    register = CashRegister.objects.create(company=branch.company, branch=branch, name="Caisse 1", code="C1")
    session = cash_services.open_session(register, manager, Decimal("10000"))
    customer = Customer.objects.create(company=branch.company, name="Awa Doumbia", phone="0700112233")
    sale, _ = sale_services.create_sale(
        branch=branch, cashier=manager, customer=customer, register=register, session=session,
        lines=[{"variant": variant.id, "quantity": Decimal("4"), "discount_total": Decimal("0")}],
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("2400.00"), "tendered": Decimal("2400.00")}],
    )
    client = login(manager, branch)
    response = client.get(f"/api/v1/products/{product.id}/history/")
    assert response.status_code == 200, response.data
    data = response.data
    assert data["perimetre"]["branch_id"] == branch.id
    summary = data["summary"]
    assert summary["stock_quantity"] == "4.000"
    assert summary["total_sold"] == "4.000"
    assert summary["sale_count"] == 1
    assert summary["last_sale"]["number"] == sale.number
    assert summary["last_sale"]["customer_name"] == "Awa Doumbia"
    assert summary["last_arrival"]["lot_code"] == "LOT-B"
    assert summary["last_arrival"]["quantity"] == "5.000"
    assert summary["lots_count"] == 1
    assert summary["lots_soon"] == 0, "LOT-A est vidé, il ne compte plus comme actif"
    assert summary["next_expiry"]["code"] == "LOT-B"

    lots = {row["code"]: row for row in data["lots"]}
    assert lots["LOT-A"]["state"] == "empty"
    assert lots["LOT-B"]["state"] == "ok"
    assert lots["LOT-B"]["quantity"] == "4.000"

    journal = data["movements"]
    assert journal["total"] == 4
    first = journal["results"][0]
    assert first["sale_number"] == sale.number
    assert first["kind"] == "sale"
    assert first["customer_name"] == "Awa Doumbia"
    assert first["lot_code"] in {"LOT-A", "LOT-B"}

    filtered = client.get(f"/api/v1/products/{product.id}/history/?nature=sale&variant={variant.id}")
    assert filtered.status_code == 200, filtered.data
    assert filtered.data["movements"]["total"] == 2
    assert all(row["movement_type"] == "sale" for row in filtered.data["movements"]["results"])

    invalid = client.get(f"/api/v1/products/{product.id}/history/?date_from=hier")
    assert invalid.status_code == 400 or invalid.status_code == 422


def _extra_variants(product, count, prefix="SEL"):
    return [
        ProductVariant.objects.create(
            product=product,
            company=product.company,
            name=f"Format {index}",
            sku=f"{prefix}-{index:03d}",
            price=Decimal("600"),
            cost=Decimal("420"),
            currency=product.currency,
        )
        for index in range(count)
    ]


def test_le_selecteur_de_variantes_ne_renvoie_qu_une_page_de_huit_resultats(
    login, manager, branch, product
):
    """Le selecteur des entrees demande page_size=8 : le serveur ne renvoie que huit lignes."""
    _extra_variants(product, 11)
    client = login(manager, branch)
    response = client.get(
        "/api/v1/variants/",
        {"status": "active", "ordering": "sku", "search": "SEL-", "page_size": 8},
    )
    assert response.status_code == 200, response.data
    assert response.data["count"] == 11
    assert response.data["next"] is not None
    assert [row["sku"] for row in response.data["results"]] == [f"SEL-{index:03d}" for index in range(8)]


def test_la_liste_des_variantes_ne_fait_pas_une_requete_par_ligne(
    login, manager, branch, product, variant, stocked
):
    """Charger huit variantes avec leur stock garde un nombre de requetes constant."""
    client = login(manager, branch)
    first = client.get("/api/v1/variants/?page_size=8")
    assert first.status_code == 200
    with CaptureQueriesContext(connection) as small:
        response = client.get("/api/v1/variants/?page_size=8")
    assert len(response.data["results"]) == 1
    assert response.data["results"][0]["stock"] == "100.000"

    extras = _extra_variants(product, 12)
    Stock.objects.bulk_create(
        [
            Stock(company=branch.company, branch=branch, variant=extra, quantity=Decimal(index + 1))
            for index, extra in enumerate(extras)
        ]
    )
    with CaptureQueriesContext(connection) as large:
        response = client.get("/api/v1/variants/?page_size=8")
    assert response.status_code == 200
    assert len(response.data["results"]) == 8
    assert response.data["count"] == 13
    assert len(large) == len(small), [query["sql"] for query in large.captured_queries]
    rows = {row["sku"]: row for row in response.data["results"]}
    assert rows["SEL-000"]["stock"] == "1.000"
    assert rows["SEL-000"]["total_stock"] == "1.000"
    assert rows["SEL-006"]["stock"] == "7.000"
    assert rows["SEL-006"]["total_stock"] == "7.000"

