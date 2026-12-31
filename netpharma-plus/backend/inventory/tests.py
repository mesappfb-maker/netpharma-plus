"""Moteur de stock : journal immuable, règles d'intégrité et idempotence."""

from decimal import Decimal

import pytest

from core.exceptions import OutOfStock
from inventory.models import MovementType, Stock, StockMovement
from inventory.services import DuplicateMovement, adjust_stock, apply_movement, available_quantity, set_stock

pytestmark = pytest.mark.django_db


def test_un_mouvement_enregistre_le_solde_cumule(branch, variant, manager):
    first = apply_movement(branch=branch, variant=variant, quantity=Decimal(50), movement_type=MovementType.INITIAL)
    second = apply_movement(
        branch=branch, variant=variant, quantity=Decimal(-20), movement_type=MovementType.SALE, created_by=manager
    )
    assert first.balance_after == Decimal("50.000")
    assert second.balance_after == Decimal("30.000")
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("30.000")


def test_une_quantite_nulle_est_refusee(branch, variant):
    with pytest.raises(ValueError):
        apply_movement(
            branch=branch, variant=variant, quantity=Decimal(0), movement_type=MovementType.ADJUSTMENT, reason="test"
        )


def test_un_ajustement_sans_motif_est_refuse(branch, variant):
    with pytest.raises(ValueError, match="motif"):
        adjust_stock(branch, variant, Decimal(1), reason="   ")


def test_rupture_de_stock_est_refusee(branch, variant, stocked):
    with pytest.raises(OutOfStock):
        apply_movement(
            branch=branch, variant=variant, quantity=Decimal(-101), movement_type=MovementType.SALE, reason="vente"
        )
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


def test_la_cle_idempotence_empeche_le_double_encodage(branch, variant, manager):
    apply_movement(
        branch=branch,
        variant=variant,
        quantity=Decimal(7),
        movement_type=MovementType.SALE,
        created_by=manager,
        idempotency_key="vente-42-ligne-1",
    )
    with pytest.raises(DuplicateMovement):
        apply_movement(
            branch=branch,
            variant=variant,
            quantity=Decimal(7),
            movement_type=MovementType.SALE,
            created_by=manager,
            idempotency_key="vente-42-ligne-1",
        )
    assert StockMovement.objects.filter(idempotency_key="vente-42-ligne-1").count() == 1


def test_inventaire_ecrit_un_gain_ou_une_perte(branch, variant, stocked):
    loss = set_stock(branch, variant, Decimal(90), reason="Comptage du 13/10")
    assert loss.movement_type == MovementType.INVENTORY_LOSS
    assert loss.quantity == Decimal("-10.000")
    gain = set_stock(branch, variant, Decimal(95), reason="Comptage du 14/10")
    assert gain.movement_type == MovementType.INVENTORY_GAIN
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("95.000")


def test_un_comptage_conforme_n_ecrit_aucun_mouvement(branch, variant, stocked):
    assert set_stock(branch, variant, Decimal(100), reason="Comptage conforme") is None


def test_le_stock_est_isole_par_branche(branch, branch2, variant, stocked, manager):
    apply_movement(
        branch=branch2,
        variant=variant,
        quantity=Decimal(5),
        movement_type=MovementType.INITIAL,
        created_by=manager,
    )
    assert available_quantity(branch, variant) == Decimal("100.000")
    assert available_quantity(branch2, variant) == Decimal("5.000")


def test_l_api_ajuste_le_stock_d_une_branche(login, super_admin, branch, variant, stocked):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/stocks/adjust/",
        {"variant": variant.id, "quantity": "-4", "mode": "delta", "reason": "Casse constatée"},
        format="json",
    )
    assert response.status_code == 201, response.data
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("96.000")


def test_l_api_refuse_un_ajustement_sans_motif(login, super_admin, branch, variant, stocked):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/stocks/adjust/",
        {"variant": variant.id, "quantity": "-4", "mode": "delta", "reason": ""},
        format="json",
    )
    assert response.status_code == 422


def test_l_api_refuse_une_sortie_superieure_au_stock(login, company, branch, variant, stocked):
    """Détenteur d'stock.adjust sans droit de vente hors-stock : le stock ne peut pas devenir négatif."""
    from accounts.models import Role, User, UserRole
    from core import permission_codes as pc

    role = Role.objects.create(
        company=company, name="Gestion stock", slug="stock_only", permissions=[pc.STOCK_ADJUST], is_system=False
    )
    user = User.objects.create_user(
        email="stock@soleil.ci", password="Pass#2026-test", full_name="Gestion Stock", default_branch=branch
    )
    user.branches.set([branch])
    UserRole.objects.create(user=user, role=role)

    client = login(user, branch)
    response = client.post(
        "/api/v1/stocks/adjust/",
        {"variant": variant.id, "quantity": "-500", "mode": "delta", "reason": "Vol"},
        format="json",
    )
    assert response.status_code == 400
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


def test_un_gerant_ne_peut_pas_ajuster_le_stock(login, manager, branch, variant, stocked):
    """Règle client : seules l'admin manipule le stock (ajustements directs)."""
    client = login(manager, branch)
    response = client.post(
        "/api/v1/stocks/adjust/",
        {"variant": variant.id, "quantity": "-4", "mode": "delta", "reason": "Tentation"},
        format="json",
    )
    assert response.status_code == 403
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


def test_un_caissier_ne_peut_pas_ajuster_le_stock(login, cashier, branch, variant, stocked):
    client = login(cashier, branch)
    response = client.post(
        "/api/v1/stocks/adjust/",
        {"variant": variant.id, "quantity": "-4", "mode": "delta", "reason": "Tentation"},
        format="json",
    )
    assert response.status_code == 403


def test_une_reservation_reduit_la_quantite_disponible(branch, variant, stocked):
    stock = Stock.objects.get(branch=branch, variant=variant)
    stock.reserved = Decimal("30")
    stock.save(update_fields=["reserved"])
    assert available_quantity(branch, variant) == Decimal("70.000")


def test_l_archivage_du_stock_gelee_l_etat_du_mois(login, super_admin, branch, variant, stocked):
    client = login(super_admin, branch)
    response = client.post("/api/v1/stock-snapshots/", {"period": "2026-09", "note": "Clôture septembre"}, format="json")
    assert response.status_code == 201, response.data
    assert response.data["period"] == "2026-09"
    assert response.data["total_items"] == 1
    assert Decimal(response.data["total_units"]) == Decimal("100.000")
    line = response.data["lines"][0]
    assert line["sku"] == variant.sku
    assert Decimal(line["quantity"]) == Decimal("100.000")

    from inventory.models import StockSnapshot

    assert StockSnapshot.objects.filter(branch=branch, period="2026-09").exists()


def test_un_mois_deja_archive_est_refuse(login, super_admin, branch, variant, stocked):
    client = login(super_admin, branch)
    first = client.post("/api/v1/stock-snapshots/", {"period": "2026-09"}, format="json")
    assert first.status_code == 201
    duplicate = client.post("/api/v1/stock-snapshots/", {"period": "2026-09"}, format="json")
    assert duplicate.status_code == 400


def test_un_gerant_ne_peut_pas_archiver_le_stock(login, manager, branch, variant, stocked):
    """L'archivage écrit dans le journal de stock : réservé au droit stock.adjust (admin)."""
    client = login(manager, branch)
    response = client.post("/api/v1/stock-snapshots/", {"period": "2026-09"}, format="json")
    assert response.status_code == 403


def test_le_gerant_peut_consulter_les_archives(login, manager, branch, variant, stocked):
    client = login(manager, branch)
    response = client.get("/api/v1/stock-snapshots/")
    assert response.status_code == 200
    assert "results" in response.data


def test_l_archivage_rejette_un_format_de_mois_invalide(login, super_admin, branch, variant, stocked):
    client = login(super_admin, branch)
    response = client.post("/api/v1/stock-snapshots/", {"period": "2026-13"}, format="json")
    assert response.status_code == 422
