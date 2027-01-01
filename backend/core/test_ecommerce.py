"""Synchronisation sortante e-commerce / livraison : signature HMAC, outbox, reprises, UI API."""

import hashlib
import hmac
import json
import threading
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from django.utils import timezone
from rest_framework import status

from conftest import PASSWORD
from cash import services as cash_services
from cash.models import CashRegister
from core import ecommerce
from core.models import EcommerceEndpoint, OutboundEvent
from sales import services as sales_services
from sales.models import PaymentMethod

pytestmark = pytest.mark.django_db

SECRET = "secret-ecommerce-de-test-2026"


def _lines(variant, qty="2"):
    return [{"variant": variant.id, "quantity": qty, "discount_total": "0"}]


def _cash(amount="1200", tendered="1200"):
    return [{"method": PaymentMethod.CASH, "amount": amount, "tendered": tendered}]


@pytest.fixture
def till(branch, company, manager):
    register = CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="C1")
    session = cash_services.open_session(register, manager, 10000)
    return register, session


@pytest.fixture
def webhook():
    received: list[dict] = []
    responses: list[int] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length)
            received.append(
                {
                    "path": self.path,
                    "body": body,
                    "headers": {key: value for key, value in self.headers.items()},
                    "json": json.loads(body.decode("utf-8")),
                }
            )
            code = responses.pop(0) if responses else 200
            self.send_response(code)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield {"url": f"http://127.0.0.1:{server.server_address[1]}/hook", "received": received, "responses": responses}
    server.shutdown()
    server.server_close()


@pytest.fixture
def no_thread(monkeypatch):
    monkeypatch.setattr(ecommerce, "schedule_flush", lambda: None)


def _configure(company, url):
    endpoint = ecommerce.configure_endpoint(company, enabled=True, url=url, secret=SECRET)
    assert endpoint.enabled
    return endpoint


def test_active_webhook_recoit_vente_signee_puis_annulation_et_retour(
    no_thread, company, branch, variant, stocked, manager, till, webhook, django_capture_on_commit_callbacks
):
    register, session = till
    _configure(company, webhook["url"])

    with django_capture_on_commit_callbacks(execute=True):
        sale, _ = sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "2"), payments=_cash(),
            register=register, session=session,
        )
    event = OutboundEvent.objects.get(event_type="sale.created")
    assert event.status == "pending"
    result = ecommerce.deliver_pending()
    assert result["delivered"] == 1
    event.refresh_from_db()
    assert event.status == "delivered"
    assert event.attempts == 1
    assert event.delivered_at is not None
    assert len(webhook["received"]) == 1
    delivery = webhook["received"][0]
    headers = {key.lower(): value for key, value in delivery["headers"].items()}
    assert headers["x-netpharma-event"] == "sale.created"
    assert headers["x-netpharma-delivery"] == str(event.id)
    timestamp = headers["x-netpharma-timestamp"]
    # Vérification côté destinataire : signature HMAC-SHA256 sur horodatage + livraison + corps.
    expected = "sha256=" + hmac.new(
        SECRET.encode(), f"{timestamp}.{event.id}.".encode() + delivery["body"], hashlib.sha256
    ).hexdigest()
    assert headers["x-netpharma-signature"] == expected
    envelope = delivery["json"]
    assert envelope["event"] == "sale.created"
    assert envelope["company"]["name"] == company.name
    assert envelope["branch"]["code"] == branch.code
    data = envelope["data"]
    assert data["number"] == sale.number
    assert data["grand_total"] == "1200.00"
    assert data["currency"] == "XOF"
    assert data["lines"][0]["sku"] == variant.sku
    assert data["lines"][0]["quantity"] == "2.000"
    assert data["payments"][0]["method"] == "cash"
    assert data["branch"]["code"] == branch.code
    # Rejouer deliver_pending ne renvoie pas un événement déjà livré.
    assert ecommerce.deliver_pending()["attempted"] == 0

    with django_capture_on_commit_callbacks(execute=True):
        sales_services.void_sale(sale, manager, "Erreur de saisie")
    voided = OutboundEvent.objects.get(event_type="sale.voided")
    ecommerce.deliver_pending()
    voided.refresh_from_db()
    assert voided.status == "delivered"
    void_body = webhook["received"][-1]["json"]
    assert void_body["event"] == "sale.voided"
    assert void_body["data"]["status"] == "voided"
    assert void_body["data"]["void_reason"] == "Erreur de saisie"

    # Un retour émet aussi un événement (dédupliqué par numéro de retour).
    from sales.models import SaleLine

    line = SaleLine.objects.filter(sale=sale).first()
    # Une vente annulée ne peut pas être retournée : on crée une nouvelle vente pour le retour.
    with django_capture_on_commit_callbacks(execute=True):
        second, _ = sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
            register=register, session=session,
        )
    ecommerce.deliver_pending()
    second_line = second.lines.first()
    with django_capture_on_commit_callbacks(execute=True):
        order, _ = sales_services.create_return(
            second,
            lines=[{"sale_line": second_line.pk, "quantity": "1"}],
            reason="Produit défectueux",
            user=manager,
        )
    returned = OutboundEvent.objects.get(event_type="sale.returned")
    ecommerce.deliver_pending()
    returned.refresh_from_db()
    assert returned.status == "delivered"
    body = webhook["received"][-1]["json"]
    assert body["event"] == "sale.returned"
    assert body["data"]["return"]["number"] == order.number
    assert body["data"]["return"]["reason"] == "Produit défectueux"
    assert line is not None


def test_echec_5xx_retente_avec_backoff_puis_4xx_abandonne(
    no_thread, company, branch, variant, stocked, manager, till, webhook, django_capture_on_commit_callbacks
):
    register, session = till
    _configure(company, webhook["url"])
    with django_capture_on_commit_callbacks(execute=True):
        sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
            register=register, session=session,
        )
    event = OutboundEvent.objects.get(event_type="sale.created")
    webhook["responses"].extend([503, 200])
    now = timezone.now()
    result = ecommerce.deliver_pending(now=now)
    assert result["delivered"] == 0
    event.refresh_from_db()
    assert event.status == "pending"
    assert event.attempts == 1
    assert event.last_status_code == 503
    assert event.next_attempt_at > now + timedelta(seconds=20)
    # Pas encore dû : rien n'est tenté avant le délai.
    assert ecommerce.deliver_pending(now=now + timedelta(seconds=5))["attempted"] == 0
    # À l'échéance suivante, le serveur répond 200 : livré.
    second = ecommerce.deliver_pending(now=event.next_attempt_at + timedelta(seconds=1))
    assert second["delivered"] == 1
    event.refresh_from_db()
    assert event.status == "delivered"
    assert event.attempts == 2

    # Un 400 est un refus définitif : aucun nouvel essai.
    with django_capture_on_commit_callbacks(execute=True):
        sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
            register=register, session=session,
        )
    event2 = OutboundEvent.objects.exclude(pk=event.pk).get(event_type="sale.created")
    webhook["responses"].append(400)
    ecommerce.deliver_pending()
    event2.refresh_from_db()
    assert event2.status == "failed"
    assert event2.attempts == 1
    assert "HTTP 400" in event2.last_error
    assert ecommerce.deliver_pending(now=timezone.now() + timedelta(days=1))["attempted"] == 0


def test_echecs_repetes_abandonnent_apres_le_nombre_maximal_de_tentatives(
    no_thread, company, branch, variant, stocked, manager, till, webhook, django_capture_on_commit_callbacks, monkeypatch
):
    register, session = till
    _configure(company, webhook["url"])
    with django_capture_on_commit_callbacks(execute=True):
        sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
            register=register, session=session,
        )
    event = OutboundEvent.objects.get(event_type="sale.created")
    webhook["responses"].extend([500] * ecommerce.MAX_ATTEMPTS)
    now = timezone.now()
    for _ in range(ecommerce.MAX_ATTEMPTS):
        ecommerce.deliver_pending(now=now)
        event.refresh_from_db()
        now = event.next_attempt_at + timedelta(seconds=1)
    assert event.status == "failed"
    assert event.attempts == ecommerce.MAX_ATTEMPTS
    assert "Nombre maximal" in event.last_error


def test_sans_webhook_actif_aucun_evenement_n_est_cree(
    no_thread, company, branch, variant, stocked, manager, till, django_capture_on_commit_callbacks
):
    register, session = till
    with django_capture_on_commit_callbacks(execute=True):
        sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
            register=register, session=session,
        )
    assert OutboundEvent.objects.count() == 0


def test_api_ecommerce_masque_le_secret_et_reserve_les_settings(
    no_thread, login, company, branch, manager, super_admin, cashier, webhook, django_capture_on_commit_callbacks
):
    manager_client = login(manager, branch)
    assert manager_client.get("/api/v1/ecommerce/").status_code == 403
    assert manager_client.post("/api/v1/ecommerce/", {"action": "configure", "password": PASSWORD}, format="json").status_code == 403
    cashier_client = login(cashier, branch)
    assert cashier_client.get("/api/v1/ecommerce/").status_code == 403

    admin = login(super_admin, branch)
    initial = admin.get("/api/v1/ecommerce/")
    assert initial.status_code == 200
    assert initial.data["enabled"] is False
    assert initial.data["secret_configured"] is False

    # URL non HTTPS refusée (hors boucle locale) et secret trop court refusé.
    bad = admin.post(
        "/api/v1/ecommerce/",
        {"action": "configure", "password": PASSWORD, "enabled": True, "url": "http://ecommerce.example.com/hook", "secret": SECRET},
        format="json",
    )
    assert bad.status_code == 400
    assert "https" in bad.data["detail"].lower()
    short = admin.post(
        "/api/v1/ecommerce/",
        {"action": "configure", "password": PASSWORD, "enabled": True, "url": webhook["url"], "secret": "court"},
        format="json",
    )
    assert short.status_code == 400

    with django_capture_on_commit_callbacks(execute=True):
        saved = admin.post(
            "/api/v1/ecommerce/",
            {"action": "configure", "password": PASSWORD, "enabled": True, "url": webhook["url"], "secret": SECRET},
            format="json",
        )
    assert saved.status_code == 200, saved.data
    assert saved.data["enabled"] is True
    assert saved.data["secret_configured"] is True
    assert saved.data["secret_hint"] == "…2026"
    assert SECRET not in json.dumps(saved.data)
    assert EcommerceEndpoint.objects.get(company=company).secret == SECRET

    # Un secret vide conserve le secret existant ; l'état courant ne le divulgue jamais.
    with django_capture_on_commit_callbacks(execute=True):
        kept = admin.post(
            "/api/v1/ecommerce/",
            {"action": "configure", "password": PASSWORD, "enabled": True, "url": webhook["url"], "secret": ""},
            format="json",
        )
    assert kept.status_code == 200
    assert EcommerceEndpoint.objects.get(company=company).secret == SECRET
    assert SECRET not in json.dumps(kept.data)
    assert SECRET not in json.dumps(admin.get("/api/v1/ecommerce/").data)

    # Affichage explicite pour copie : mot de passe du compte obligatoire, puis journal d'audit.
    from audit.models import AuditLog

    without_password = admin.post("/api/v1/ecommerce/", {"action": "reveal"}, format="json")
    assert without_password.status_code == 403
    wrong_password = admin.post(
        "/api/v1/ecommerce/", {"action": "reveal", "password": "mauvais"}, format="json"
    )
    assert wrong_password.status_code == 403
    with django_capture_on_commit_callbacks(execute=True):
        revealed = admin.post(
            "/api/v1/ecommerce/", {"action": "reveal", "password": PASSWORD}, format="json"
        )
    assert revealed.status_code == 200, revealed.data
    assert revealed.data["secret"] == SECRET
    assert AuditLog.objects.filter(
        model_name="EcommerceEndpoint", reason__contains="Consultation du secret partagé"
    ).exists()

    # Événement de test signé et livré, puis relance des échecs.
    with django_capture_on_commit_callbacks(execute=True):
        tested = admin.post("/api/v1/ecommerce/", {"action": "test"}, format="json")
    assert tested.status_code == 200, tested.data
    assert tested.data["flush"]["delivered"] == 1
    assert tested.data["stats"]["delivered"] == 1
    assert webhook["received"][-1]["json"]["event"] == "test"

    from audit.models import AuditLog

    assert AuditLog.objects.filter(model_name="EcommerceEndpoint", reason__contains="test").exists()


def test_relance_manuelle_des_evenements_en_echec(
    no_thread, login, super_admin, company, branch, manager, variant, stocked, till, webhook, django_capture_on_commit_callbacks
):
    register, session = till
    _configure(company, webhook["url"])
    with django_capture_on_commit_callbacks(execute=True):
        sales_services.create_sale(
            branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
            register=register, session=session,
        )
    event = OutboundEvent.objects.get(event_type="sale.created")
    webhook["responses"].append(400)
    ecommerce.deliver_pending()
    event.refresh_from_db()
    assert event.status == "failed"

    admin = login(super_admin, branch)
    retried = admin.post(
        "/api/v1/ecommerce/", {"action": "retry", "event_id": str(event.id)}, format="json"
    )
    assert retried.status_code == 200, retried.data
    event.refresh_from_db()
    assert event.status == "delivered"
    assert retried.data["flush"]["delivered"] == 1

    # Identifiant inconnu ou invalide : 400 lisible, jamais 500.
    assert admin.post("/api/v1/ecommerce/", {"action": "retry", "event_id": "inconnu"}, format="json").status_code == 400
    assert admin.post("/api/v1/ecommerce/", {"action": "inconnue"}, format="json").status_code == 400


@pytest.mark.django_db(transaction=True)
def test_le_thread_d_arriere_plan_livre_les_evenements(company, branch, variant, stocked, manager, till, webhook):
    register, session = till
    _configure(company, webhook["url"])
    # Transaction réelle (autocommit) : le fil démarre après le commit et livre tout seul.
    sales_services.create_sale(
        branch=branch, cashier=manager, lines=_lines(variant, "1"), payments=_cash("600"),
        register=register, session=session,
    )
    ecommerce.wait_for_outbox(10)
    event = OutboundEvent.objects.get(event_type="sale.created")
    assert event.status == "delivered"
    assert len(webhook["received"]) == 1


def test_modifier_la_synchronisation_ecommerce_exige_le_mot_de_passe(
    no_thread, login, company, branch, super_admin, webhook
):
    admin = login(super_admin, branch)
    without = admin.post(
        "/api/v1/ecommerce/",
        {"action": "configure", "enabled": True, "url": webhook["url"], "secret": SECRET},
        format="json",
    )
    assert without.status_code == 403
    assert "mot de passe" in without.data["detail"].lower()
    wrong = admin.post(
        "/api/v1/ecommerce/",
        {"action": "configure", "enabled": True, "url": webhook["url"], "secret": SECRET, "password": "mauvais"},
        format="json",
    )
    assert wrong.status_code == 403
    assert not EcommerceEndpoint.objects.filter(company=company).exists()
