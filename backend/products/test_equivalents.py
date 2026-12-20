"""Produits en relation : rapprochement par DCI, associations manuelles, stock et permissions."""

from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from inventory.services import initial_stock
from products.equivalents import ingredient_tokens
from products.models import Product, ProductRelation
from products.services import ensure_default_variant

pytestmark = pytest.mark.django_db


def _make_product(company, category, vat, currency, name, **extra):
    values = {
        "company": company,
        "category": category,
        "name": name,
        "type": "simple",
        "base_unit": "unit",
        "tax": vat,
        "sale_price": Decimal("1500.00"),
        "cost_price": Decimal("900.00"),
        "min_stock": Decimal("5.00"),
        "currency": currency,
    }
    values.update(extra)
    product = Product.objects.create(**values)
    variant = ensure_default_variant(product)
    product.refresh_from_db()
    return product, variant


def _url(product):
    return f"/api/v1/products/{product.id}/equivalents/"


def test_les_jetons_dci_tolerent_synonymes_sels_et_coquilles():
    assert ingredient_tokens("Fer, Acide folique, Cyanocabalamine") == {
        "fer",
        "acide_folique",
        "vitamine_b12",
    }
    # Fumarate ferreux = Fer ; la vitamine C ne masque pas les principes communs.
    assert ingredient_tokens("Fumarate ferreux, Acide folique, Vitamine C") == {
        "fer",
        "acide_folique",
        "vitamine_c",
    }
    assert ingredient_tokens("Paracétamol 500 mg") == {"paracetamol"}
    assert ingredient_tokens("") == frozenset()


def test_equivalents_par_dci_classe_formule_identique_puis_proche_puis_disponible(
    login, manager, branch, company, other_company, category, vat, currency
):
    target, target_variant = _make_product(
        company, category, vat, currency, "HIFER COMPRIMES", dci="Fer, Acide folique", form="Comprimé"
    )
    exact, exact_variant = _make_product(
        company, category, vat, currency, "FERCEFOL COMPRIMES", dci="Fer, Acide folique", form="Comprimé"
    )
    close, close_variant = _make_product(
        company,
        category,
        vat,
        currency,
        "AMIFER FORTE",
        dci="Fumarate ferreux, Acide folique, Vitamine C",
        form="Comprimé",
    )
    _other, _ = _make_product(
        company, category, vat, currency, "PARACETAMOL 500 MG", dci="Paracétamol", form="Comprimé"
    )
    _foreign, _ = _make_product(
        other_company, category, vat, currency, "FERCEFOL AILLEUR", dci="Fer, Acide folique", form="Comprimé"
    )
    initial_stock(branch, exact_variant, Decimal("30"), created_by=manager)
    # AMIFER n'a aucun stock (rupture) : il reste proposé, mais après le produit disponible.
    assert close_variant is not None

    response = login(manager, branch).get(_url(target))
    assert response.status_code == 200, response.content
    payload = response.data
    assert payload["product"]["id"] == target.id
    assert payload["product"]["dci"] == "Fer, Acide folique"
    assert payload["count"] == 2
    names = [row["product_name"] for row in payload["results"]]
    assert names == ["FERCEFOL COMPRIMES", "AMIFER FORTE"]

    first, second = payload["results"]
    assert first["id"] == exact_variant.id
    assert first["match"] == "same"
    assert first["reason"] == "Même formule : Fer, Acide folique"
    assert first["stock"] == "30.000"
    assert first["stock_state"] == "in"
    assert first["relation_id"] is None
    assert first["form"] == "Comprimé"

    assert second["match"] == "close"
    assert "Fer" in second["reason"] and "Acide folique" in second["reason"]
    assert "Vitamine C" not in second["reason"]
    assert second["stock"] == "0.000"
    assert second["stock_state"] == "out"
    assert target_variant.id != first["id"]


def test_equivalents_sans_dci_association_manuelle_dans_les_deux_sens(
    login, manager, branch, company, category, vat, currency
):
    hifer, _ = _make_product(company, category, vat, currency, "HIFER-Z SIROP", form="Sirop")
    amifer, _ = _make_product(company, category, vat, currency, "AMIFER SIROP", form="Sirop")
    fercefol, _ = _make_product(company, category, vat, currency, "FERCEFOL SIROP", form="Sirop")
    client = login(manager, branch)

    assert client.get(_url(hifer)).data["results"] == []

    created = client.post(
        _url(hifer),
        {"related": amifer.id, "extra_unused": True},
        format="json",
    )
    assert created.status_code == 201, created.content
    assert created.data["count"] == 1
    assert created.data["results"][0]["product_name"] == "AMIFER SIROP"
    assert created.data["results"][0]["match"] == "manual"
    assert created.data["results"][0]["relation_id"] is not None
    # La paire est rangée une seule fois, du plus petit identifiant vers le plus grand.
    relation = ProductRelation.objects.get()
    assert relation.product_id == min(hifer.id, amifer.id)
    assert relation.related_id == max(hifer.id, amifer.id)
    assert relation.created_by_id == manager.id

    # Relier deux fois ne crée pas de doublon.
    again = client.post(_url(hifer), {"related": amifer.id}, format="json")
    assert again.status_code == 200
    assert ProductRelation.objects.count() == 1

    # x ↔ r, x ↔ t : l'association se lit aussi depuis r vers x (et pas l'inverse).
    assert client.post(_url(hifer), {"related": fercefol.id}, format="json").status_code == 201
    from_amifer = client.get(_url(amifer))
    assert [row["product_name"] for row in from_amifer.data["results"]] == ["HIFER-Z SIROP"]
    assert from_amifer.data["results"][0]["reason"] == "Association établie par l'équipe"
    from_fercefol = client.get(_url(fercefol))
    assert [row["product_name"] for row in from_fercefol.data["results"]] == ["HIFER-Z SIROP"]

    # Retrait depuis l'autre côté de la paire.
    removed = client.delete(f"{_url(amifer)}?related={hifer.id}")
    assert removed.status_code == 200, removed.content
    assert removed.data["count"] == 0
    assert [row["product_name"] for row in client.get(_url(hifer)).data["results"]] == ["FERCEFOL SIROP"]


def test_equivalents_manual_prime_sur_automatique_et_evite_les_doublons(
    login, manager, branch, company, category, vat, currency
):
    target, _ = _make_product(company, category, vat, currency, "HIFER-Z SIROP", dci="Fer, Acide folique")
    twin, _ = _make_product(company, category, vat, currency, "FERCEFOL SIROP", dci="Fer, Acide folique")
    client = login(manager, branch)
    assert client.post(_url(target), {"related": twin.id}, format="json").status_code == 201
    rows = client.get(_url(target)).data["results"]
    assert len(rows) == 1
    assert rows[0]["match"] == "manual"
    assert rows[0]["relation_id"] is not None


def test_equivalents_refusent_soi_meme_un_produit_hors_entreprise_ou_inactif(
    login, manager, outsider, branch, company, other_company, category, vat, currency
):
    target, _ = _make_product(company, category, vat, currency, "HIFER COMPRIMES", dci="Fer, Acide folique")
    _foreign, _ = _make_product(
        other_company, category, vat, currency, "FERCEFOL AILLEUR", dci="Fer, Acide folique"
    )
    archived, _ = _make_product(company, category, vat, currency, "ANCIEN FERCEFOL", dci="Fer, Acide folique")
    archived.archive()
    client = login(manager, branch)

    # Produit archivé et produit d'une autre entreprise restent hors des propositions.
    assert client.get(_url(target)).data["count"] == 0
    assert client.post(_url(target), {"related": target.id}, format="json").status_code == 422
    assert client.post(_url(target), {"related": archived.id}, format="json").status_code == 422
    assert client.post(_url(target), {"related": 999999}, format="json").status_code == 422
    assert ProductRelation.objects.count() == 0

    # Hors périmètre : le produit ciblé est introuvable.
    assert login(outsider).get(_url(target)).status_code == 404


def test_equivalents_masquent_les_quantites_au_caissier_mais_pas_la_disponibilite_ni_le_lien(
    login, manager, cashier, branch, company, category, vat, currency
):
    target, _ = _make_product(company, category, vat, currency, "HIFER COMPRIMES", dci="Fer, Acide folique")
    twin, twin_variant = _make_product(company, category, vat, currency, "FERCEFOL COMPRIMES", dci="Fer, Acide folique")
    initial_stock(branch, twin_variant, Decimal("12"), created_by=manager)

    caissier = login(cashier, branch)
    response = caissier.get(_url(target))
    assert response.status_code == 200, response.content
    row = response.data["results"][0]
    assert row["product_name"] == "FERCEFOL COMPRIMES"
    assert row["stock"] is None
    assert row["min_stock"] is None
    assert row["stock_state"] == "in"
    assert row["price"] == "1500.00"

    # Seul le gérant associe ou retire des produits.
    assert caissier.post(_url(target), {"related": twin.id}, format="json").status_code == 403
    assert caissier.delete(f"{_url(target)}?related={twin.id}").status_code == 403
    assert ProductRelation.objects.count() == 0


def test_equivalents_exigent_une_authentification_et_la_permission_produit(branch, product):
    assert APIClient().get(_url(product)).status_code == 401
