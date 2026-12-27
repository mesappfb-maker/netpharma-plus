"""Justificatifs de dépense : import photo/PDF, validation serveur et permissions."""

from decimal import Decimal
from io import BytesIO

import pytest
from django.core.files.storage import default_storage
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image
from rest_framework.test import APIClient

from cash.models import Expense

pytestmark = pytest.mark.django_db


def _png_bytes(color="red"):
    buffer = BytesIO()
    Image.new("RGB", (24, 16), color).save(buffer, format="PNG")
    return buffer.getvalue()


def _pdf_bytes():
    return b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\nstartxref\n9\n%%EOF\n"


def _upload(client, content, name="recu.png"):
    return client.post(
        "/api/v1/expenses/upload-receipt/",
        {"file": SimpleUploadedFile(name, content, content_type="application/octet-stream")},
        format="multipart",
    )


def _expense_body(branch, **overrides):
    body = {
        "branch": branch.id,
        "label": "Transport marchandises",
        "category": "transport",
        "amount": "2 500,50",
        "reason": "Livraison fournisseur",
        "payment_method": "mobile_money",
    }
    body.update(overrides)
    return body


def test_import_photo_puis_depense_avec_justificatif_local(login, manager, branch, settings):
    client = login(manager, branch)
    response = _upload(client, _png_bytes(), "photo recu.png")
    assert response.status_code == 201, response.data
    url = response.data["receipt_url"]
    assert url.startswith("/media/depenses/") and url.endswith(".png")
    relative = url.removeprefix("/media/")
    assert default_storage.exists(relative)
    stored_name = default_storage.path(relative) if hasattr(default_storage, "path") else None

    created = client.post("/api/v1/expenses/", _expense_body(branch, receipt_url=url), format="json")
    assert created.status_code == 201, created.data
    expense = Expense.objects.get(pk=created.data["id"])
    assert expense.receipt_url == url
    assert expense.amount == Decimal("2500.50")
    if stored_name:
        import os

        if os.path.exists(stored_name):
            os.remove(stored_name)


def test_import_pdf_valide_et_lien_https_acceptes(login, manager, branch):
    client = login(manager, branch)
    uploaded = _upload(client, _pdf_bytes(), "facture.pdf")
    assert uploaded.status_code == 201, uploaded.data
    assert uploaded.data["receipt_url"].endswith(".pdf")

    for receipt in (uploaded.data["receipt_url"], "https://example.com/justificatif.pdf"):
        created = client.post("/api/v1/expenses/", _expense_body(branch, receipt_url=receipt), format="json")
        assert created.status_code == 201, created.data


def test_fichiers_refuses_faux_pdf_executable_et_surdimensionnes(login, manager, branch):
    client = login(manager, branch)
    fake_pdf = _upload(client, b"MZ\x90\x00 executable renomme\n%%EOF\n", "virus.pdf")
    assert fake_pdf.status_code == 422

    exe = _upload(client, b"MZ\x90\x00" + b"\x00" * 500, "run.exe")
    assert exe.status_code == 422

    big_pdf = _upload(client, b"%PDF-1.4\n" + b"A" * (5 * 1024 * 1024) + b"\n%%EOF\n", "gros.pdf")
    assert big_pdf.status_code == 422

    big_png = _upload(client, b"\x89PNG\r\n\x1a\n" + b"B" * (2 * 1024 * 1024 + 16), "gros.png")
    assert big_png.status_code == 422


def test_depense_refuse_les_adresses_non_sures(login, manager, branch):
    client = login(manager, branch)
    for bad in ("javascript:alert(1)", "data:text/html,<script>1</script>", "/media/autre/secret.pdf", "file:///C:/x"):
        response = client.post("/api/v1/expenses/", _expense_body(branch, receipt_url=bad), format="json")
        assert response.status_code == 422, bad
        fields = [d["field"] for d in response.data["error"]["details"]]
        assert "receipt_url" in fields


def test_import_justificatif_exige_expense_manage_et_connexion(login, cashier, branch):
    anonymous = APIClient().post(
        "/api/v1/expenses/upload-receipt/",
        {"file": SimpleUploadedFile("a.png", _png_bytes())},
        format="multipart",
    )
    assert anonymous.status_code == 401
    forbidden = _upload(login(cashier, branch), _png_bytes())
    assert forbidden.status_code == 403


def test_mouvement_caisse_accepte_montant_decimal_francais(login, manager, branch, company):
    from cash.models import CashRegister, CashSession
    from cash.services import open_session

    register = CashRegister.objects.filter(branch=branch).first() or CashRegister.objects.create(
        branch=branch, company=company, name="Caisse test", code="CTEST"
    )
    open_session(register, manager, Decimal("10000"))
    session = CashSession.objects.filter(branch=branch, status="open").first()
    client = login(manager, branch)
    response = client.post(
        f"/api/v1/cash-sessions/{session.id}/entry/",
        {"amount": "1 250,50", "reason": "Apport de fonds"},
        format="json",
    )
    assert response.status_code in (200, 201), response.data
