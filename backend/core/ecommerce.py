"""Synchronisation sortante e-commerce / livraison : webhook signé, outbox persistant, reprises.

Chaque vente (ou annulation, ou retour) crée un événement dans l'outbox locale après validation de
la transaction. Un fil d'envoi en arrière-plan poste l'événement au service e-commerce avec une
signature HMAC-SHA256 :

    X-NetPharma-Event       type d'événement (ex. sale.created)
    X-NetPharma-Delivery    identifiant unique de la livraison (UUID de l'événement)
    X-NetPharma-Timestamp   heures Unix signées
    X-NetPharma-Signature   sha256=HMAC(secret, "<timestamp>.<delivery>." + corps brut)

Le service destinataire recalcule la signature, refuse un horodatage trop ancien puis crée la
commande / l'étiquette de livraison. En cas d'échec réseau ou 5xx, l'événement est réessayé avec
un backoff croissant (30 s, 2 min, 10 min, 30 min, 2 h, 6 h, 12 h) avant de passer en échec
définitif ; l'interface Paramètres permet de relancer les événements en échec. Une réponse 4xx
(hors 408/425/429) est considérée comme un refus définitif : inutile de réessayer.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import socket
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import timedelta

from django.db import IntegrityError, close_old_connections, transaction
from django.db.models import Count, Min
from django.utils import timezone

from core import permission_codes as pc  # noqa: F401 — documente la permission requise côté vue
from core.models import EcommerceEndpoint, OutboundEvent
from core.net_guard import UnsafeUrl, open_outbound, validate_outbound_url

MAX_ATTEMPTS = 8
RETRY_DELAYS_SECONDS = (30, 120, 600, 1800, 7200, 21600, 43200)
DELIVERY_TIMEOUT = 10
MIN_SECRET_LENGTH = 16
RETRYABLE_HTTP = {408, 425, 429}
MAX_ERROR_LENGTH = 255
logger = logging.getLogger(__name__)


class EcommerceError(Exception):
    """Erreur lisible par le gérant."""


_cond = threading.Condition()
_wake = False
_worker_thread: threading.Thread | None = None
_delivery_lock = threading.Lock()


# -- configuration -------------------------------------------------------------------------------


def get_endpoint(company):
    if company is None:
        return None
    company_id = getattr(company, "pk", company)
    return EcommerceEndpoint.objects.filter(company_id=company_id).first()


def configure_endpoint(
    company,
    *,
    enabled: bool,
    url: str | None = None,
    secret: str | None = None,
    clear_secret: bool = False,
) -> EcommerceEndpoint:
    """Enregistre la configuration. Un secret vide laisse celui déjà en place inchangé."""
    if company is None:
        raise EcommerceError("Aucune entreprise configurée sur ce poste.")
    endpoint = get_endpoint(company) or EcommerceEndpoint(company=company)
    if url is not None:
        clean = str(url or "").strip()
        if clean:
            try:
                clean = validate_outbound_url(clean, label="L'URL du webhook e-commerce")
            except UnsafeUrl as exc:
                raise EcommerceError(str(exc)) from exc
        endpoint.url = clean
    if clear_secret:
        endpoint.secret = ""
    if secret is not None and str(secret).strip():
        candidate = str(secret).strip()
        if len(candidate) < MIN_SECRET_LENGTH:
            raise EcommerceError(
                f"Le secret partagé doit contenir au moins {MIN_SECRET_LENGTH} caractères."
            )
        if len(candidate) > 128:
            raise EcommerceError("Le secret partagé est trop long (128 caractères maximum).")
        endpoint.secret = candidate
    endpoint.enabled = bool(enabled)
    if endpoint.enabled:
        if not endpoint.url:
            raise EcommerceError(
                "Renseignez l'URL du webhook e-commerce avant d'activer la synchronisation."
            )
        if len(endpoint.secret) < MIN_SECRET_LENGTH:
            raise EcommerceError(
                "Générez ou saisissez un secret partagé (16 caractères minimum) avant d'activer "
                "la synchronisation."
            )
    endpoint.save()
    return endpoint


def _iso(value):
    return value.isoformat() if value else None


def serialize_event(event: OutboundEvent, *, include_data: bool = False) -> dict:
    row = {
        "id": str(event.id),
        "event_type": event.event_type,
        "event_label": event.get_event_type_display(),
        "object_id": event.object_id,
        "branch_id": event.branch_id,
        "status": event.status,
        "status_label": event.get_status_display(),
        "attempts": event.attempts,
        "next_attempt_at": _iso(event.next_attempt_at),
        "last_attempt_at": _iso(event.last_attempt_at),
        "delivered_at": _iso(event.delivered_at),
        "last_status_code": event.last_status_code,
        "last_error": event.last_error,
        "created_at": _iso(event.created_at),
    }
    if include_data:
        row["data"] = event.data
    return row


def status_for(company) -> dict:
    endpoint = get_endpoint(company)
    counts = {
        row["status"]: row["n"]
        for row in OutboundEvent.objects.filter(company=company).values("status").annotate(n=Count("id"))
    }
    events = list(
        OutboundEvent.objects.filter(company=company).select_related("branch").order_by("-created_at")[:25]
    )
    return {
        "enabled": bool(endpoint and endpoint.enabled),
        "url": endpoint.url if endpoint else "",
        "secret_configured": bool(endpoint and endpoint.secret),
        "secret_hint": ("…" + endpoint.secret[-4:]) if endpoint and len(endpoint.secret) >= 4 else "",
        "last_delivery_at": _iso(endpoint.last_delivery_at) if endpoint else None,
        "last_error": endpoint.last_error if endpoint else "",
        "stats": {
            "pending": counts.get(OutboundEvent.Status.PENDING, 0),
            "delivered": counts.get(OutboundEvent.Status.DELIVERED, 0),
            "failed": counts.get(OutboundEvent.Status.FAILED, 0),
        },
        "events": [serialize_event(event) for event in events],
        "signature_header": "X-NetPharma-Signature",
        "signature_format": "sha256=HMAC_SHA256(secret, timestamp + '.' + delivery_id + '.' + body)",
    }


# -- file d'événements ---------------------------------------------------------------------------


def _endpoint_ready(company_id) -> EcommerceEndpoint | None:
    endpoint = EcommerceEndpoint.objects.filter(company_id=company_id).first()
    if endpoint is None or not endpoint.enabled or not endpoint.url or not endpoint.secret:
        return None
    return endpoint


def enqueue_event(
    *,
    company,
    branch=None,
    event_type: str,
    object_id: str,
    data: dict,
    dedupe_key: str,
) -> OutboundEvent | None:
    """Range un événement dans l'outbox si la synchronisation est active. Idempotent par clé."""
    company_id = getattr(company, "pk", company)
    branch_id = getattr(branch, "pk", branch)
    if _endpoint_ready(company_id) is None:
        return None
    try:
        with transaction.atomic():
            event = OutboundEvent.objects.create(
                company_id=company_id,
                branch_id=branch_id,
                event_type=event_type,
                object_id=str(object_id)[:64],
                data=data,
                dedupe_key=dedupe_key[:128],
            )
    except IntegrityError:
        return OutboundEvent.objects.filter(dedupe_key=dedupe_key[:128]).first()
    transaction.on_commit(schedule_flush)
    return event


def send_test_event(company) -> OutboundEvent:
    endpoint = get_endpoint(company)
    if endpoint is None or not endpoint.enabled:
        raise EcommerceError("Activez d'abord la synchronisation e-commerce puis réessayez.")
    event = enqueue_event(
        company=company,
        event_type=OutboundEvent.EventType.TEST,
        object_id="test",
        data={"message": "Test de connexion NetPharma+ : la signature et le transport fonctionnent."},
        dedupe_key=f"test-{uuid.uuid4().hex[:24]}",
    )
    if event is None:
        raise EcommerceError("La synchronisation e-commerce n'est pas correctement configurée.")
    return event


def retry_event(company, event_id) -> OutboundEvent:
    event = OutboundEvent.objects.filter(company=company, pk=event_id).first()
    if event is None:
        raise EcommerceError("Événement introuvable.")
    if event.status == OutboundEvent.Status.DELIVERED:
        raise EcommerceError("Cet événement a déjà été livré.")
    event.status = OutboundEvent.Status.PENDING
    event.attempts = 0
    event.next_attempt_at = timezone.now()
    event.last_error = ""
    event.last_status_code = None
    event.save(update_fields=["status", "attempts", "next_attempt_at", "last_error", "last_status_code", "updated_at"])
    schedule_flush()
    return event


def retry_failed(company) -> int:
    updated = OutboundEvent.objects.filter(
        company=company, status=OutboundEvent.Status.FAILED
    ).update(
        status=OutboundEvent.Status.PENDING,
        attempts=0,
        next_attempt_at=timezone.now(),
        last_error="",
        last_status_code=None,
        updated_at=timezone.now(),
    )
    if updated:
        schedule_flush()
    return updated


# -- livraison signée ----------------------------------------------------------------------------


def build_envelope(event: OutboundEvent) -> dict:
    return {
        "id": str(event.id),
        "event": event.event_type,
        "created_at": _iso(event.created_at),
        "company": {"id": event.company_id, "name": getattr(event.company, "name", "")},
        "branch": (
            {
                "id": event.branch_id,
                "code": getattr(event.branch, "code", ""),
                "name": getattr(event.branch, "name", ""),
            }
            if event.branch_id
            else None
        ),
        "data": event.data,
    }


def signature_for(secret: str, timestamp: str, delivery_id: str, body: bytes) -> str:
    message = f"{timestamp}.{delivery_id}.".encode("utf-8") + body
    digest = hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def _backoff(attempts: int) -> timedelta:
    index = min(max(attempts - 1, 0), len(RETRY_DELAYS_SECONDS) - 1)
    return timedelta(seconds=RETRY_DELAYS_SECONDS[index])


def _deliver(event: OutboundEvent, endpoint: EcommerceEndpoint, *, now=None) -> OutboundEvent:
    now = now or timezone.now()
    envelope = build_envelope(event)
    body = json.dumps(envelope, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    timestamp = str(int(now.timestamp()))
    delivery_id = str(event.id)
    headers = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "NetPharmaPlus-outbox/1.0",
        "X-NetPharma-Event": event.event_type,
        "X-NetPharma-Delivery": delivery_id,
        "X-NetPharma-Timestamp": timestamp,
        "X-NetPharma-Signature": signature_for(endpoint.secret, timestamp, delivery_id, body),
    }
    request = urllib.request.Request(endpoint.url, data=body, headers=headers, method="POST")
    event.attempts = event.attempts + 1
    event.last_attempt_at = now
    permanent = False
    status_code = None
    error = ""
    delivered = False
    try:
        with open_outbound(
            request, timeout=DELIVERY_TIMEOUT, label="L'URL du webhook e-commerce", follow_redirects=False
        ) as response:
            status_code = getattr(response, "status", 200) or 200
            response.read(2048)
            delivered = 200 <= status_code < 300
            if not delivered:
                error = f"Le service e-commerce a répondu HTTP {status_code}."
                permanent = 400 <= status_code < 500 and status_code not in RETRYABLE_HTTP
    except urllib.error.HTTPError as exc:
        status_code = exc.code
        error = f"Le service e-commerce a répondu HTTP {exc.code}."
        permanent = 400 <= exc.code < 500 and exc.code not in RETRYABLE_HTTP
        try:
            exc.close()
        except Exception:  # noqa: BLE001
            pass
    except UnsafeUrl as exc:
        permanent = True
        error = str(exc)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError, socket.timeout):
        error = "Connexion au service e-commerce impossible. Nouvel essai programmé."

    event.last_status_code = status_code
    if delivered:
        event.status = OutboundEvent.Status.DELIVERED
        event.delivered_at = now
        event.last_error = ""
        event.next_attempt_at = now
    else:
        event.last_error = (error or "Échec de livraison.")[:MAX_ERROR_LENGTH]
        if permanent or event.attempts >= MAX_ATTEMPTS:
            event.status = OutboundEvent.Status.FAILED
            if permanent:
                event.last_error = (error + " Livraison abandonnée.")[:MAX_ERROR_LENGTH]
            else:
                event.last_error = (error + " Nombre maximal de tentatives atteint.")[:MAX_ERROR_LENGTH]
        else:
            event.status = OutboundEvent.Status.PENDING
            event.next_attempt_at = now + _backoff(event.attempts)
    event.save(
        update_fields=[
            "attempts",
            "last_attempt_at",
            "status",
            "last_status_code",
            "last_error",
            "delivered_at",
            "next_attempt_at",
            "updated_at",
        ]
    )
    if delivered:
        endpoint.last_delivery_at = now
        endpoint.last_error = ""
    else:
        endpoint.last_error = event.last_error
    endpoint.save(update_fields=["last_delivery_at", "last_error", "updated_at"])
    return event


def deliver_pending(*, limit: int = 50, now=None) -> dict:
    """Livre les événements dus. Ne lève jamais : renvoie les compteurs de la file."""
    with _delivery_lock:
        return _deliver_pending_locked(limit=limit, now=now)


def _deliver_pending_locked(*, limit: int = 50, now=None) -> dict:
    now = now or timezone.now()
    delivered = 0
    failed = 0
    attempted = 0
    events = list(
        OutboundEvent.objects.filter(
            status=OutboundEvent.Status.PENDING, next_attempt_at__lte=now
        )
        .select_related("company", "branch")
        .order_by("created_at")[: max(1, min(int(limit), 200))]
    )
    endpoints: dict[int, EcommerceEndpoint | None] = {}
    for event in events:
        if event.company_id not in endpoints:
            endpoints[event.company_id] = _endpoint_ready(event.company_id)
        endpoint = endpoints[event.company_id]
        if endpoint is None:
            continue
        result = _deliver(event, endpoint, now=now)
        attempted += 1
        if result.status == OutboundEvent.Status.DELIVERED:
            delivered += 1
        elif result.status == OutboundEvent.Status.FAILED:
            failed += 1
    ready = OutboundEvent.objects.filter(
        status=OutboundEvent.Status.PENDING,
        company__ecommerce_endpoint__enabled=True,
    ).exclude(company__ecommerce_endpoint__url="")
    next_due = ready.aggregate(value=Min("next_attempt_at"))["value"]
    return {
        "attempted": attempted,
        "delivered": delivered,
        "failed": failed,
        "remaining": ready.count(),
        "next_due": next_due,
    }


def _worker_loop() -> None:
    global _worker_thread, _wake
    try:
        while True:
            close_old_connections()
            try:
                result = deliver_pending()
            except Exception:  # noqa: BLE001 — le fil ne doit jamais tuer le serveur
                logger.exception("Échec du fil d'envoi e-commerce")
                result = {"remaining": 0, "next_due": None}
            next_due = result.get("next_due")
            if not result.get("remaining") or next_due is None:
                break
            delay = max(0.0, (next_due - timezone.now()).total_seconds())
            if delay > 0:
                with _cond:
                    if not _wake:
                        _cond.wait(timeout=min(delay, 300.0))
                    _wake = False
    finally:
        close_old_connections()
        with _cond:
            _worker_thread = None


def schedule_flush() -> None:
    """Réveille le fil d'envoi en arrière-plan (sans bloquer la caisse)."""
    global _worker_thread, _wake
    with _cond:
        _wake = True
        if _worker_thread is not None and _worker_thread.is_alive():
            _cond.notify_all()
            return
        thread = threading.Thread(target=_worker_loop, name="netpharma-ecommerce-outbox", daemon=True)
        _worker_thread = thread
        thread.start()


def wait_for_outbox(timeout: float = 10.0) -> None:
    """Attend la fin du fil d'envoi (tests et scripts d'exploitation)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        thread = _worker_thread
        if thread is None or not thread.is_alive():
            return
        thread.join(0.1)


# -- données métier ------------------------------------------------------------------------------


def _money(value) -> str:
    return str(value if value is not None else "0.00")


def sale_payload(sale) -> dict:
    """Instantané JSON d'une vente : assez pour créer commande, bon de livraison et ticket e-commerce."""
    lines = []
    for line in sale.lines.all().order_by("position"):
        lines.append(
            {
                "sale_line_id": line.pk,
                "variant_id": line.variant_id,
                "sku": line.sku,
                "barcode": line.barcode,
                "product_name": line.product_name,
                "variant_name": line.variant_name,
                "quantity": str(line.quantity),
                "unit_price": _money(line.unit_price),
                "discount_total": _money(line.discount_total),
                "tax_amount": _money(line.tax_amount),
                "line_total": _money(line.line_total),
            }
        )
    payments = []
    for payment in sale.payments.all().order_by("id"):
        payments.append(
            {
                "method": payment.method,
                "currency": payment.currency.code if payment.currency_id else "",
                "amount": _money(payment.amount),
                "amount_original": _money(payment.amount_original),
                "tendered": _money(payment.tendered),
                "change": _money(payment.change),
                "change_original": _money(payment.change_original),
                "reference": payment.reference,
                "operator": payment.operator,
            }
        )
    customer = None
    if sale.customer_id:
        client = sale.customer
        customer = {
            "id": client.pk,
            "code": client.code,
            "name": client.name,
            "phone": client.phone,
            "email": client.email,
            "address": client.address,
            "area": getattr(client, "area", ""),
            "commune": getattr(client, "commune", ""),
            "city": client.city,
        }
    return {
        "sale_id": sale.pk,
        "number": sale.number,
        "status": sale.status,
        "source": sale.source,
        "occurred_at": _iso(sale.occurred_at),
        "branch": {
            "id": sale.branch_id,
            "code": getattr(sale.branch, "code", ""),
            "name": getattr(sale.branch, "name", ""),
            "address": getattr(sale.branch, "address", ""),
            "phone": getattr(sale.branch, "phone", ""),
        },
        "currency": sale.currency.code if sale.currency_id else "",
        "subtotal": _money(sale.subtotal),
        "discount_total": _money(sale.discount_total),
        "tax_total": _money(sale.tax_total),
        "grand_total": _money(sale.grand_total),
        "paid_total": _money(sale.paid_total),
        "change_total": _money(sale.change_total),
        "credit_amount": _money(sale.credit_amount),
        "customer": customer,
        "lines": lines,
        "payments": payments,
        "notes": sale.notes,
        "verification_token": sale.verification_token,
    }


def _notify_sale_event(sale, event_type: str, *, dedupe_prefix: str, extra: dict | None = None) -> None:
    sale_id = sale.pk
    company_id = sale.company_id
    branch_id = sale.branch_id

    def _callback():
        if _endpoint_ready(company_id) is None:
            return
        from sales.models import Sale

        fresh = (
            Sale.objects.select_related("company", "branch", "customer", "currency")
            .prefetch_related("lines", "payments__currency")
            .filter(pk=sale_id)
            .first()
        )
        if fresh is None:
            return
        payload = sale_payload(fresh)
        if extra:
            payload.update(extra)
        enqueue_event(
            company=company_id,
            branch=branch_id,
            event_type=event_type,
            object_id=str(sale_id),
            data=payload,
            dedupe_key=f"{dedupe_prefix}-{sale_id}",
        )

    transaction.on_commit(_callback)


def notify_sale_created(sale) -> None:
    _notify_sale_event(
        sale, OutboundEvent.EventType.SALE_CREATED, dedupe_prefix="sale-created"
    )


def notify_sale_voided(sale, reason: str = "") -> None:
    _notify_sale_event(
        sale,
        OutboundEvent.EventType.SALE_VOIDED,
        dedupe_prefix="sale-voided",
        extra={
            "voided_at": _iso(sale.voided_at),
            "void_reason": reason or sale.void_reason,
        },
    )


def notify_sale_returned(sale, return_order) -> None:
    sale_id = sale.pk
    company_id = sale.company_id
    branch_id = sale.branch_id
    return_id = return_order.pk

    def _callback():
        if _endpoint_ready(company_id) is None:
            return
        from sales.models import Return, Sale

        fresh = (
            Sale.objects.select_related("company", "branch", "customer", "currency")
            .prefetch_related("lines", "payments__currency")
            .filter(pk=sale_id)
            .first()
        )
        order = Return.objects.prefetch_related("lines").filter(pk=return_id).first()
        if fresh is None or order is None:
            return
        payload = {
            "sale": sale_payload(fresh),
            "return": {
                "id": order.pk,
                "number": order.number,
                "reason": order.reason,
                "restock": order.restock,
                "refund_amount": _money(order.refund_amount),
                "refund_method": order.refund_method,
                "created_at": _iso(order.created_at),
                "lines": [
                    {
                        "sale_line_id": line.sale_line_id,
                        "quantity": str(line.quantity),
                        "amount": _money(line.amount),
                    }
                    for line in order.lines.all().order_by("id")
                ],
            },
        }
        enqueue_event(
            company=company_id,
            branch=branch_id,
            event_type=OutboundEvent.EventType.SALE_RETURNED,
            object_id=str(return_id),
            data=payload,
            dedupe_key=f"sale-returned-{return_id}",
        )

    transaction.on_commit(_callback)
