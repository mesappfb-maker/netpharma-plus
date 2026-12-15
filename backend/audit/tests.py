"""Journal d'audit : tracabilite en addition, lecture filtreee et suppression interdite."""

import pytest

from audit.models import AuditLog
from audit.services import record_audit

pytestmark = pytest.mark.django_db


def test_une_entree_est_ecrite_apres_validation_du_transaction(django_capture_on_commit_callbacks, company, manager):
    with django_capture_on_commit_callbacks(execute=True):
        record_audit(
            action="update",
            user=manager,
            company=company,
            model_name="Product",
            object_id=12,
            reason="Création d'une variante",
            changes={"price": 1000},
        )
    entry = AuditLog.objects.get()
    assert entry.user_label == manager.email
    assert entry.changes == {"price": 1000}
    assert entry.created_at is not None


def test_une_transaction_annulee_ne_jamais_enregistree(django_capture_on_commit_callbacks, company, manager):
    with django_capture_on_commit_callbacks(execute=False):
        record_audit(action="delete", user=manager, company=company, model_name="Product", object_id=1)
    assert AuditLog.objects.count() == 0


def test_le_journal_enregistre_les_echecs_de_conexion(
    django_capture_on_commit_callbacks, client, cashier
):
    with django_capture_on_commit_callbacks(execute=True):
        client.post("/api/v1/auth/login/", {"identifier": cashier.email, "password": "invalide"}, format="json")
    assert AuditLog.objects.filter(action="login_failed").exists()


def test_les_ecritures_du_journal_sont_interdites(login, manager, branch, company):
    client = login(manager, branch)
    entry = AuditLog.objects.first()
    assert client.post("/api/v1/audit-logs/", {"action": "delete"}, format="json").status_code == 405
    if entry:
        assert client.delete(f"/api/v1/audit-logs/{entry.id}/").status_code == 405


def test_un_caissier_ne_peut_pas_consulter_le_journal(login, cashier, branch, company, manager):
    client = login(cashier, branch)
    assert client.get("/api/v1/audit-logs/").status_code == 403


def test_un_manager_ne_voit_que_le_perimetre_de_son_entreprise(
    django_capture_on_commit_callbacks, login, manager, branch, company, other_company
):
    with django_capture_on_commit_callbacks(execute=True):
        record_audit(action="update", user=manager, company=company, model_name="Product", object_id=1)
        record_audit(action="update", user=manager, company=other_company, model_name="Product", object_id=2)
    client = login(manager, branch)
    visible = client.get("/api/v1/audit-logs/").data["results"]
    assert {row["company"] for row in visible} == {company.id}


def test_le_journal_est_inalterable_meme_en_python(company, manager):
    """Une fois écrite, une entrée ne se modifie ni ne se supprime — même hors API."""
    from audit.models import AuditLogImmutable

    entry = AuditLog.objects.create(
        action="update", company=company, user=manager, model_name="Product", object_id="1", reason="Prix"
    )
    entry.reason = "falsifié"
    with pytest.raises(AuditLogImmutable):
        entry.save()
    with pytest.raises(AuditLogImmutable):
        entry.delete()
    with pytest.raises(AuditLogImmutable):
        AuditLog.objects.filter(pk=entry.pk).update(reason="falsifié")
    with pytest.raises(AuditLogImmutable):
        AuditLog.objects.filter(pk=entry.pk).delete()
    entry.refresh_from_db()
    assert entry.reason == "Prix"
    assert AuditLog.objects.filter(pk=entry.pk).exists()
