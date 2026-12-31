"""Clients : fiche, plafond de crédit appliqué côté serveur et journal de fidélité."""

import io
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework import status

from core.exceptions import BusinessRuleViolation
from customers import services
from customers.models import CreditMovement, Customer, LoyaltyEntry

pytestmark = pytest.mark.django_db


def _customer(company, **overrides):
    data = {"company": company, "name": "Awa Doumbia", "phone": "0700112233", "credit_limit": Decimal("50000")}
    data.update(overrides)
    return Customer.objects.create(**data)


def test_le_code_client_est_genere_dans_l_ordre(company):
    first = _customer(company)
    second = _customer(company, name="Kadidja Traoré", phone="0700445566")
    assert (first.code, second.code) == ("CLI-000001", "CLI-000002")


def test_la_fiche_client_porte_les_champs_comptables(login, company, manager, branch):
    client = login(manager, branch)
    payload = {
        "name": "Société Kivu SARL",
        "account_group": "ACCOUNTS RECEIVABLE",
        "sub_group": "EXPORT",
        "phone": "0700998877",
        "address": "12 avenue du Port",
        "area": "Gombe",
        "commune": "Lingwala",
        "city": "Kinshasa",
        "sales_person": "Jean Mukendi",
        "id_nat": "ID-123456",
        "rccm": "CD/KIN/RCCM/24-B-0001",
        "tax_id": "IMP-778899",
        "customer_type": "company",
        "credit_limit": "25000.00",
    }
    response = client.post("/api/v1/customers/", payload, format="json")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    body = response.data
    for key in ("account_group", "sub_group", "address", "area", "commune", "sales_person", "id_nat", "rccm", "tax_id", "customer_type"):
        assert body[key] == payload[key]
    defaults = client.post(
        "/api/v1/customers/", {"name": "Particulier sans groupe", "phone": "0700111100"}, format="json"
    )
    assert defaults.status_code == status.HTTP_201_CREATED, defaults.data
    assert defaults.data["account_group"] == "ACCOUNTS RECEIVABLE"
    assert defaults.data["sub_group"] == "LOCAL"
    assert defaults.data["customer_type"] == "individual"


def test_un_telephone_deja_pris_dans_la_meme_entreprise_est_refuse(login, company, manager, branch):
    _customer(company)
    client = login(manager, branch)
    response = client.post(
        "/api/v1/customers/", {"name": "Autre personne", "phone": "0700112233", "credit_limit": "1000.00"},
        format="json",
    )
    assert response.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    assert response.data["error"]["code"] == "validation_error"


def test_le_meme_telephone_est_autorise_dans_une_autre_entreprise(company, other_company):
    _customer(company)
    neighbour = _customer(other_company, name="Voisine", credit_limit=Decimal("0"))
    assert Customer.objects.filter(company=other_company, phone="0700112233").count() == 1
    assert neighbour.code == "CLI-000001"


def test_supprimer_un_client_larchive_sans_le_detruire(login, manager, branch, company):
    customer = _customer(company)
    client = login(manager, branch)
    assert client.delete(f"/api/v1/customers/{customer.id}/").status_code == status.HTTP_204_NO_CONTENT
    fresh = Customer.objects.get(pk=customer.pk)
    assert fresh.status == Customer.Status.ARCHIVED


def test_la_dette_ne_peut_pas_depasser_le_plafond(company, branch, manager):
    customer = _customer(company, credit_limit=Decimal("20000"))
    with pytest.raises(BusinessRuleViolation) as error:
        services.record_debt(customer, Decimal("25000"), branch=branch, created_by=manager)
    assert "Plafond de crédit dépassé" in str(error.value)
    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("0")


def test_la_dette_enregistre_le_solde_et_le_journal(company, branch, manager):
    customer = _customer(company)
    services.record_debt(customer, Decimal("12000"), branch=branch, created_by=manager, reference_id="V-1")
    services.record_debt(customer, Decimal("3000"), branch=branch, created_by=manager, reference_id="V-2")
    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("15000.00")
    assert customer.remaining_credit == Decimal("35000.00")
    rows = list(customer.credit_movements.order_by("created_at", "id").values_list("balance_after", flat=True))
    assert rows == [Decimal("12000.00"), Decimal("15000.00")]


def test_deux_envois_avec_la_meme_cle_idempotente_ne_comptent_pas_deux_fois(company, branch, manager):
    customer = _customer(company)
    services.record_debt(customer, Decimal("5000"), branch=branch, created_by=manager, idempotency_key="relais-1")
    services.record_debt(customer, Decimal("5000"), branch=branch, created_by=manager, idempotency_key="relais-1")
    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("5000.00")
    assert customer.credit_movements.count() == 1


def test_un_remboursement_exige_un_motif(company, branch, manager):
    customer = _customer(company)
    services.record_debt(customer, Decimal("4000"), branch=branch, created_by=manager)
    with pytest.raises(BusinessRuleViolation):
        services.record_repayment(customer, Decimal("4000"), branch=branch, reason="", created_by=manager)


def test_un_remboursement_ne_peut_pas_exceder_la_dette(company, branch, manager):
    customer = _customer(company)
    services.record_debt(customer, Decimal("4000"), branch=branch, created_by=manager)
    with pytest.raises(BusinessRuleViolation):
        services.record_repayment(customer, Decimal("4500"), branch=branch, reason="Trop versé", created_by=manager)
    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("4000.00")


def test_le_remboursement_diminue_la_dette(company, branch, manager):
    customer = _customer(company)
    services.record_debt(customer, Decimal("4000"), branch=branch, created_by=manager)
    movement = services.record_repayment(
        customer, Decimal("1500"), branch=branch, reason="Espèces au guichet", created_by=manager
    )
    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("2500.00")
    assert movement.amount == Decimal("-1500.00")
    assert movement.balance_after == Decimal("2500.00")


def test_un_ajustement_de_credit_sans_motif_est_refuse(company, branch, manager):
    customer = _customer(company, credit_limit=Decimal("10000"))
    with pytest.raises(BusinessRuleViolation):
        services.adjust_credit(customer, Decimal("500"), "", created_by=manager, branch=branch)


def test_un_ajustement_ne_peut_pas_passer_sous_zero(company, branch, manager):
    customer = _customer(company)
    with pytest.raises(BusinessRuleViolation):
        services.adjust_credit(customer, Decimal("-100"), "Erreur de saisie", created_by=manager, branch=branch)


def test_les_points_se_cumulent_et_se_consomment(company, branch, manager):
    customer = _customer(company)
    services.add_points(customer, 120, reason="Achat V-1", branch=branch, created_by=manager)
    entry = services.redeem_points(customer, 50, reason="Remise caisse", branch=branch, created_by=manager)
    customer.refresh_from_db()
    assert customer.loyalty_points == 70
    assert entry.balance_after == 70
    with pytest.raises(BusinessRuleViolation):
        services.redeem_points(customer, 100, reason="Trop", branch=branch, created_by=manager)


def test_le_journal_de_credit_est_immuable(company, branch, manager):
    customer = _customer(company)
    movement = services.record_debt(customer, Decimal("1000"), branch=branch, created_by=manager)
    with pytest.raises(NotImplementedError):
        movement.delete()


def test_creer_un_client_par_l_api_rattache_l_entreprise_du_gérant(login, manager, branch):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/customers/",
        {"name": "Ibrahim Sy", "phone": "0500998877", "credit_limit": "25000.00", "customer_type": "individual"},
        format="json",
    )
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["code"] == "CLI-000001"
    assert response.data["company"] == manager.branches.first().company_id
    assert response.data["remaining_credit"] == "25000.00"


def test_un_cashier_ne_peut_pas_encaisser_un_remboursement(login, manager, cashier, branch, company):
    customer = _customer(company)
    services.record_debt(customer, Decimal("6000"), branch=branch, created_by=manager)
    client = login(cashier, branch)
    response = client.post(
        "/api/v1/customers/{0}/repay/".format(customer.id), {"amount": "1000.00", "reason": "Guichet"}, format="json"
    )
    assert response.status_code == status.HTTP_403_FORBIDDEN
    assert response.data["error"]["code"] == "permission_denied"


def test_remboursement_par_l_api_et_statistiques_de_la_fiche(login, manager, branch, company):
    customer = _customer(company)
    services.record_debt(customer, Decimal("6000"), branch=branch, created_by=manager)
    client = login(manager, branch)
    response = client.post(
        f"/api/v1/customers/{customer.id}/repay/",
        {"amount": "2000.00", "reason": "Remboursement espèces", "branch": branch.id},
        format="json",
    )
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["balance_after"] == "4000.00"
    summary = client.get(f"/api/v1/customers/{customer.id}/summary/")
    assert summary.status_code == 200
    assert summary.data["available_credit"] == "46000.00"
    assert len(summary.data["credit_movements"]) == 2


def test_un_client_d_une_autre_entreprise_est_invisible(login, manager, branch, other_company):
    foreign = _customer(other_company, name="Client voisin", phone="0788000011", credit_limit=Decimal("0"))
    client = login(manager, branch)
    assert client.get(f"/api/v1/customers/{foreign.id}/").status_code == status.HTTP_404_NOT_FOUND
    ids = [row["id"] for row in client.get("/api/v1/customers/").data["results"]]
    assert foreign.id not in ids


def test_la_liste_des_debiteurs_est_triée_par_dette_decroissante(login, manager, branch, company):
    light = _customer(company, name="Petit Débiteur", phone="0700222222", credit_limit=Decimal("30000"))
    heavy = _customer(company, name="Gros Débiteur", phone="0700333333", credit_limit=Decimal("60000"))
    _customer(company, name="Client Sain", phone="0700444444")
    services.record_debt(light, Decimal("5000"), branch=branch, created_by=manager)
    services.record_debt(heavy, Decimal("40000"), branch=branch, created_by=manager)
    response = login(manager, branch).get("/api/v1/customers/debtors/")
    assert response.status_code == 200
    names = [row["name"] for row in response.data["results"]]
    assert names == ["Gros Débiteur", "Petit Débiteur"]


def test_import_csv_clients_accepte_le_point_virgule_et_relance_sans_doublon(company):
    from customers.csv_import import import_customers

    texte = (
        "name;phone;email;city;customer_type;credit_limit\n"
        "Awa Doumbia;0700112233;awa@example.com;Abidjan;particulier;50000\n"
        "Pharmacie du Plateau;0700445566;;Abidjan;société;0\n"
    )
    premier = import_customers(file_stream=io.StringIO(texte), company=company)
    assert premier["summary"] == {"created": 2, "updated": 0, "skipped": 0, "errors": 0, "categories": 0}
    assert Customer.objects.get(phone="0700112233").city == "Abidjan"
    assert Customer.objects.get(name="Pharmacie du Plateau").customer_type == "company"
    assert Customer.objects.get(name="Pharmacie du Plateau").code == "CLI-000002"

    second = import_customers(file_stream=io.StringIO(texte.replace("50000", "60000")), company=company)
    assert second["summary"]["created"] == 0
    assert second["summary"]["updated"] == 2
    assert Customer.objects.filter(phone="0700112233").count() == 1
    assert Customer.objects.get(phone="0700112233").credit_limit == Decimal("60000")


def test_import_csv_clients_ignore_le_doublon_de_telephone_dans_le_fichier(company):
    from customers.csv_import import import_customers

    texte = (
        "name,phone\n"
        "Awa Doumbia,0700112233\n"
        "Awa D.,0700112233\n"
    )
    report = import_customers(file_stream=io.StringIO(texte), company=company)
    assert report["summary"]["created"] == 1
    assert report["summary"]["skipped"] == 1
    assert report["skipped"][0]["reason"] == "Doublon dans le fichier."


def test_import_csv_clients_par_l_api(login, manager, branch, company):
    fichier = SimpleUploadedFile(
        "clients.csv",
        "name,phone,customer_type\nKadidja Traoré,0700998877,particulier\n".encode("utf-8"),
        content_type="text/csv",
    )
    response = login(manager, branch).post(
        "/api/v1/customers/import-csv/", {"file": fichier, "dry_run": "false"}, format="multipart"
    )
    assert response.status_code == status.HTTP_200_OK, response.data
    assert response.data["summary"]["created"] == 1
    assert Customer.objects.filter(name="Kadidja Traoré", company=company).exists()
