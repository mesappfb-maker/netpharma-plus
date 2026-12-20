"""Exports CSV serveur : la route répond du CSV même avec ``Accept: text/csv``."""

import pytest


@pytest.fixture
def client_for(login, super_admin, branch):
    return login(super_admin, branch)


@pytest.mark.django_db
@pytest.mark.parametrize(
    "url,filename",
    [
        ("/api/v1/customers/export/", "clients"),
        ("/api/v1/audit-logs/export/", "journal-audit"),
        ("/api/v1/products/export/", "produits"),
        ("/api/v1/transfers/export/", "transferts"),
        ("/api/v1/sales/export/", "ventes"),
    ],
)
def test_csv_export_accepts_text_csv(client_for, url, filename):
    response = client_for.get(url, HTTP_ACCEPT="text/csv, */*;q=0.1")
    assert response.status_code == 200, response.content[:300]
    assert response["Content-Type"].startswith("text/csv")
    assert filename in response["Content-Disposition"]
