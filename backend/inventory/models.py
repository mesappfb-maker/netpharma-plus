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


class StockCountSession(TimeStampedModel):
    """Inventaire tournant mobile : on compte sans fermer la boutique, on valide après contrôle.

    Une session est un brouillon partagé où chaque compteur saisit ce qu'il a compté (sans voir
    le stock théorique s'il n'a pas ``stock.quantity``). La validation, réservée à
    ``stock.validate``, compare les comptages au stock réel du moment et écrit les écarts en
    mouvements d'inventaire — sans jamais bloquer les ventes en cours.
    """

    class Status(models.TextChoices):
        DRAFT = "draft", "En cours"
        VALIDATED = "validated", "Validé"
        CANCELLED = "cancelled", "Annulé"

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="stock_count_sessions")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="stock_count_sessions")
    number = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.DRAFT, db_index=True)
    note = models.CharField(max_length=255, blank=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_counts_created"
    )
    validated_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_counts_validated"
    )
    validated_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "inventaire tournant"
        verbose_name_plural = "inventaires tournants"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["branch", "status"], name="stock_count_branch_status_idx"),
            models.Index(fields=["company", "created_at"], name="stock_count_company_time_idx"),
        ]

    def __str__(self):
        return f"{self.number} ({self.get_status_display()})"


class StockCountLine(TimeStampedModel):
    """Quantité comptée d'une variante dans une session d'inventaire tournant."""

    session = models.ForeignKey(StockCountSession, on_delete=models.CASCADE, related_name="lines")
    variant = models.ForeignKey("products.ProductVariant", on_delete=models.PROTECT, related_name="count_lines")
    counted_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    system_quantity = models.DecimalField(
        max_digits=14, decimal_places=3, null=True, blank=True,
        help_text="Stock théorique relevé à la validation (jamais exposé sans stock.quantity).",
    )
    variance = models.DecimalField(
        max_digits=14, decimal_places=3, null=True, blank=True,
        help_text="Écart constaté à la validation (compté − théorique).",
    )
    counted_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="stock_count_lines"
    )
    counted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "ligne d'inventaire tournant"
        verbose_name_plural = "lignes d'inventaire tournant"
        ordering = ["variant__sku"]
        constraints = [
            models.UniqueConstraint(fields=["session", "variant"], name="uniq_stock_count_session_variant")
        ]
        indexes = [models.Index(fields=["session", "variant"], name="stock_count_line_session_idx")]

    def __str__(self):
        return f"{self.session.number} · {self.variant_id} = {self.counted_quantity}"
