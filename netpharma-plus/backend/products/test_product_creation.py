"""Non-régression création/édition de fiche produit : décimaux français, atomicité, SKU, prix caisse."""

from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from accounts.models import Role, User, UserRole
from products.models import Product, ProductVariant

pytestmark = pytest.mark.django_db


def _payload(company, **overrides):
    body = {
        "company": company.id,
        "name": "Paracétamol Test 500 mg",
        "type": "simple",
        "base_unit": "unit",
        "sale_price": "1500",
        "cost_price": "1000",
        "min_stock": "5",
    }
    body.update(overrides)
    return body


def _field_error(response, field):
    details = response.data.get("error", {}).get("details", [])
    return next((item["message"] for item in details if item.get("field") == field), None)


def test_creation_accepte_les_decimaux_francais_et_aligne_la_variante(login, super_admin, branch, company):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/products/",
        _payload(company, sale_price="1\u202f500,50", cost_price="1 250,5", min_stock="2,5"),
        format="json",
    )
    assert response.status_code == 201, response.data
    item = Product.objects.get(pk=response.data["id"])
    assert item.sale_price == Decimal("1500.50")
    assert item.cost_price == Decimal("1250.50")
    variant = item.variants.get(is_default=True)
    assert variant.price == Decimal("1500.50")
    assert variant.cost == Decimal("1250.50")
    assert variant.min_stock == Decimal("2.500")
    assert Decimal(response.data["reference_price"]) == Decimal("1500.50")


@pytest.mark.parametrize(
    "value",
    ["abc", "12,3,4", "1500x", "-50", "1.2.3"],
)
def test_creation_refuse_un_montant_invalide_avec_champ_precis(login, super_admin, branch, company, value):
    client = login(super_admin, branch)
    before = Product.objects.count()
    response = client.post(
        "/api/v1/products/",
        _payload(company, sale_price=value),
        format="json",
    )
    assert response.status_code == 422
    assert _field_error(response, "sale_price")
    assert Product.objects.count() == before


def test_creation_grammaire_excel_et_refus_des_ambiguites(login, super_admin, branch, company):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/products/",
        _payload(company, sale_price="13,800", cost_price="0,50", min_stock="1.234"),
        format="json",
    )
    assert response.status_code == 201, response.data
    item = Product.objects.get(pk=response.data["id"])
    assert item.sale_price == Decimal("13800.00")
    assert item.cost_price == Decimal("0.50")
    assert item.variants.get(is_default=True).min_stock == Decimal("1.234")

    for ambiguous in ("0,500", "1 500,000", "123 456,789"):
        before = Product.objects.count()
        rejected = client.post(
            "/api/v1/products/",
            _payload(company, sale_price=ambiguous),
            format="json",
        )
        assert rejected.status_code == 422
        assert _field_error(rejected, "sale_price")
        assert Product.objects.count() == before


def test_creation_trop_de_decimales_message_francais(login, super_admin, branch, company):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/products/",
        _payload(company, sale_price="1500,555"),
        format="json",
    )
    assert response.status_code == 422
    assert _field_error(response, "sale_price")


def test_sku_personnalise_en_une_seule_requete_et_doublon_sans_orphelin(login, super_admin, branch, company):
    client = login(super_admin, branch)
    created = client.post(
        "/api/v1/products/",
        _payload(company, sku=" par-500 "),
        format="json",
    )
    assert created.status_code == 201, created.data
    item = Product.objects.get(pk=created.data["id"])
    variant = item.variants.get()
    assert variant.sku == "PAR-500"
    assert created.data["variants"][0]["sku"] == "PAR-500"

    before_products = Product.objects.count()
    before_variants = ProductVariant.objects.count()
    dup = client.post(
        "/api/v1/products/",
        _payload(company, name="Autre produit sans rapport", sku="par-500"),
        format="json",
    )
    assert dup.status_code == 422
    assert _field_error(dup, "sku")
    assert Product.objects.count() == before_products
    assert ProductVariant.objects.count() == before_variants


def test_sku_invalide_refuse_avant_creation(login, super_admin, branch, company):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/products/",
        _payload(company, sku="AB"),
        format="json",
    )
    assert response.status_code == 422
    assert _field_error(response, "sku")
    assert not Product.objects.filter(name="PARACÉTAMOL TEST 500 MG").exists()


def test_matrice_de_variantes_creee_sans_variante_standard_fantome(login, super_admin, branch, company):
    client = login(super_admin, branch)
    rows = [
        {"name": "Blanc · S", "sku": "CHE-BLA-S"},
        {"name": "Blanc · M", "sku": "CHE-BLA-M"},
        {"name": "Noir · S", "sku": "CHE-NOI-S"},
    ]
    response = client.post(
        "/api/v1/products/",
        _payload(company, matrix_variants=rows),
        format="json",
    )
    assert response.status_code == 201, response.data
    item = Product.objects.get(pk=response.data["id"])
    variants = list(item.variants.order_by("id"))
    assert len(variants) == 3
    assert variants[0].is_default is True
    assert sum(1 for v in variants if v.is_default) == 1
    assert all(v.price == Decimal("1500") and v.cost == Decimal("1000") for v in variants)
    assert {v.name for v in variants} == {"Blanc · S", "Blanc · M", "Noir · S"}
    assert len(response.data["variants"]) == 3
    assert response.data["variant_count"] == 3


def test_matrice_avec_sku_en_collision_annule_tout(login, super_admin, branch, company, product):
    client = login(super_admin, branch)
    existing_sku = product.variants.first().sku
    rows = [
        {"name": "Taille S", "sku": "MAT-S"},
        {"name": "Taille M", "sku": existing_sku},
    ]
    before_products = Product.objects.count()
    before_variants = ProductVariant.objects.count()
    response = client.post(
        "/api/v1/products/",
        _payload(company, name="Matrice en conflit", matrix_variants=rows),
        format="json",
    )
    assert response.status_code == 422
    assert _field_error(response, "sku")
    assert Product.objects.count() == before_products
    assert ProductVariant.objects.count() == before_variants


def test_matrice_avec_doublon_interne_refusee(login, super_admin, branch, company):
    client = login(super_admin, branch)
    rows = [
        {"name": "Taille S", "sku": "MAT-DUP"},
        {"name": "Taille M", "sku": "mat-dup"},
    ]
    response = client.post(
        "/api/v1/products/",
        _payload(company, name="Matrice doublon", matrix_variants=rows),
        format="json",
    )
    assert response.status_code == 422
    assert not Product.objects.filter(name="MATRICE DOUBLON").exists()


def test_erreur_en_cours_de_creation_annule_tout_par_transaction(
    login, super_admin, branch, company, monkeypatch
):
    def boom(*args, **kwargs):
        raise RuntimeError("panne simulée pendant la création")

    from conftest import PASSWORD

    monkeypatch.setattr("products.serializers.ensure_default_variant", boom)
    raw_client = APIClient(raise_request_exception=False)
    auth = raw_client.post(
        "/api/v1/auth/login/",
        {"identifier": super_admin.login_identifier, "password": PASSWORD},
        format="json",
    )
    assert auth.status_code == 200, auth.data
    raw_client.credentials(
        HTTP_AUTHORIZATION=f"Bearer {auth.data['access']}", HTTP_X_BRANCH_ID=str(branch.id)
    )
    before = Product.objects.count()
    response = raw_client.post(
        "/api/v1/products/",
        _payload(company, name="Produit qui ne doit pas survivre"),
        format="json",
    )
    assert response.status_code == 500
    assert response.data["error"]["code"] == "server_error"
    assert Product.objects.count() == before
    assert not Product.objects.filter(name__icontains="SURVIVRE").exists()


def test_modification_prix_met_a_jour_variante_par_defaut_et_marge(
    login, super_admin, branch, company, product
):
    client = login(super_admin, branch)
    default_variant = product.variants.get(is_default=True)
    response = client.patch(
        f"/api/v1/products/{product.id}/",
        {"sale_price": "1 200,50", "cost_price": "950", "min_stock": "12"},
        format="json",
    )
    assert response.status_code == 200, response.data
    default_variant.refresh_from_db()
    assert default_variant.price == Decimal("1200.50")
    assert default_variant.cost == Decimal("950.00")
    assert default_variant.min_stock == Decimal("12.000")
    assert Decimal(response.data["reference_price"]) == Decimal("1200.50")
    expected_margin = (Decimal("1200.50") - Decimal("950")) * Decimal("100") / Decimal("950")
    assert Decimal(response.data["margin"]) == expected_margin.quantize(Decimal("0.1"))


def test_modification_prix_ne_touche_pas_les_autres_variantes(
    login, super_admin, branch, company, product
):
    from products.services import generate_variants  # noqa: F401
    from products.models import ProductAttribute, ProductAttributeLink

    attr = ProductAttribute.objects.create(company=company, name="Taille", code="TAILLE")
    ProductAttributeLink.objects.create(product=product, attribute=attr, values=["S", "L"], generate_variants=True)
    generate_variants(product)
    custom = product.variants.filter(name__icontains="L").first()
    custom.price = Decimal("2500")
    custom.save(update_fields=["price", "updated_at"])

    client = login(super_admin, branch)
    response = client.patch(
        f"/api/v1/products/{product.id}/", {"sale_price": "1999"}, format="json"
    )
    assert response.status_code == 200, response.data
    custom.refresh_from_db()
    assert custom.price == Decimal("2500")


def test_modification_sku_de_la_variante_par_defaut(login, super_admin, branch, company, product):
    client = login(super_admin, branch)
    response = client.patch(
        f"/api/v1/products/{product.id}/", {"sku": "nouveau-sku-1"}, format="json"
    )
    assert response.status_code == 200, response.data
    assert product.variants.get(is_default=True).sku == "NOUVEAU-SKU-1"


def test_modification_prix_exige_permission_prix(
    login, company, branch, product
):
    user = User.objects.create_user(
        email="stock@example.test",
        password="Pass#2026-test",
        full_name="Gestionnaire stock",
        default_branch=branch,
    )
    user.branches.set([branch])
    role = Role.objects.create(
        company=company,
        slug="stock_only_test",
        name="Stock sans prix",
        permissions=["product.view", "product.manage", "product.cost"],
        is_system=False,
    )
    UserRole.objects.create(user=user, role=role)
    client = login(user, branch)
    denied = client.patch(
        f"/api/v1/products/{product.id}/", {"sale_price": "777"}, format="json"
    )
    assert denied.status_code == 422
    assert _field_error(denied, "sale_price")


@pytest.mark.parametrize("unit", ["boite", "comprime", "gelule", "plaquette", "suppositoire", "flacon"])
def test_unites_pharmacie_acceptees(login, super_admin, branch, company, unit):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/products/",
        _payload(company, base_unit=unit, name=f"Médicament unité {unit}"),
        format="json",
    )
    assert response.status_code == 201, response.data
    assert Product.objects.get(pk=response.data["id"]).base_unit == unit


def test_unite_inconnue_refusee_avec_message_clair(login, super_admin, branch, company):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/products/", _payload(company, base_unit="tonne_metrique"), format="json"
    )
    assert response.status_code == 422
    assert _field_error(response, "base_unit")


def test_unite_par_defaut_pharmacie_selon_forme_et_conditionnement():
    from products.presentations import default_pharmacy_unit

    assert default_pharmacy_unit("Comprimé", "Boîte de 20") == "boite"
    assert default_pharmacy_unit("Injectable", "Ampoule de 5 ml") == "ampoule"
    assert default_pharmacy_unit("Solution ophtalmique", "Flacon de 10 ml") == "flacon"
    assert default_pharmacy_unit("Crème", "Tube de 30 g") == "tube"
    assert default_pharmacy_unit("Suppositoire", "") == "suppositoire"
    assert default_pharmacy_unit("Poudre", "Sachet de 5 g") == "sachet"
    assert default_pharmacy_unit("Gélule", "Plaquette de 10") == "plaquette"


def test_import_csv_accepte_libelles_unites_pharmacie(login, super_admin, branch, company):
    csv_text = (
        "name,price,cost,unit\n"
        "DOLO 500MG CPR 20,1500,1000,Boîte\n"
        "AMOX 500MG GEL 30,2500,1800,Comprimé\n"
        "VIT C INJ,800,400,Ampoules\n"
    ).encode("utf-8")
    response = client_post_csv(login(super_admin, branch), csv_text)
    assert response.status_code in (200, 201), response.data
    assert Product.objects.get(name="DOLO 500MG CPR 20").base_unit == "boite"
    assert Product.objects.get(name="AMOX 500MG GEL 30").base_unit == "comprime"
    assert Product.objects.get(name="VIT C INJ").base_unit == "ampoule"


def client_post_csv(client, content):
    from django.core.files.uploadedfile import SimpleUploadedFile

    return client.post(
        "/api/v1/products/import-csv/",
        {"file": SimpleUploadedFile("catalogue.csv", content, content_type="text/csv")},
        format="multipart",
    )
