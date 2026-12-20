"""Notifications internes : publication, portée entreprise/branche et lecture par utilisateur."""

from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework import status

from audit.models import AuditLog
from core.models import Notification, NotificationRead

pytestmark = pytest.mark.django_db


def _publish(client, **payload):
    body = {"title": "Inventaire annuel", "message": "Fermeture à 18 h.", "level": "warning", **payload}
    return client.post("/api/v1/notifications/", body, format="json")


def test_le_gerant_publie_une_notification_lue_individuellement(
    company, branch, manager, cashier, login, django_capture_on_commit_callbacks
):
    publisher = login(manager, branch)
    with django_capture_on_commit_callbacks(execute=True):
        created = _publish(publisher, branch=branch.id)
    assert created.status_code == status.HTTP_201_CREATED, created.data
    assert created.data["company"] == company.id
    assert created.data["branch"] == branch.id
    assert created.data["author"] == manager.id
    assert created.data["author_name"] == manager.full_name
    assert created.data["is_read"] is False
    notification_id = created.data["id"]
    entry = AuditLog.objects.get(action="create", model_name="Notification", object_id=str(notification_id))
    assert entry.company_id == company.id

    reader = login(cashier, branch)
    listed = reader.get("/api/v1/notifications/")
    assert listed.status_code == status.HTTP_200_OK
    assert listed.data["count"] == 1
    assert listed.data["results"][0]["title"] == "Inventaire annuel"
    assert listed.data["results"][0]["is_read"] is False

    read = reader.post(f"/api/v1/notifications/{notification_id}/read/")
    assert read.status_code == status.HTTP_200_OK, read.data
    assert read.data["is_read"] is True
    assert NotificationRead.objects.filter(notification_id=notification_id, user=cashier).exists()

    after = reader.get("/api/v1/notifications/")
    assert after.data["results"][0]["is_read"] is True
    manager_view = publisher.get("/api/v1/notifications/")
    assert manager_view.data["results"][0]["is_read"] is False

    second = _publish(
        publisher, title="Nouveaux horaires", message="Ouverture dès 7 h 30.", level="info", branch=branch.id
    )
    assert second.status_code == status.HTTP_201_CREATED
    marked = reader.post("/api/v1/notifications/read-all/")
    assert marked.status_code == status.HTTP_200_OK
    assert marked.data["marked"] == 2
    everything = reader.get("/api/v1/notifications/")
    assert all(row["is_read"] for row in everything.data["results"])


def test_un_caissier_ne_peut_pas_publier_ou_modifier_une_notification(
    branch, manager, cashier, login
):
    publisher = login(manager, branch)
    creation = _publish(publisher, branch=branch.id)
    assert creation.status_code == status.HTTP_201_CREATED
    notification_id = creation.data["id"]

    reader = login(cashier, branch)
    assert _publish(reader).status_code == status.HTTP_403_FORBIDDEN
    assert (
        reader.patch(f"/api/v1/notifications/{notification_id}/", {"title": "Piraté"}, format="json").status_code
        == status.HTTP_403_FORBIDDEN
    )
    assert reader.delete(f"/api/v1/notifications/{notification_id}/").status_code == status.HTTP_403_FORBIDDEN


def test_la_portee_d_une_notification_respecte_la_branche_et_l_entreprise(
    company, branch, branch2, manager, cashier, outsider, login
):
    publisher = login(manager, branch)
    for_branch2 = _publish(publisher, title="Réunion Cocody", branch=branch2.id)
    assert for_branch2.status_code == status.HTTP_201_CREATED, for_branch2.data
    for_all = _publish(publisher, title="Message général")
    assert for_all.data["branch"] is None

    reader = login(cashier, branch)
    titles = [row["title"] for row in reader.get("/api/v1/notifications/").data["results"]]
    assert titles == ["Message général"]

    cocody = login(manager, branch2)
    titles = [row["title"] for row in cocody.get("/api/v1/notifications/").data["results"]]
    assert titles == ["Message général", "Réunion Cocody"]

    foreign = login(outsider, outsider.default_branch)
    assert foreign.get("/api/v1/notifications/").data["count"] == 0
    assert (
        foreign.post(
            f"/api/v1/notifications/{for_all.data['id']}/read/", {}, format="json"
        ).status_code
        == status.HTTP_404_NOT_FOUND
    )
    cross = _publish(foreign, title="Intrusion", branch=branch2.id)
    assert cross.status_code == status.HTTP_400_BAD_REQUEST


def test_les_notifications_expirees_ou_desactivees_sortent_du_flux_et_la_suppression_est_auditee(
    company, branch, manager, cashier, login, django_capture_on_commit_callbacks
):
    now = timezone.now()
    expired = Notification.objects.create(
        company=company,
        branch=branch,
        title="Ancienne promotion",
        message="Terminée.",
        expires_at=now - timedelta(hours=1),
    )
    active = Notification.objects.create(company=company, branch=branch, title="Toujours visible", message="")

    reader = login(cashier, branch)
    visible = reader.get("/api/v1/notifications/")
    assert [row["id"] for row in visible.data["results"]] == [active.id]
    # Même avec ?all=1, un lecteur sans droit de gestion reste limité aux notifications valides.
    filtered = reader.get("/api/v1/notifications/?all=1")
    assert [row["id"] for row in filtered.data["results"]] == [active.id]

    publisher = login(manager, branch)
    complete = publisher.get("/api/v1/notifications/?all=1")
    assert {row["id"] for row in complete.data["results"]} == {expired.id, active.id}

    with django_capture_on_commit_callbacks(execute=True):
        patched = publisher.patch(
            f"/api/v1/notifications/{active.id}/",
            {"title": "Titre corrigé", "expires_at": (now + timedelta(days=7)).isoformat()},
            format="json",
        )
    assert patched.status_code == status.HTTP_200_OK, patched.data
    assert patched.data["title"] == "Titre corrigé"
    assert AuditLog.objects.filter(action="update", model_name="Notification", object_id=str(active.id)).exists()

    with django_capture_on_commit_callbacks(execute=True):
        deleted = publisher.delete(f"/api/v1/notifications/{active.id}/")
    assert deleted.status_code == status.HTTP_204_NO_CONTENT
    assert Notification.objects.get(pk=active.id).is_active is False
    assert AuditLog.objects.filter(action="update", model_name="Notification", object_id=str(active.id)).count() == 2
    assert [row["id"] for row in reader.get("/api/v1/notifications/").data["results"]] == []


def test_une_notification_invalide_est_refusee(branch, manager, login):
    publisher = login(manager, branch)
    missing = publisher.post("/api/v1/notifications/", {"title": "   "}, format="json")
    assert missing.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    past = _publish(publisher, expires_at=(timezone.now() - timedelta(minutes=5)).isoformat())
    assert past.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
