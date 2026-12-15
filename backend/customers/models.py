"""Clients : fiche client, crédit (dette) et fidélité, avec journaux immuables."""

from decimal import Decimal

from django.core.validators import MinValueValidator, RegexValidator
from django.db import models, transaction
from django.db.models.functions import Lower

from core.base_models import ArchivableModel, TimeStampedModel
from core.models import quantize_money

phone_validator = RegexValidator(r"^\+?[0-9 ()\-\.]{6,20}$", "Numéro de téléphone invalide.")

CUSTOMER_CODE_PREFIX = "CLI"


class CustomerType(models.TextChoices):
    INDIVIDUAL = "individual", "Particulier"
    COMPANY = "company", "Société"


class Customer(ArchivableModel, TimeStampedModel):
    """A client of one company; the row is archived, never deleted."""

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="customers")
    code = models.CharField(
        max_length=20, blank=True, db_index=True, help_text="Généré automatiquement, ex : CLI-000001."
    )
    name = models.CharField(max_length=160, db_index=True, help_text="Nom complet affiché aux caisses.")
    first_name = models.CharField(max_length=64, blank=True)
    last_name = models.CharField(max_length=64, blank=True)
    phone = models.CharField(max_length=20, blank=True, db_index=True, validators=[phone_validator])
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=255, blank=True)
    area = models.CharField(max_length=64, blank=True, help_text="Quartier ou zone.")
    commune = models.CharField(max_length=64, blank=True)
    city = models.CharField(max_length=64, blank=True)
    account_group = models.CharField(max_length=64, blank=True, default="ACCOUNTS RECEIVABLE")
    sub_group = models.CharField(max_length=32, blank=True, default="LOCAL")
    sales_person = models.CharField(max_length=120, blank=True, help_text="Commercial rattaché au client.")
    birth_date = models.DateField(null=True, blank=True)
    customer_type = models.CharField(
        max_length=16, choices=CustomerType.choices, default=CustomerType.INDIVIDUAL, db_index=True
    )
    tax_id = models.CharField(max_length=64, blank=True, help_text="Numéro d'impôt / identifiant fiscal du client.")
    id_nat = models.CharField(max_length=64, blank=True, help_text="Numéro d'Identification Nationale.")
    rccm = models.CharField(max_length=64, blank=True, help_text="Registre du Commerce et du Crédit Mobilier.")
    notes = models.TextField(blank=True)
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="customers"
    )
    credit_limit = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal("0"),
        validators=[MinValueValidator(Decimal("0"))],
        help_text="Plafond de dette autorisé ; il est appliqué côté serveur.",
    )
    credit_balance = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0"), help_text="Montant encore dû par le client."
    )
    loyalty_points = models.PositiveIntegerField(default=0)
    total_spent = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    last_purchase_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="customers_created"
    )

    class Meta:
        verbose_name = "client"
        verbose_name_plural = "clients"
        ordering = ["name"]
        indexes = [
            models.Index(fields=["company", "status"], name="customer_company_status_idx"),
            models.Index(Lower("name"), name="customer_name_lower_idx"),
            models.Index(Lower("phone"), name="customer_phone_lower_idx"),
        ]
        constraints = [
            models.UniqueConstraint(
                Lower("phone"),
                models.F("company"),
                condition=~models.Q(phone=""),
                name="uniq_customer_phone_per_company",
            ),
            models.UniqueConstraint(Lower("code"), models.F("company"), name="uniq_customer_code_per_company"),
            models.CheckConstraint(condition=models.Q(credit_limit__gte=Decimal("0")), name="credit_limit_positive"),
            models.CheckConstraint(condition=models.Q(credit_balance__gte=Decimal("0")), name="credit_balance_positive"),
            models.CheckConstraint(condition=models.Q(total_spent__gte=Decimal("0")), name="total_spent_positive"),
            models.CheckConstraint(condition=models.Q(loyalty_points__gte=0), name="loyalty_points_positive"),
        ]

    def __str__(self):
        return f"{self.code} — {self.name}" if self.code else self.name

    def save(self, *args, **kwargs):
        if not self.code and self.company_id:
            self.code = self.next_code(self.company_id)
        super().save(*args, **kwargs)

    @classmethod
    def next_code(cls, company_id, prefix=CUSTOMER_CODE_PREFIX):
        """Next sequence value for one company, computed under a row lock."""
        with transaction.atomic():
            last = (
                cls.objects.select_for_update()
                .filter(company_id=company_id, code__startswith=f"{prefix}-")
                .order_by("-code")
                .values_list("code", flat=True)
                .first()
            )
        # Codes are zero padded, so the lexicographic order matches the numeric sequence.
        sequence = int(last.rsplit("-", 1)[1]) + 1 if last else 1
        return f"{prefix}-{sequence:06d}"

    @property
    def remaining_credit(self):
        return quantize_money(self.credit_limit - self.credit_balance, 2)

    @property
    def is_debtor(self):
        return self.credit_balance > 0


class CreditDirection(models.TextChoices):
    SALE_DEBT = "sale_debt", "Dette de vente"
    REPAYMENT = "repayment", "Remboursement"
    ADJUSTMENT = "adjustment", "Ajustement"


class CreditMovement(models.Model):
    """Signed, immutable row of the client debt ledger."""

    id = models.BigAutoField(primary_key=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="credit_movements")
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="credit_movements")
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="credit_movements"
    )
    direction = models.CharField(max_length=16, choices=CreditDirection.choices, db_index=True)
    amount = models.DecimalField(
        max_digits=14, decimal_places=2, help_text="Signé : positif si la dette augmente."
    )
    balance_after = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=255, blank=True)
    reference_type = models.CharField(max_length=32, blank=True)
    reference_id = models.CharField(max_length=64, blank=True)
    idempotency_key = models.CharField(max_length=64, null=True, blank=True, unique=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="credit_movements"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "mouvement de crédit"
        verbose_name_plural = "mouvements de crédit"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["customer", "created_at"], name="credit_customer_time_idx"),
            models.Index(fields=["company", "direction"], name="credit_company_direction_idx"),
        ]

    def __str__(self):
        return f"{self.get_direction_display()} {self.amount} ({self.customer_id})"

    def save(self, *args, **kwargs):
        if self.direction == CreditDirection.ADJUSTMENT and not (self.reason or "").strip():
            raise ValueError("Un ajustement de crédit exige un motif.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise NotImplementedError("Le journal de crédit client est immuable.")


class LoyaltyAccrual(models.TextChoices):
    PURCHASE = "purchase", "Achat"
    MANUAL = "manual", "Manuel"
    REDEMPTION = "redemption", "Utilisation"


class LoyaltyEntry(models.Model):
    """Signed, immutable row of the loyalty points ledger."""

    id = models.BigAutoField(primary_key=True)
    customer = models.ForeignKey(Customer, on_delete=models.PROTECT, related_name="loyalty_entries")
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="loyalty_entries")
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="loyalty_entries"
    )
    points = models.IntegerField(help_text="Signé : négatif lors d'une utilisation de points.")
    balance_after = models.IntegerField()
    reason = models.CharField(max_length=255, blank=True)
    accrual = models.CharField(max_length=16, choices=LoyaltyAccrual.choices, default=LoyaltyAccrual.MANUAL, db_index=True)
    reference_type = models.CharField(max_length=32, blank=True)
    reference_id = models.CharField(max_length=64, blank=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="loyalty_entries"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "entrée de fidélité"
        verbose_name_plural = "entrées de fidélité"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["customer", "created_at"], name="loyalty_customer_time_idx"),
            models.Index(fields=["company", "accrual"], name="loyalty_company_accrual_idx"),
        ]

    def __str__(self):
        return f"{self.get_accrual_display()} {self.points} ({self.customer_id})"

    def delete(self, *args, **kwargs):
        raise NotImplementedError("Le journal de fidélité est immuable.")
