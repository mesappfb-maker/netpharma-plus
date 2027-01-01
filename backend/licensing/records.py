"""Enregistrement local des licences signées Ed25519.

Une licence signée est vérifiée cryptographiquement avec la clé publique embarquée ; sa durée
et son code machine sont portés par le payload signé. On conserve la clé complète et son
payload dans la table locale pour l'audit et l'affichage.
"""

from __future__ import annotations

from datetime import datetime, timezone

from django.utils import timezone as dj_timezone

from licensing.models import License
from licensing.signing import license_expires_at

# Une licence à vie n'a pas de date d'expiration dans son payload ; la base locale exige une
# date : on utilise une échéance technique très lointaine (affichée « À vie » côté écran).
LIFETIME_EXPIRY = datetime(9999, 12, 31, 23, 59, 59, tzinfo=timezone.utc)


def is_lifetime_expiry(value: datetime | None) -> bool:
    return value is not None and value.year >= 9000


def sync_signed_license(company, signed_key: str, payload: dict) -> tuple[License, bool]:
    """Crée ou met à jour la licence locale correspondant au payload signé."""
    expires_at = license_expires_at(payload) or LIFETIME_EXPIRY
    label = (payload.get("client") or "Licence signée")[:120]
    existing = License.objects.filter(license_uid=payload["lid"]).first()
    if existing is None:
        license_obj = License.objects.create(
            company=company,
            key=signed_key,
            label=label,
            max_devices=int(payload["seats"]),
            expires_at=expires_at,
            license_uid=payload["lid"],
            plan_type=payload["type"],
            machine_code=payload["machine"],
            signed_key=signed_key,
        )
        return license_obj, True
    existing.company = company
    existing.key = signed_key
    existing.label = label
    existing.max_devices = int(payload["seats"])
    existing.expires_at = expires_at
    existing.plan_type = payload["type"]
    existing.machine_code = payload["machine"]
    existing.signed_key = signed_key
    existing.status = License.Status.ACTIVE
    existing.save(
        update_fields=[
            "company",
            "key",
            "label",
            "max_devices",
            "expires_at",
            "plan_type",
            "machine_code",
            "signed_key",
            "status",
            "updated_at",
        ]
    )
    return existing, False


def expiry_for_display(license_obj: License) -> str | None:
    """Retourne None pour une licence à vie, sinon la date ISO d'expiration."""
    if license_obj.plan_type == License.PlanType.LIFETIME or is_lifetime_expiry(license_obj.expires_at):
        return None
    return license_obj.expires_at.isoformat()


__all__ = [
    "LIFETIME_EXPIRY",
    "expiry_for_display",
    "is_lifetime_expiry",
    "sync_signed_license",
    "dj_timezone",
]
