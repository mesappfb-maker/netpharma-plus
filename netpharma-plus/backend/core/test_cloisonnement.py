"""Cloisonnement multi-entreprises : périmètre des stocks, branches, catalogue et réglages."""

from decimal import Decimal

import pytest

from accounts.models import Role, UserRole
from branches.models import Branch
from core import permission_codes as pc
from core.models import SystemSetting
from inventory.models import Stock
from products.models import Category, Product, ProductAttribute
from products.services import ensure_default_variant

pytestmark = pytest.mark.django_db


def _champs(response):
    details = response.data.get("error", {}).get("details", [])
    return {str(item.get("field", "")).split(".")[0] for item in details}


def _variant_for(company, branch, name, cost, price):
    item = Product.objects.create(
        company=company,
        name=name,
        sale_price=price,
        cost_price=cost,
    )
    ensure_default_variant(item)
    variant = item.variants.first()
    Stock.objects.create(company=company, branch=branch, variant=variant, quantity=Decimal("1"))
    return variant


def test_la_valorisation_du_stock_reste_dans_les_branches_du_compte(
    login, manager, super_admin, branch, other_branch, product, variant, company, other_company
):
    Stock.objects.create(company=company, branch=branch, variant=variant, quantity=Decimal("10"))
    other_variant = _variant_for(
        other_company, other_branch, "Produit voisin", Decimal("1000"), Decimal("1500")
    )
    Stock.objects.filter(branch=other_branch, variant=other_variant).update(quantity=Decimal("7"))

    response = login(manager).get("/api/v1/stocks/valuation/")
    assert response.status_code == 200, response.data
    # 10 * 420 (coût du produit du périmètre) ; les 7 * 1000 de l'autre entreprise sont exclus.
    assert Decimal(str(response.data["cost_value"])) == Decimal("4200")
    assert Decimal(str(response.data["retail_value"])) == Decimal("6000")
    assert Decimal(str(response.data["total_units"])) == Decimal("10")

    complet = login(super_admin).get("/api/v1/stocks/valuation/")
    assert complet.status_code == 200, complet.data
    assert Decimal(str(complet.data["cost_value"])) == Decimal("11200")

    refus = login(manager).get(f"/api/v1/stocks/valuation/?branch={other_branch.id}")
    assert refus.status_code in (400, 403)


def test_un_gerant_hors_entreprise_ne_peut_pas_etre_nomme_sur_une_branche(
    login, super_admin, manager, outsider, branch, company
):
    # Même le super-administrateur ne peut pas confier une branche à un gérant d'une autre entreprise.
    client = login(super_admin)
    response = client.patch(f"/api/v1/branches/{branch.pk}/", {"manager": outsider.pk}, format="json")
    assert response.status_code in (400, 422)
    assert "manager" in _champs(response)
    branch.refresh_from_db()
    assert branch.manager_id != outsider.pk

    response = client.post(
        "/api/v1/branches/",
        {
            "company": company.id,
            "name": "Zone 5",
            "code": "Z5",
            "manager": outsider.pk,
        },
        format="json",
    )
    assert response.status_code in (400, 422)
    assert "manager" in _champs(response)
    assert not Branch.objects.filter(code="Z5").exists()

    ok = client.patch(f"/api/v1/branches/{branch.pk}/", {"manager": manager.pk}, format="json")
    assert ok.status_code == 200, ok.data
    branch.refresh_from_db()
    assert branch.manager_id == manager.pk


def test_le_catalogue_ne_peut_pas_relier_une_autre_entreprise(
    login, manager, super_admin, company, other_company, category, product, vat, currency
):
    client = login(manager)
    foreign_category = Category.objects.create(company=other_company, name="Chez le voisin")
    foreign_attribute = ProductAttribute.objects.create(
        company=other_company, name="Taille", code="taille", values=["S", "M"]
    )
    own_attribute = ProductAttribute.objects.create(
        company=company, name="Couleur", code="couleur", values=["Rouge", "Bleu"]
    )

    # Création cross-entreprise refusée.
    response = client.post(
        "/api/v1/product-attributes/",
        {"company": other_company.id, "name": "Matière", "code": "matiere", "values": ["Coton"]},
        format="json",
    )
    assert response.status_code in (400, 422)
    assert "company" in _champs(response)
    response = client.post(
        "/api/v1/categories/",
        {"company": other_company.id, "name": "Rayon voisin"},
        format="json",
    )
    assert response.status_code in (400, 422)
    assert "company" in _champs(response)

    # Catégorie parente, TVA et attributs d'une autre entreprise refusés sur un produit.
    payload = {
        "company": company.id,
        "category": foreign_category.id,
        "name": "Produit test parent",
        "sale_price": "1000",
        "cost_price": "500",
    }
    response = client.post("/api/v1/products/", payload, format="json")
    assert response.status_code in (400, 422)
    assert "category" in _champs(response)

    tax = vat
    tax.company = other_company
    tax.code = "TVA-AUTRE"
    tax.save(update_fields=["company", "code"])
    payload.update({"category": category.id, "tax": tax.id, "name": "Produit test TVA"})
    response = client.post("/api/v1/products/", payload, format="json")
    assert response.status_code in (400, 422)
    assert "tax" in _champs(response)

    payload = {
        "company": company.id,
        "category": category.id,
        "name": "Produit test attributs",
        "sale_price": "1000",
        "cost_price": "500",
        "attribute_links": [
            {"attribute": own_attribute.id, "values": ["Rouge"], "generate_variants": False},
            {"attribute": foreign_attribute.id, "values": ["S"], "generate_variants": False},
        ],
    }
    response = client.post("/api/v1/products/", payload, format="json")
    assert response.status_code in (400, 422)
    assert "attribute_links" in _champs(response)

    # Le changement d'entreprise d'un objet existant est refusé, même au super-administrateur.
    response = login(super_admin).patch(
        f"/api/v1/categories/{category.pk}/", {"company": other_company.id}, format="json"
    )
    assert response.status_code in (400, 422)
    category.refresh_from_db()
    assert category.company_id == company.id
    response = login(super_admin).patch(
        f"/api/v1/product-attributes/{own_attribute.pk}/", {"company": other_company.id}, format="json"
    )
    assert response.status_code in (400, 422)
    own_attribute.refresh_from_db()
    assert own_attribute.company_id == company.id


def _settings_role(user, company):
    role = Role.objects.create(company=company, name="Paramétreur", slug="parametreur", permissions=[pc.SETTINGS_MANAGE])
    UserRole.objects.create(user=user, role=role)
    return role


def test_les_reglages_globaux_ne_sont_modifiables_que_par_le_super_admin(
    login, manager, super_admin, company, other_company, currency
):
    global_setting = SystemSetting.objects.create(
        key="platform.name", value={"text": "NetPharma+"}, company=None, branch=None
    )
    company_setting = SystemSetting.objects.create(
        key="company.theme", value={"color": "orange"}, company=company, branch=None
    )
    _settings_role(manager, company)
    client = login(manager)

    listed = client.get("/api/v1/system-settings/")
    assert listed.status_code == 200, listed.data
    ids = {row["id"] for row in listed.data["results"]}
    assert {global_setting.id, company_setting.id} <= ids

    for payload in (
        {"key": "platform.name", "value": {"text": "Détourné"}},
        {"key": "platform.new", "value": {"text": "Injecté"}},
    ):
        response = client.patch(f"/api/v1/system-settings/{global_setting.pk}/", payload, format="json")
        assert response.status_code in (400, 422)
    response = client.post(
        "/api/v1/system-settings/",
        {"key": "platform.new", "value": {}, "company": None, "branch": None},
        format="json",
    )
    assert response.status_code in (400, 422)
    response = client.post(
        "/api/v1/system-settings/",
        {"key": "voisin", "value": {}, "company": other_company.id, "branch": None},
        format="json",
    )
    assert response.status_code in (400, 422)
    global_setting.refresh_from_db()
    assert global_setting.value == {"text": "NetPharma+"}
    assert not SystemSetting.objects.filter(key="platform.new").exists()

    own = client.post(
        "/api/v1/system-settings/",
        {"key": "company.own", "value": {"ok": True}, "company": company.id, "branch": None},
        format="json",
    )
    assert own.status_code == 201, own.data
    renamed = client.patch(
        f"/api/v1/system-settings/{company_setting.pk}/",
        {"value": {"color": "bleu"}},
        format="json",
    )
    assert renamed.status_code == 200, renamed.data

    admin = login(super_admin)
    response = admin.patch(
        f"/api/v1/system-settings/{global_setting.pk}/",
        {"value": {"text": "NetPharma+ 1.1.1"}},
        format="json",
    )
    assert response.status_code == 200, response.data
