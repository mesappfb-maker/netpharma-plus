"""Entreprises : noms uniques, cloisonnement par entreprise et regles de devise."""

from decimal import Decimal
from io import BytesIO

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image

from audit.models import AuditLog
from companies.models import Company
from core.models import Currency

pytestmark = pytest.mark.django_db


def test_deux_entreprises_ne_peuvent_pas_porter_le_meme_nom(company):
    with pytest.raises(Exception):
        Company.objects.create(name=company.name.upper())


def test_la_liste_des_entreprises_est_reservee_aux_super_admins(login, manager, branch):
    client = login(manager, branch)
    response = client.get("/api/v1/companies/")
    assert response.status_code == 403
    assert response.data["error"]["code"] == "permission_denied"


def test_un_super_admin_voit_toutes_les_entreprises(login, super_admin, branch, other_company):
    client = login(super_admin, branch)
    rows = client.get("/api/v1/companies/").data["results"]
    assert len(rows) == 2


def test_la_suppression_d_une_entreprise_larchive(login, super_admin, branch, other_company):
    client = login(super_admin, branch)
    response = client.delete(f"/api/v1/companies/{other_company.id}/")
    assert response.status_code == 204
    assert Company.objects.filter(pk=other_company.pk).exists()
    assert Company.objects.get(pk=other_company.pk).status == Company.Status.ARCHIVED


def test_un_code_de_devise_est_unique(db):
    Currency.objects.create(code="XOF", name="Franc CFA", symbol="FCFA", decimal_places=0)
    with pytest.raises(Exception):
        Currency.objects.create(code="XOF", name="Doublon", symbol="F", decimal_places=0)


def test_le_quota_de_branches_est_expose(login, super_admin, branch):
    client = login(super_admin, branch)
    data = client.get(f"/api/v1/companies/{branch.company_id}/").data
    assert data["max_branches"] == 10
    assert data["business_type_label"] == "Supermarché"


def test_le_site_internet_est_normalise_et_valide(login, super_admin, branch):
    client = login(super_admin, branch)
    response = client.patch(
        f"/api/v1/companies/{branch.company_id}/", {"website": "pharmacie-test.cd"}, format="json"
    )
    assert response.status_code == 200, response.content
    assert response.data["website"] == "https://pharmacie-test.cd"
    invalid = client.patch(
        f"/api/v1/companies/{branch.company_id}/", {"website": "pas un site"}, format="json"
    )
    assert invalid.status_code == 422, invalid.content
    assert any(detail.get("field") == "website" for detail in invalid.data["error"]["details"])


def _png_bytes() -> bytes:
    """Une vraie image : la signature seule ne suffit plus, Pillow décode le fichier entier."""
    buffer = BytesIO()
    Image.new("RGB", (4, 4), (255, 255, 255)).save(buffer, format="PNG")
    return buffer.getvalue()


PNG_BYTES = _png_bytes()


def _upload_logo(client, company_id, content, filename="logo.png", content_type="image/png"):
    return client.post(
        f"/api/v1/companies/{company_id}/logo/",
        {"logo": SimpleUploadedFile(filename, content, content_type=content_type)},
        format="multipart",
    )


def test_la_mise_a_jour_d_une_entreprise_ecrit_l_audit(login, super_admin, branch, django_capture_on_commit_callbacks):
    """Le champ updated_at (auto_now) entrait dans l'audit en datetime brut : TypeError → 500."""
    client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = client.patch(
            f"/api/v1/companies/{branch.company_id}/", {"phone": "+243 81 000 00 00"}, format="json"
        )
    assert response.status_code == 200, response.content
    assert Company.objects.get(pk=branch.company_id).phone == "+243 81 000 00 00"
    assert AuditLog.objects.filter(model_name="Company", action="update").exists()


def test_l_import_d_un_logo_png_enregistre_l_url(login, super_admin, branch, django_capture_on_commit_callbacks):
    client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = _upload_logo(client, branch.company_id, PNG_BYTES)
    assert response.status_code == 200, response.content
    logo = response.data["logo"]
    assert "/media/logos/" in logo
    assert not logo.startswith("http")
    assert Company.objects.get(pk=branch.company_id).logo == logo
    # Le chemin doit réellement servir l'image : c'est lui que la facture imprime.
    image = client.get(logo)
    assert image.status_code == 200
    assert image["Content-Type"] == "image/png"


def test_le_logo_relatif_reste_enregistrable_avec_la_fiche(login, super_admin, branch, django_capture_on_commit_callbacks):
    """Le formulaire renvoie le logo reçu : un chemin /media/ ne doit pas être refusé comme URL."""
    client = login(super_admin, branch)
    with django_capture_on_commit_callbacks(execute=True):
        logo = _upload_logo(client, branch.company_id, PNG_BYTES).data["logo"]
        response = client.patch(
            f"/api/v1/companies/{branch.company_id}/",
            {"name": branch.company.name, "logo": logo, "phone": "+243 81 111 22 33"},
            format="json",
        )
    assert response.status_code == 200, response.content
    assert response.data["logo"] == logo
    assert Company.objects.get(pk=branch.company_id).phone == "+243 81 111 22 33"


def test_l_import_refuse_un_fichier_qui_n_est_pas_une_image(login, super_admin, branch):
    client = login(super_admin, branch)
    response = _upload_logo(client, branch.company_id, b"#!/bin/sh\nrm -rf /\n")
    assert response.status_code == 400
    assert response.data["error"]["code"] == "invalid_image"


def test_l_import_refuse_une_fausse_signature_png(login, super_admin, branch):
    """Une signature correcte suivie d'octets quelconques ne doit pas être stockée comme image."""
    client = login(super_admin, branch)
    response = _upload_logo(client, branch.company_id, b"\x89PNG\r\n\x1a\n" + b"\x00" * 128)
    assert response.status_code == 400
    assert response.data["error"]["code"] == "invalid_image"


def test_l_import_refuse_un_logo_de_plus_de_2_mo(login, super_admin, branch):
    client = login(super_admin, branch)
    response = _upload_logo(client, branch.company_id, PNG_BYTES + b"\x00" * (2 * 1024 * 1024))
    assert response.status_code == 400
    assert response.data["error"]["code"] == "file_too_large"


def test_l_import_sans_fichier_est_refuse(login, super_admin, branch):
    client = login(super_admin, branch)
    response = client.post(f"/api/v1/companies/{branch.company_id}/logo/", {}, format="multipart")
    assert response.status_code == 400
    assert response.data["error"]["code"] == "missing_file"


def test_un_caissier_ne_peut_pas_importer_de_logo(login, cashier, branch):
    client = login(cashier, branch)
    response = _upload_logo(client, branch.company_id, PNG_BYTES)
    assert response.status_code == 403
