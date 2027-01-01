"""Non-régression des correctifs constatés en caisse (droits d'action, crédit, dépenses, sortie)."""

from decimal import Decimal

import pytest

from cash.models import CashKind, CashMovement, CashRegister, CashSession, Expense
from customers.models import Customer
from customers import services as customer_services
from inventory.models import Stock
from products.models import Product
from products.services import ensure_default_variant


@pytest.fixture
def register(company, branch):
    return CashRegister.objects.create(
        company=company,
        branch=branch,
        name="Caisse principale",
        code="CAI-TEST",
        opening_float=Decimal("25000.00"),
    )


def _open_session(register, user, fund=Decimal("25000.00")):
    return CashSession.objects.create(
        company=register.company,
        branch=register.branch,
        register=register,
        opening_fund=fund,
        expected_fund=fund,
        opened_by=user,
    )


def _product_sans_tva(company, currency, price=Decimal("10000")):
    item = Product.objects.create(
        company=company,
        name="Paracétamol test sans TVA",
        type="simple",
        base_unit="boite",
        sale_price=price,
        cost_price=Decimal("7000"),
        currency=currency,
    )
    ensure_default_variant(item)
    item.refresh_from_db()
    return item, item.variants.first()


def test_caissier_ouvre_et_cloture_sa_propre_caisse(login, cashier, branch, register):
    client = login(cashier, branch)
    opened = client.post("/api/v1/cash-sessions/open/", {"register": register.id}, format="json")
    assert opened.status_code == 201, opened.content
    sid = opened.data["id"]

    closed = client.post(f"/api/v1/cash-sessions/{sid}/close/", {"physical_fund": "25000"}, format="json")
    assert closed.status_code == 200, closed.content
    assert CashSession.objects.get(pk=sid).status == CashSession.Status.CLOSED


def test_ajustement_stock_fonctionne_pour_admin_et_reste_ferme_aux_autres(login, super_admin, manager, cashier, branch, variant):
    body = {"variant": variant.id, "quantity": "10", "mode": "delta", "reason": "Entrée comptoir", "branch": branch.id}
    before = Stock.objects.filter(branch=branch, variant=variant).first()
    before_qty = before.quantity if before else Decimal("0")

    ok = login(super_admin, branch).post("/api/v1/stocks/adjust/", body, format="json")
    assert ok.status_code == 201, ok.content
    assert Stock.objects.get(branch=branch, variant=variant).quantity == before_qty + Decimal("10")

    assert login(cashier, branch).post("/api/v1/stocks/adjust/", body, format="json").status_code == 403
    assert login(manager, branch).post("/api/v1/stocks/adjust/", body, format="json").status_code == 403


def test_caissier_ne_peut_pas_valider_un_inventaire_mais_admin_si(login, cashier, super_admin, branch, variant, stocked):
    client = login(cashier, branch)
    created = client.post("/api/v1/stock-counts/", {"branch": branch.id, "note": "Comptage rayon A"}, format="json")
    assert created.status_code == 201, created.content
    cid = created.data["id"]
    line = client.post(
        f"/api/v1/stock-counts/{cid}/lines/",
        {"variant": variant.id, "counted_quantity": "999"},
        format="json",
    )
    assert line.status_code == 201, line.content

    refus = client.post(f"/api/v1/stock-counts/{cid}/validate/", {}, format="json")
    assert refus.status_code == 403, refus.content
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100")

    ok = login(super_admin, branch).post(f"/api/v1/stock-counts/{cid}/validate/", {}, format="json")
    assert ok.status_code == 200, ok.content
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("999")


def test_notifications_marquer_lues_accessibles_a_tout_compte_actif(login, cashier, branch):
    client = login(cashier, branch)
    resp = client.post("/api/v1/notifications/read-all/", {}, format="json")
    assert resp.status_code == 200, resp.content
    missing = client.post("/api/v1/notifications/999999/read/", {}, format="json")
    assert missing.status_code == 404, missing.content


def test_vente_mixte_et_credit_paid_total_reste_du_et_encaisse_mensuel(login, cashier, branch, company, currency):
    item, var = _product_sans_tva(company, currency, Decimal("10000"))
    Stock.objects.create(company=company, branch=branch, variant=var, quantity=Decimal("50"))
    customer = Customer.objects.create(
        company=company,
        name="Compte crédit test",
        code="CLI-CR1",
        credit_limit=Decimal("500000"),
        currency=currency,
    )
    session = _open_session(CashRegister.objects.create(
        company=company, branch=branch, name="Caisse crédit", code="CAI-CR", opening_float=Decimal("0")
    ), cashier, fund=Decimal("0"))
    client = login(cashier, branch)

    mixte = client.post(
        "/api/v1/sales/",
        {
            "branch": branch.id,
            "register": session.register_id,
            "session": session.id,
            "customer": customer.id,
            "lines": [{"variant": var.id, "quantity": "1"}],
            "payments": [
                {"method": "cash", "amount": "4000", "tendered": "4000"},
                {"method": "credit", "amount": "6000"},
            ],
        },
        format="json",
    )
    assert mixte.status_code == 201, mixte.content
    from sales.models import Sale

    s1 = Sale.objects.get(pk=mixte.data["id"])
    assert s1.grand_total == Decimal("10000.00")
    assert s1.credit_amount == Decimal("6000.00")
    assert s1.paid_total == Decimal("4000.00"), f"paid_total={s1.paid_total} au lieu de 4000 (encaissé hors crédit)"

    pur = client.post(
        "/api/v1/sales/",
        {
            "branch": branch.id,
            "register": session.register_id,
            "session": session.id,
            "customer": customer.id,
            "lines": [{"variant": var.id, "quantity": "1"}],
            "payments": [{"method": "credit", "amount": "10000"}],
        },
        format="json",
    )
    assert pur.status_code == 201, pur.content
    s2 = Sale.objects.get(pk=pur.data["id"])
    assert s2.paid_total == Decimal("0.00"), f"paid_total={s2.paid_total} au lieu de 0"
    assert s2.credit_amount == Decimal("10000.00")

    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("16000.00")
    assert item.variants.first().stocks.get(branch=branch).quantity >= 0


def test_depense_utilise_la_session_explicitement_choisie(login, manager, company, branch):
    r1 = CashRegister.objects.create(company=company, branch=branch, name="Tiroir A", code="CAI-A", opening_float=Decimal("0"))
    r2 = CashRegister.objects.create(company=company, branch=branch, name="Tiroir B", code="CAI-B", opening_float=Decimal("0"))
    s_a = _open_session(r1, manager, fund=Decimal("50000"))
    s_b = _open_session(r2, manager, fund=Decimal("80000"))
    CashSession.objects.filter(pk=s_a.pk).update(opened_at=CashSession.objects.get(pk=s_a.pk).opened_at)

    client = login(manager, branch)
    resp = client.post(
        "/api/v1/expenses/",
        {
            "branch": branch.id,
            "session": s_a.id,
            "label": "Carburant groupe",
            "category": "transport",
            "amount": "5000",
            "reason": "Livraison matin",
            "payment_method": "cash",
        },
        format="json",
    )
    assert resp.status_code == 201, resp.content
    dep = Expense.objects.get(pk=resp.data["id"])
    assert dep.session_id == s_a.id, f"Dépense imputée à {dep.session_id} au lieu de {s_a.id}"
    assert CashMovement.objects.filter(session_id=s_a.id, kind=CashKind.EXPENSE, amount=Decimal("-5000.00")).exists()
    assert not CashMovement.objects.filter(session_id=s_b.id, kind=CashKind.EXPENSE).exists()

    # Une séance d'une autre branche doit être refusée proprement (422), jamais enregistrée.
    from branches.models import Branch
    b2 = Branch.objects.create(company=company, name="Autre branche", code="AUT9", currency=branch.currency)
    r3 = CashRegister.objects.create(company=company, branch=b2, name="Tiroir C", code="CAI-C", opening_float=Decimal("0"))
    s_c = _open_session(r3, manager, fund=Decimal("1000"))
    hors = client.post(
        "/api/v1/expenses/",
        {
            "branch": branch.id,
            "session": s_c.id,
            "label": "Faux rattachement",
            "amount": "500",
            "reason": "Test cohérence",
            "payment_method": "cash",
        },
        format="json",
    )
    assert hors.status_code == 422, hors.content


def test_remboursement_credit_en_especes_entre_en_caisse_et_non_double(login, manager, company, branch, currency):
    session = _open_session(CashRegister.objects.create(
        company=company, branch=branch, name="Caisse remb", code="CAI-RM", opening_float=Decimal("10000")
    ), manager, fund=Decimal("10000"))
    customer = Customer.objects.create(
        company=company, name="Débiteur test", code="CLI-D1", credit_limit=Decimal("100000"), currency=currency
    )
    customer_services.record_debt(customer, Decimal("20000"), branch=branch, created_by=manager)

    client = login(manager, branch)
    body = {
        "amount": "5000",
        "reason": "Remboursement espèces guichet",
        "branch": branch.id,
        "payment_method": "cash",
        "session": session.id,
        "idempotency_key": "repay-test-0001",
    }
    first = client.post(f"/api/v1/customers/{customer.id}/repay/", body, format="json")
    assert first.status_code == 201, first.content
    second = client.post(f"/api/v1/customers/{customer.id}/repay/", body, format="json")
    assert second.status_code in (200, 201), second.content

    rows = CashMovement.objects.filter(
        session=session, kind=CashKind.ENTRY, reference_id=str(first.data["id"])
    )
    assert rows.count() == 1, f"Mouvements de caisse créés : {rows.count()} (attendu 1)"
    assert rows.first().amount == Decimal("5000.00")

    # Mobile Money : la dette baisse mais le tiroir espèces ne bouge pas.
    mm = client.post(
        f"/api/v1/customers/{customer.id}/repay/",
        {"amount": "3000", "reason": "M-Pesa reçu", "branch": branch.id, "payment_method": "mobile_money"},
        format="json",
    )
    assert mm.status_code == 201, mm.content
    assert CashMovement.objects.filter(session=session, kind=CashKind.ENTRY).count() == 1
    customer.refresh_from_db()
    assert customer.credit_balance == Decimal("12000.00")


def test_logout_sans_jeton_acces_blackliste_le_refresh(login, api, manager):
    client = login(manager, branch=None)
    tokens = client.post(
        "/api/v1/auth/login/",
        {"identifier": manager.login_identifier, "password": "Pass#2026-test"},
        format="json",
    )
    assert tokens.status_code == 200, tokens.content
    refresh = tokens.data["refresh"]
    access = tokens.data["access"]

    # Le jeton d'accès est déjà expiré / absent côté interface : seul le refresh compte.
    out = api.post("/api/v1/auth/logout/", {"refresh": refresh}, format="json")
    assert out.status_code == 200, out.content
    again = api.post("/api/v1/auth/refresh/", {"refresh": refresh}, format="json")
    assert again.status_code == 401, again.content

    # Et avec access expiré/invalide dans l'en-tête : pas de 401 bloquant la révocation.
    refresh2 = api.post(
        "/api/v1/auth/login/", {"identifier": manager.login_identifier, "password": "Pass#2026-test"}, format="json"
    ).data["refresh"]
    api.credentials(HTTP_AUTHORIZATION=f"Bearer {access}invalid")
    out2 = api.post("/api/v1/auth/logout/", {"refresh": refresh2}, format="json")
    assert out2.status_code == 200, out2.content
    assert api.post("/api/v1/auth/refresh/", {"refresh": refresh2}, format="json").status_code == 401


def test_message_erreur_interne_vocabulaire_commercant():
    from core.exceptions import api_exception_handler

    resp = api_exception_handler(RuntimeError("boom"), {})
    assert resp.status_code == 500
    assert "serveur" not in resp.data["error"]["message"].lower()


def test_prix_de_vente_produit_resynchronise_la_variante_et_protege_le_prix(login, super_admin, manager, cashier, branch, company, currency):
    from products.models import ProductVariant

    item, var = _product_sans_tva(company, currency, Decimal("5000"))
    admin = login(super_admin, branch)

    # Cas constaté : une réception modifie le prix de la variante sans toucher product.sale_price.
    ProductVariant.objects.filter(pk=var.pk).update(price=Decimal("4500"))
    body = admin.get(f"/api/v1/products/{item.id}/").data
    assert Decimal(body["sale_price"]) == Decimal("5000")
    assert Decimal(body["default_price"]) == Decimal("4500")

    # Ré-enregistrer le prix affiché dans le formulaire doit mettre à jour la variante vendue en caisse.
    saved = admin.patch(f"/api/v1/products/{item.id}/", {"sale_price": "5000"}, format="json")
    assert saved.status_code == 200, saved.content
    var.refresh_from_db()
    assert var.price == Decimal("5000.00")

    # Depuis 1.1.3.0, le gérant modifie directement le prix de vente du produit.
    allowed = login(manager, branch).patch(f"/api/v1/products/{item.id}/", {"sale_price": "4500"}, format="json")
    assert allowed.status_code == 200, allowed.content
    var.refresh_from_db()
    assert var.price == Decimal("4500.00")

    # Un profil sans droit « prix » ne peut pas contourner le contrôle en passant par sale_price du produit.
    refus = login(cashier, branch).patch(f"/api/v1/products/{item.id}/", {"sale_price": "1"}, format="json")
    assert refus.status_code in (403, 422), refus.content
    var.refresh_from_db()
    assert var.price == Decimal("4500.00")


def test_rapport_mensuel_encaisse_hors_credit_reste_du_et_ticket(login, cashier, super_admin, branch, company, currency):
    from datetime import datetime, timezone as dt_timezone
    from sales.models import Sale

    item, var = _product_sans_tva(company, currency, Decimal("10000"))
    Stock.objects.create(company=company, branch=branch, variant=var, quantity=Decimal("50"))
    customer = Customer.objects.create(
        company=company, name="Client crédit rapport", code="CLI-CR9", credit_limit=Decimal("500000"), currency=currency
    )
    session = _open_session(CashRegister.objects.create(
        company=company, branch=branch, name="Caisse rapport", code="CAI-REP", opening_float=Decimal("0")
    ), cashier, fund=Decimal("0"))
    client = login(cashier, branch)

    mixte = client.post(
        "/api/v1/sales/",
        {
            "branch": branch.id,
            "register": session.register_id,
            "session": session.id,
            "customer": customer.id,
            "lines": [{"variant": var.id, "quantity": "1"}],
            "payments": [
                {"method": "cash", "amount": "4000", "tendered": "4000"},
                {"method": "credit", "amount": "6000"},
            ],
        },
        format="json",
    )
    assert mixte.status_code == 201, mixte.content
    pur = client.post(
        "/api/v1/sales/",
        {
            "branch": branch.id,
            "register": session.register_id,
            "session": session.id,
            "customer": customer.id,
            "lines": [{"variant": var.id, "quantity": "1"}],
            "payments": [{"method": "credit", "amount": "10000"}],
        },
        format="json",
    )
    assert pur.status_code == 201, pur.content

    Sale.objects.filter(pk__in=[mixte.data["id"], pur.data["id"]]).update(
        occurred_at=datetime(2026, 11, 15, 10, 0, tzinfo=dt_timezone.utc)
    )

    admin = login(super_admin, branch)
    d1 = admin.get(f"/api/v1/sales/{mixte.data['id']}/").data
    assert Decimal(d1["balance_due"]) == Decimal("6000.00")
    assert Decimal(d1["paid_total"]) == Decimal("4000.00")
    d2 = admin.get(f"/api/v1/sales/{pur.data['id']}/").data
    assert Decimal(d2["balance_due"]) == Decimal("10000.00")
    assert Decimal(d2["paid_total"]) == Decimal("0.00")

    rep = admin.get("/api/v1/reports/mensuel/", {"mois": "2026-11"})
    assert rep.status_code == 200, rep.content
    ventes = rep.data["ventes"]
    assert Decimal(ventes["encaisse"]) == Decimal("4000.00")
    assert Decimal(ventes["credit_accorde"]) == Decimal("16000.00")
    assert sum(Decimal(r["total"]) for r in ventes["par_reglement"]) == Decimal(ventes["encaisse"])
    assert all(r["mode"] != "credit" for r in ventes["par_reglement"])

    ticket = admin.get(f"/api/v1/sales/{mixte.data['id']}/ticket/")
    assert ticket.status_code == 200, ticket.content
    texte = ticket.data["text"]
    assert "Crédit client" not in texte
    assert "Dû par le client" in texte and "Total payé" in texte
    assert Decimal(ticket.data["payload"]["paid_total"]) == Decimal("4000.00")



def test_separateurs_milliers_virgule_et_point_decimales(login, super_admin, branch):
    from reports.services import lisible
    from reports.exports import _montant
    from sales.receipts import _money

    assert lisible("177787616.00") == "177,787,616.00"
    assert _money("177787616.50") == "177,787,616.50"
    assert _montant("177787616", "FC") == "177,787,616.00 FC"
    assert " " not in lisible("177787616.00")

    admin = login(super_admin, branch)
    pdf = admin.get("/api/v1/reports/mensuel/pdf/", {"mois": "2026-11"})
    assert pdf.status_code == 200, getattr(pdf, "content", b"")[:200]


def test_grammaire_unique_des_nombres_excel_et_quantites():
    from core.fields import normalize_decimal_text
    from reports.exports import _quantite_lisible
    from sales.receipts import _quantity

    assert normalize_decimal_text("13,800") == "13800"
    assert normalize_decimal_text("0,500") == "0.500"  # jamais 500
    assert normalize_decimal_text("1.234") == "1.234"
    assert normalize_decimal_text("1,500,000.75") == "1500000.75"
    assert normalize_decimal_text("1 500,50") == "1500.50"
    assert normalize_decimal_text("1 250,5") == "1250.5"
    assert normalize_decimal_text("177.787.616") == "177787616"
    for invalid in ("1 500,000", "123 456,789", "12,3,4", "1.2.3", "1e3", "+50", "5.", ".5", "1 23"):
        with pytest.raises(ValueError):
            normalize_decimal_text(invalid)

    assert _quantity(Decimal("1234.500")) == "1,234.5"
    assert _quantity(Decimal("0.500")) == "0.5"
    assert _quantity(Decimal("1000")) == "1,000"
    assert _quantite_lisible(Decimal("1234.500")) == "1,234.5"
    assert _quantite_lisible(Decimal("0.500")) == "0.5"
