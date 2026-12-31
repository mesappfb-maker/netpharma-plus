"""Inventaire tournant mobile : comptage à l'aveugle, validation différée, audit et non-blocage."""

from decimal import Decimal

import pytest
from rest_framework import status

from audit.models import AuditLog
from cash import services as cash_services
from cash.models import CashRegister
from core import permission_codes as pc
from inventory.models import MovementType, Stock, StockCountSession, StockMovement
from sales import services as sales_services

pytestmark = pytest.mark.django_db


def _create_session(client, **body):
    response = client.post("/api/v1/stock-counts/", body, format="json")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    return response.data


def test_le_caissier_compte_a_l_aveugle_et_l_admin_valide(
    login, branch, variant, stocked, manager, cashier, super_admin, django_capture_on_commit_callbacks
):
    variant.barcode = "3700000000017"
    variant.save(update_fields=["barcode"])

    client = login(cashier, branch)
    session = _create_session(client, note="Rayon A")
    assert session["number"].startswith("INV-BLV01-")
    assert session["status"] == "draft"
    assert session["branch"] == branch.id

    # Comptage par variante (scan ou recherche) : le caissier ne voit jamais le stock théorique.
    added = client.post(
        f"/api/v1/stock-counts/{session['id']}/lines/",
        {"variant": variant.id, "counted_quantity": "90"},
        format="json",
    )
    assert added.status_code == status.HTTP_201_CREATED, added.data
    assert added.data["counted_quantity"] == "90.000"
    assert added.data["system_quantity"] is None
    assert added.data["variance"] is None

    # Re-comptage du même article : la ligne est mise à jour, pas dupliquée, puis comptage par code-barres.
    again = client.post(
        f"/api/v1/stock-counts/{session['id']}/lines/",
        {"barcode": variant.barcode, "counted_quantity": "90.000"},
        format="json",
    )
    assert again.status_code == status.HTTP_201_CREATED, again.data
    detail = client.get(f"/api/v1/stock-counts/{session['id']}/")
    assert detail.status_code == 200
    assert len(detail.data["lines"]) == 1
    assert detail.data["lines"][0]["system_quantity"] is None
    assert detail.data["lines"][0]["variance"] is None
    # Le brouillon ne touche pas au stock : la boutique continue de vendre.
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")

    # Un gérant (sans stock.validate) ni un caissier ne peuvent valider l'inventaire.
    manager_client = login(manager, branch)
    denied = manager_client.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json")
    assert denied.status_code == status.HTTP_403_FORBIDDEN
    denied_cashier = client.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json")
    assert denied_cashier.status_code == status.HTTP_403_FORBIDDEN
    assert StockCountSession.objects.get(pk=session["id"]).status == "draft"

    # Validation définitive par le super-admin : perte d'inventaire de 10, mouvement et audit tracés.
    admin_client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        validated = admin_client.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json")
    assert validated.status_code == 200, validated.data
    assert validated.data["status"] == "validated"
    assert validated.data["validated_at"]
    line = validated.data["lines"][0]
    assert line["system_quantity"] == "100.000"
    assert line["variance"] == "-10.000"

    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("90.000")
    movement = StockMovement.objects.get(reference_type="StockCount", reference_id=str(session["id"]))
    assert movement.movement_type == MovementType.INVENTORY_LOSS
    assert movement.quantity == Decimal("-10.000")
    assert movement.balance_after == Decimal("90.000")
    assert session["number"] in movement.reason
    assert movement.created_by_id == super_admin.id

    audit = AuditLog.objects.filter(action="stock_adjustment", object_id=str(session["id"])).first()
    assert audit is not None
    assert audit.changes["variant"] == variant.sku
    assert audit.changes["quantity"] == {"before": "100.000", "after": "90.000"}
    assert audit.changes["variance"] == "-10.000"

    # Le caissier revoit l'inventaire validé mais sans colonnes de stock théorique / écart.
    blind = client.get(f"/api/v1/stock-counts/{session['id']}/")
    assert blind.status_code == 200
    assert blind.data["lines"][0]["counted_quantity"] == "90.000"
    assert blind.data["lines"][0]["system_quantity"] is None
    assert blind.data["lines"][0]["variance"] is None

    # Validation et modification impossibles après clôture.
    assert admin_client.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json").status_code == 400
    assert client.post(
        f"/api/v1/stock-counts/{session['id']}/lines/",
        {"variant": variant.id, "counted_quantity": "80"},
        format="json",
    ).status_code == 400


def test_inventaire_tournant_pendant_une_vente_et_gain_d_inventaire(
    login, branch, company, variant, stocked, manager, super_admin
):
    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="C1")
    session_till = cash_services.open_session(register, manager, Decimal("10000"))

    client = login(manager, branch)
    session = _create_session(client)
    added = client.post(
        f"/api/v1/stock-counts/{session['id']}/lines/",
        {"variant": variant.id, "counted_quantity": "105"},
        format="json",
    )
    assert added.status_code == 201, added.data

    # La boutique vend 2 unités pendant que l'inventaire est en cours : la vente aboutit.
    sale, _ = sales_services.create_sale(
        branch=branch,
        cashier=manager,
        lines=[{"variant": variant.id, "quantity": Decimal("2"), "discount_total": Decimal("0")}],
        payments=[{"method": "cash", "amount": Decimal("1200"), "tendered": Decimal("1200")}],
        register=register,
        session=session_till,
    )
    assert sale.grand_total == Decimal("1200.00")
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("98.000")

    # La validation compare au stock réel du moment (98), pas au stock d'il y a une heure.
    admin_client = login(super_admin, branch)
    validated = admin_client.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json")
    assert validated.status_code == 200, validated.data
    line = validated.data["lines"][0]
    assert line["system_quantity"] == "98.000"
    assert line["variance"] == "7.000"
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("105.000")
    movement = StockMovement.objects.get(reference_type="StockCount", reference_id=str(session["id"]))
    assert movement.movement_type == MovementType.INVENTORY_GAIN
    assert movement.quantity == Decimal("7.000")


def test_inventaire_vide_ou_annule_ne_peut_pas_etre_valide(login, branch, manager, super_admin):
    client = login(manager, branch)
    empty = _create_session(client)
    admin_client = login(super_admin, branch)
    refused = admin_client.post(f"/api/v1/stock-counts/{empty['id']}/validate/", {}, format="json")
    assert refused.status_code == 400
    cancelled = client.post(f"/api/v1/stock-counts/{empty['id']}/cancel/", {}, format="json")
    assert cancelled.status_code == 200
    assert cancelled.data["status"] == "cancelled"
    assert admin_client.post(f"/api/v1/stock-counts/{empty['id']}/validate/", {}, format="json").status_code == 400
    assert client.post(f"/api/v1/stock-counts/{empty['id']}/cancel/", {}, format="json").status_code == 400


def test_inventaire_cloisonne_par_branche_et_permissions(
    login, branch, branch2, variant, stocked, manager, cashier, outsider, other_branch
):
    client = login(manager, branch)
    session = _create_session(client)
    # Hors entreprise/périmètre : la session est invisible.
    other = login(outsider, other_branch)
    assert other.get(f"/api/v1/stock-counts/{session['id']}/").status_code == 404
    # Sans stock.validate, la validation est refusée avant même de chercher l'objet.
    assert other.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json").status_code == 403
    # Même avec stock.validate, une session d'une autre entreprise reste introuvable (404).
    from accounts.models import UserRole

    role = UserRole.objects.get(user=outsider).role
    role.permissions = sorted(set(role.permissions) | {pc.STOCK_VALIDATE})
    role.save(update_fields=["permissions"])
    assert other.post(f"/api/v1/stock-counts/{session['id']}/validate/", {}, format="json").status_code == 404
    # Un caissier ne peut pas créer un inventaire dans une branche hors de son périmètre.
    cashier_client = login(cashier, branch)
    forbidden = cashier_client.post("/api/v1/stock-counts/", {"branch": branch2.id}, format="json")
    assert forbidden.status_code == status.HTTP_403_FORBIDDEN
    # Le rôle gérant n'a pas le droit de valider définitivement les entrées de stock.
    assert not manager.has_permission_code(pc.STOCK_VALIDATE)
    assert cashier.has_permission_code(pc.STOCK_COUNT)


def test_le_comptage_accepte_le_sku_et_la_liste_filtre_par_branche_et_statut(login, manager, branch, variant):
    client = login(manager, branch)
    session = _create_session(client, note="SKU")
    added = client.post(
        f"/api/v1/stock-counts/{session['id']}/lines/",
        {"barcode": variant.sku, "counted_quantity": "3"},
        format="json",
    )
    assert added.status_code == status.HTTP_201_CREATED, added.data
    assert added.data["variant"] == variant.id
    assert added.data["counted_quantity"] == "3.000"

    listed = client.get(f"/api/v1/stock-counts/?branch={branch.id}&status=draft")
    assert listed.status_code == 200, listed.data
    assert [row["id"] for row in listed.data["results"]] == [session["id"]]
    empty = client.get(f"/api/v1/stock-counts/?branch={branch.id}&status=validated")
    assert empty.status_code == 200
    assert empty.data["results"] == []
