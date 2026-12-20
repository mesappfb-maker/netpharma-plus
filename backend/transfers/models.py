"""Stock transfers between two branches of the same company."""

from decimal import Decimal

from django.core.validators import MinValueValidator
from django.db import models
from django.db.models.functions import Lower

from core.base_models import TimeStampedModel
from core.models import quantize_money


class StockTransfer(TimeStampedModel):
    """A request to move stock from one branch to another."""

    class Status(models.TextChoices):
        PENDING = "pending", "En attente"
        PREPARED = "prepared", "Expédié"
        RECEIVED = "received", "Reçu"
        CANCELLED = "cancelled", "Annulé"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="stock_transfers")
    source_branch = models.ForeignKey(
        "branches.Branch", on_delete=models.PROTECT, related_name="transfers_out"
    )
    target_branch = models.ForeignKey(
        "branches.Branch", on_delete=models.PROTECT, related_name="transfers_in"
    )
    status = models.CharField(
        max_length=12, choices=Status.choices, default=Status.PENDING, db_index=True
    )
    reference = models.CharField(max_length=32)
    note = models.TextField(blank=True)
    requested_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="transfers_requested"
    )
    approved_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="transfers_approved"
    )
    received_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="transfers_received"
    )

    class Meta:
        verbose_name = "transfert de stock"
        verbose_name_plural = "transferts de stock"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(Lower("reference"), models.F("company"), name="uniq_reference_per_company"),
            models.CheckConstraint(
                condition=~models.Q(source_branch=models.F("target_branch")),
                name="transfer_source_target_distinct",
            ),
        ]
        indexes = [models.Index(fields=["company", "status"], name="transfer_company_status_idx")]

    def __str__(self):
        return f"{self.reference} {self.source_branch.code} → {self.target_branch.code}"

    @property
    def estimated_value(self):
        """Valeur de revient estimée du contenu du transfert."""
        total = sum((line.quantity * line.variant.cost for line in self.lines.all()), Decimal("0"))
        return quantize_money(total)


class StockTransferLine(models.Model):
    transfer = models.ForeignKey(StockTransfer, on_delete=models.CASCADE, related_name="lines")
    variant = models.ForeignKey(
        "products.ProductVariant", on_delete=models.PROTECT, related_name="transfer_lines"
    )
    quantity = models.DecimalField(
        max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))]
    )
    received_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    variance_reason = models.CharField(
        max_length=255,
        blank=True,
        help_text="Motif obligatoire lorsqu'une quantité reçue diffère de la quantité expédiée.",
    )
    lot = models.ForeignKey(
        "inventory.Lot", null=True, blank=True, on_delete=models.SET_NULL, related_name="transfer_lines"
    )

    class Meta:
        verbose_name = "ligne de transfert"
        verbose_name_plural = "lignes de transfert"
        ordering = ["id"]
        constraints = [
            models.UniqueConstraint(fields=["transfer", "variant"], name="uniq_line_per_transfer_variant"),
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="transfer_line_quantity_positive"),
        ]

    def __str__(self):
        return f"{self.variant.sku} × {self.quantity}"
