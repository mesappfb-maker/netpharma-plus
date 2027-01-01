"""Initialisation d'une installation cliente : du premier écran jusqu'aux référentiels.

La même logique sert à la commande ``init_client`` (postes déjà administrés) et à l'endpoint
``POST /api/v1/setup/`` de l'assistant « Première configuration » : un gérant qui installe le
programme seul ne doit jamais ouvrir un terminal. Aucune donnée de démonstration n'est créée.
"""

from __future__ import annotations

import contextlib
import secrets
import threading
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone

from accounts.models import DEFAULT_ROLE_PERMISSIONS, Role, User, UserRole
from branches.models import Branch
from cash.models import CashRegister
from companies.models import Company
from core.models import Currency, ExchangeRate, TaxTemplate
from core.module_catalog import PROFILE_MODULES
from licensing.machine import server_machine_code
from licensing.models import License
from licensing.records import expiry_for_display, sync_signed_license

DEFAULT_USD_TO_CDF = Decimal("2300")


def temporary_password() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
    return "".join(secrets.choice(alphabet) for _ in range(10)) + "#1a"


@dataclass(frozen=True)
class BootstrapResult:
    company: Company
    branch: Branch
    owner: User
    license: License
    password: str

    def as_dict(self) -> dict:
        return {
            "company": self.company.name,
            "branch": self.branch.name,
            "email": self.owner.email,
            "password": self.password,
            "license_key": self.license.key,
            "license_type": self.license.plan_type or "",
            "license_expires_at": expiry_for_display(self.license) or "",
            "machine_code": server_machine_code(),
            "devices": self.license.max_devices,
        }


# Verrou d'initialisation : deux appels simultanés (double clic, onglet resté ouvert) ne doivent
# jamais créer deux entreprises ni deux super-admins. PostgreSQL utilise un verrou consultatif
# de transaction (partagé entre processus) ; SQLite, mono-processus, un verrou de thread.
_BOOTSTRAP_LOCK = threading.Lock()
_BOOTSTRAP_ADVISORY_LOCK = 0x4E504850  # "NPH\0"


def _device_bootstrap_lock() -> None:
    if connection.vendor == "postgresql":
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", [_BOOTSTRAP_ADVISORY_LOCK])


def is_configured() -> bool:
    """Une installation est configurée dès qu'un compte existe : l'assistant ne rouvrira jamais."""
    return User.objects.exists()


def bootstrap_client(
    *,
    company_name: str,
    email: str,
    pin: str,
    password: str = "",
    city: str = "Kinshasa",
    country: str = "RD Congo",
    timezone_name: str = "Africa/Kinshasa",
    currency_code: str = "CDF",
    business_type: str = "general",
    owner_name: str = "Propriétaire",
    months: int = 12,
    devices: int = 1,
    license_key: str = "",
    license_payload: dict | None = None,
) -> BootstrapResult:
    if is_configured():
        raise RuntimeError("Cette installation est déjà configurée.")

    chosen = bool(password)
    password = password or temporary_password()

    # Le contrôle ci-dessus est un confort ; celui qui fait foi est refait sous verrou, dans la
    # même transaction que les créations, pour fermer la course entre deux initialisations.
    process_lock = _BOOTSTRAP_LOCK if connection.vendor != "postgresql" else contextlib.nullcontext()
    with process_lock, transaction.atomic():
        _device_bootstrap_lock()
        if is_configured():
            raise RuntimeError("Cette installation est déjà configurée.")
        cdf, _ = Currency.objects.get_or_create(
            code="CDF", defaults={"name": "Franc congolais", "symbol": "FC", "decimal_places": 0}
        )
        usd, _ = Currency.objects.get_or_create(
            code="USD", defaults={"name": "Dollar américain", "symbol": "$", "decimal_places": 2}
        )
        ExchangeRate.objects.get_or_create(
            from_currency=usd,
            to_currency=cdf,
            effective_at=timezone.localdate(),
            defaults={"rate": DEFAULT_USD_TO_CDF},
        )

        # Un type inconnu retombe sur le profil général : l'assistant et la commande
        # n'écrivent jamais un profil qui n'a pas de catalogue de modules.
        profile = business_type if business_type in PROFILE_MODULES else "general"

        company = Company.objects.create(
            name=company_name,
            legal_name=company_name,
            email=email,
            base_currency=cdf if currency_code == "CDF" else Currency.objects.get_or_create(code=currency_code)[0],
            timezone=timezone_name,
            business_type=profile,
            enabled_modules=PROFILE_MODULES[profile],
            max_branches=6,
            country=country,
            city=city,
        )
        for label, code, kind, rate, is_default in [
            ("TVA 0 %", "TVA0", "zero", 0, True),
            ("TVA 16 %", "TVA16", "standard", 16, False),
            ("Exonéré", "EXON", "exempt", 0, False),
        ]:
            TaxTemplate.objects.create(
                company=company,
                code=code,
                name=label,
                kind=kind,
                rate=Decimal(rate),
                is_default=is_default,
            )

        branch = Branch.objects.create(
            company=company,
            code="MAG01",
            name="Magasin principal",
            city=city,
            is_main=True,
            timezone=timezone_name,
            currency=company.base_currency,
            business_type=profile,
            enabled_modules=PROFILE_MODULES[profile],
            receipt_footer="Merci de votre visite !",
        )
        CashRegister.objects.create(company=company, branch=branch, name="Caisse 1", code="CAISSE-1")

        owner = User.objects.create(
            username=email,
            email=email,
            full_name=owner_name,
            job_title="Gérant",
            default_branch=branch,
            is_staff=True,
            is_superuser=True,
            is_super_admin=True,
            must_change_password=not chosen,
        )
        owner.set_password(password)
        owner.set_pin(pin)
        owner.save()
        owner.branches.set([branch])

        for slug, permissions in DEFAULT_ROLE_PERMISSIONS.items():
            Role.objects.update_or_create(
                slug=slug,
                company=None if slug == "super_admin" else company,
                defaults={
                    "name": slug.replace("_", " ").title(),
                    "permissions": sorted(set(permissions)),
                    "is_system": True,
                    "is_active": True,
                },
            )
        UserRole.objects.get_or_create(user=owner, role=Role.objects.get(slug="super_admin"))

        if getattr(settings, "LICENSE_SIGNED_ONLY", False):
            if not license_payload or not license_key.strip():
                raise ValueError("Une clé de licence signée est requise pour cette installation.")
            license_obj, _created = sync_signed_license(company, license_key.strip(), license_payload)
        else:
            license_obj = License.objects.create(
                company=company,
                label="Licence initiale",
                max_devices=devices,
                expires_at=timezone.now() + timedelta(days=30 * months),
            )

    return BootstrapResult(company=company, branch=branch, owner=owner, license=license_obj, password=password)
