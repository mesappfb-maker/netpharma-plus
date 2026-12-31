"""Liaison NetPharma+ → site Bella (SITE OFFICINE) : demandes clients et réponses.

La configuration (URL du site + clé de liaison) est rangée par branche dans ``SystemSetting``
(clé ``site_liaison``). La clé n'est jamais renvoyée en clair par l'API : seul un indice de
ses 4 derniers caractères est exposé.

Tous les appels sortants passent par ``core.net_guard.open_outbound`` : HTTPS obligatoire
(HTTP localhost accepté pour un test local), aucune redirection, aucun proxy, adresse interne
refusée.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request

from django.utils import timezone

from core.exceptions import BusinessRuleViolation
from core.models import SystemSetting
from core.net_guard import UnsafeUrl, open_outbound, validate_outbound_url

SETTING_KEY = "site_liaison"
MIN_KEY_LENGTH = 16
MAX_KEY_LENGTH = 128
_ID_RE = re.compile(r"^[a-f0-9]{8,32}$")
_STATUSES = {"nouvelle": "Nouvelle", "repondue": "Répondue", "traitee": "Traitée"}


def _empty_config() -> dict:
    return {
        "site_url": "",
        "liaison_key": "",
        "enabled": False,
        "last_revision": "",
        "last_sync_at": None,
        "last_error": "",
    }


def _row(branch):
    return SystemSetting.objects.filter(key=SETTING_KEY, branch=branch).first()


def get_config(branch) -> dict:
    row = _row(branch)
    config = _empty_config()
    if row is not None and isinstance(row.value, dict):
        for field in config:
            value = row.value.get(field)
            if value is not None:
                config[field] = value
    return config


def is_configured(config: dict) -> bool:
    return bool(
        config.get("enabled")
        and config.get("site_url")
        and len(str(config.get("liaison_key") or "")) >= MIN_KEY_LENGTH
    )


def serialize_config(config: dict) -> dict:
    key = str(config.get("liaison_key") or "")
    return {
        "configured": bool(config.get("site_url") and len(key) >= MIN_KEY_LENGTH),
        "enabled": bool(config.get("enabled")),
        "site_url": str(config.get("site_url") or ""),
        "key_hint": ("…" + key[-4:]) if len(key) >= 4 else "",
        "last_revision": str(config.get("last_revision") or ""),
        "last_sync_at": config.get("last_sync_at"),
        "last_error": str(config.get("last_error") or ""),
    }


def save_config(branch, *, site_url: str, liaison_key: str | None = None) -> dict:
    config = get_config(branch)
    clean_url = str(site_url or "").strip().rstrip("/")
    if not clean_url:
        raise BusinessRuleViolation("Renseignez l'adresse HTTPS du site Bella.")
    try:
        clean_url = validate_outbound_url(clean_url, label="L'adresse du site Bella").rstrip("/")
    except UnsafeUrl as exc:
        raise BusinessRuleViolation(str(exc)) from exc
    key = config.get("liaison_key") or ""
    if liaison_key is not None and str(liaison_key).strip():
        candidate = str(liaison_key).strip()
        if len(candidate) < MIN_KEY_LENGTH or len(candidate) > MAX_KEY_LENGTH:
            raise BusinessRuleViolation(
                f"La clé de liaison doit contenir entre {MIN_KEY_LENGTH} et {MAX_KEY_LENGTH} caractères."
            )
        key = candidate
    if len(key) < MIN_KEY_LENGTH:
        raise BusinessRuleViolation("Renseignez la clé de liaison du site (16 caractères minimum).")
    config.update(
        {
            "site_url": clean_url,
            "liaison_key": key,
            "enabled": True,
            "last_error": "",
            # Le changement de site ou de clé repart d'une révision vierge.
            "last_revision": "",
        }
    )
    SystemSetting.objects.update_or_create(
        key=SETTING_KEY,
        branch=branch,
        company=None,
        defaults={
            "value": config,
            "description": "Liaison Commandes en ligne avec le site officine (URL + clé).",
        },
    )
    return config


def _save_runtime(branch, config: dict, *, revision=None, error=None) -> None:
    if revision is not None:
        config["last_revision"] = revision
    if error is not None:
        config["last_error"] = str(error)[:255]
        if error == "":
            config["last_sync_at"] = timezone.now().isoformat()
    SystemSetting.objects.update_or_create(
        key=SETTING_KEY,
        branch=branch,
        company=None,
        defaults={
            "value": config,
            "description": "Liaison Commandes en ligne avec le site officine (URL + clé).",
        },
    )


def _configured(branch) -> dict:
    config = get_config(branch)
    if not is_configured(config):
        raise BusinessRuleViolation(
            "La liaison au site Bella n'est pas configurée pour cette branche. "
            "Ouvrez les réglages de la liaison pour saisir l'adresse du site et la clé."
        )
    return config


def _call(branch, method: str, path: str, *, payload=None, timeout: float = 25, binary: bool = False):
    config = _configured(branch)
    base = str(config["site_url"]).rstrip("/")
    url = base + path
    data = None
    headers = {
        "Accept": "*/*" if binary else "application/json",
        "User-Agent": "NetPharmaPlus-liaison/1.0",
        "x-liaison-cle": str(config["liaison_key"]),
    }
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with open_outbound(
            request,
            timeout=timeout,
            label="L'adresse du site Bella",
            follow_redirects=False,
        ) as response:
            raw = response.read()
            content_type = response.headers.get("Content-Type", "") if getattr(response, "headers", None) else ""
            if binary:
                return raw, content_type
            try:
                return json.loads(raw.decode("utf-8")) if raw else {}
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise BusinessRuleViolation("Le site Bella a renvoyé une réponse illisible.") from exc
    except urllib.error.HTTPError as exc:
        try:
            raw = exc.read(4096)
        except Exception:  # noqa: BLE001
            raw = b""
        message = ""
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
            message = str(body.get("error") or body.get("detail") or "") if isinstance(body, dict) else ""
        except (UnicodeDecodeError, json.JSONDecodeError):
            message = ""
        if exc.code == 401:
            raise BusinessRuleViolation(
                "Clé de liaison refusée par le site Bella (401). Vérifiez la clé dans les réglages."
            ) from exc
        if exc.code == 404:
            raise BusinessRuleViolation(message or "Demande introuvable sur le site Bella (404).") from exc
        if exc.code == 429:
            raise BusinessRuleViolation(
                "Le site Bella limite temporairement les requêtes (429). Réessayez dans un instant."
            ) from exc
        raise BusinessRuleViolation(
            message or f"Le site Bella a refusé la requête (HTTP {exc.code})."
        ) from exc
    except UnsafeUrl as exc:
        raise BusinessRuleViolation(str(exc)) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise BusinessRuleViolation(
            "Le site Bella est injoignable pour le moment. Vérifiez l'adresse du site et la connexion."
        ) from exc


def _normalize_item(raw: dict) -> dict:
    return {
        "product_id": str(raw.get("productId") or ""),
        "product_slug": str(raw.get("productSlug") or ""),
        "product_name": str(raw.get("productName") or ""),
        "quantity": int(raw.get("quantity") or 1),
        "requires_prescription": bool(raw.get("requiresPrescription")),
        "free": bool(raw.get("free")),
    }


def normalize_demande(raw: dict) -> dict:
    status = str(raw.get("status") or "nouvelle")
    if status not in _STATUSES:
        status = "nouvelle"
    return {
        "id": str(raw.get("id") or ""),
        "pickup_no": str(raw.get("pickupNo") or ""),
        "created_at": str(raw.get("createdAt") or ""),
        "updated_at": str(raw.get("updatedAt") or raw.get("createdAt") or ""),
        "name": str(raw.get("name") or ""),
        "phone": str(raw.get("phone") or ""),
        "note": str(raw.get("note") or ""),
        "status": status,
        "status_label": _STATUSES[status],
        "reply": str(raw.get("reply") or ""),
        "replied_at": str(raw.get("repliedAt") or ""),
        "requires_prescription": bool(raw.get("requiresPrescription")),
        "has_prescription_photo": bool(raw.get("hasPrescriptionPhoto")),
        "items": [_normalize_item(item) for item in (raw.get("items") or []) if isinstance(item, dict)],
    }


def fetch_requests(branch) -> dict:
    config = get_config(branch)
    try:
        query = urllib.parse.urlencode({"attente": 0})
        payload = _call(branch, "GET", f"/api/liaison/demandes?{query}", timeout=25)
        demandes = [normalize_demande(item) for item in (payload.get("demandes") or []) if isinstance(item, dict)]
        revision = str(payload.get("revision") or "")
        _save_runtime(branch, config, revision=revision, error="")
        return {
            "configured": True,
            "revision": revision,
            "demandes": demandes,
            "config": serialize_config(config),
        }
    except BusinessRuleViolation as exc:
        if config.get("site_url"):
            _save_runtime(branch, config, error=str(exc))
        raise


def reply_request(branch, request_id: str, *, reply: str | None = None, status_value: str | None = None) -> dict:
    request_id = str(request_id or "").strip()
    if not _ID_RE.fullmatch(request_id):
        raise BusinessRuleViolation("Demande introuvable.")
    body: dict = {}
    if reply is not None and str(reply).strip():
        clean_reply = str(reply).strip()
        if len(clean_reply) < 2:
            raise BusinessRuleViolation("Écrivez une réponse (2 caractères minimum).")
        if len(clean_reply) > 2000:
            raise BusinessRuleViolation("Réponse trop longue (2 000 caractères maximum).")
        body["reponse"] = clean_reply
    if status_value is not None and str(status_value).strip():
        status_clean = str(status_value).strip()
        if status_clean not in _STATUSES:
            raise BusinessRuleViolation("Statut de demande inconnu.")
        body["statut"] = status_clean
    if not body:
        raise BusinessRuleViolation("Indiquez une réponse ou un statut.")
    payload = _call(branch, "POST", f"/api/liaison/demandes/{request_id}", payload=body, timeout=25)
    raw = payload.get("demande") if isinstance(payload, dict) else None
    if not isinstance(raw, dict):
        raise BusinessRuleViolation("Réponse inattendue du site Bella.")
    return normalize_demande(raw)


def fetch_prescription(branch, request_id: str) -> tuple[bytes, str]:
    request_id = str(request_id or "").strip()
    if not _ID_RE.fullmatch(request_id):
        raise BusinessRuleViolation("Demande introuvable.")
    raw, content_type = _call(
        branch,
        "GET",
        f"/api/liaison/demandes/{request_id}/ordonnance",
        timeout=25,
        binary=True,
    )
    if not raw:
        raise BusinessRuleViolation("Aucune ordonnance n'est jointe à cette demande.")
    mime = (content_type or "image/jpeg").split(";")[0].strip().lower()
    if not mime.startswith("image/"):
        mime = "image/jpeg"
    return raw, mime
