"""Write-only helpers for the audit trail."""

import ipaddress
import uuid

from django.db import transaction

from audit.models import AuditLog

SENSITIVE_KEY_PARTS = ("password", "passwd", "secret", "token", "pin_hash", "api_key", "private_key")


def _is_sensitive_key(key) -> bool:
    lowered = str(key).lower()
    if lowered in {"pin", "pin_code", "pincode"}:
        return True
    return any(part in lowered for part in SENSITIVE_KEY_PARTS)


def _json_safe(value):
    if isinstance(value, dict):
        return {
            str(key): ("***" if _is_sensitive_key(key) else _json_safe(val))
            for key, val in value.items()
        }
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(item) for item in value]
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def _sanitize(changes):
    if changes is None:
        return {}
    if isinstance(changes, dict):
        return {str(key): ("***" if _is_sensitive_key(key) else _json_safe(val)) for key, val in changes.items()}
    return {"value": _json_safe(changes)}


def _is_loopback_ip(value) -> bool:
    try:
        ip = ipaddress.ip_address(str(value or "").strip().strip("[]").split("%", 1)[0])
    except ValueError:
        return False
    if getattr(ip, "ipv4_mapped", None):
        ip = ip.ipv4_mapped
    return ip.is_loopback


def client_ip(request):
    if request is None:
        return None
    remote = str(request.META.get("REMOTE_ADDR") or "").strip()
    forwarded = str(request.META.get("HTTP_X_FORWARDED_FOR") or "").strip()
    # Un en-tête X-Forwarded-For n'est digne de confiance que derrière un relais local
    # (Tauri, Tailscale Serve). Depuis Internet, n'importe qui peut le forger pour salir
    # le journal d'audit avec l'adresse d'un autre.
    if forwarded and _is_loopback_ip(remote):
        first = forwarded.split(",")[0].strip()
        try:
            return str(ipaddress.ip_address(first))
        except ValueError:
            return remote or None
    return remote or None


def record_audit(
    *,
    action,
    request=None,
    user=None,
    company=None,
    branch=None,
    model_name="",
    object_id="",
    reason="",
    changes=None,
):
    """Persist one audit entry. Never raises for business code paths."""
    actor = user or getattr(request, "user", None)
    if actor is not None and not getattr(actor, "is_authenticated", False):
        actor = None
    company_id = company if isinstance(company, int) else getattr(company, "id", None)
    branch_id = branch if isinstance(branch, int) else getattr(branch, "id", None)
    if branch_id is None and request is not None:
        header_branch = request.headers.get("X-Branch-Id")
        branch_id = int(header_branch) if header_branch and header_branch.isdigit() else None
    return transaction.on_commit(
        lambda: AuditLog.objects.create(
            company_id=company_id,
            branch_id=branch_id,
            user_id=getattr(actor, "id", None),
            user_label=getattr(actor, "email", "") or getattr(actor, "username", ""),
            action=action,
            model_name=model_name,
            object_id=str(object_id),
            reason=reason[:255],
            changes=_sanitize(changes),
            ip_address=client_ip(request),
            user_agent=(request.META.get("HTTP_USER_AGENT", "") if request else "")[:255],
            request_id=getattr(request, "audit_id", None),
        )
    )


def new_request_id():
    return uuid.uuid4()
