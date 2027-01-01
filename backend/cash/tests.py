"""Caisse : ouverture, mouvements, dépenses et clôture avec écart justifié."""

from decimal import Decimal

import pytest

from cash.models import CashKind, CashMovement, CashRegister, CashSession, Expense
from cash.services import (
    close_session,
    open_session,
    record_entry,
    record_exit,
    record_sale_cash,
    register_expense,
)
from core.exceptions import BusinessRuleViolation

pytestmark = pytest.mark.django_db


@pytest.fixture
def register(branch, company, currency):
    return CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="C1")


def _session(register, manager):
    return open_session(register, manager, Decimal("50000"))


def test_ouverture_enregistre_le_fond_de_caisse(register, manager):
    session = _session(register, manager)
    assert session.expected_fund == Decimal("50000.00")
    assert session.movements.get().kind == CashKind.OPENING


def test_on_ne_peut_pas_ouvrir_deux_seances_sur_le_meme_registre(register, manager):
    _session(register, manager)
    with pytest.raises(BusinessRuleViolation):
        _session(register, manager)


def test_les_entrees_et_sorties_suivent_le_solde(register, manager):
    session = _session(register, manager)
    record_entry(session, manager, Decimal("10000"), "Versement gérant")
    record_exit(session, manager, Decimal("2500"), "Acompte livreur")
    session.refresh_from_db()
    assert session.expected_fund == Decimal("57500.00")
    assert list(session.movements.order_by("created_at", "id").values_list("balance_after", flat=True)) == [
        Decimal("50000.00"),
        Decimal("60000.00"),
        Decimal("57500.00"),
    ]


def test_un_fonds_negatif_est_refuse(register, manager):
    session = _session(register, manager)
    with pytest.raises(BusinessRuleViolation):
        record_exit(session, manager, Decimal("99999"), "Trop gros")
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50000.00")


def test_cloture_conforme_sans_ecart(register, manager):
    session = _session(register, manager)
    record_entry(session, manager, Decimal("5000"), "Vente espèces")
    closed = close_session(session, manager, Decimal("55000"))
    assert closed.status == CashSession.Status.CLOSED
    assert closed.difference == Decimal("0.00")


def test_ecart_de_cloture_exige_un_motif(register, manager):
    session = _session(register, manager)
    with pytest.raises(BusinessRuleViolation, match="motif"):
        close_session(session, manager, Decimal("49000"))
    closed = close_session(session, manager, Decimal("49000"), "Pièce de 1000 manquante au comptage")
    assert closed.difference == Decimal("-1000.00")
    assert closed.closing_reason == "Pièce de 1000 manquante au comptage"


def test_aucun_mouvement_apres_cloture(register, manager):
    session = _session(register, manager)
    close_session(session, manager, Decimal("50000"))
    with pytest.raises(BusinessRuleViolation):
        record_entry(session, manager, Decimal("1000"), "Trop tard")


def test_une_depense_en_especes_sor_de_la_caisse(register, manager, company, branch):
    session = _session(register, manager)
    expense = Expense(
        company=company,
        branch=branch,
        label="Carburant",
        amount=Decimal("3000"),
        reason="Livraison du matin",
        payment_method=Expense.Method.CASH,
        created_by=manager,
    )
    register_expense(expense)
    session.refresh_from_db()
    assert expense.session_id == session.id
    assert session.expected_fund == Decimal("47000.00")
    assert session.movements.filter(kind=CashKind.EXPENSE).exists()


def test_une_depense_especes_sans_caisse_ouverte_est_refusee(company, branch, manager):
    expense = Expense(
        company=company,
        branch=branch,
        label="Café",
        amount=Decimal("1500"),
        reason="Réunion",
        payment_method=Expense.Method.CASH,
        created_by=manager,
    )
    with pytest.raises(BusinessRuleViolation):
        register_expense(expense)


def test_la_cloture_est_refusee_au_del_du_perimetre(login, manager, register, other_branch):
    foreign_register = CashRegister.objects.create(
        company=other_branch.company, branch=other_branch, name="Caisse voisine", code="C9"
    )
    client = login(manager, register.branch)
    response = client.post(f"/api/v1/cash-sessions/{_session(foreign_register, manager).id}/close/",
                           {"physical_fund": "1000.00"}, format="json")
    assert response.status_code == 404


def test_l_api_ouvre_et_cloture_la_caisse(login, manager, register):
    client = login(manager, register.branch)
    opened = client.post(
        "/api/v1/cash-sessions/open/", {"register": register.id, "opening_fund": "25000.00"}, format="json"
    )
    assert opened.status_code == 201, opened.data
    session_id = opened.data["id"]
    current = client.get("/api/v1/cash-sessions/current/")
    assert current.status_code == 200
    assert current.data["session"]["id"] == session_id
    closed = client.post(
        f"/api/v1/cash-sessions/{session_id}/close/", {"physical_fund": "25000.00"}, format="json"
    )
    assert closed.status_code == 200
    assert closed.data["status"] == "closed"


def test_un_mouvement_sans_motif_est_refuse_par_l_api(login, manager, register):
    client = login(manager, register.branch)
    session = client.post(
        "/api/v1/cash-sessions/open/", {"register": register.id, "opening_fund": "1000.00"}, format="json"
    ).data["id"]
    response = client.post(f"/api/v1/cash-sessions/{session}/entry/", {"amount": "500.00", "reason": "  "}, format="json")
    assert response.status_code == 422


def test_une_cloture_sans_motif_d_ecart_est_refusee_par_l_api(login, manager, register):
    client = login(manager, register.branch)
    session = client.post(
        "/api/v1/cash-sessions/open/", {"register": register.id, "opening_fund": "1000.00"}, format="json"
    ).data["id"]
    response = client.post(f"/api/v1/cash-sessions/{session}/close/", {"physical_fund": "900.00"}, format="json")
    assert response.status_code == 400


def test_un_caissier_ne_peut_pas_creer_un_registre(login, cashier, register):
    """Le caissier ouvre sa caisse, mais le matériel et le fond restent la main du gérant."""
    client = login(cashier, register.branch)
    created = client.post(
        "/api/v1/cash-registers/", {"branch": register.branch_id, "name": "C2", "code": "C2"}, format="json"
    )
    assert created.status_code == 403
    assert not CashRegister.objects.filter(code="C2").exists()


def test_la_suppression_d_un_registre_larchive(login, manager, register):
    client = login(manager, register.branch)
    assert client.delete(f"/api/v1/cash-registers/{register.id}/").status_code == 204
    register.refresh_from_db()
    assert register.status == CashRegister.Status.ARCHIVED


def test_la_liste_des_depenses_se_serialise(login, manager, register, company, branch):
    """Le point d'entrée de l'écran Caisse : toute colonne affichée doit sortir du sérialiseur."""
    Expense.objects.create(
        company=company,
        branch=branch,
        label="Carburant",
        category="transport",
        amount=Decimal("3000"),
        reason="Livraison du matin",
        payment_method=Expense.Method.CASH,
        created_by=manager,
    )
    api = login(manager, branch)
    response = api.get("/api/v1/expenses/", {"branch": branch.id, "ordering": "-created_at"})
    assert response.status_code == 200, response.data
    row = response.data["results"][0]
    assert (row["label"], row["category"], row["amount"]) == ("Carburant", "transport", "3000.00")


# -- caisse du jour : le caissier démarre et termine sa journée sans attendre le gérant --------


def test_le_fond_d_ouverture_est_ecrit_sur_le_registre(login, manager, register):
    client = login(manager, register.branch)
    response = client.patch(
        f"/api/v1/cash-registers/{register.id}/", {"opening_float": "30000.00"}, format="json"
    )
    assert response.status_code == 200, response.data
    register.refresh_from_db()
    assert register.opening_float == Decimal("30000.00")


def test_le_caissier_ne_peut_pas_regler_le_fond_d_un_tiroir(login, cashier, register):
    client = login(cashier, register.branch)
    response = client.patch(
        f"/api/v1/cash-registers/{register.id}/", {"opening_float": "1.00"}, format="json"
    )
    assert response.status_code == 403
    register.refresh_from_db()
    assert register.opening_float == Decimal("0")


def test_le_caissier_ouvre_sa_caisse_avec_le_fond_du_gerant(login, cashier, register):
    """Arrivé avant son patron, il démarre : le montant soumis est ignoré, seul le registre décide."""
    register.opening_float = Decimal("25000")
    register.save(update_fields=["opening_float"])
    client = login(cashier, register.branch)
    opened = client.post(
        "/api/v1/cash-sessions/open/",
        {"register": register.id, "opening_fund": "999999.00"},
        format="json",
    )
    assert opened.status_code == 201, opened.data
    assert opened.data["opening_fund"] == "25000.00"
    session = CashSession.objects.get(pk=opened.data["id"])
    assert session.opened_by_id == cashier.id
    current = client.get("/api/v1/cash-sessions/current/")
    assert current.status_code == 200, current.data
    assert current.data["session"]["id"] == session.id


def test_sans_fond_fixe_la_caisse_du_jour_demarre_quand_meme(login, cashier, register):
    """Le gérant n'a pas réglé le tiroir : mieux vaut une caisse à zéro qu'une boutique fermée."""
    client = login(cashier, register.branch)
    opened = client.post("/api/v1/cash-sessions/open/", {"register": register.id}, format="json")
    assert opened.status_code == 201, opened.data
    assert opened.data["opening_fund"] == "0.00"
    assert opened.data["expected_fund"] is None, "le caissier clôture à l'aveugle : pas de fond attendu"
    assert not CashMovement.objects.filter(session_id=opened.data["id"], kind=CashKind.OPENING).exists()


def test_une_seance_du_caissier_encaisse_des_especes(register, cashier):
    """Le fond de caisse du jour doit absorber une vente espèces : c'est tout l'enjeu du matin."""
    session = open_session(register, cashier, register.opening_float)
    rows = record_sale_cash(session, cashier, Decimal("5000"), Decimal("1000"), 42)
    session.refresh_from_db()
    assert len(rows) == 2
    assert session.expected_fund == Decimal("4000.00")


def test_le_caissier_ne_fait_ni_entree_ni_sortie_de_caisse(login, cashier, register):
    client = login(cashier, register.branch)
    session_id = client.post("/api/v1/cash-sessions/open/", {"register": register.id}, format="json").data["id"]
    for path in ("entry", "exit"):
        refused = client.post(
            f"/api/v1/cash-sessions/{session_id}/{path}/", {"amount": "5000.00", "reason": "Appoint"}, format="json"
        )
        assert refused.status_code == 403, path
    session = CashSession.objects.get(pk=session_id)
    assert session.expected_fund == Decimal("0")


def test_le_caissier_clot_sa_seance_pas_celle_du_gerant(login, cashier, manager, register, company, branch):
    seance_gerant = open_session(register, manager, Decimal("10000"))
    second = CashRegister.objects.create(
        company=company, branch=branch, name="Caisse 2", code="C2", opening_float=Decimal("5000")
    )
    client = login(cashier, branch)
    refused = client.post(
        f"/api/v1/cash-sessions/{seance_gerant.id}/close/", {"physical_fund": "10000.00"}, format="json"
    )
    assert refused.status_code == 403
    assert refused.data["error"]["message"].startswith("Vous ne pouvez clôturer que la caisse")
    mine = client.post("/api/v1/cash-sessions/open/", {"register": second.id}, format="json")
    assert mine.status_code == 201, mine.data
    closed = client.post(
        f"/api/v1/cash-sessions/{mine.data['id']}/close/",
        {"physical_fund": "4800.00", "reason": "Pièce de 200 manquée au comptage"},
        format="json",
    )
    assert closed.status_code == 200, closed.data
    assert closed.data["difference"] is None, "le caissier ne voit pas l'écart : clôture à l'aveugle"
    assert closed.data["expected_fund"] is None
    assert closed.data["closed_by_name"] == cashier.full_name
    # Le gérant, lui, voit l'écart et le rapport complet de la séance.
    manager_client = login(manager, branch)
    detail = manager_client.get(f"/api/v1/cash-sessions/{mine.data['id']}/").data
    assert detail["difference"] == "-200.00"
    assert detail["expected_fund"] == "5000.00"
    report = manager_client.get(f"/api/v1/cash-sessions/{mine.data['id']}/report/")
    assert report.status_code == 200, report.data
    assert login(cashier, branch).get(f"/api/v1/cash-sessions/{mine.data['id']}/report/").status_code == 403


def test_le_caissier_ne_voit_ni_les_seances_ni_les_mouvements_du_gerant(
    login, manager, cashier, register, company, branch
):
    manager_session = open_session(register, manager, Decimal("10000"))
    record_sale_cash(manager_session, manager, Decimal("5000"), Decimal("0"), 99)
    second = CashRegister.objects.create(
        company=company, branch=branch, name="Caisse 2", code="C2", opening_float=Decimal("5000")
    )
    cashier_client = login(cashier, branch)
    assert cashier_client.get("/api/v1/cash-sessions/").data["results"] == []
    assert cashier_client.get("/api/v1/cash-sessions/current/").data["session"] is None
    assert cashier_client.get("/api/v1/cash-movements/").data["results"] == []
    assert cashier_client.get("/api/v1/expenses/").status_code == 403
    mine = cashier_client.post("/api/v1/cash-sessions/open/", {"register": second.id}, format="json")
    assert mine.status_code == 201, mine.data
    listed = cashier_client.get("/api/v1/cash-sessions/").data["results"]
    assert [row["id"] for row in listed] == [mine.data["id"]]
    current = cashier_client.get("/api/v1/cash-sessions/current/").data
    assert current["session"]["id"] == mine.data["id"]
    assert current["session"]["expected_fund"] is None
    assert current["session"]["cash_sales"] is None
    assert all(row["amount"] is None and row["balance_after"] is None for row in current["movements"])
    assert cashier_client.get(f"/api/v1/cash-sessions/{mine.data['id']}/report/").status_code == 403
    manager_client = login(manager, branch)
    manager_rows = manager_client.get("/api/v1/cash-sessions/").data["results"]
    assert {row["id"] for row in manager_rows} == {manager_session.id, mine.data["id"]}
    assert all(row["expected_fund"] is not None for row in manager_rows)


def test_sans_droit_de_seance_le_caissier_ne_peut_pas_ouvrir(login, company, branch, register):
    """Un rôle coché à la main sans `cash.shift` : la caisse du jour reste fermée, c'est voulu."""
    from accounts.models import Role, User, UserRole

    limited = User.objects.create_user(email="limite@soleil.ci", password="Pass#2026-test", full_name="Limite")
    limited.branches.add(branch)
    role = Role.objects.create(
        company=company, name="Caissier bridé", slug="caissier-bride", permissions=["cash.view", "sale.create"]
    )
    UserRole.objects.create(user=limited, role=role)
    from rest_framework.test import APIClient

    client = APIClient()
    token = client.post("/api/v1/auth/login/", {"identifier": limited.email, "password": "Pass#2026-test"}, format="json")
    assert token.status_code == 200, token.data
    client.credentials(
        HTTP_AUTHORIZATION=f"Bearer {token.data['access']}", HTTP_X_BRANCH_ID=str(branch.id)
    )
    denied = client.post("/api/v1/cash-sessions/open/", {"register": register.id}, format="json")
    assert denied.status_code == 403
    allowed = client.get("/api/v1/cash-sessions/current/")
    assert allowed.status_code == 200, allowed.data


# -- réglage des tiroirs depuis l'écran Caisse ---------------------------------------------------


def test_le_gerant_cree_un_tiroir_depuis_l_ecran_caisse(login, manager, branch, company):
    """Le gérant n'a plus à chercher « Paramètres » : la caisse déclare elle-même son matériel."""
    client = login(manager, branch)
    created = client.post(
        "/api/v1/cash-registers/",
        {"branch": branch.id, "name": "Caisse comptoir", "code": "C9", "device_label": "TP-09", "opening_float": "18000"},
        format="json",
    )
    assert created.status_code == 201, created.data
    assert created.data["opening_float"] == "18000.00"
    tiroir = CashRegister.objects.get(pk=created.data["id"])
    assert (tiroir.company, tiroir.branch) == (company, branch)
    assert tiroir.open_session is None


def test_deux_tiroirs_ne_portent_pas_le_meme_code(login, manager, register):
    """Un code en double casserait la base : l'erreur doit sortir sous le champ, pas en 409 opaque."""
    client = login(manager, register.branch)
    clash = client.post(
        "/api/v1/cash-registers/",
        {"branch": register.branch_id, "name": "Caisse doublon", "code": "c1", "opening_float": "0"},
        format="json",
    )
    assert clash.status_code == 422, clash.data
    detail = clash.data["error"]["details"][0]
    assert detail["field"] == "code"
    assert "déjà porté" in detail["message"]
    assert not CashRegister.objects.filter(name="Caisse doublon").exists()


def test_cloture_a_l_aveugle_accepte_un_ecart_sans_en_reveler_le_montant(
    django_capture_on_commit_callbacks, login, cashier, register, branch
):
    """Le caissier ne connaît pas le fond attendu : un écart ne doit ni bloquer ni se deviner."""
    from audit.models import AuditLog

    client = login(cashier, branch)
    opened = client.post("/api/v1/cash-sessions/open/", {"register": register.id}, format="json")
    if opened.status_code == 201:
        session_id = opened.data["id"]
    else:
        session_id = client.get("/api/v1/cash-sessions/current/").data["session"]["id"]
    record_sale_cash(CashSession.objects.get(pk=session_id), cashier, Decimal("3000"), Decimal("0"), 77)
    with django_capture_on_commit_callbacks(execute=True):
        closed = client.post(
            f"/api/v1/cash-sessions/{session_id}/close/", {"physical_fund": "4700.00"}, format="json"
        )
    assert closed.status_code == 200, closed.data
    assert closed.data["difference"] is None
    assert closed.data["expected_fund"] is None
    session = CashSession.objects.get(pk=session_id)
    assert session.expected_fund == Decimal("3000.00")
    assert session.difference == Decimal("1700.00")
    assert session.closing_reason == "Écart constaté à la clôture à l'aveugle"
    entry = AuditLog.objects.filter(action="cash_close", object_id=str(session_id)).latest("created_at")
    assert entry.changes["difference"] == "1700.00"
    assert entry.user_id == cashier.id


def test_ouverture_directe_cree_le_tiroir_manquant(login, cashier, branch):
    """Une branche sans tiroir ne bloque pas la caisse : l'ouverture directe en crée un."""
    client = login(cashier, branch)
    assert not CashRegister.objects.filter(branch=branch).exists()
    opened = client.post("/api/v1/cash-sessions/open/", {"branch": branch.id}, format="json")
    assert opened.status_code == 201, opened.data
    register = CashRegister.objects.get(branch=branch)
    assert register.name == "Caisse 1"
    assert register.opening_float == Decimal("0")
    current = client.get("/api/v1/cash-sessions/current/").data
    assert current["session"]["id"] == opened.data["id"]
    assert current["session"]["register"] == register.id


def test_ouverture_directe_cree_un_tiroir_si_tous_sont_occupes(login, manager, cashier, register, branch):
    """Tous les tiroirs déjà ouverts : le caissier obtient aussitôt un tiroir libre à son nom."""
    open_session(register, manager, register.opening_float)
    client = login(cashier, branch)
    opened = client.post("/api/v1/cash-sessions/open/", {"branch": branch.id}, format="json")
    assert opened.status_code == 201, opened.data
    assert opened.data["register"] != register.id
    assert opened.data["opened_by"] == cashier.id
    assert CashRegister.objects.filter(branch=branch).count() == 2
