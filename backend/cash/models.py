"""Registres de caisse : séances d'ouverture, mouvements immuables et dépenses."""

from decimal import Decimal

from django.db import models
from django.db.models.functions import Lower

from core.base_models import ArchivableModel, TimeStampedModel
from core.models import quantize_money


class CashKind(models.TextChoices):
    OPENING = "opening", "Fond de caisse"
    SALE_CASH = "sale_cash", "Vente espèces"
    CHANGE_GIVEN = "change_given", "Monnaie rendue"
    ENTRY = "entry", "Entrée de caisse"
    EXPENSE = "expense", "Dépense"
    EXIT = "exit", "Sortie de caisse"
    CLOSING = "closing", "Clôture"


class CashRegister(ArchivableModel, TimeStampedModel):
    """A physical till attached to one branch, with its own daily sessions."""

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="registers")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="registers")
    name = models.CharField(max_length=64)
    code = models.CharField(max_length=16)
    device_label = models.CharField(max_length=64, blank=True)
    opening_float = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal("0"),
        help_text="Fond remis dans ce tiroir chaque matin. Fixé par le gérant : un caissier qui ouvre "
        "sa caisse du jour reprend ce montant, il ne peut pas le choisir.",
    )
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="registers_created"
    )

    class Meta:
        verbose_name = "registre de caisse"
        verbose_name_plural = "registres de caisse"
        ordering = ["branch__name", "name"]
        constraints = [
            models.UniqueConstraint(Lower("code"), models.F("branch"), name="uniq_register_code_per_branch")
        ]

    def __str__(self):
        return f"{self.name} ({self.branch.code})"

    @property
    def open_session(self):
        return self.sessions.filter(status=CashSession.Status.OPEN).first()


class CashSession(TimeStampedModel):
    """Opening-to-closing life of a register; the difference must be justified."""

    class Status(models.TextChoices):
        OPEN = "open", "Ouverte"
        CLOSED = "closed", "Clôturée"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="cash_sessions")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="cash_sessions")
    register = models.ForeignKey(CashRegister, on_delete=models.PROTECT, related_name="sessions")
    status = models.CharField(max_length=8, choices=Status.choices, default=Status.OPEN, db_index=True)
    opening_fund = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    expected_fund = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    physical_fund = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    difference = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    closing_reason = models.CharField(max_length=255, blank=True)
    opened_by = models.ForeignKey("accounts.User", on_delete=models.PROTECT, related_name="sessions_opened")
    closed_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="sessions_closed"
    )
    opened_at = models.DateTimeField(auto_now_add=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    amended_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="Une vente hors-ligne encaissée après clôture a été rattachée à cette séance : "
        "le théorique a changé après coup, l'écart a été recalculé.",
    )
    amendment_note = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "séance de caisse"
        verbose_name_plural = "séances de caisse"
        ordering = ["-opened_at"]
        indexes = [models.Index(fields=["branch", "status"], name="cash_session_branch_status_idx")]

    def __str__(self):
        return f"{self.register.name} · {self.get_status_display()} · {self.opened_at:%d/%m/%Y}"

    @property
    def is_open(self):
        return self.status == self.Status.OPEN

    def recomputed_expected(self):
        """The OPENING row already carries the float, so the ledger is the truth."""
        total = sum(self.movements.values_list("amount", flat=True), Decimal("0"))
        return quantize_money(total, 2)


class CashMovement(models.Model):
    """Signed ledger row of a session; never edited through the API."""

    id = models.BigAutoField(primary_key=True)
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="cash_movements")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="cash_movements")
    session = models.ForeignKey(CashSession, on_delete=models.PROTECT, related_name="movements")
    kind = models.CharField(max_length=16, choices=CashKind.choices, db_index=True)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    balance_after = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=255, blank=True)
    reference_type = models.CharField(max_length=32, blank=True)
    reference_id = models.CharField(max_length=64, blank=True)
    idempotency_key = models.CharField(max_length=64, null=True, blank=True, unique=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="cash_movements"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "mouvement de caisse"
        verbose_name_plural = "mouvements de caisse"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["session", "created_at"], name="cash_movement_session_time_idx")]

    def __str__(self):
        return f"{self.get_kind_display()} {self.amount} ({self.session_id})"


class Expense(TimeStampedModel):
    """Out-of-pocket expense taken from the till or from the bank."""

    class Method(models.TextChoices):
        CASH = "cash", "Espèces"
        MOBILE_MONEY = "mobile_money", "Mobile Money"
        BANK = "bank", "Virement / chèque"
        CARD = "card", "Carte"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="expenses")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="expenses")
    session = models.ForeignKey(
        CashSession, null=True, blank=True, on_delete=models.SET_NULL, related_name="expenses"
    )
    label = models.CharField(max_length=128)
    category = models.CharField(max_length=64, blank=True, help_text="Ex: transport, fournitures, loyer.")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=255)
    payment_method = models.CharField(max_length=16, choices=Method.choices, default=Method.CASH)
    receipt_url = models.CharField(max_length=500, blank=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="expenses_created"
    )

    class Meta:
        verbose_name = "dépense"
        verbose_name_plural = "dépenses"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["company", "created_at"], name="expense_company_time_idx")]

    def __str__(self):
        return f"{self.label} — {self.amount}"
