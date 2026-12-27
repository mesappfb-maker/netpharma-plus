"""Shared primitives and cross-cutting configuration models."""

from decimal import Decimal, ROUND_HALF_UP
import uuid

from django.conf import settings
from django.db import models
from django.utils import timezone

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


class NumberSequence(models.Model):
    """Compteur atomique partagé entre caisses (numéros de facture, avoir, réception, code client).

    L'incrément se fait par `UPDATE ... SET last_value = last_value + 1` dans la transaction
    d'écriture appelante : la ligne verrouillée sérialise les caisses concurrentes sur Postgres
    comme sur SQLite, et l'incrément est annulé avec la transaction si l'écriture échoue.
    """

    key = models.CharField(max_length=180, unique=True)
    last_value = models.BigIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "compteur de numérotation"
        verbose_name_plural = "compteurs de numérotation"

    def __str__(self):
        return f"{self.key} = {self.last_value}"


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


class EcommerceEndpoint(TimeStampedModel):
    """Destination de la synchronisation sortante e-commerce / livraison (webhook signé).

    Le secret partagé sert à signer chaque livraison en HMAC-SHA256 : le service e-commerce peut
    vérifier l'origine et l'intégrité du message avant de créer la commande ou l'étiquette de
    livraison. Il n'est jamais renvoyé par l'API (seulement un indice des 4 derniers caractères).
    """

    company = models.OneToOneField(
        "companies.Company", on_delete=models.CASCADE, related_name="ecommerce_endpoint"
    )
    enabled = models.BooleanField(default=False)
    url = models.CharField(max_length=500, blank=True)
    secret = models.CharField(max_length=128, blank=True)
    last_delivery_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "connexion e-commerce"
        verbose_name_plural = "connexions e-commerce"

    def __str__(self):
        return f"Webhook e-commerce {self.company_id} ({'actif' if self.enabled else 'inactif'})"


class OutboundEvent(TimeStampedModel):
    """Événement sortant persistant : livré avec signature, réessayé avec backoff croissant."""

    class Status(models.TextChoices):
        PENDING = "pending", "En attente"
        DELIVERED = "delivered", "Livré"
        FAILED = "failed", "Échoué"

    class EventType(models.TextChoices):
        SALE_CREATED = "sale.created", "Vente créée"
        SALE_VOIDED = "sale.voided", "Vente annulée"
        SALE_RETURNED = "sale.returned", "Retour enregistré"
        TEST = "test", "Test de connexion"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    company = models.ForeignKey(
        "companies.Company", on_delete=models.CASCADE, related_name="outbound_events"
    )
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="outbound_events"
    )
    event_type = models.CharField(max_length=32, choices=EventType.choices, db_index=True)
    object_id = models.CharField(max_length=64, blank=True)
    dedupe_key = models.CharField(max_length=128, unique=True)
    data = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.PENDING, db_index=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    next_attempt_at = models.DateTimeField(default=timezone.now, db_index=True)
    last_attempt_at = models.DateTimeField(null=True, blank=True)
    delivered_at = models.DateTimeField(null=True, blank=True)
    last_status_code = models.PositiveSmallIntegerField(null=True, blank=True)
    last_error = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "événement sortant"
        verbose_name_plural = "événements sortants"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["company", "status"], name="outbox_company_status_idx"),
            models.Index(fields=["status", "next_attempt_at"], name="outbox_status_next_idx"),
        ]

    def __str__(self):
        return f"{self.event_type} {self.object_id} ({self.get_status_display()})"


class Notification(TimeStampedModel):
    """Message interne publié par le gérant à destination des équipes d'une entreprise.

    Une notification sans branche s'adresse à toutes les branches de l'entreprise ; une
    notification rattachée à une branche ne s'affiche que dans celle-ci. La lecture est
    individuelle et conservée par utilisateur (``NotificationRead``).
    """

    class Level(models.TextChoices):
        INFO = "info", "Information"
        SUCCESS = "success", "Bonne nouvelle"
        WARNING = "warning", "Avertissement"

    company = models.ForeignKey(
        "companies.Company", on_delete=models.CASCADE, related_name="notifications"
    )
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.CASCADE, related_name="notifications"
    )
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="notifications_sent"
    )
    title = models.CharField(max_length=120)
    message = models.TextField(blank=True)
    level = models.CharField(max_length=12, choices=Level.choices, default=Level.INFO)
    expires_at = models.DateTimeField(null=True, blank=True, db_index=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        verbose_name = "notification"
        verbose_name_plural = "notifications"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["company", "branch", "created_at"], name="notif_company_branch_time_idx"),
        ]

    def __str__(self):
        return self.title


class NotificationRead(models.Model):
    """Trace de lecture d'une notification par un utilisateur (une seule ligne par couple)."""

    notification = models.ForeignKey(Notification, on_delete=models.CASCADE, related_name="reads")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notification_reads"
    )
    read_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "lecture de notification"
        verbose_name_plural = "lectures de notifications"
        constraints = [
            models.UniqueConstraint(fields=["notification", "user"], name="uniq_notification_read_per_user"),
        ]

    def __str__(self):
        return f"{self.notification_id} lu par {self.user_id}"
