"""Médias privés : ni /media/ direct, ni racine WhiteNoise, ni API sans droit."""

import uuid

import pytest
from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from rest_framework.test import APIClient

pytestmark = pytest.mark.django_db


def test_justificatif_prive_uniquement_par_api_authentifiee(
    client, login, manager, cashier, branch, settings, tmp_path
):
    settings.MEDIA_ROOT = tmp_path
    name = f"depenses/{uuid.uuid4().hex}.png"
    default_storage.save(name, ContentFile(b"\x89PNG\r\n\x1a\n"))
    url = f"/media/{name}"

    # Ni la route /media/ ni l'ancienne racine WhiteNoise ne doivent livrer la pièce.
    assert client.get(url).status_code == 404
    assert client.get(f"/{name}").status_code == 404

    # API protégée : anonyme refusé, caissier sans droit refusé, manager autorisé.
    assert APIClient().get("/api/v1/expenses/receipt/", {"url": url}).status_code in (401, 403)
    assert login(cashier, branch).get("/api/v1/expenses/receipt/", {"url": url}).status_code == 403
    response = login(manager, branch).get("/api/v1/expenses/receipt/", {"url": url})
    assert response.status_code == 200
    assert response["Content-Type"].startswith("image/png")
    assert response["Cache-Control"] == "private, no-store"


def test_justificatif_refuse_un_chemin_hors_depenses(login, manager, branch):
    response = login(manager, branch).get(
        "/api/v1/expenses/receipt/", {"url": "/media/produits/documents/../secret.png"}
    )
    assert response.status_code == 404
