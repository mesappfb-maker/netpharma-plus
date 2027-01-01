"""Licences hors-ligne signées Ed25519.

Format : ``NPHA1.<payload_base64url>.<signature_base64url>``. Le payload est un JSON canonique
(tri des clés, séparateurs compacts) signé avec la clé privée de l'éditeur. La clé publique cidessous
est embarquée dans l'application cliente : seule la clé privée (conservée hors dépôt) peut
émettre ou prolonger une licence.

Ce module n'importe pas Django : le générateur ``packaging/emettre-licence.py`` l'utilise aussi.
"""

from __future__ import annotations

import base64
import json
import re
from datetime import datetime, timezone
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

LICENSE_KEY_PREFIX = "NPHA1"
LICENSE_KEY_VERSION = 1
LICENSE_TYPES = ("lifetime", "trial", "subscription")
MAX_KEY_LENGTH = 2048

# Clé publique Ed25519 de l'éditeur (32 octets bruts en base64). La clé privée correspondante
# n'est jamais dans le dépôt : ~/.netpharma/license-signing-key.pem sur le poste de l'éditeur.
PUBLIC_KEY_B64 = "N7uB+4jygi7ALiQeA1eeiCTftl5pO7aPl2a8UyD2GJ8="

MACHINE_CODE_RE = re.compile(r"^NPHA-M-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$")
LICENSE_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


class LicenseKeyError(ValueError):
    """Clé signée illisible, falsifiée ou mal formée."""


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def canonical_payload(payload: dict[str, Any]) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def normalize_datetime(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_datetime(value: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise LicenseKeyError("Date de licence invalide.")
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as exc:
        raise LicenseKeyError("Date de licence invalide.") from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def private_key_from_pem(pem: bytes | str) -> Ed25519PrivateKey:
    raw = pem.encode("utf-8") if isinstance(pem, str) else pem
    try:
        key = serialization.load_pem_private_key(raw, password=None)
    except (ValueError, TypeError) as exc:
        raise ValueError("Clé privée de licence illisible.") from exc
    if not isinstance(key, Ed25519PrivateKey):
        raise ValueError("La clé de signature de licence doit être une clé Ed25519.")
    return key


def public_key_from_b64(public_b64: str = PUBLIC_KEY_B64) -> Ed25519PublicKey:
    try:
        return Ed25519PublicKey.from_public_bytes(base64.b64decode(public_b64))
    except Exception as exc:  # noqa: BLE001
        raise LicenseKeyError("Clé publique de licence invalide.") from exc


def generate_keypair() -> tuple[bytes, str]:
    """Retourne (clé privée PEM, clé publique brute base64) pour une nouvelle paire Ed25519."""
    private_key = Ed25519PrivateKey.generate()
    pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_b64 = base64.b64encode(
        private_key.public_key().public_bytes(
            encoding=serialization.Encoding.Raw, format=serialization.PublicFormat.Raw
        )
    ).decode("ascii")
    return pem, public_b64


def validate_payload(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise LicenseKeyError("Contenu de licence invalide.")
    if payload.get("v") != LICENSE_KEY_VERSION:
        raise LicenseKeyError("Version de licence non prise en charge.")
    license_id = payload.get("lid")
    if not isinstance(license_id, str) or not LICENSE_ID_RE.fullmatch(license_id):
        raise LicenseKeyError("Identifiant de licence invalide.")
    client = payload.get("client")
    if not isinstance(client, str) or not client.strip() or len(client.strip()) > 120:
        raise LicenseKeyError("Nom du client invalide dans la licence.")
    machine = payload.get("machine")
    if not isinstance(machine, str):
        raise LicenseKeyError("Code machine absent de la licence.")
    machine = machine.strip().upper()
    if not MACHINE_CODE_RE.fullmatch(machine):
        raise LicenseKeyError("Code machine invalide dans la licence.")
    license_type = payload.get("type")
    if license_type not in LICENSE_TYPES:
        raise LicenseKeyError("Type de licence inconnu.")
    seats = payload.get("seats", 1)
    if isinstance(seats, bool) or not isinstance(seats, int) or seats < 1 or seats > 500:
        raise LicenseKeyError("Nombre de postes invalide dans la licence.")
    issued_at = parse_datetime(payload.get("iat") or "")
    raw_exp = payload.get("exp")
    if license_type == "lifetime":
        if raw_exp is not None:
            raise LicenseKeyError("Une licence à vie ne peut pas avoir de date d'expiration.")
        expires_at = None
    else:
        expires_at = parse_datetime(raw_exp or "")
        if expires_at <= issued_at:
            raise LicenseKeyError("La date d'expiration doit être postérieure à l'émission.")
    return {
        "v": LICENSE_KEY_VERSION,
        "lid": license_id,
        "client": client.strip(),
        "machine": machine,
        "type": license_type,
        "seats": seats,
        "iat": normalize_datetime(issued_at),
        "exp": normalize_datetime(expires_at) if expires_at is not None else None,
    }


def build_license_payload(
    *,
    license_id: str,
    client: str,
    machine: str,
    license_type: str = "lifetime",
    seats: int = 1,
    issued_at: datetime | None = None,
    expires_at: datetime | None = None,
) -> dict[str, Any]:
    issued = issued_at or datetime.now(timezone.utc)
    payload: dict[str, Any] = {
        "v": LICENSE_KEY_VERSION,
        "lid": license_id,
        "client": client.strip(),
        "machine": machine.strip().upper(),
        "type": license_type,
        "seats": int(seats),
        "iat": normalize_datetime(issued),
        "exp": normalize_datetime(expires_at) if expires_at is not None else None,
    }
    return validate_payload(payload)


def sign_license(payload: dict[str, Any], private_key: Ed25519PrivateKey) -> str:
    clean = validate_payload(payload)
    body = canonical_payload(clean)
    signature = private_key.sign(body)
    return f"{LICENSE_KEY_PREFIX}.{_b64url_encode(body)}.{_b64url_encode(signature)}"


def parse_license_key(key: str, *, public_key_b64: str = PUBLIC_KEY_B64) -> dict[str, Any]:
    """Vérifie la signature et retourne le payload validé. Lève LicenseKeyError sinon."""
    if not isinstance(key, str):
        raise LicenseKeyError("Clé de licence invalide.")
    cleaned = key.strip()
    if len(cleaned) > MAX_KEY_LENGTH:
        raise LicenseKeyError("Clé de licence invalide.")
    parts = cleaned.split(".")
    if len(parts) != 3 or parts[0] != LICENSE_KEY_PREFIX:
        raise LicenseKeyError("Clé de licence invalide.")
    try:
        body = _b64url_decode(parts[1])
        signature = _b64url_decode(parts[2])
    except Exception as exc:  # noqa: BLE001
        raise LicenseKeyError("Clé de licence invalide.") from exc
    try:
        raw_payload = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise LicenseKeyError("Contenu de licence illisible.") from exc
    # On valide la structure avant/après signature : la signature porte sur les octets exacts du
    # payload reçu, pas sur le JSON re-sérialisé (sinon une variante de format passerait).
    verified = validate_payload(raw_payload)
    public_key = public_key_from_b64(public_key_b64)
    try:
        public_key.verify(signature, body)
    except InvalidSignature as exc:
        raise LicenseKeyError("Signature de licence invalide.") from exc
    return verified


def license_expires_at(payload: dict[str, Any]) -> datetime | None:
    raw = payload.get("exp")
    return parse_datetime(raw) if raw else None
