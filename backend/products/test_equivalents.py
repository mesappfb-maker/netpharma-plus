"""Produits en relation : rapprochement par DCI, associations manuelles, stock et permissions."""

from decimal import Decimal
from urllib.parse import urlencode

import pytest
from rest_framework.test import APIClient

from inventory.services import initial_stock
from products.equivalents import ingredient_tokens
from products.models import Product, ProductRelation
from products.services import ensure_default_variant
from conftest import PASSWORD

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
        {"related": amifer.id, "extra_unused": True, "password": PASSWORD},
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
    again = client.post(_url(hifer), {"related": amifer.id, "password": PASSWORD}, format="json")
    assert again.status_code == 200
    assert ProductRelation.objects.count() == 1

    # x ↔ r, x ↔ t : l'association se lit aussi depuis r vers x (et pas l'inverse).
    assert client.post(_url(hifer), {"related": fercefol.id, "password": PASSWORD}, format="json").status_code == 201
    from_amifer = client.get(_url(amifer))
    assert [row["product_name"] for row in from_amifer.data["results"]] == ["HIFER-Z SIROP"]
    assert from_amifer.data["results"][0]["reason"] == "Association établie par l'équipe"
    from_fercefol = client.get(_url(fercefol))
    assert [row["product_name"] for row in from_fercefol.data["results"]] == ["HIFER-Z SIROP"]

    # Retrait depuis l'autre côté de la paire.
    removed = client.delete(_url(amifer), {"related": hifer.id, "password": PASSWORD}, format="json")
    assert removed.status_code == 200, removed.content
    assert removed.data["count"] == 0
    assert [row["product_name"] for row in client.get(_url(hifer)).data["results"]] == ["FERCEFOL SIROP"]


def test_equivalents_manual_prime_sur_automatique_et_evite_les_doublons(
    login, manager, branch, company, category, vat, currency
):
    target, _ = _make_product(company, category, vat, currency, "HIFER-Z SIROP", dci="Fer, Acide folique")
    twin, _ = _make_product(company, category, vat, currency, "FERCEFOL SIROP", dci="Fer, Acide folique")
    client = login(manager, branch)
    assert client.post(_url(target), {"related": twin.id, "password": PASSWORD}, format="json").status_code == 201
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
    assert client.post(_url(target), {"related": target.id, "password": PASSWORD}, format="json").status_code == 422
    assert client.post(_url(target), {"related": archived.id, "password": PASSWORD}, format="json").status_code == 422
    assert client.post(_url(target), {"related": 999999, "password": PASSWORD}, format="json").status_code == 422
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
    assert caissier.post(_url(target), {"related": twin.id, "password": PASSWORD}, format="json").status_code == 403
    assert caissier.delete(_url(target), {"related": twin.id, "password": PASSWORD}, format="json").status_code == 403
    assert ProductRelation.objects.count() == 0


def test_equivalents_exigent_une_authentification_et_la_permission_produit(branch, product):
    assert APIClient().get(_url(product)).status_code == 401


def test_equivalents_exigent_le_mot_de_passe_du_pharmacien_pour_associer_ou_retirer(
    login, manager, branch, company, category, vat, currency
):
    target, _ = _make_product(company, category, vat, currency, "HIFER-Z SIROP", form="Sirop")
    twin, _ = _make_product(company, category, vat, currency, "AMIFER SIROP", form="Sirop")
    client = login(manager, branch)
    missing = client.post(_url(target), {"related": twin.id}, format="json")
    assert missing.status_code == 403, missing.content
    wrong = client.post(_url(target), {"related": twin.id, "password": "mauvais"}, format="json")
    assert wrong.status_code == 403
    assert ProductRelation.objects.count() == 0

    created = client.post(_url(target), {"related": twin.id, "password": PASSWORD}, format="json")
    assert created.status_code == 201, created.content
    refused_delete = client.delete(_url(target), {"related": twin.id}, format="json")
    assert refused_delete.status_code == 403
    assert ProductRelation.objects.count() == 1
    # Refusé aussi si le mot de passe reste dans l'URL plutôt que dans le corps.
    refused_query = client.delete(f"{_url(target)}?{urlencode({'related': twin.id, 'password': PASSWORD})}")
    assert refused_query.status_code == 403
    removed = client.delete(_url(target), {"related": twin.id, "password": PASSWORD}, format="json")
    assert removed.status_code == 200, removed.content
    assert ProductRelation.objects.count() == 0


def test_marge_en_lot_par_filtre_et_par_selection(login, super_admin, branch, company, category, vat, currency):
    first, first_variant = _make_product(
        company, category, vat, currency, "PARACETAMOL 500 MG",
        cost_price=Decimal("1000.00"), sale_price=Decimal("1350.00"),
    )
    second, second_variant = _make_product(
        company, category, vat, currency, "IBUPROFENE 400 MG",
        cost_price=Decimal("1000.00"), sale_price=Decimal("1350.00"),
    )
    no_cost, _ = _make_product(
        company, category, vat, currency, "SANS COUT",
        cost_price=Decimal("0.00"), sale_price=Decimal("0.00"),
    )
    first_variant.price = Decimal("1350.00")
    first_variant.cost = Decimal("1000.00")
    first_variant.save(update_fields=["price", "cost"])
    assert no_cost.pk != first.pk
    client = login(super_admin, branch)

    fixed = client.post(
        f"/api/v1/products/bulk-margin/?category={category.id}",
        {"mode": "set", "value": "45", "confirm_scope": True},
        format="json",
    )
    assert fixed.status_code == 200, fixed.content
    assert fixed.data["updated"] == 2
    assert fixed.data["skipped"] == 1
    first.refresh_from_db()
    first_variant.refresh_from_db()
    second.refresh_from_db()
    second_variant.refresh_from_db()
    no_cost.refresh_from_db()
    assert first.sale_price == Decimal("1450.00")
    assert first_variant.price == Decimal("1450.00")
    assert second.sale_price == Decimal("1450.00")
    assert no_cost.sale_price == Decimal("0.00")

    added = client.post(
        "/api/v1/products/bulk-margin/",
        {"mode": "add", "value": "10", "ids": [first.pk], "confirm_scope": True},
        format="json",
    )
    assert added.status_code == 200, added.content
    assert added.data["updated"] == 1
    first.refresh_from_db()
    second.refresh_from_db()
    first_variant.refresh_from_db()
    assert first.sale_price == Decimal("1550.00")  # 45 % + 10 points = 55 %
    assert first_variant.price == Decimal("1550.00")
    assert second.sale_price == Decimal("1450.00")


def test_marge_en_lot_exige_les_permissions_et_des_valeurs_valides(
    login, manager, super_admin, cashier, branch, company, category, vat, currency
):
    product, _ = _make_product(company, category, vat, currency, "PARACETAMOL 500 MG")
    owner_client = login(super_admin, branch)
    bad = owner_client.post(
        "/api/v1/products/bulk-margin/",
        {"mode": "set", "value": "abc"},
        format="json",
    )
    assert bad.status_code == 422
    empty = owner_client.post(
        "/api/v1/products/bulk-margin/",
        {"mode": "set", "value": "45", "ids": [], "confirm_scope": True},
        format="json",
    )
    assert empty.status_code == 422
    product.refresh_from_db()
    before_price = product.sale_price
    unconfirmed = owner_client.post(
        "/api/v1/products/bulk-margin/",
        {"mode": "set", "value": "45", "ids": [product.pk]},
        format="json",
    )
    assert unconfirmed.status_code == 422
    product.refresh_from_db()
    assert product.sale_price == before_price
    # Le gérant possède product.price et product.manage depuis 1.1.3.0 : la marge en lot lui est ouverte.
    manager_allowed = login(manager, branch).post(
        "/api/v1/products/bulk-margin/",
        {"mode": "set", "value": "45", "ids": [product.pk], "confirm_scope": True},
        format="json",
    )
    assert manager_allowed.status_code == 200, manager_allowed.content
    product.refresh_from_db()
    assert product.sale_price != before_price
    cashier_client = login(cashier, branch)
    refused = cashier_client.post(
        "/api/v1/products/bulk-margin/",
        {"mode": "set", "value": "45", "ids": [product.pk], "confirm_scope": True},
        format="json",
    )
    assert refused.status_code == 403


def test_filtre_par_plage_de_marge_et_marge_affichee(
    login, super_admin, cashier, branch, company, category, vat, currency
):
    _make_product(
        company, category, vat, currency, "MARGE 35",
        cost_price=Decimal("1000.00"), sale_price=Decimal("1350.00"),
    )
    m35_round, _ = _make_product(
        company, category, vat, currency, "MARGE 35 ARRONDI",
        cost_price=Decimal("1234.00"), sale_price=Decimal("1665.90"),
    )
    m50, _ = _make_product(
        company, category, vat, currency, "MARGE 50",
        cost_price=Decimal("1000.00"), sale_price=Decimal("1500.00"),
    )
    _make_product(
        company, category, vat, currency, "MARGE 40",
        cost_price=Decimal("2000.00"), sale_price=Decimal("2800.00"),
    )
    # Cas réel après entrée en stock : coût et prix à jour sur la variante, fiche produit restée à 0.
    entry_only, entry_variant = _make_product(
        company, category, vat, currency, "MARGE ENTRÉE SEULE",
        cost_price=Decimal("0.00"), sale_price=Decimal("0.00"),
    )
    entry_variant.cost = Decimal("1000.00")
    entry_variant.price = Decimal("1350.00")
    entry_variant.save(update_fields=["cost", "price"])
    _make_product(
        company, category, vat, currency, "SANS COÛT MARGE",
        cost_price=Decimal("0.00"), sale_price=Decimal("0.00"),
    )

    client = login(super_admin, branch)

    def names(query):
        res = client.get(f"/api/v1/products/?page_size=200&ordering=name&{query}")
        assert res.status_code == 200, res.content
        return {row["name"]: row for row in res.data["results"]}

    exact35 = names("margin_min=35&margin_max=35")
    assert set(exact35) == {"MARGE 35", "MARGE 35 ARRONDI", "MARGE ENTRÉE SEULE"}
    assert exact35["MARGE ENTRÉE SEULE"]["margin"] == "35.0"
    assert exact35["MARGE ENTRÉE SEULE"]["reference_cost"] == "1000.00"
    assert exact35["MARGE ENTRÉE SEULE"]["reference_price"] == "1350.00"

    assert set(names("margin_min=40")) == {"MARGE 40", "MARGE 50"}
    assert set(names("margin_max=40")) == {"MARGE 35", "MARGE 35 ARRONDI", "MARGE ENTRÉE SEULE", "MARGE 40"}
    assert set(names("margin_min=45&margin_max=50")) == {"MARGE 50"}
    assert names("margin_min=60&margin_max=40") == {}
    assert client.get("/api/v1/products/?margin_min=abc").status_code == 422

    cashier_res = login(cashier, branch).get("/api/v1/products/?page_size=200")
    assert cashier_res.status_code == 200, cashier_res.content
    cashier_rows = cashier_res.data["results"]
    assert cashier_rows
    assert all(row["margin"] is None and row["reference_cost"] is None for row in cashier_rows)
    assert all(row["reference_price"] is not None for row in cashier_rows)


def test_marge_en_lot_par_plage_35_puis_50_avec_apercu(
    login, super_admin, branch, company, category, vat, currency
):
    p35, v35 = _make_product(
        company, category, vat, currency, "CIBLE 35 A",
        cost_price=Decimal("1000.00"), sale_price=Decimal("1350.00"),
    )
    p35b, v35b = _make_product(
        company, category, vat, currency, "CIBLE 35 B",
        cost_price=Decimal("2000.00"), sale_price=Decimal("2700.00"),
    )
    p50, v50 = _make_product(
        company, category, vat, currency, "CIBLE 50",
        cost_price=Decimal("1000.00"), sale_price=Decimal("1500.00"),
    )
    _make_product(
        company, category, vat, currency, "SANS COÛT LOT",
        cost_price=Decimal("0.00"), sale_price=Decimal("0.00"),
    )
    client = login(super_admin, branch)

    preview = client.post(
        "/api/v1/products/bulk-margin/?margin_min=35&margin_max=35",
        {"mode": "set", "value": "40", "dry_run": True},
        format="json",
    )
    assert preview.status_code == 200, preview.content
    assert preview.data["dry_run"] is True
    assert preview.data["matched"] == 2
    assert preview.data["updated"] == 2
    assert preview.data["skipped"] == 0
    assert {row["new_price"] for row in preview.data["sample"]} == {"1400.00", "2800.00"}
    assert {row["new_margin"] for row in preview.data["sample"]} == {"40.0"}
    p35.refresh_from_db()
    assert p35.sale_price == Decimal("1350.00")  # aperçu : rien n'est écrit

    first_apply = client.post(
        "/api/v1/products/bulk-margin/?margin_min=35&margin_max=35",
        {"mode": "set", "value": "40", "confirm_scope": True},
        format="json",
    )
    assert first_apply.status_code == 200, first_apply.content
    assert first_apply.data["updated"] == 2
    for obj, expected in ((p35, "1400.00"), (p35b, "2800.00")):
        obj.refresh_from_db()
        assert obj.sale_price == Decimal(expected)
    for var, expected in ((v35, "1400.00"), (v35b, "2800.00")):
        var.refresh_from_db()
        assert var.price == Decimal(expected)
    p50.refresh_from_db()
    assert p50.sale_price == Decimal("1500.00")  # marge 50 % non touchée

    # 50 % -> 45 % en retirant 5 points de marge (valeur négative en mode add).
    second_apply = client.post(
        "/api/v1/products/bulk-margin/?margin_min=50&margin_max=50",
        {"mode": "add", "value": "-5", "confirm_scope": True},
        format="json",
    )
    assert second_apply.status_code == 200, second_apply.content
    assert second_apply.data["updated"] == 1
    p50.refresh_from_db()
    v50.refresh_from_db()
    assert p50.sale_price == Decimal("1450.00")
    assert v50.price == Decimal("1450.00")

    # Sélection explicite par ids : la plage passée en requête ne la réduit pas.
    ids_apply = client.post(
        "/api/v1/products/bulk-margin/?margin_min=10&margin_max=12",
        {"mode": "set", "value": "30", "ids": [p50.pk], "confirm_scope": True},
        format="json",
    )
    assert ids_apply.status_code == 200, ids_apply.content
    assert ids_apply.data["matched"] == 1
    p50.refresh_from_db()
    assert p50.sale_price == Decimal("1300.00")
