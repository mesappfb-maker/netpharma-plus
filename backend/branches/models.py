"""Branch (outlet) of a company: own stock, registers, users and reports."""

from django.core.validators import RegexValidator
from django.db import models
from django.db.models.functions import Lower

from companies.models import BUSINESS_TYPE_CHOICES
from core.base_models import TimeStampedModel

phone_validator = RegexValidator(r"^\+?[0-9 ()\-\.]{6,20}$", "Numéro de téléphone invalide.")


class Branch(TimeStampedModel):
    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="branches")
    name = models.CharField(max_length=128, db_index=True)
    code = models.CharField(max_length=32, help_text="Code court, unique dans l'entreprise (ex: BLV01).")
    address = models.CharField(max_length=255, blank=True)
    city = models.CharField(max_length=64, blank=True)
    phone = models.CharField(max_length=20, blank=True, validators=[phone_validator])
    email = models.EmailField(blank=True)
    is_main = models.BooleanField(default=False, help_text="Branche principale de l'entreprise.")
    is_active = models.BooleanField(default=True, db_index=True)
    archived_at = models.DateTimeField(null=True, blank=True)
    timezone = models.CharField(max_length=64, default="UTC")
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.PROTECT, related_name="branches"
    )
    business_type = models.CharField(
        max_length=16,
        blank=True,
        choices=BUSINESS_TYPE_CHOICES,
        help_text="Laisser vide pour hériter du type d'activité de l'entreprise.",
    )
    enabled_modules = models.JSONField(default=list, blank=True)
    receipt_footer = models.CharField(max_length=255, blank=True)
    manager = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="managed_branches"
    )

    class Meta:
        verbose_name = "branche"
        verbose_name_plural = "branches"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(Lower("code"), models.F("company"), name="uniq_branch_code_per_company"),
            models.UniqueConstraint(
                fields=["company"],
                condition=models.Q(is_main=True),
                name="uniq_main_branch_per_company",
            ),
        ]
        indexes = [
            models.Index(fields=["company", "is_active"], name="branch_company_active_idx"),
            models.Index(Lower("name"), name="branch_name_lower_idx"),
        ]

    def __str__(self):
        return f"{self.name} ({self.code})"

    @property
    def effective_business_type(self):
        return self.business_type or self.company.business_type

    @property
    def effective_currency(self):
        return self.currency or self.company.base_currency

    def effective_modules(self):
        return self.enabled_modules or self.company.enabled_modules

    def archive(self):
        self.is_active = False
        from django.utils import timezone

        self.archived_at = timezone.now()
        self.save(update_fields=["is_active", "archived_at", "updated_at"])
