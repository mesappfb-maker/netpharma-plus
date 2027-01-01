"""Company (merchant) aggregate root."""

import unicodedata

from django.core.validators import RegexValidator
from django.db import models
from django.db.models.functions import Lower

from core.base_models import ArchivableModel, TimeStampedModel

phone_validator = RegexValidator(r"^\+?[0-9 ()\-\.]{6,20}$", "Numéro de téléphone invalide.")

BUSINESS_TYPE_CHOICES = [
    ("supermarket", "Supermarché"),
    ("fashion", "Prêt-à-porter"),
    ("general", "Boutique générale"),
    ("pharmacy", "Pharmacie"),
    ("hardware", "Quincaillerie"),
    ("restaurant", "Restaurant / bar"),
]
BUSINESS_TYPE_LABELS = dict(BUSINESS_TYPE_CHOICES)


class Company(ArchivableModel, TimeStampedModel):
    name = models.CharField(max_length=128, db_index=True)
    legal_name = models.CharField(max_length=128, blank=True)
    email = models.EmailField(blank=True)
    phone = models.CharField(max_length=20, blank=True, validators=[phone_validator])
    address = models.CharField(max_length=255, blank=True)
    city = models.CharField(max_length=64, blank=True)
    country = models.CharField(max_length=64, blank=True)
    tax_id = models.CharField(max_length=64, blank=True, db_index=True, help_text="NIF / ICE / RCCM.")
    logo = models.URLField(blank=True)
    website = models.CharField(
        max_length=300, blank=True, help_text="Site internet de la pharmacie, affiché sur le QR du ticket."
    )
    invoice_initials = models.CharField(
        max_length=4, blank=True, help_text="Initiales du numéro de facture ; vide = déduites du nom."
    )
    tax_enabled = models.BooleanField(
        default=True, help_text="Désactivée : ventes sans TVA et factures/tickets sans ligne TVA."
    )
    base_currency = models.ForeignKey(
        "core.Currency", on_delete=models.PROTECT, related_name="companies", null=True, blank=True
    )
    timezone = models.CharField(max_length=64, default="UTC")
    business_type = models.CharField(
        max_length=16,
        choices=BUSINESS_TYPE_CHOICES,
        default="general",
    )
    enabled_modules = models.JSONField(default=list, blank=True)
    max_branches = models.PositiveIntegerField(default=10)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="companies_created"
    )

    class Meta:
        verbose_name = "entreprise"
        verbose_name_plural = "entreprises"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(Lower("name"), name="uniq_company_name"),
        ]

    def __str__(self):
        return self.name

    def resolved_invoice_initials(self):
        """Initiales du numéro de facture : celles saisies, sinon les deux premières lettres du nom."""
        def letters(value):
            normalized = unicodedata.normalize("NFKD", value or "")
            return "".join(ch for ch in normalized.upper() if "A" <= ch <= "Z")

        configured = letters(self.invoice_initials)
        if configured:
            return configured[:4]
        derived = letters(self.name)
        return derived[:2] if derived else "NP"

    @property
    def active_branch_count(self):
        return self.branches.filter(is_active=True).count()
