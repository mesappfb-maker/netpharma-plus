"""Shared primitives and cross-cutting configuration models."""

from decimal import Decimal, ROUND_HALF_UP

from django.db import models

from core.base_models import ArchivableModel, TimeStampedModel


def quantize_money(amount, places=2):
    """Round a monetary value with banker-free HALF_UP at a fixed precision."""
    return Decimal(amount).quantize(Decimal("1." + "0" * places), rounding=ROUND_HALF_UP)


class Currency(TimeStampedModel):
    code = models.CharField(max_length=3, unique=True)
    name = models.CharField(max_length=64)
    symbol = models.CharField(max_length=8)
    decimal_places = models.PositiveSmallIntegerField(default=2)
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name = "devise"
        verbose_name_plural = "devises"
        ordering = ["code"]

    def __str__(self):
        return f"{self.code} ({self.symbol})"


class ExchangeRate(TimeStampedModel):
    """Value of one unit of `from_currency` expressed in `to_currency`."""

    from_currency = models.ForeignKey(Currency, on_delete=models.PROTECT, related_name="outgoing_rates")
    to_currency = models.ForeignKey(Currency, on_delete=models.PROTECT, related_name="incoming_rates")
    rate = models.DecimalField(max_digits=18, decimal_places=8)
    effective_at = models.DateField(db_index=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name = "taux de change"
        verbose_name_plural = "taux de change"
        unique_together = ("from_currency", "to_currency", "effective_at")
        ordering = ["-effective_at"]

    def __str__(self):
        return f"1 {self.from_currency_id} = {self.rate} {self.to_currency_id}"


class TaxTemplate(TimeStampedModel):
    """Reusable fiscal rule: standard rate, reduced rate or exemption."""

    class Kind(models.TextChoices):
        STANDARD = "standard", "Taux standard"
        REDUCED = "reduced", "Taux réduit"
        ZERO = "zero", "Taux nul"
        EXEMPT = "exempt", "Exonéré"

    company = models.ForeignKey(
        "companies.Company", on_delete=models.CASCADE, related_name="tax_templates", null=True, blank=True
    )
    name = models.CharField(max_length=64)
    code = models.CharField(max_length=16)
    kind = models.CharField(max_length=16, choices=Kind.choices, default=Kind.STANDARD)
    rate = models.DecimalField(max_digits=6, decimal_places=3, default=Decimal("0"))
    is_default = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name = "modèle de TVA"
        verbose_name_plural = "modèles de TVA"
        constraints = [
            models.UniqueConstraint(
                fields=["company", "code"],
                condition=models.Q(company__isnull=False),
                name="uniq_tax_code_per_company",
            )
        ]
        ordering = ["name"]

    def __str__(self):
        return f"{self.name} ({self.rate}%)"


class FiscalProfile(ArchivableModel):
    """Company level fiscal configuration used to build normalised invoices."""

    company = models.OneToOneField("companies.Company", on_delete=models.CASCADE, related_name="fiscal_profile")
    default_tax = models.ForeignKey(
        TaxTemplate, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    tax_included_in_price = models.BooleanField(default=False)
    invoice_number_prefix = models.CharField(max_length=16, default="FAC")
    invoice_series = models.CharField(max_length=16, blank=True)
    tax_registration = models.CharField(max_length=64, blank=True)
    rounding_increment = models.DecimalField(
        max_digits=6,
        decimal_places=3,
        default=Decimal("0.01"),
        help_text="Increment d'arrondi appliqué au total de la facture.",
    )

    class Meta:
        verbose_name = "profil fiscal"
        verbose_name_plural = "profils fiscaux"

    def round_total(self, amount):
        increment = self.rounding_increment or Decimal("0.01")
        steps = (Decimal(amount) / increment).to_integral_value(rounding=ROUND_HALF_UP)
        return quantize_money(steps * increment)

    def __str__(self):
        return f"Profil fiscal de {self.company}"


class SystemSetting(TimeStampedModel):
    """Key/value runtime configuration, optionally scoped to a company or branch."""

    key = models.CharField(max_length=64, db_index=True)
    value = models.JSONField(default=dict)
    company = models.ForeignKey(
        "companies.Company", null=True, blank=True, on_delete=models.CASCADE, related_name="settings"
    )
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.CASCADE, related_name="settings"
    )
    description = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "paramètre système"
        verbose_name_plural = "paramètres système"
        constraints = [
            models.UniqueConstraint(fields=["key", "company", "branch"], name="uniq_setting_scope"),
        ]

    def __str__(self):
        return self.key

    @classmethod
    def resolve(cls, key, *, branch=None, company=None):
        """Ligne effective d'un paramètre : portée branche, puis entreprise, puis globale.

        La portée la plus étroite gagne, ce qui permet à une branche d'écraser le réglage
        de l'entreprise sans dupliquer la clé.
        """
        branch_id = getattr(branch, "id", branch)
        company_id = getattr(company, "id", company)
        scopes = []
        if branch_id:
            scopes.append({"key": key, "branch_id": branch_id})
        if company_id:
            scopes.append({"key": key, "branch_id__isnull": True, "company_id": company_id})
        scopes.append({"key": key, "branch_id__isnull": True, "company__isnull": True})
        for filters in scopes:
            row = cls.objects.filter(**filters).first()
            if row is not None:
                return row
        return None


class AppProfile(models.Model):
    """Business profile driving which modules are enabled for a company/branch."""

    class BusinessType(models.TextChoices):
        SUPERMARKET = "supermarket", "Supermarché"
        FASHION = "fashion", "Prêt-à-porter"
        GENERAL = "general", "Boutique générale"
        PHARMACY = "pharmacy", "Pharmacie"
        HARDWARE = "hardware", "Quincaillerie"
        RESTAURANT = "restaurant", "Restaurant / bar"

    key = models.SlugField(max_length=32, unique=True)
    business_type = models.CharField(max_length=16, choices=BusinessType.choices)
    label = models.CharField(max_length=64)
    enabled_modules = models.JSONField(default=list)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "profil de commerce"
        verbose_name_plural = "profils de commerce"
        ordering = ["label"]

    def __str__(self):
        return self.label
