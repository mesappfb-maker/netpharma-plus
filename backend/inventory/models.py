"""Stock per branch and per variant, with a full movement history."""

from decimal import Decimal

from django.db import models

from core.base_models import TimeStampedModel

ADJUSTMENT_TYPES = ("adjustment", "inventory_gain", "inventory_loss", "internal_consumption")


class StockManager(models.Manager):
    def for_branch(self, branch_id):
        return self.filter(branch_id=branch_id)


class Stock(TimeStampedModel):
    objects = StockManager()

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="stocks")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="stocks")
    variant = models.ForeignKey(
        "products.ProductVariant", on_delete=models.PROTECT, related_name="stocks"
    )
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    reserved = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    min_qty = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    max_qty = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    last_movement_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "stock"
        verbose_name_plural = "stocks"
        ordering = ["branch__name", "variant__sku"]
        constraints = [models.UniqueConstraint(fields=["branch", "variant"], name="uniq_stock_branch_variant")]
        indexes = [
            models.Index(fields=["branch", "quantity"], name="stock_branch_qty_idx"),
            models.Index(fields=["company", "variant"], name="stock_company_variant_idx"),
        ]

    def __str__(self):
        return f"{self.variant.sku} @ {self.branch.code} = {self.quantity}"

    @property
    def available(self):
        return self.quantity - self.reserved

    @property
    def is_low(self):
        threshold = self.min_qty or self.variant.min_stock
        return bool(threshold) and self.quantity <= threshold


class MovementType(models.TextChoices):
    INITIAL = "initial", "Stock initial"
    SALE = "sale", "Vente"
    SALE_REVERSAL = "sale_reversal", "Annulation de vente"
    RETURN_IN = "return_in", "Retour client"
    RETURN_OUT = "return_out", "Retour fournisseur"
    PURCHASE_IN = "purchase_in", "Réception achat"
    TRANSFER_OUT = "transfer_out", "Transfert expédié"
    TRANSFER_IN = "transfer_in", "Transfert reçu"
    ADJUSTMENT = "adjustment", "Ajustement"
    INVENTORY_GAIN = "inventory_gain", "Gain d'inventaire"
    INVENTORY_LOSS = "inventory_loss", "Perte d'inventaire"
    INTERNAL = "internal_consumption", "Consommation interne"


class StockMovement(models.Model):
    """Immutable ledger row: stock is never edited without a matching movement."""

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="stock_movements")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="stock_movements")
    variant = models.ForeignKey("products.ProductVariant", on_delete=models.CASCADE, related_name="movements")
    lot = models.ForeignKey("inventory.Lot", null=True, blank=True, on_delete=models.SET_NULL, related_name="movements")
    movement_type = models.CharField(max_length=20, choices=MovementType.choices, db_index=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, help_text="Signed: positive = in, negative = out.")
    balance_after = models.DecimalField(max_digits=14, decimal_places=3, null=True, blank=True)
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    reason = models.CharField(max_length=255, blank=True)
    reference_type = models.CharField(max_length=32, blank=True)
    reference_id = models.CharField(max_length=64, blank=True, db_index=True)
    idempotency_key = models.CharField(max_length=64, null=True, blank=True, unique=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_movements"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "mouvement de stock"
        verbose_name_plural = "historique des mouvements"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "created_at"], name="movement_branch_time_idx"),
            models.Index(fields=["variant", "created_at"], name="movement_variant_time_idx"),
            models.Index(fields=["movement_type", "created_at"], name="movement_type_time_idx"),
        ]

    def save(self, *args, **kwargs):
        if self.movement_type in ADJUSTMENT_TYPES and not (self.reason or "").strip():
            raise ValueError("Un ajustement de stock exige un motif.")
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.get_movement_type_display()} {self.variant.sku} {self.quantity}"

    def delete(self, *args, **kwargs):
        raise NotImplementedError("Le journal de stock est immuable.")


class Lot(TimeStampedModel):
    """Batch number with expiry, used by pharmacy / supermarket profiles."""

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="lots")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="lots")
    variant = models.ForeignKey("products.ProductVariant", on_delete=models.CASCADE, related_name="lots")
    code = models.CharField(max_length=64, db_index=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    manufacture_date = models.DateField(null=True, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    supplier_reference = models.CharField(max_length=64, blank=True)

    class Meta:
        verbose_name = "lot"
        verbose_name_plural = "lots"
        ordering = ["expiry_date", "code"]
        constraints = [models.UniqueConstraint(fields=["branch", "variant", "code"], name="uniq_lot_per_branch")]
        indexes = [models.Index(fields=["company", "expiry_date"], name="lot_company_expiry_idx")]

    def __str__(self):
        return f"{self.code} ({self.variant.sku})"


class StockSnapshot(TimeStampedModel):
    """Frozen picture of a branch's stock for one month: report-ready and immutable in practice."""

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="stock_snapshots")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="stock_snapshots")
    period = models.CharField(max_length=7, help_text="Mois archivé, format YYYY-MM.")
    note = models.CharField(max_length=255, blank=True)
    total_items = models.PositiveIntegerField(default=0)
    total_units = models.DecimalField(max_digits=16, decimal_places=3, default=Decimal("0"))
    cost_value = models.DecimalField(max_digits=16, decimal_places=2, default=Decimal("0"))
    retail_value = models.DecimalField(max_digits=16, decimal_places=2, default=Decimal("0"))
    lines = models.JSONField(default=list, blank=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_snapshots"
    )

    class Meta:
        verbose_name = "archive de stock"
        verbose_name_plural = "archives de stock"
        ordering = ["-period", "branch__name"]
        constraints = [
            models.UniqueConstraint(fields=["branch", "period"], name="uniq_snapshot_branch_period")
        ]
        indexes = [models.Index(fields=["company", "period"], name="snapshot_company_period_idx")]

    def __str__(self):
        return f"{self.branch.code} {self.period} ({self.total_items} lignes)"
