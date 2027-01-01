"""Achats : fournisseurs, bons de commande et réceptions de marchandise."""

from decimal import Decimal

from django.core.validators import MaxValueValidator, MinValueValidator, RegexValidator
from django.db import models, transaction
from django.db.models.functions import Lower
from django.utils import timezone

from core.base_models import ArchivableModel, TimeStampedModel
from core.models import quantize_money
from core.sequences import next_formatted

phone_validator = RegexValidator(r"^\+?[0-9 ()\-\.]{6,20}$", "Numéro de téléphone invalide.")


class Supplier(ArchivableModel, TimeStampedModel):
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="suppliers")
    name = models.CharField(max_length=160, db_index=True)
    code = models.CharField(max_length=32, help_text="Code court unique dans l'entreprise.")
    contact = models.CharField(max_length=128, blank=True, help_text="Interlocuteur principal.")
    phone = models.CharField(max_length=20, blank=True, validators=[phone_validator])
    email = models.EmailField(blank=True)
    address = models.CharField(max_length=255, blank=True)
    notes = models.TextField(blank=True)
    payment_terms = models.CharField(max_length=64, blank=True, help_text="Ex: 30 jours fin de mois.")

    class Meta:
        verbose_name = "fournisseur"
        verbose_name_plural = "fournisseurs"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(Lower("code"), models.F("company"), name="uniq_supplier_code_per_company")
        ]
        indexes = [models.Index(fields=["company", "status"], name="supplier_company_status_idx")]

    def __str__(self):
        return f"{self.name} ({self.code})"


class PurchaseOrder(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "Brouillon"
        ORDERED = "ordered", "Commandée"
        PARTIALLY_RECEIVED = "partially_received", "Partiellement reçue"
        RECEIVED = "received", "Reçue"
        CANCELLED = "cancelled", "Annulée"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="purchase_orders")
    branch = models.ForeignKey(
        "branches.Branch", on_delete=models.PROTECT, related_name="purchase_orders",
        help_text="Branche de destination de la marchandise.",
    )
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name="purchase_orders")
    reference = models.CharField(max_length=32)
    status = models.CharField(
        max_length=20, choices=Status.choices, default=Status.DRAFT, db_index=True
    )
    order_date = models.DateField(default=timezone.localdate)
    expected_date = models.DateField(null=True, blank=True)
    supplier_invoice_number = models.CharField(
        max_length=64, blank=True, help_text="Numéro de la facture papier du fournisseur, pour retrouver la pièce."
    )
    invoice_date = models.DateField(null=True, blank=True, help_text="Date de la facture fournisseur.")
    created_by = models.ForeignKey(
        "accounts.User",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="purchase_orders_created",
        help_text="Le compte qui a saisi le bon, gardé même si ce compte part plus tard.",
    )
    notes = models.TextField(blank=True)
    subtotal = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    tax_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    transport_cost = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal("0"),
        help_text="Frais de transport payés pour cette entrée, enregistrés en dépense.",
    )
    handling_cost = models.DecimalField(
        max_digits=14,
        decimal_places=2,
        default=Decimal("0"),
        help_text="Frais de manutention (déchargement, porteurs) payés pour cette entrée, en dépense.",
    )
    import_ref = models.CharField(
        max_length=64,
        blank=True,
        db_index=True,
        help_text="Identifiant de la fiche d'entrée importée (anti-doublon).",
    )

    class Meta:
        verbose_name = "bon de commande"
        verbose_name_plural = "bons de commande"
        ordering = ["-order_date", "-created_at"]
        constraints = [
            models.UniqueConstraint(Lower("reference"), models.F("company"), name="uniq_po_reference_per_company"),
            models.UniqueConstraint(
                fields=["company", "import_ref"],
                condition=~models.Q(import_ref=""),
                name="uniq_purchase_import_ref_per_company",
            ),
        ]
        indexes = [
            models.Index(fields=["company", "status"], name="po_company_status_idx"),
            models.Index(fields=["branch", "status"], name="po_branch_status_idx"),
        ]

    def __str__(self):
        return f"{self.reference} ({self.supplier.name})"

    def recalculate_totals(self):
        """Les montants sont calculés côté serveur, jamais repris du client."""
        subtotal = Decimal("0")
        tax_total = Decimal("0")
        for line in self.lines.select_related("variant__product__tax"):
            line_total = line.amount
            subtotal += line_total
            tax_total += line.tax_amount
        self.subtotal = quantize_money(subtotal)
        self.tax_total = quantize_money(tax_total)
        self.total = quantize_money(subtotal + tax_total)
        self.save(update_fields=["subtotal", "tax_total", "total", "updated_at"])


class PurchaseOrderLine(models.Model):
    class MarginType(models.TextChoices):
        PERCENT = "percent", "Pourcentage sur le prix d'achat"
        AMOUNT = "amount", "Montant ajouté au prix d'achat"

    order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="lines")
    variant = models.ForeignKey(
        "products.ProductVariant", on_delete=models.PROTECT, related_name="purchase_order_lines"
    )
    quantity = models.DecimalField(
        max_digits=14, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))]
    )
    received_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    discount_percent = models.DecimalField(
        max_digits=5,
        decimal_places=2,
        default=Decimal("0"),
        validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("100"))],
        help_text="Remise consentie par le fournisseur, en pourcentage du prix d'achat unitaire.",
    )
    expiry_date = models.DateField(null=True, blank=True, help_text="Date de péremption du lot, si l'article périme.")
    lot_code = models.CharField(max_length=64, blank=True, help_text="Numéro de lot figurant sur la facture.")
    margin_type = models.CharField(
        max_length=8, choices=MarginType.choices, default=MarginType.PERCENT, verbose_name="type de marge"
    )
    margin_value = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        default=Decimal("0"),
        help_text="Marge choisie : pourcentage (35 = +35 %) ou montant (260 = +260 FC).",
    )
    sale_price = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Prix de vente forcé ; vide = prix calculé depuis la marge.",
    )

    class Meta:
        verbose_name = "ligne de commande"
        verbose_name_plural = "lignes de commande"
        ordering = ["id"]
        constraints = [
            models.UniqueConstraint(fields=["order", "variant"], name="uniq_variant_per_order"),
            models.CheckConstraint(condition=models.Q(quantity__gt=0), name="po_line_quantity_positive"),
        ]

    def __str__(self):
        return f"{self.variant.sku} × {self.quantity}"

    @property
    def amount(self):
        return quantize_money(self.quantity * self.unit_landed_cost)

    @property
    def unit_landed_cost(self):
        """Ce que l'article coûte vraiment après la remise du fournisseur."""
        return quantize_money(self.unit_cost * (Decimal("100") - self.discount_percent) / Decimal("100"))

    @property
    def suggested_sale_price(self):
        """Le prix que la marge choisie impose, ou None si aucune marge n'est décidée.

        Une marge de 35 % sur 740 FC donne 999 FC : le gérant arrondit lui-même à 1 000 en
        forçant le prix de vente, l'écran le lui laisse faire.
        """
        if self.sale_price is not None:
            return quantize_money(self.sale_price)
        if self.margin_value and self.margin_value > 0:
            if self.margin_type == self.MarginType.PERCENT:
                return quantize_money(self.unit_landed_cost * (Decimal("100") + self.margin_value) / Decimal("100"))
            return quantize_money(self.unit_landed_cost + self.margin_value)
        return None

    @property
    def expected_benefit(self):
        price = self.suggested_sale_price
        if price is None:
            return Decimal("0")
        return quantize_money((price - self.unit_landed_cost) * self.quantity)

    @property
    def tax_rate(self):
        tax = self.variant.product.tax
        return Decimal(tax.rate) if tax else Decimal("0")

    @property
    def tax_amount(self):
        return quantize_money(self.quantity * self.unit_landed_cost * self.tax_rate / Decimal(100))


class GoodsReceipt(TimeStampedModel):
    ENTRY_PREFIX = "ENT"

    order = models.ForeignKey(PurchaseOrder, on_delete=models.CASCADE, related_name="receipts")
    reference = models.CharField(
        max_length=32, blank=True, db_index=True, help_text="Numéro d'entrée unique, généré à l'enregistrement."
    )
    received_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="goods_receipts"
    )
    received_at = models.DateTimeField(default=timezone.now, db_index=True)
    note = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "réception"
        verbose_name_plural = "réceptions"
        ordering = ["-received_at"]
        constraints = [models.UniqueConstraint(Lower("reference"), name="uniq_goods_receipt_reference")]

    def __str__(self):
        return f"{self.reference or self.order.reference} du {self.received_at:%d/%m/%Y}"

    def save(self, *args, **kwargs):
        if not self.reference and self.order_id:
            self.reference = self.next_reference(self.order.company_id)
        super().save(*args, **kwargs)

    @classmethod
    def next_reference(cls, company_id):
        """Référence d'entrée unique `ENT-00001-000001` attribuée par compteur atomique."""
        prefix = f"{cls.ENTRY_PREFIX}-{company_id:05d}-"
        return next_formatted(
            f"goods-receipt:{company_id}",
            prefix,
            6,
            lambda: cls.objects.filter(reference__startswith=prefix).values_list(
                "reference", flat=True
            ),
        )


class GoodsReceiptLine(models.Model):
    receipt = models.ForeignKey(GoodsReceipt, on_delete=models.CASCADE, related_name="lines")
    order_line = models.ForeignKey(PurchaseOrderLine, on_delete=models.CASCADE, related_name="receipt_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)

    class Meta:
        verbose_name = "ligne de réception"
        verbose_name_plural = "lignes de réception"

    def __str__(self):
        return f"{self.order_line.variant.sku} × {self.quantity}"


class StockRequest(TimeStampedModel):
    """Produit demandé au comptoir mais en rupture : remonte dans la réquisition de la branche."""

    class Status(models.TextChoices):
        OPEN = "open", "À la réquisition"
        HANDLED = "handled", "Traitée"
        CANCELLED = "cancelled", "Annulée"

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="stock_requests")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="stock_requests")
    variant = models.ForeignKey(
        "products.ProductVariant", on_delete=models.CASCADE, related_name="stock_requests"
    )
    quantity = models.DecimalField(max_digits=12, decimal_places=3, validators=[MinValueValidator(Decimal("0.001"))])
    note = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.OPEN, db_index=True)
    requested_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="stock_requests"
    )
    requested_by_name = models.CharField(max_length=150, blank=True)
    handled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "demande de rupture"
        verbose_name_plural = "demandes de rupture"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["branch", "status"])]

    def __str__(self):
        return f"{self.variant_id} × {self.quantity} ({self.branch_id})"
