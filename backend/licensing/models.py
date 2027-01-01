"""Licences d'exploitation et postes activés — la base du modèle d'abonnement.

Statuts d'une licence : `active` (en cours), `inactive` (suspendue), `archived` (révoquée).
Rien n'est jamais supprimé : une licence révoquée reste consultable.
"""

import secrets

from django.db import models
from django.utils import timezone

from core.base_models import ArchivableModel, TimeStampedModel

KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
# Les navigateurs (téléphone du réseau, poste sans caisse) portent une empreinte `web:` : ils
# doivent saisir la clé mais ne consomment pas de siège de caisse, réservé aux postes desktop.
WEB_FINGERPRINT_PREFIX = "web:"


def generate_license_key():
    """Clé de type NPHA-XXXX-XXXX-XXXX (32 symboles sans I/O/0/1 ambigus)."""
    parts = ["".join(secrets.choice(KEY_ALPHABET) for _ in range(4)) for _ in range(3)]
    return f"NPHA-{'-'.join(parts)}"


class License(ArchivableModel, TimeStampedModel):
    class PlanType(models.TextChoices):
        LIFETIME = "lifetime", "À vie"
        TRIAL = "trial", "Essai"
        SUBSCRIPTION = "subscription", "Abonnement"

    key = models.CharField(max_length=1024, unique=True, default=generate_license_key)
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="licenses")
    label = models.CharField(max_length=120, blank=True, help_text="Formule vendue, ex : « Standard annuelle ».")
    max_devices = models.PositiveIntegerField(default=1, help_text="Nombre de caisses pouvant être activées.")
    expires_at = models.DateTimeField(help_text="Fin de la période payée.")
    notes = models.TextField(blank=True)
    # Licence signée Ed25519 (format NPHA1.…) : identifiant de la licence chez l'éditeur, type,
    # code machine et clé complète conservée pour audit. Vide pour les licences historiques.
    license_uid = models.CharField(max_length=64, blank=True, db_index=True)
    plan_type = models.CharField(max_length=16, choices=PlanType.choices, blank=True)
    machine_code = models.CharField(max_length=32, blank=True)
    signed_key = models.TextField(blank=True)

    class Meta:
        verbose_name = "licence"
        verbose_name_plural = "licences"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.key} — {self.company.name}"

    @property
    def seats_used(self):
        return (
            self.activations.filter(deactivated_at__isnull=True)
            .exclude(fingerprint__startswith=WEB_FINGERPRINT_PREFIX)
            .count()
        )


class Activation(TimeStampedModel):
    license = models.ForeignKey(License, on_delete=models.PROTECT, related_name="activations")
    fingerprint = models.CharField(max_length=128, help_text="Empreinte matérielle du poste (MachineGuid Windows).")
    device_name = models.CharField(max_length=120, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    last_ip = models.GenericIPAddressField(null=True, blank=True)
    deactivated_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "poste activé"
        verbose_name_plural = "postes activés"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["license", "fingerprint"], name="uniq_activation_fingerprint"),
        ]

    def __str__(self):
        return f"{self.device_name or self.fingerprint} — {self.license.key}"

    @property
    def is_active(self):
        return self.deactivated_at is None
