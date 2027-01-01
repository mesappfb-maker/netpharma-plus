"""Caisse enregistreuse : totaux serveur, stock, monnaie, crédit, fidélité, annulations et retours."""

import re
from datetime import date
from decimal import Decimal

import pytest
from django.utils import timezone
from rest_framework import status

from accounts.models import Role, User, UserRole
from audit.models import AuditLog
from cash.models import CashSession
from cash import services as cash_services
from core import permission_codes as pc
from core.exceptions import BusinessRuleViolation
from customers import services as customer_services
from customers.models import Customer, LoyaltyEntry
from inventory.models import Lot, MovementType, Stock, StockMovement
from inventory.services import apply_movement
from sales import services
from sales.models import DiscountApproval, PaymentMethod, PendingBasket, Return, Sale
from sales.models import SaleLine, SaleLineLot
from sales.receipts import build_ticket, ticket_payload

pytestmark = pytest.mark.django_db


@pytest.fixture
def till(branch, company, manager):
    from cash.models import CashRegister

    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="C1")
    session = cash_services.open_session(register, manager, Decimal("50000"))
    return register, session


@pytest.fixture
def buyer(company, branch, manager):
    customer = Customer.objects.create(
        company=company, name="Awa Doumbia", phone="0700112233", credit_limit=Decimal("5000")
    )
    customer_services.add_points(customer, 100, reason="Grand opening", branch=branch, created_by=manager)
    return customer


def _lines(variant, quantity="2", discount="0"):
    return [{"variant": variant.id, "quantity": Decimal(quantity), "discount_total": Decimal(discount)}]


def _cash(amount):
    return [{"method": PaymentMethod.CASH, "amount": Decimal(amount), "tendered": Decimal(amount)}]


def test_une_vente_calcule_le_total_reste_du_catalogue(company, branch, variant, stocked, till, manager):
    register, session = till
    sale, created = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("1200"), "tendered": Decimal("1500")}],
        register=register,
        session=session,
    )
    assert created is True
    assert sale.grand_total == Decimal("1200.00")
    assert sale.total_without_tax == Decimal("1016.95")
    assert sale.tax_total == Decimal("183.05")
    assert sale.paid_total == Decimal("1200.00")
    assert sale.change_total == Decimal("300.00")
    assert sale.balance_due == Decimal("0.00")
    prefix = f"{branch.company.resolved_invoice_initials()}{timezone.localtime(sale.occurred_at):%d%m}"
    assert sale.number == f"{prefix}001"
    line = sale.lines.get()
    assert (line.unit_price, line.line_total, line.sku) == (Decimal("600.00"), Decimal("1200.00"), variant.sku)


def test_le_stock_sort_par_le_moteur_de_ventes(company, branch, variant, stocked, till, manager):
    register, session = till
    services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "3"), payments=_cash("1800"),
        register=register, session=session,
    )
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("97.000")
    movement = StockMovement.objects.filter(movement_type=MovementType.SALE).first()
    assert movement.quantity == Decimal("-3.000")
    assert movement.balance_after == Decimal("97.000")
    assert movement.reference_type == "Sale"


def test_trop_de_paiements_sur_un_total_est_refuse(branch, variant, stocked, till, manager):
    register, session = till
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"),
            payments=[{"method": PaymentMethod.CASH, "amount": Decimal("2000"), "tendered": Decimal("2000")}],
            register=register, session=session,
        )
    assert "dépassent le total" in str(error.value)
    assert Sale.objects.count() == 0


def test_un_solde_impaye_sans_credit_est_refuse(branch, variant, stocked, till, manager):
    register, session = till
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1000"),
            register=register, session=session,
        )
    assert "Solde impayé" in str(error.value)


def test_le_mobile_money_exige_la_reference_de_transaction(branch, variant, stocked, till, manager):
    register, session = till
    with pytest.raises(BusinessRuleViolation):
        services.create_sale(
            branch=branch,
            cashier=manager,
            lines=_lines(variant, "1"),
            payments=[{"method": PaymentMethod.MOBILE_MONEY, "amount": Decimal("600"), "operator": "orange"}],
            register=register,
            session=session,
        )


def test_encaisser_des_especes_sans_caisse_ouverte_est_refuse(branch, variant, stocked, manager):
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_sale(branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"))
    assert "Aucune caisse ouverte" in str(error.value)
    assert Sale.objects.count() == 0


def test_la_monnaie_produit_deux_lignes_de_caisse(branch, variant, stocked, till, manager):
    register, session = till
    services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("600"), "tendered": Decimal("1000")}],
        register=register,
        session=session,
    )
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50600.00")
    kinds = list(session.movements.order_by("created_at", "id").values_list("kind", flat=True))
    assert kinds == ["opening", "sale_cash", "change_given"]


def test_une_remise_superieure_a_la_ligne_est_refusee(branch, variant, stocked, till, manager):
    register, session = till
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_sale(
            branch=branch,
            cashier=manager,
            lines=_lines(variant, "1", discount="700"),
            payments=_cash("600"),
            register=register,
            session=session,
        )
    assert "dépasse le montant de la ligne" in str(error.value)


def test_une_remise_valide_reduce_le_total_et_la_tva(branch, variant, stocked, till, manager):
    register, session = till
    # 100 sur 1200 = 8,33 % : sous le seuil, donc aucune approbation gérant n'est demandée.
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2", discount="100"),
        payments=_cash("1100"),
        register=register,
        session=session,
    )
    assert sale.subtotal == Decimal("1200.00")
    assert sale.discount_total == Decimal("100.00")
    assert sale.grand_total == Decimal("1100.00")
    assert sale.lines.get().tax_amount == Decimal("167.80")


def test_vendre_plus_que_le_stock_est_refuse_sans_permission(branch, variant, stocked, till, manager):
    register, session = till
    from core.exceptions import OutOfStock

    with pytest.raises(OutOfStock):
        services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "500"), payments=_cash("300000"),
            register=register, session=session,
        )
    assert Sale.objects.count() == 0
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


def test_deux_envois_avec_la_meme_cle_ne_vendent_qu_une_fois(branch, variant, stocked, till, manager):
    register, session = till
    first, created = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session, idempotency_key="relais-hors-ligne-1",
    )
    second, replayed = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session, idempotency_key="relais-hors-ligne-1",
    )
    assert (created, replayed) == (True, False)
    assert first.pk == second.pk
    assert Sale.objects.count() == 1
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("98.000")
    assert session.movements.count() == 2


def test_vente_a_credit_alimente_la_dette_et_la_fidelite(branch, variant, stocked, till, manager, buyer):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[
            {"method": PaymentMethod.CASH, "amount": Decimal("200"), "tendered": Decimal("200")},
            {"method": PaymentMethod.CREDIT, "amount": Decimal("1000")},
        ],
        customer=buyer,
        register=register,
        session=session,
    )
    buyer.refresh_from_db()
    assert sale.credit_amount == Decimal("1000.00")
    assert buyer.credit_balance == Decimal("1000.00")
    assert sale.points_earned == 2
    assert buyer.loyalty_points == 102


def test_le_credit_client_depasse_le_plafond_bloque_la_vente(branch, variant, stocked, till, manager, buyer):
    register, session = till
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_sale(
            branch=branch,
            cashier=manager,
            lines=_lines(variant, "20"),
            payments=[{"method": PaymentMethod.CREDIT, "amount": Decimal("12000")}],
            customer=buyer,
            register=register,
            session=session,
        )
    assert "Plafond de crédit dépassé" in str(error.value)
    assert Sale.objects.count() == 0
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


def test_utiliser_des_points_fidelite_reduce_la_note(branch, variant, stocked, till, manager, buyer):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=_cash("1100"),
        customer=buyer,
        register=register,
        session=session,
        points_redeemed=10,
    )
    buyer.refresh_from_db()
    assert sale.loyalty_discount == Decimal("100.00")
    assert sale.grand_total == Decimal("1100.00")
    assert sale.points_earned == 2
    assert buyer.loyalty_points == 92


def test_annuler_une_vente_remplit_le_stock_et_rend_la_monnaie(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("1200"), "tendered": Decimal("1500")}],
        register=register,
        session=session,
    )
    voided = services.void_sale(sale, manager, "Erreur de caissier")
    assert voided.status == Sale.Status.VOIDED
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50000.00")
    reversal = StockMovement.objects.filter(movement_type=MovementType.SALE_REVERSAL)
    assert [row.quantity for row in reversal] == [Decimal("2.000")]


def test_annulation_exige_un_motif_et_ne_peut_etre_double(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
        register=register, session=session,
    )
    with pytest.raises(BusinessRuleViolation):
        services.void_sale(sale, manager, "")
    services.void_sale(sale, manager, "Doublon")
    with pytest.raises(BusinessRuleViolation):
        services.void_sale(sale, manager, "Encore")


def test_un_retour_remet_en_stock_et_classe_la_vente(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session,
    )
    line = sale.lines.get()
    retour, created = services.create_return(
        sale,
        lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
        reason="Emballage percé",
        user=manager,
    )
    assert created is True
    assert re.fullmatch(r"[A-Z]{1,4}A\d{7}", retour.number)
    assert retour.number.startswith(f"{branch.company.resolved_invoice_initials()}A")
    assert retour.lines.get().amount == Decimal("600.00")
    assert retour.refund_amount == Decimal("0.00")
    line.refresh_from_db()
    assert line.returned_quantity == Decimal("1.000")
    sale.refresh_from_db()
    assert sale.status == Sale.Status.PARTIALLY_RETURNED
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("99.000")
    assert StockMovement.objects.filter(movement_type=MovementType.RETURN_IN).count() == 1


def test_on_ne_peut_pas_retourner_plus_que_la_vente(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session,
    )
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_return(
            sale,
            lines=[{"sale_line": sale.lines.get().id, "quantity": Decimal("3")}],
            reason="Trop",
            user=manager,
        )
    assert "retournable(s)" in str(error.value)


def test_retour_rembourse_en_especes_draine_la_caisse(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session,
    )
    services.create_return(
        sale,
        lines=[{"sale_line": sale.lines.get().id, "quantity": Decimal("2")}],
        reason="Client remboursé",
        user=manager,
        refund=True,
    )
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50000.00")
    sale.refresh_from_db()
    assert sale.status == Sale.Status.RETURNED
    assert Return.objects.get().session_id == session.id


def test_encaissement_par_l_api_depuis_la_branche_active(login, branch, variant, stocked, till, manager):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/sales/",
        {
            "lines": [{"variant": variant.id, "quantity": "2"}],
            "payments": [{"method": "cash", "amount": "1200.00", "tendered": "2000.00"}],
            "notes": "Course du lundi",
        },
        format="json",
    )
    assert response.status_code == status.HTTP_201_CREATED, response.data
    body = response.data
    assert re.fullmatch(r"[A-Z]{1,4}\d{7}", body["number"])
    assert body["grand_total"] == "1200.00"
    assert body["change_total"] == "800.00"
    assert body["balance_due"] == "0.00"
    assert len(body["lines"]) == 1
    assert body["payments"][0]["method"] == "cash"


def test_l_api_refuse_un_prix_impose_par_le_terminal(login, branch, variant, stocked, till, manager):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/sales/",
        {
            "lines": [{"variant": variant.id, "quantity": "1", "unit_price": "1.00"}],
            "payments": [{"method": "cash", "amount": "600.00"}],
        },
        format="json",
    )
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["lines"][0]["unit_price"] == "600.00"
    assert response.data["grand_total"] == "600.00"


def test_une_hors_stock_api_renvoie_un_metier_400(login, branch, variant, stocked, till, manager):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/sales/",
        {"lines": [{"variant": variant.id, "quantity": "400"}], "payments": [{"method": "cash", "amount": "1.00"}]},
        format="json",
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["error"]["code"] == "out_of_stock"


def test_une_vente_ne_peut_jamais_rendre_le_stock_negatif_meme_avec_allow_negative(
    login, branch, variant, stocked, super_admin
):
    client = login(super_admin, branch)
    response = client.post(
        "/api/v1/sales/",
        {
            "lines": [{"variant": variant.id, "quantity": "101"}],
            "payments": [{"method": "cash", "amount": "60600.00", "tendered": "60600.00"}],
        },
        format="json",
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert response.data["error"]["code"] == "out_of_stock"
    stocked.refresh_from_db()
    assert stocked.quantity == Decimal("100.000")


def test_le_replay_hors_ligne_de_la_meme_vente_ne_cree_qu_un_ticket(login, branch, variant, stocked, till, manager):
    client = login(manager, branch)
    payload = {
        "lines": [{"variant": variant.id, "quantity": "1"}],
        "payments": [{"method": "cash", "amount": "600.00"}],
        "idempotency_key": "uuid-terminal-42",
    }
    first = client.post("/api/v1/sales/", payload, format="json")
    second = client.post("/api/v1/sales/", payload, format="json")
    assert first.status_code == status.HTTP_201_CREATED
    assert second.status_code == status.HTTP_200_OK
    assert first.data["id"] == second.data["id"]
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("99.000")


def test_on_retrouve_une_vente_par_sa_reference_client(login, branch, variant, stocked, till, manager):
    """La référence écrite par le poste de caisse s'affiche sur l'écran Ventes : elle doit être cherchable."""
    client = login(manager, branch)
    payload = {
        "lines": [{"variant": variant.id, "quantity": "1"}],
        "payments": [{"method": "cash", "amount": "600.00"}],
        "idempotency_key": "uuid-terminal-43",
        "client_reference": "REF-POSTE-7",
    }
    vente = client.post("/api/v1/sales/", payload, format="json").data
    liste = client.get("/api/v1/sales/?search=REF-POSTE-7")
    assert liste.status_code == status.HTTP_200_OK
    assert [row["id"] for row in liste.data["results"]] == [vente["id"]]


def test_un_cashier_ne_peut_pas_annuler_une_vente(login, manager, cashier, branch, variant, stocked, till):
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600")
    )
    client = login(cashier, branch)
    response = client.post(f"/api/v1/sales/{sale.id}/void/", {"reason": "Test"}, format="json")
    assert response.status_code == status.HTTP_403_FORBIDDEN


def test_le_ticket_contient_le_numero_et_le_total(login, manager, branch, variant, stocked, till):
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200")
    )
    response = login(manager, branch).get(f"/api/v1/sales/{sale.id}/ticket/")
    assert response.status_code == 200
    assert sale.number in response.data["text"]
    assert "1,200.00" in response.data["text"]
    assert response.data["payload"]["grand_total"] == "1200.00"
    assert len(response.data["escpos_base64"]) > 40


def test_le_ticket_imprime_l_heure_du_magasin_pas_celle_du_serveur(branch, variant, stocked, till, manager):
    """Reglages en UTC : un ticket a l heure serveur serait decale de la montre du client.

    La date papier doit etre `occurred_at` (l instant reel de la vente) lu dans le fuseau de la
    succursale — pas `created_at` (l instant ou le serveur a ecrit la ligne) en UTC.
    """
    from datetime import timedelta
    from zoneinfo import ZoneInfo

    from django.utils import timezone

    from sales.receipts import build_ticket, ticket_payload

    branch.timezone = "Africa/Lagos"  # UTC+1, sans changement d heure
    branch.save(update_fields=["timezone"])

    moment = (timezone.now() - timedelta(hours=5)).replace(second=0, microsecond=0)
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session, occurred_at=moment,
    )
    texte = build_ticket(sale)
    heure_magasin = moment.astimezone(ZoneInfo("Africa/Lagos")).strftime("%d/%m/%Y %H:%M")
    heure_serveur = moment.strftime("%d/%m/%Y %H:%M")

    assert heure_magasin in texte
    assert heure_serveur != heure_magasin
    assert heure_serveur not in texte
    # Le navigateur imprime la meme heure que le papier : le payload porte le fuseau valide.
    assert ticket_payload(sale)["timezone"] == "Africa/Lagos"

    # Un fuseau errone dans les reglages retombe sur celui de l entreprise, sans casser le ticket.
    branch.timezone = "Iloiloo/Soleil"
    branch.save(update_fields=["timezone"])
    sale.refresh_from_db()
    assert moment.astimezone(ZoneInfo("Africa/Abidjan")).strftime("%d/%m/%Y %H:%M") in build_ticket(sale)
    assert ticket_payload(sale)["timezone"] == "Africa/Abidjan"


def test_un_panier_en_attente_peut_etre_repris_puis_converti(login, manager, branch, variant, stocked, till):
    client = login(manager, branch)
    created = client.post(
        "/api/v1/pending-baskets/",
        {"label": "Panier 2", "lines": [{"variant": variant.id, "quantity": "3"}]},
        format="json",
    )
    assert created.status_code == status.HTTP_201_CREATED, created.data
    assert created.data["total_preview"] == "1800.00"
    assert created.data["status"] == "open"
    duplicate = client.post(
        "/api/v1/pending-baskets/", {"label": "panier 2", "lines": [{"variant": variant.id, "quantity": "1"}]},
        format="json",
    )
    assert duplicate.status_code == status.HTTP_422_UNPROCESSABLE_ENTITY
    sale = client.post(
        "/api/v1/sales/",
        {
            "basket": created.data["id"],
            "lines": [{"variant": variant.id, "quantity": "3"}],
            "payments": [{"method": "cash", "amount": "1800.00"}],
        },
        format="json",
    )
    assert sale.status_code == status.HTTP_201_CREATED
    basket = PendingBasket.objects.get(pk=created.data["id"])
    assert basket.status == PendingBasket.Status.CONVERTED
    assert basket.sale_id == sale.data["id"]


def test_abandonner_un_panier_le_marque_sans_le_supprimer(login, manager, branch, variant, stocked, till):
    client = login(manager, branch)
    created = client.post(
        "/api/v1/pending-baskets/",
        {"label": "Panier 5", "lines": [{"variant": variant.id, "quantity": "1"}]},
        format="json",
    )
    assert client.delete(f"/api/v1/pending-baskets/{created.data['id']}/").status_code == 204
    basket = PendingBasket.objects.get(pk=created.data["id"])
    assert basket.status == PendingBasket.Status.DISCARDED


def test_une_vente_ne_sort_pas_de_sa_branche(login, manager, outsider, branch, branch2, other_branch, variant,
                                            stocked, till):
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600")
    )
    # Une autre entreprise ignore que cette vente existe.
    assert login(outsider, other_branch).get(f"/api/v1/sales/{sale.id}/").status_code == status.HTTP_404_NOT_FOUND
    # Le périmètre de lecture reste l'ensemble des branches confiées, même depuis un autre poste.
    assert login(manager, branch2).get(f"/api/v1/sales/{sale.id}/").status_code == status.HTTP_200_OK
    # Encaisser sur une branche hors périmètre est un refus net, pas une redirection.
    refused = login(manager, other_branch).post(
        "/api/v1/sales/",
        {"lines": [{"variant": variant.id, "quantity": "1"}], "payments": [{"method": "cash", "amount": "600.00"}]},
        format="json",
    )
    assert refused.status_code == status.HTTP_403_FORBIDDEN
    # Annuler se fait depuis la branche de la vente : la session active doit correspondre.
    void_elsewhere = login(manager, branch2).post(
        f"/api/v1/sales/{sale.id}/void/", {"reason": "erreur de caisse"}, format="json"
    )
    assert void_elsewhere.status_code == status.HTTP_400_BAD_REQUEST
    assert sale.status == Sale.Status.COMPLETED


def test_le_retour_par_l_api_est_protege_par_une_permission(login, cashier, branch, variant, stocked, till, manager):
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200")
    )
    client = login(cashier, branch)
    response = client.post(
        "/api/v1/sales-returns/",
        {"sale": sale.id, "lines": [{"sale_line": sale.lines.get().id, "quantity": "1"}], "reason": "Test"},
        format="json",
    )
    assert response.status_code == status.HTTP_403_FORBIDDEN


def test_une_vente_hors_ligne_n_accepte_que_des_espèces(branch, variant, stocked, till, manager):
    """Le terminal n'a pas pu confirmer un Mobile Money : la rejeu doit être refusé, pas encaissé « déclaratif »."""
    with pytest.raises(BusinessRuleViolation, match="espèces"):
        services.create_sale(
            branch=branch,
            cashier=manager,
            lines=_lines(variant, "2"),
            payments=[{"method": PaymentMethod.MOBILE_MONEY, "amount": Decimal("1200"), "reference": "MM-12345"}],
            source=Sale.Source.OFFLINE,
        )

    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=_cash("1200"),
        source=Sale.Source.OFFLINE,
    )
    assert sale.source == Sale.Source.OFFLINE


def test_une_vente_hors_ligne_garde_sa_date_reelle_et_rejoue_sur_la_caisse_du_jour(
    branch, variant, stocked, till, manager
):
    """Une vente du jour N synchronisée le jour N+2 doit porter la date N : série, rapports et tiroir."""
    from datetime import timedelta

    from django.utils import timezone

    register, session = till
    day_of_sale = timezone.now() - timedelta(days=2)
    CashSession.objects.filter(pk=session.pk).update(opened_at=timezone.now() - timedelta(days=5))
    cash_services.close_session(session, manager, Decimal("50000"))
    CashSession.objects.filter(pk=session.pk).update(closed_at=timezone.now() - timedelta(days=1))

    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=_cash("1200"),
        register=register,
        occurred_at=day_of_sale,
        source=Sale.Source.OFFLINE,
    )

    assert sale.number.startswith(
        f"{branch.company.resolved_invoice_initials()}{timezone.localtime(day_of_sale):%d%m}"
    )
    assert re.fullmatch(r"[A-Z]{1,4}\d{7}", sale.number)
    assert sale.session_id == session.pk
    session.refresh_from_db()
    assert session.amended_at is not None
    assert session.expected_fund == Decimal("51200.00")
    assert session.difference == Decimal("-1200.00")
    assert "hors-ligne" in session.amendment_note


def test_tva_desactivee_vente_sans_taxe_et_ticket_sans_mention(branch, variant, stocked, till, manager):
    from sales.receipts import build_ticket, ticket_payload

    branch.company.tax_enabled = False
    branch.company.save(update_fields=["tax_enabled"])
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session,
    )
    assert sale.tax_total == Decimal("0.00")
    assert sale.total_without_tax == Decimal("1200.00")
    assert sale.grand_total == Decimal("1200.00")
    assert ticket_payload(sale)["tax_enabled"] is False
    assert "TVA" not in build_ticket(sale)


def test_numerotation_facture_courte_par_jour(branch, variant, stocked, till, manager):
    register, session = till
    first, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
        register=register, session=session,
    )
    second, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
        register=register, session=session,
    )
    day = f"{timezone.localtime(first.occurred_at):%d%m}"
    assert branch.company.resolved_invoice_initials() == "GR"
    assert first.number == f"GR{day}001"
    assert second.number == f"GR{day}002"

    branch.company.invoice_initials = "FAB"
    branch.company.save(update_fields=["invoice_initials"])
    third, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
        register=register, session=session,
    )
    assert third.number == f"FAB{day}001"


def test_horloge_du_terminal_ne_cree_pas_une_vente_du_futur(branch, variant, stocked, till, manager):
    from datetime import timedelta

    from django.utils import timezone

    future = timezone.now() + timedelta(days=3)
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=_cash("600"),
        register=till[0],
        occurred_at=future,
    )
    assert sale.occurred_at <= timezone.now()


def test_une_vente_datant_de_plus_de_45_jours_est_refusee_au_gerant(branch, variant, stocked, till, manager):
    from datetime import timedelta

    from django.utils import timezone

    with pytest.raises(BusinessRuleViolation, match="45 jours"):
        services.create_sale(
            branch=branch,
            cashier=manager,
            lines=_lines(variant, "1"),
            payments=_cash("600"),
            register=till[0],
            occurred_at=timezone.now() - timedelta(days=60),
            source=Sale.Source.OFFLINE,
        )


# --- Remises : seuil configurable, accord du gérant et journal d'audit --------------------


def _approval(client, branch, pin, percent="20", amount="240"):
    return client.post(
        "/api/v1/discount-approvals/",
        {"branch": branch.id, "pin": pin, "percent": percent, "amount": amount},
        format="json",
    )


def _discount_sale(client, variant, discount, paid, **extra):
    return client.post(
        "/api/v1/sales/",
        {
            "lines": [{"variant": variant.id, "quantity": "2", "discount_total": discount}],
            "payments": [{"method": "cash", "amount": paid}],
            **extra,
        },
        format="json",
    )


def _gerant_avec_pin(user):
    user.set_pin("246824")
    user.save()
    return user


def test_une_remise_sous_le_seuil_passe_et_se_journalise(
    login, cashier, branch, variant, stocked, till, django_capture_on_commit_callbacks
):
    client = login(cashier, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = _discount_sale(client, variant, "60.00", "1140.00")
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["discount_total"] == "60.00"
    assert response.data["discount_approval"] is None
    from audit.models import AuditLog

    entry = AuditLog.objects.get(action="discount", object_id=str(response.data["id"]))
    assert entry.user_id == cashier.id
    assert entry.changes["percent"] == "5.00"
    assert entry.changes["ceiling"] == "10.00"
    assert entry.changes["needs_approval"] is False
    assert entry.changes["lines"][0]["sku"] == variant.sku


def test_au_dessus_du_seuil_la_caisse_exige_le_code_du_gerant(login, cashier, branch, variant, stocked, till):
    client = login(cashier, branch)
    response = _discount_sale(client, variant, "240.00", "960.00")
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert "code du gérant" in response.data["error"]["message"]
    assert Sale.objects.count() == 0


def test_le_code_du_gerant_approuve_la_remise_pour_un_seul_ticket(
    login, cashier, manager, branch, variant, stocked, till, django_capture_on_commit_callbacks
):
    _gerant_avec_pin(manager)
    client = login(cashier, branch)
    with django_capture_on_commit_callbacks(execute=True):
        approval = _approval(client, branch, "246824")
    assert approval.status_code == status.HTTP_201_CREATED, approval.data
    assert approval.data["percent"] == "20.00"
    assert "pin" not in approval.data

    with django_capture_on_commit_callbacks(execute=True):
        response = _discount_sale(client, variant, "240.00", "960.00", discount_approval=approval.data["id"])
    assert response.status_code == status.HTTP_201_CREATED, response.data
    assert response.data["discount_approval"]["approver"] == str(manager)
    from audit.models import AuditLog

    entry = AuditLog.objects.get(action="discount", object_id=str(response.data["id"]))
    assert entry.changes["needs_approval"] is True
    assert entry.changes["approver"] == str(manager)

    ticket = client.get(f"/api/v1/sales/{response.data['id']}/ticket/")
    assert ticket.status_code == status.HTTP_200_OK, ticket.data
    assert ticket.data["payload"]["discount_approval"]["approver"] == str(manager)
    assert "remise approuvée par" in ticket.data["text"], "l'accord doit être lisible sur le ticket imprimé"

    reused = _discount_sale(client, variant, "240.00", "960.00", discount_approval=approval.data["id"])
    assert reused.status_code == status.HTTP_400_BAD_REQUEST
    assert "déjà été utilisé" in reused.data["error"]["message"]


def test_le_code_d_un_caissier_ne_peut_pas_approuver_une_remise(login, cashier, branch):
    client = login(cashier, branch)
    response = _approval(client, branch, "135724")
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert DiscountApproval.objects.count() == 0
    cashier.refresh_from_db()
    assert cashier.failed_pin_attempts == 0, "un compte sans droit d'approuver ne doit pas être pénalisé"


def test_un_code_gerant_errone_ne_verrouille_aucun_compte(login, cashier, manager, branch):
    _gerant_avec_pin(manager)
    client = login(cashier, branch)
    for _ in range(6):
        response = _approval(client, branch, "000000")
        assert response.status_code == status.HTTP_400_BAD_REQUEST
    manager.refresh_from_db()
    assert manager.failed_pin_attempts == 0
    assert manager.pin_locked_until is None
    assert manager.pin_lockouts == 0


def test_un_accord_ne_vaut_que_pour_la_branche_qui_l_a_demande(login, manager, branch, branch2, variant, stocked, till):
    _gerant_avec_pin(manager)
    approval = _approval(login(manager, branch2), branch2, "246824")
    assert approval.status_code == status.HTTP_201_CREATED, approval.data
    refused = _discount_sale(login(manager, branch), variant, "240.00", "960.00", discount_approval=approval.data["id"])
    assert refused.status_code == status.HTTP_400_BAD_REQUEST
    assert "branche" in refused.data["error"]["message"]


def test_un_accord_expire_doit_etre_redonne_par_le_gerant(login, cashier, manager, branch, variant, stocked, till):
    from datetime import timedelta

    from django.utils import timezone

    _gerant_avec_pin(manager)
    client = login(cashier, branch)
    approval_id = _approval(client, branch, "246824").data["id"]
    DiscountApproval.objects.filter(pk=approval_id).update(expires_at=timezone.now() - timedelta(minutes=1))
    expired = _discount_sale(client, variant, "240.00", "960.00", discount_approval=approval_id)
    assert expired.status_code == status.HTTP_400_BAD_REQUEST
    assert "expiré" in expired.data["error"]["message"]


def test_une_seule_ligne_au_dessus_du_seuil_exige_l_accord(login, cashier, branch, variant, stocked, till):
    client = login(cashier, branch)
    response = client.post(
        "/api/v1/sales/",
        {
            "lines": [
                {"variant": variant.id, "quantity": "1", "discount_total": "100.00"},
                {"variant": variant.id, "quantity": "1"},
            ],
            "payments": [{"method": "cash", "amount": "1100.00"}],
        },
        format="json",
    )
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    # 100 sur 1200 ne fait que 8,33 % du ticket, mais 16,67 % de la ligne remise : le plafond
    # qui compte est le plus sévère des deux.
    assert "16.67" in response.data["error"]["message"]


def test_hors_connexion_une_remise_au_dessus_du_seuil_est_refusee(login, cashier, branch, variant, stocked, till):
    client = login(cashier, branch)
    response = _discount_sale(client, variant, "240.00", "960.00", source="offline")
    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert "Hors connexion" in response.data["error"]["message"]


def test_le_seuil_de_remise_se_regle_dans_les_parametres(
    login, cashier, manager, super_admin, branch, variant, stocked, till
):
    _gerant_avec_pin(manager)
    client = login(cashier, branch)
    rules = client.get("/api/v1/pos-rules/")
    assert rules.status_code == status.HTTP_200_OK
    assert rules.data["discount_max_percent_without_approval"] == "10.00"
    assert rules.data["can_approve_discount"] is False

    assert (
        client.put("/api/v1/pos-rules/", {"discount_max_percent_without_approval": "100"}, format="json").status_code
        == status.HTTP_403_FORBIDDEN
    )

    owner = login(super_admin, branch)
    updated = owner.put("/api/v1/pos-rules/", {"discount_max_percent_without_approval": "0"}, format="json")
    assert updated.status_code == status.HTTP_200_OK, updated.data
    assert updated.data["discount_max_percent_without_approval"] == "0.00"

    # Seuil à zéro : la moindre remise, même de 1 FC, passe par le code du gérant.
    assert _discount_sale(client, variant, "1.00", "1199.00").status_code == status.HTTP_400_BAD_REQUEST
    approval_id = _approval(client, branch, "246824", percent="1", amount="1").data["id"]
    assert (
        _discount_sale(client, variant, "1.00", "1199.00", discount_approval=approval_id).status_code
        == status.HTTP_201_CREATED
    )


# --- Facture PDF : le logo de la pharmacie doit être imprimé ------------------------------


def test_la_facture_pdf_imprime_le_logo_de_la_pharmacie(
    branch, variant, stocked, till, manager, tmp_path, settings
):
    from PIL import Image

    from django.utils import timezone

    from sales.management.commands.exporter_factures import FacturesPDF
    from sales.receipts import ticket_payload

    settings.MEDIA_ROOT = tmp_path
    logos = tmp_path / "logos"
    logos.mkdir()
    Image.new("RGB", (48, 24), "#0f766e").save(logos / "pharmacie.png")

    company = branch.company
    company.logo = "/media/logos/pharmacie.png"
    company.save(update_fields=["logo"])

    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=_cash("600"),
        register=till[0],
    )
    payload = ticket_payload(sale)
    cible = tmp_path / "facture.pdf"
    FacturesPDF().ecrire(cible, payload, timezone.localtime(sale.occurred_at))

    contenu = cible.read_bytes()
    assert contenu.startswith(b"%PDF")
    assert b"/Subtype /Image" in contenu, "la facture PDF ne contient aucune image"

    # Un chemin qui sort du dossier média n'est jamais lu, même si la base était compromise.
    payload["company_logo"] = "/media/../secret.key"
    assert FacturesPDF()._logo(payload) is None


# -- Annulation de facture : structure, caisse, fidélité, audit ----------------------------

def test_annulation_apres_cloture_rembourse_la_caisse_ouverte(branch, variant, stocked, till, manager):
    """Une séance clôturée ne bloque plus l'annulation : on rembourse depuis la caisse ouverte."""
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("1200"), "tendered": Decimal("1500")}],
        register=register,
        session=session,
    )
    session.refresh_from_db()
    assert session.expected_fund == Decimal("51200.00")
    cash_services.close_session(session, manager, Decimal("51200"))
    # Sans caisse ouverte, l'annulation est refusée et rien n'est modifié (transaction atomique).
    with pytest.raises(BusinessRuleViolation, match="aucune caisse ouverte"):
        services.void_sale(sale, manager, "Erreur de caisse")
    sale.refresh_from_db()
    assert sale.status == Sale.Status.COMPLETED
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("98.000")
    assert not StockMovement.objects.filter(movement_type=MovementType.SALE_REVERSAL).exists()

    new_session = cash_services.open_session(register, manager, Decimal("5000"))
    voided = services.void_sale(sale, manager, "Erreur de caisse")
    assert voided.status == Sale.Status.VOIDED
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")
    new_session.refresh_from_db()
    session.refresh_from_db()
    assert new_session.expected_fund == Decimal("3800.00"), "le remboursement sort de la caisse ouverte"
    assert session.expected_fund == Decimal("51200.00"), "la séance clôturée reste intacte"


def test_annulation_d_une_vente_hors_ligne_rectifie_sa_seance_cloturee(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=_cash("1200"),
        register=register,
        session=session,
        source=Sale.Source.OFFLINE,
    )
    cash_services.close_session(session, manager, Decimal("51200"))
    services.void_sale(sale, manager, "Ticket hors-ligne erroné")
    session.refresh_from_db()
    assert session.expected_fund == Decimal("50000.00")
    assert session.amended_at is not None
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


def test_annuler_une_vente_restaure_les_points_utilises_et_reprend_les_points_gagnes(
    branch, variant, stocked, till, manager, buyer
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=buyer,
        lines=_lines(variant, "2"),
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("1100"), "tendered": Decimal("1100")}],
        points_redeemed=10,
        register=register,
        session=session,
    )
    assert sale.grand_total == Decimal("1100.00")
    assert sale.points_redeemed == 10
    assert sale.points_earned == 2
    buyer.refresh_from_db()
    assert buyer.loyalty_points == 92

    services.void_sale(sale, manager, "Client s'est ravisé")
    buyer.refresh_from_db()
    assert buyer.loyalty_points == 100, "les 10 points utilisés reviennent et les 2 gagnés sont repris"
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")
    assert LoyaltyEntry.objects.filter(customer=buyer, points=10, reason__contains="restitués").exists()


def test_annulation_avec_points_deja_depenses_trace_le_reliquat(
    branch, variant, stocked, till, manager, buyer, django_capture_on_commit_callbacks
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=buyer,
        lines=_lines(variant, "2"),
        payments=_cash("1200"),
        register=register,
        session=session,
    )
    buyer.refresh_from_db()
    assert buyer.loyalty_points == 102, "100 points de départ + 2 gagnés"
    customer_services.redeem_points(buyer, 102, reason="Points dépensés entre-temps", branch=branch)
    with django_capture_on_commit_callbacks(execute=True):
        services.void_sale(sale, manager, "Erreur de caisse")
    buyer.refresh_from_db()
    assert buyer.loyalty_points == 0
    audit = AuditLog.objects.get(action="sale_void", object_id=str(sale.pk))
    assert audit.changes["loyalty"] == {
        "points_restored": 0,
        "points_reversed": 0,
        "points_not_recovered": 2,
    }


def test_annuler_une_vente_a_credit_solde_la_dette_et_rend_les_points(
    branch, variant, stocked, till, manager, buyer
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=buyer,
        lines=_lines(variant, "2"),
        payments=[{"method": PaymentMethod.CREDIT, "amount": Decimal("1200")}],
        register=register,
        session=session,
    )
    buyer.refresh_from_db()
    assert buyer.credit_balance == Decimal("1200.00")
    services.void_sale(sale, manager, "Vente à crédit annulée")
    buyer.refresh_from_db()
    assert buyer.credit_balance == Decimal("0.00")
    assert buyer.loyalty_points == 100, "les 2 points gagnés sur la vente annulée sont repris"
    assert not StockMovement.objects.filter(movement_type=MovementType.SALE_REVERSAL).count() == 0
    assert not CashSession.objects.filter(branch=branch, expected_fund__lt=Decimal("50000")).exists()


def test_annulation_refusee_par_le_service_sans_permission(branch, variant, stocked, till, manager, cashier):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=_cash("600"),
        register=register,
        session=session,
    )
    with pytest.raises(BusinessRuleViolation, match="sale.void"):
        services.void_sale(sale, cashier, "Tentative caissier")
    sale.refresh_from_db()
    assert sale.status == Sale.Status.COMPLETED
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("99.000")


def test_annuler_une_vente_comportant_un_retour_est_refuse(branch, variant, stocked, till, manager):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=_cash("1200"),
        register=register,
        session=session,
    )
    line = sale.lines.get()
    services.create_return(
        sale,
        lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
        reason="Article rendu",
        user=manager,
    )
    with pytest.raises(BusinessRuleViolation, match="retour"):
        services.void_sale(sale, manager, "Tentative après retour")
    sale.refresh_from_db()
    assert sale.status == Sale.Status.PARTIALLY_RETURNED


def test_l_annulation_est_auditee_avec_ancienne_et_nouvelle_valeur_et_l_auteur(
    login, branch, variant, stocked, till, manager, django_capture_on_commit_callbacks
):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[{"method": PaymentMethod.CASH, "amount": Decimal("1200"), "tendered": Decimal("1500")}],
        register=register,
        session=session,
    )
    client = login(manager, branch)
    with django_capture_on_commit_callbacks(execute=True):
        response = client.post(f"/api/v1/sales/{sale.id}/void/", {"reason": "Erreur de caisse"}, format="json")
    assert response.status_code == 200, response.content
    assert response.data["status"] == "voided"
    assert response.data["void_reason"] == "Erreur de caisse"
    audit = AuditLog.objects.get(action="sale_void", object_id=str(sale.pk))
    assert audit.user_id == manager.id, "l'auteur de l'annulation est le gestionnaire connecté"
    assert audit.branch_id == branch.id
    assert audit.reason == "Erreur de caisse"
    changes = audit.changes
    assert changes["status"] == {"before": "completed", "after": "voided"}
    assert changes["void_reason"] == {"before": "", "after": "Erreur de caisse"}
    assert changes["cash_refund"]["amount"] == "1200.00"
    assert changes["cash_refund"]["session"] == session.pk
    assert changes["till_expected"]["before"] == "51200.00"
    assert changes["till_expected"]["after"] == "50000.00"
    assert changes["stock"][0]["sku"] == variant.sku
    assert changes["stock"][0]["stock"] == {"before": "98.000", "after": "100.000"}


def test_annuler_une_vente_hors_perimetre_du_superviseur_est_introuvable(
    login, branch, variant, stocked, till, manager
):
    """Avec sale.void mais sans sale.view.all, on ne peut annuler que ses propres tickets."""
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1"),
        payments=_cash("600"),
        register=register,
        session=session,
    )
    role = Role.objects.create(
        company=branch.company,
        name="Superviseur de caisse",
        slug="superviseur-caisse-test",
        permissions=[pc.SALE_VIEW, pc.SALE_CREATE, pc.SALE_VOID, pc.CASH_SHIFT],
    )
    supervisor = User.objects.create_user(
        "superviseur@soleil.ci", "Pass#2026-test", full_name="Superviseur", default_branch=branch
    )
    supervisor.branches.set([branch])
    UserRole.objects.create(user=supervisor, role=role)
    response = login(supervisor, branch).post(
        f"/api/v1/sales/{sale.id}/void/", {"reason": "Hors périmètre"}, format="json"
    )
    assert response.status_code == 404
    sale.refresh_from_db()
    assert sale.status == Sale.Status.COMPLETED


def test_cle_d_idempotence_de_64_caracteres_ne_collisionne_pas_lignes_et_paiements(
    branch, variant, stocked, till, manager
):
    """Les clés dérivées ne doivent jamais être tronquées au point de se confondre."""
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "1") + _lines(variant, "1"),
        payments=[
            {"method": PaymentMethod.CASH, "amount": Decimal("600")},
            {"method": PaymentMethod.CASH, "amount": Decimal("600")},
        ],
        idempotency_key="k" * 64,
        register=register,
        session=session,
    )
    assert StockMovement.objects.filter(movement_type=MovementType.SALE, reference_id=str(sale.pk)).count() == 2
    assert sale.payments.count() == 2
    voided = services.void_sale(sale, manager, "Longue clé")
    assert voided.status == Sale.Status.VOIDED
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("100.000")


# -- Lots : consommation FEFO, restitution au retour et à l'annulation ---------------------

def _deux_lots(branch, variant, manager):
    early = Lot.objects.create(
        company=branch.company, branch=branch, variant=variant, code="LOT-A",
        expiry_date=date(2027, 1, 31), unit_cost=Decimal("400"),
    )
    late = Lot.objects.create(
        company=branch.company, branch=branch, variant=variant, code="LOT-B",
        expiry_date=date(2027, 6, 30), unit_cost=Decimal("410"),
    )
    apply_movement(
        branch=branch, variant=variant, lot=early, quantity=Decimal("3"),
        movement_type=MovementType.PURCHASE_IN, created_by=manager,
    )
    apply_movement(
        branch=branch, variant=variant, lot=late, quantity=Decimal("5"),
        movement_type=MovementType.PURCHASE_IN, created_by=manager,
    )
    return early, late


def test_la_vente_consomme_les_lots_par_peremption_et_les_garde_sur_le_ticket(branch, variant, till, manager):
    register, session = till
    early, late = _deux_lots(branch, variant, manager)
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "4"), payments=_cash("2400"),
        register=register, session=session,
    )
    early.refresh_from_db()
    late.refresh_from_db()
    assert (early.quantity, late.quantity) == (Decimal("0.000"), Decimal("4.000"))
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("4.000")

    line = sale.lines.get()
    allocations = list(line.lot_lines.order_by("id").values_list("code", "quantity"))
    assert allocations == [("LOT-A", Decimal("3.000")), ("LOT-B", Decimal("1.000"))]
    ventes = StockMovement.objects.filter(movement_type=MovementType.SALE).order_by("id")
    assert [(row.lot_id, row.quantity) for row in ventes] == [
        (early.id, Decimal("-3.000")),
        (late.id, Decimal("-1.000")),
    ]

    payload = ticket_payload(sale)
    lots_payload = payload["lines"][0]["lots"]
    assert [(row["code"], row["expiry_date"]) for row in lots_payload] == [
        ("LOT-A", "2027-01-31"),
        ("LOT-B", "2027-06-30"),
    ]
    ticket = build_ticket(sale)
    assert "Lot LOT-A" in ticket
    assert "Péremption" in ticket and "01/2027" in ticket


def test_un_retour_remet_chaque_unite_dans_son_lot_d_origine(branch, variant, till, manager):
    register, session = till
    early, late = _deux_lots(branch, variant, manager)
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "4"), payments=_cash("2400"),
        register=register, session=session,
    )
    line = sale.lines.get()
    services.create_return(
        sale, lines=[{"sale_line": line.id, "quantity": Decimal("1")}], reason="Lot rendu sans restock",
        user=manager, restock=False,
    )
    early.refresh_from_db()
    assert early.quantity == Decimal("0.000"), "sans restock, le lot ne bouge pas"
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("4.000")

    services.create_return(
        sale, lines=[{"sale_line": line.id, "quantity": Decimal("3")}], reason="Retour du reste",
        user=manager, restock=True,
    )
    early.refresh_from_db()
    late.refresh_from_db()
    assert (early.quantity, late.quantity) == (Decimal("2.000"), Decimal("5.000"))
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("7.000")
    assert SaleLineLot.objects.get(sale_line=line, code="LOT-A").returned_quantity == Decimal("3.000")


def test_annuler_une_vente_rend_les_lots_et_le_stock(branch, variant, till, manager):
    register, session = till
    early, late = _deux_lots(branch, variant, manager)
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "4"), payments=_cash("2400"),
        register=register, session=session,
    )
    services.void_sale(sale, manager, "Erreur de saisie")
    early.refresh_from_db()
    late.refresh_from_db()
    assert (early.quantity, late.quantity) == (Decimal("3.000"), Decimal("5.000"))
    assert Stock.objects.get(branch=branch, variant=variant).quantity == Decimal("8.000")
    assert sum(
        row.quantity for row in StockMovement.objects.filter(movement_type=MovementType.SALE_REVERSAL)
    ) == Decimal("4.000")


def test_un_proforma_est_numerote_imprime_puis_converti_en_facture(login, manager, branch, variant, stocked, till):
    client = login(manager, branch)
    created = client.post(
        "/api/v1/proformas/", {"lines": [{"variant": variant.id, "quantity": "2"}]}, format="json"
    )
    assert created.status_code == 201, created.data
    assert re.fullmatch(r"[A-Z]{1,4}P\d{7}", created.data["number"])
    assert created.data["number"].startswith(f"{branch.company.resolved_invoice_initials()}P")
    assert created.data["total"] == "1200.00"
    document = created.data["document"]
    assert document["company"] and document["lines"][0]["name"] and document["lines"][0]["sku"]
    assert "· Standard" not in document["lines"][0]["name"]
    listed = client.get("/api/v1/proformas/?status=open")
    assert listed.status_code == 200
    assert [row["id"] for row in listed.data["results"]] == [created.data["id"]]
    sale = client.post(
        "/api/v1/sales/",
        {
            "proforma": created.data["id"],
            "lines": [{"variant": variant.id, "quantity": "2"}],
            "payments": [{"method": "cash", "amount": "1200.00"}],
        },
        format="json",
    )
    assert sale.status_code == 201, sale.data
    from sales.models import Proforma

    proforma = Proforma.objects.get(pk=created.data["id"])
    assert proforma.status == Proforma.Status.CONVERTED
    assert proforma.sale_id == sale.data["id"]


def test_une_facture_mise_en_attente_recoit_un_numero_et_se_modifie(login, manager, branch, variant, stocked):
    client = login(manager, branch)
    created = client.post(
        "/api/v1/pending-baskets/", {"lines": [{"variant": variant.id, "quantity": "1"}]}, format="json"
    )
    assert created.status_code == 201, created.data
    assert created.data["number"].startswith("AT-")
    updated = client.patch(
        f"/api/v1/pending-baskets/{created.data['id']}/",
        {"lines": [{"variant": variant.id, "quantity": "3"}]},
        format="json",
    )
    assert updated.status_code == 200, updated.data
    assert updated.data["total_preview"] == "1800.00"
    assert updated.data["number"] == created.data["number"]


# -- Multi-devises (USD/CDF), taux du jour et monnaie mixte --------------------------------------


@pytest.fixture
def usd(currency, company, branch):
    from core.models import Currency, ExchangeRate

    dollar = Currency.objects.create(code="USD", name="Dollar américain", symbol="$", decimal_places=2)
    ExchangeRate.objects.create(
        from_currency=dollar,
        to_currency=currency,
        rate=Decimal("600"),
        effective_at=timezone.localdate(),
        is_active=True,
    )
    return dollar


def test_especes_en_devise_etrangere_avec_monnaie_en_devise_du_ticket(branch, variant, stocked, till, manager, currency, usd):
    """5 USD (3 000 XOF au taux de 600) pour un ticket de 1 200 XOF : 1 800 XOF rendus."""
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[
            {
                "method": PaymentMethod.CASH,
                "amount": Decimal("5"),
                "tendered": Decimal("5"),
                "currency": "USD",
                "change_currency": currency.code,
            }
        ],
        register=register,
        session=session,
    )
    payment = sale.payments.get()
    assert payment.currency == usd
    assert payment.exchange_rate == Decimal("600")
    assert payment.amount_original == Decimal("5.00")
    assert payment.tendered_original == Decimal("5.00")
    assert payment.amount == Decimal("1200.00")
    assert payment.tendered == Decimal("3000.00")
    assert payment.change == Decimal("1800.00")
    assert payment.change_currency == currency
    assert payment.change_original == Decimal("1800.00")
    assert sale.paid_total == Decimal("1200.00")
    assert sale.change_total == Decimal("1800.00")
    assert sale.balance_due == Decimal("0.00")


def test_monnaie_mixte_rendue_en_dollars(branch, variant, stocked, till, manager, usd):
    """Le client paie 5 USD, la caisse rend la monnaie en USD (3,00 USD = 1 800 XOF)."""
    register, session = till
    sale, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        lines=_lines(variant, "2"),
        payments=[
            {
                "method": PaymentMethod.CASH,
                "amount": Decimal("5"),
                "tendered": Decimal("5"),
                "currency": "USD",
                "change_currency": "USD",
            }
        ],
        register=register,
        session=session,
    )
    payment = sale.payments.get()
    assert payment.change_currency == usd
    assert payment.change_rate == Decimal("600")
    assert payment.change_original == Decimal("3.00")
    assert sale.change_total == Decimal("1800.00")


def test_paiement_en_devise_etrangere_sans_taux_refuse(branch, variant, stocked, till, manager):
    from core.models import Currency

    Currency.objects.create(code="EUR", name="Euro", symbol="€", decimal_places=2)
    register, session = till
    with pytest.raises(BusinessRuleViolation) as error:
        services.create_sale(
            branch=branch,
            cashier=manager,
            lines=_lines(variant, "2"),
            payments=[
                {
                    "method": PaymentMethod.CASH,
                    "amount": Decimal("2"),
                    "tendered": Decimal("2"),
                    "currency": "EUR",
                }
            ],
            register=register,
            session=session,
        )
    assert "Aucun taux du jour" in str(error.value)
    assert Sale.objects.count() == 0


def test_vente_api_en_dollars_expose_les_champs_de_devise_et_le_ticket(login, manager, branch, variant, stocked, till, usd):
    client = login(manager, branch)
    response = client.post(
        "/api/v1/sales/",
        {
            "lines": [{"variant": variant.id, "quantity": "2"}],
            "payments": [
                {
                    "method": "cash",
                    "amount": "5.00",
                    "tendered": "5.00",
                    "currency": "USD",
                    "change_currency": "USD",
                }
            ],
        },
        format="json",
    )
    assert response.status_code == 201, response.data
    payment = response.data["payments"][0]
    assert payment["currency_code"] == "USD"
    assert payment["exchange_rate"] == "600.00000000"
    assert payment["amount_original"] == "5.00"
    assert payment["tendered"] == "3000.00"
    assert payment["change_currency_code"] == "USD"
    assert payment["change_original"] == "3.00"
    ticket = client.get(f"/api/v1/sales/{response.data['id']}/ticket/")
    assert ticket.status_code == 200
    assert ticket.data["payload"]["payments"][0]["currency"] == "USD"
    assert ticket.data["payload"]["payments"][0]["amount_original"] == "5.00"
    assert ticket.data["payload"]["payments"][0]["change_original"] == "3.00"


# -- QR de vérification anti-falsification -------------------------------------------------------


def test_le_ticket_porte_un_qr_et_une_adresse_de_verification(login, manager, branch, variant, stocked, till):
    sale, _ = services.create_sale(branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"))
    assert sale.verification_token
    ticket = login(manager, branch).get(f"/api/v1/sales/{sale.id}/ticket/")
    assert ticket.status_code == 200
    payload = ticket.data["payload"]
    assert payload["verification_token"] == sale.verification_token
    assert payload["verify_path"] == f"/verif/{sale.verification_token}/"
    assert payload["verify_url"].startswith("http://testserver/")
    assert "#/verif/" in payload["verify_url"]
    assert payload["verify_qr"].startswith("data:image/svg+xml;base64,")
    assert "Vérifier :" in ticket.data["text"]
    from sales.receipts import build_ticket

    assert build_ticket(sale, request=None)  # sans requête, le ticket texte reste imprimable


def test_le_qr_du_ticket_porte_le_site_de_la_pharmacie_et_l_assistance(login, api, manager, branch, company, variant, stocked, till):
    company.website = "https://pharmacie-test.cd"
    company.phone = "+243 810 000 000"
    company.save(update_fields=["website", "phone"])
    sale, _ = services.create_sale(branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"))
    ticket = login(manager, branch).get(f"/api/v1/sales/{sale.id}/ticket/")
    assert ticket.status_code == 200
    payload = ticket.data["payload"]
    assert payload["company_website"] == "https://pharmacie-test.cd"
    assert payload["verify_url"].startswith("https://pharmacie-test.cd/#/verif/")
    assert "site=https%3A%2F%2Fpharmacie-test.cd" in payload["verify_url"]
    assert "assist=%2B243" in payload["verify_url"]
    assert "Site : https://pharmacie-test.cd" in ticket.data["text"]
    assert "Assistance" not in ticket.data["text"]
    verify = api.get(f"/api/v1/sales/verify/{sale.verification_token}/")
    assert verify.status_code == 200
    assert verify.data["website"] == "https://pharmacie-test.cd"
    assert verify.data["support_phone"] == "+243 999 071 754"


def test_le_qr_du_ticket_utilise_l_adresse_reseau_au_lieu_de_127_0_0_1(manager, branch, variant, stocked, till, monkeypatch):
    from django.test import RequestFactory

    from core import netshare
    from sales.receipts import verify_url

    sale, _ = services.create_sale(branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"))
    monkeypatch.setattr(netshare, "is_enabled", lambda: True)
    monkeypatch.setattr(
        netshare,
        "published",
        lambda: {"port": 8001, "web_available": True, "web_url": "http://192.168.43.214:8001"},
    )
    request = RequestFactory().get("/", HTTP_HOST="127.0.0.1:8001")
    url = verify_url(sale, request=request)
    assert url.startswith("http://192.168.43.214:8001/#/verif/")
    assert "127.0.0.1" not in url
    assert f"verif/{sale.verification_token}/" in url

    # Dès que le site internet de la pharmacie est réglé, il devient la base publique du QR
    # (joignable depuis n'importe quel téléphone, sans Wi-Fi ni Tailscale du poste).
    sale.company.website = "https://www.pharmacie-test.cd/"
    sale.company.save(update_fields=["website"])
    url_site = verify_url(sale, request=request)
    assert url_site.startswith("https://www.pharmacie-test.cd/#/verif/")
    assert "192.168" not in url_site and "127.0.0.1" not in url_site


def test_la_verification_publique_confirme_ou_infirme_un_ticket(api, manager, branch, variant, stocked, till):
    sale, _ = services.create_sale(branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"))
    found = api.get(f"/api/v1/sales/verify/{sale.verification_token}/")
    assert found.status_code == 200
    assert found.data["valid"] is True
    assert found.data["number"] == sale.number
    assert found.data["total"] == "1200.00"
    assert found.data["voided"] is False
    assert "customer" not in found.data
    assert api.get("/api/v1/sales/verify/00000000000000000000000000000000/").status_code == 404
    assert api.get("/api/v1/sales/verify/pas-un-jeton!!/").status_code == 404

    services.void_sale(sale, manager, "Test de vérification")
    voided = api.get(f"/api/v1/sales/verify/{sale.verification_token}/")
    assert voided.status_code == 200
    assert voided.data["valid"] is False
    assert voided.data["voided"] is True


def test_verification_publique_limitee_en_debit(api, settings, manager, branch, variant, stocked):
    settings.CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
    from django.core.cache import cache

    cache.clear()
    for _ in range(60):
        assert api.get("/api/v1/sales/verify/00000000000000000000000000000000/").status_code == 404
    throttled = api.get("/api/v1/sales/verify/00000000000000000000000000000000/")
    assert throttled.status_code == 429


def test_les_totaux_client_suivent_les_ventes_et_l_annulation(branch, variant, stocked, till, manager, buyer):
    register, session = till
    first, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=buyer,
        lines=_lines(variant, "2"),
        payments=_cash("1200"),
        register=register,
        session=session,
    )
    buyer.refresh_from_db()
    assert buyer.total_spent == Decimal("1200.00")
    assert buyer.last_purchase_at == first.occurred_at

    second, _ = services.create_sale(
        branch=branch,
        cashier=manager,
        customer=buyer,
        lines=_lines(variant, "1"),
        payments=_cash("600"),
        register=register,
        session=session,
    )
    buyer.refresh_from_db()
    assert buyer.total_spent == Decimal("1800.00")
    assert buyer.last_purchase_at == second.occurred_at

    services.void_sale(second, manager, "Double encaissement")
    buyer.refresh_from_db()
    assert buyer.total_spent == Decimal("1200.00")
    assert buyer.last_purchase_at == first.occurred_at

    services.void_sale(first, manager, "Vente erron?e")
    buyer.refresh_from_db()
    assert buyer.total_spent == Decimal("0.00")
    assert buyer.last_purchase_at is None


def test_le_bon_de_livraison_liste_quantites_et_sku_avec_octets_escpos(login, manager, branch, variant, stocked, till):
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200")
    )
    response = login(manager, branch).get(f"/api/v1/sales/{sale.id}/delivery-note/")
    assert response.status_code == 200
    assert "BON DE LIVRAISON" in response.data["text"]
    assert sale.number in response.data["text"]
    assert variant.sku in response.data["text"]
    assert "2 x" in response.data["text"]
    import base64

    assert base64.b64decode(response.data["escpos_base64"]).startswith(b"\x1b@")


def test_le_recu_d_avoir_porte_le_numero_le_montant_et_le_remboursement(login, manager, branch, variant, stocked, till):
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash("1200"),
        register=register, session=session,
    )
    retour, _ = services.create_return(
        sale,
        lines=[{"sale_line": sale.lines.get().id, "quantity": Decimal("1")}],
        reason="Produit abîmé",
        user=manager,
        refund=True,
        session=session,
    )
    response = login(manager, branch).get(f"/api/v1/sales-returns/{retour.id}/ticket/")
    assert response.status_code == 200
    texte = response.data["text"]
    assert "AVOIR" in texte
    assert retour.number in texte
    assert sale.number in texte
    assert "600.00" in texte
    assert "Produit abîmé" in texte
    assert response.data["payload"]["refund_method_label"] == "Espèces"
    assert response.data["payload"]["lines"][0]["amount"] == "600.00"
    import base64

    assert base64.b64decode(response.data["escpos_base64"]).startswith(b"\x1b@")


def test_le_libelle_de_ticket_abrege_les_formes_galeniques_longues():
    from types import SimpleNamespace

    from sales.receipts import line_label

    line = SimpleNamespace(
        product_name="AMOXICILLINE 500 MG POUDRE POUR SOLUTION INJECTABLE",
        variant_name="Standard",
    )
    assert line_label(line) == "AMOXICILLINE 500 MG PDR INJ"


def test_la_facture_proforma_abrege_les_formes_et_le_numero_reste_court(login, manager, branch, product, variant, stocked):
    product.name = "AMOXICILLINE 500 MG POUDRE POUR SOLUTION INJECTABLE"
    product.save(update_fields=["name"])
    client = login(manager, branch)
    created = client.post(
        "/api/v1/proformas/", {"lines": [{"variant": variant.id, "quantity": "1"}]}, format="json"
    )
    assert created.status_code == 201, created.data
    assert re.fullmatch(r"[A-Z]{1,4}P\d{7}", created.data["number"])
    assert created.data["document"]["lines"][0]["name"] == "AMOXICILLINE 500 MG PDR INJ"


def test_numerotation_proforma_courte_par_jour_et_initiale(login, manager, branch, variant, stocked):
    from datetime import datetime

    client = login(manager, branch)
    first = client.post(
        "/api/v1/proformas/", {"lines": [{"variant": variant.id, "quantity": "1"}]}, format="json"
    )
    second = client.post(
        "/api/v1/proformas/", {"lines": [{"variant": variant.id, "quantity": "1"}]}, format="json"
    )
    day = timezone.localtime(datetime.fromisoformat(first.data["created_at"])).strftime("%d%m")
    stem = f"{branch.company.resolved_invoice_initials()}P{day}"
    assert first.data["number"] == f"{stem}001"
    assert second.data["number"] == f"{stem}002"


def test_le_ticket_de_vente_abrege_les_formes_galeniques(branch, product, variant, stocked, till, manager):
    product.name = "ARTÉMÉTHER INJECTABLE 80 MG/ML"
    product.save(update_fields=["name"])
    register, session = till
    sale, _ = services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
        register=register, session=session,
    )
    assert ticket_payload(sale)["lines"][0]["name"] == "ARTÉMÉTHER INJ 80 MG/ML"
    texte = build_ticket(sale)
    assert "ARTÉMÉTHER INJ" in texte
    assert "INJECTABLE" not in texte
