"""Règles métier des transferts : périmètre, stock, idempotence et permissions."""

from decimal import Decimal

import pytest
from rest_framework.test import APIRequestFactory, force_authenticate

from core.exceptions import BusinessRuleViolation, OutOfStock
from inventory.services import available_quantity
from transfers import services
from transfers.models import StockTransfer, StockTransferLine
from transfers.views import StockTransferViewSet

pytestmark = pytest.mark.django_db

factory = APIRequestFactory()
BASE = "/api/v1/transfers/"


def call(action_map, user, data=None, **url_kwargs):
    request = factory.post(BASE, data or {}, format="json")
    force_authenticate(request, user=user)
    view = StockTransferViewSet.as_view(action_map)
    response = view(request, **url_kwargs)
    response.render()
    return response


def payload(source, target, variant, quantity="30", reference="TR-001"):
    return {
        "from_branch": source.id,
        "to_branch": target.id,
        "reference": reference,
        "lines": [{"variant": variant.id, "quantity": quantity}],
    }


def make_transfer(manager, source, target, variant, quantity="30", reference="TR-001"):
    response = call({"post": "create"}, manager, payload(source, target, variant, quantity, reference))
    assert response.status_code == 201, response.data
    return StockTransfer.objects.get(pk=response.data["id"])


def test_la_creation_enregistre_un_transfert_en_attente(manager, branch, branch2, variant):
    transfer = make_transfer(manager, branch, branch2, variant)
    assert transfer.status == StockTransfer.Status.PENDING
    assert transfer.lines.count() == 1
    assert transfer.requested_by_id == manager.id


def test_le_dispatch_decrete_la_source_et_ne_touche_pas_la_cible(branch, branch2, variant, stocked, manager):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-D1"
    )
    StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(30))
    services.dispatch_transfer(transfer, manager)
    assert available_quantity(branch, variant) == Decimal("70.000")
    assert available_quantity(branch2, variant) == Decimal("0.000")
    transfer.refresh_from_db()
    assert transfer.status == StockTransfer.Status.PREPARED


def test_la_reception_renseigne_la_cible_sans_toucher_la_source(branch, branch2, variant, stocked, manager):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-R1"
    )
    line = StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(30))
    services.dispatch_transfer(transfer, manager)
    services.receive_transfer(transfer, manager)
    assert available_quantity(branch2, variant) == Decimal("30.000")
    assert available_quantity(branch, variant) == Decimal("70.000")
    line.refresh_from_db()
    assert line.received_quantity == Decimal("30.000")
    transfer.refresh_from_db()
    assert transfer.status == StockTransfer.Status.RECEIVED


def test_le_double_dispatch_est_refuse_grace_au_statut(branch, branch2, variant, stocked, manager):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-ID1"
    )
    StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(10))
    services.dispatch_transfer(transfer, manager)
    with pytest.raises(BusinessRuleViolation):
        services.dispatch_transfer(transfer, manager)
    assert available_quantity(branch, variant) == Decimal("90.000")


def test_la_double_reception_est_refusee(branch, branch2, variant, stocked, manager):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-ID2"
    )
    StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(10))
    services.dispatch_transfer(transfer, manager)
    services.receive_transfer(transfer, manager)
    with pytest.raises(BusinessRuleViolation):
        services.receive_transfer(transfer, manager)
    assert available_quantity(branch2, variant) == Decimal("10.000")


def test_le_dispatch_refuse_un_stock_insuffisant(branch, branch2, variant, stocked, manager):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-OOS"
    )
    StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(200))
    with pytest.raises(OutOfStock):
        services.dispatch_transfer(transfer, manager)
    transfer.refresh_from_db()
    assert transfer.status == StockTransfer.Status.PENDING
    assert available_quantity(branch, variant) == Decimal("100.000")


def test_la_meme_branche_source_et_cible_est_refusee(manager, branch, variant):
    response = call(
        {"post": "create"},
        manager,
        {"from_branch": branch.id, "to_branch": branch.id,
         "lines": [{"variant": variant.id, "quantity": "5"}]},
    )
    assert response.status_code == 422


def test_le_transfert_entre_deux_entreprises_est_refuse(super_admin, branch, other_branch, variant):
    response = call(
        {"post": "create"},
        super_admin,
        {"from_branch": branch.id, "to_branch": other_branch.id,
         "lines": [{"variant": variant.id, "quantity": "5"}]},
    )
    assert response.status_code == 422
    assert any("entreprise" in (d.get("message") or "") for d in response.data["error"]["details"])


def test_le_caissier_sans_permission_est_refuse(cashier, branch, branch2, variant):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-CASH"
    )
    StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(5))
    response = call({"post": "do_dispatch"}, cashier, {}, pk=transfer.id)
    assert response.status_code == 403


def test_la_reference_est_unique_par_entreprise(manager, branch, branch2, variant):
    make_transfer(manager, branch, branch2, variant, reference="TR-DUP")
    response = call({"post": "create"}, manager, payload(branch, branch2, variant, reference="TR-DUP"))
    assert response.status_code == 422


def test_la_valeur_estimee_est_calculee_cote_serveur(branch, branch2, variant, stocked, manager):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-VAL"
    )
    StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(2))
    assert transfer.estimated_value == (variant.cost * Decimal(2)).quantize(Decimal("0.01"))


def _prepared_transfer(branch, branch2, variant, manager, reference="TR-PART"):
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference=reference
    )
    line = StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(30))
    services.dispatch_transfer(transfer, manager)
    return transfer, line


def _post_action(action_name, user, data, pk):
    request = factory.post(BASE, data, format="json")
    force_authenticate(request, user=user)
    view = StockTransferViewSet.as_view({"post": action_name})
    response = view(request, pk=pk)
    response.render()
    return response


def test_reception_partielle_sans_motif_est_refusee(branch, branch2, variant, stocked, manager):
    transfer, line = _prepared_transfer(branch, branch2, variant, manager)
    response = _post_action("receive", manager, {"lines": [{"line": line.id, "quantity": "20"}]}, transfer.id)
    assert response.status_code == 400, response.data
    transfer.refresh_from_db()
    line.refresh_from_db()
    assert transfer.status == StockTransfer.Status.PREPARED
    assert line.received_quantity == Decimal("0")
    assert available_quantity(branch2, variant) == Decimal("0.000")


def test_reception_partielle_motivee_enregistre_le_motif_et_l_audit(
    branch, branch2, variant, stocked, manager, django_capture_on_commit_callbacks
):
    from audit.models import AuditLog

    transfer, line = _prepared_transfer(branch, branch2, variant, manager)
    with django_capture_on_commit_callbacks(execute=True):
        response = _post_action(
            "receive",
            manager,
            {"lines": [{"line": line.id, "quantity": "20", "variance_reason": " 3 flacons cassés "}]},
            transfer.id,
        )
    assert response.status_code == 200, response.data
    transfer.refresh_from_db()
    line.refresh_from_db()
    assert transfer.status == StockTransfer.Status.RECEIVED
    assert line.received_quantity == Decimal("20.000")
    assert line.variance_reason == "3 flacons cassés"
    assert response.data["lines"][0]["variance_reason"] == "3 flacons cassés"
    assert available_quantity(branch2, variant) == Decimal("20.000")
    assert available_quantity(branch, variant) == Decimal("70.000")
    audit = AuditLog.objects.filter(action="transfer_receive", object_id=str(transfer.pk)).latest("created_at")
    assert "1 écart" in audit.reason
    assert audit.changes["lines"][0]["gap"] == "10.000"
    assert audit.changes["lines"][0]["reason"] == "3 flacons cassés"


def test_reception_partielle_avec_ligne_complete_et_ligne_manquante(branch, branch2, variant, product, manager, stocked):
    from inventory.services import initial_stock
    from products.models import ProductVariant

    other = ProductVariant.objects.create(product=product, name="Lot", sku="SKU-PART-2", price=Decimal(600), cost=Decimal(420))
    initial_stock(branch, other, Decimal("10"), created_by=manager)
    transfer = StockTransfer.objects.create(
        company=branch.company, source_branch=branch, target_branch=branch2, reference="TR-PART2"
    )
    first = StockTransferLine.objects.create(transfer=transfer, variant=variant, quantity=Decimal(10))
    second = StockTransferLine.objects.create(transfer=transfer, variant=other, quantity=Decimal(4))
    services.dispatch_transfer(transfer, manager)
    # Seule la premi?re ligne est renseign?e : la seconde est r?put?e re?ue int?gralement.
    response = _post_action("receive", manager, {"lines": [{"line": first.id, "quantity": "7", "reason": "Casse"}]}, transfer.id)
    assert response.status_code == 200, response.data
    first.refresh_from_db()
    second.refresh_from_db()
    assert first.received_quantity == Decimal("7.000") and first.variance_reason == "Casse"
    assert second.received_quantity == Decimal("4.000") and second.variance_reason == ""
    assert available_quantity(branch2, other) == Decimal("4.000")


def test_reception_superieure_a_l_expedition_est_refusee(branch, branch2, variant, stocked, manager):
    transfer, line = _prepared_transfer(branch, branch2, variant, manager, reference="TR-OVER")
    response = _post_action(
        "receive",
        manager,
        {"lines": [{"line": line.id, "quantity": "40", "variance_reason": "Erreur"}]},
        transfer.id,
    )
    assert response.status_code == 400
    assert available_quantity(branch2, variant) == Decimal("0.000")
