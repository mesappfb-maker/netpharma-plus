"""Ventes, paiements, paniers en attente et retours client."""

import secrets
import uuid
from decimal import Decimal

from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

from core.base_models import ArchivableModel, TimeStampedModel


class PaymentMethod(models.TextChoices):
    CASH = "cash", "Espèces"
    CARD = "card", "Carte bancaire"
    MOBILE_MONEY = "mobile_money", "Mobile Money"
    BANK = "bank", "Virement / chèque"
    CREDIT = "credit", "Crédit client"


MOBILE_OPERATORS = [
    ("orange", "Orange Money"),
    ("mpesa", "M-Pesa"),
    ("airtel", "Airtel Money"),
    ("mtn", "MTN Money"),
    ("wave", "Wave"),
    ("moov", "Moov Money"),
    ("autre", "Autre"),
]


class Promotion(TimeStampedModel):
    """Règle commerciale automatique appliquée en caisse par le moteur de vente.

    Une seule promotion s'applique par vente : le serveur retient celle qui accorde le plus
    gros avantage parmi celles actives à l'heure du ticket et éligibles au panier. Le calcul
    reste autoritaire côté serveur ; la caisse n'envoie jamais de montant de promotion.
    """

    class Kind(models.TextChoices):
        PERCENT = "percent", "Pourcentage"
        AMOUNT = "amount", "Montant fixe"

    class Scope(models.TextChoices):
        ALL = "all", "Tout le panier"
        CATEGORY = "category", "Catégorie"
        PRODUCT = "product", "Produit"
        VARIANT = "variant", "Variante"

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="promotions")
    name = models.CharField(max_length=120)
    code = models.CharField(max_length=32, blank=True)
    kind = models.CharField(max_length=12, choices=Kind.choices, default=Kind.PERCENT)
    value = models.DecimalField(
        max_digits=12, decimal_places=2, help_text="Pourcentage, ou montant par unité / sur le panier."
    )
    scope = models.CharField(max_length=12, choices=Scope.choices, default=Scope.ALL)
    category = models.ForeignKey(
        "products.Category", null=True, blank=True, on_delete=models.SET_NULL, related_name="promotions"
    )
    product = models.ForeignKey(
        "products.Product", null=True, blank=True, on_delete=models.SET_NULL, related_name="promotions"
    )
    variant = models.ForeignKey(
        "products.ProductVariant", null=True, blank=True, on_delete=models.SET_NULL, related_name="promotions"
    )
    min_purchase = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    starts_at = models.DateTimeField(null=True, blank=True)
    ends_at = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)

    class Meta:
        verbose_name = "promotion"
        verbose_name_plural = "promotions"
        ordering = ["-is_active", "name", "id"]
        indexes = [
            models.Index(fields=["company", "is_active", "starts_at", "ends_at"], name="promotion_company_window_idx"),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(value__gt=Decimal("0")), name="promotion_value_positive"),
        ]

    def __str__(self):
        return f"{self.name} ({self.get_kind_display()} {self.value})"


class Sale(TimeStampedModel):
    """One checkout. Commercial data is never deleted: a wrong sale is voided."""

    class Status(models.TextChoices):
        COMPLETED = "completed", "Finalisée"
        VOIDED = "voided", "Annulée"
        PARTIALLY_RETURNED = "partially_returned", "Partiellement retournée"
        RETURNED = "returned", "Entièrement retournée"

    class Source(models.TextChoices):
        ONLINE = "online", "En ligne"
        OFFLINE = "offline", "Hors-ligne"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="sales")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="sales")
    number = models.CharField(max_length=32, db_index=True, help_text="Ex: BLV01-261013-0007.")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.COMPLETED, db_index=True)
    register = models.ForeignKey(
        "cash.CashRegister", null=True, blank=True, on_delete=models.SET_NULL, related_name="sales"
    )
    session = models.ForeignKey(
        "cash.CashSession", null=True, blank=True, on_delete=models.SET_NULL, related_name="sales"
    )
    customer = models.ForeignKey(
        "customers.Customer", null=True, blank=True, on_delete=models.PROTECT, related_name="sales"
    )
    cashier = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="sales"
    )
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="sales"
    )
    verification_token = models.CharField(
        max_length=64, null=True, blank=True, unique=True, db_index=True,
        help_text="Jeton aléatoire imprimé en QR sur le ticket pour vérifier l'authenticité.",
    )

    subtotal = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    discount_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    promotion_discount = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0"),
        help_text="Part de discount_total provenant d'une promotion automatique (hors remise manuelle).",
    )
    loyalty_discount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    tax_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    total_without_tax = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    grand_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    paid_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    cash_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    change_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    credit_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))

    points_earned = models.IntegerField(default=0)
    points_redeemed = models.IntegerField(default=0)
    occurred_at = models.DateTimeField(
        default=timezone.now,
        db_index=True,
        help_text="Moment réel de la vente en caisse. Une vente hors-ligne synchronisée plus tard "
        "garde sa date d'origine : les rapports et la série de numérotation suivent ce champ.",
    )
    source = models.CharField(max_length=8, choices=Source.choices, default=Source.ONLINE)
    notes = models.CharField(max_length=255, blank=True)
    client_reference = models.CharField(
        max_length=64, blank=True, db_index=True, help_text="UUID émis par le terminal, relance hors-ligne."
    )
    idempotency_key = models.CharField(max_length=64, null=True, blank=True, unique=True)

    voided_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="sales_voided"
    )
    voided_at = models.DateTimeField(null=True, blank=True)
    void_reason = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "vente"
        verbose_name_plural = "ventes"
        ordering = ["-occurred_at"]
        indexes = [
            models.Index(fields=["branch", "created_at"], name="sale_branch_time_idx"),
            models.Index(fields=["branch", "occurred_at"], name="sale_branch_occurred_idx"),
            models.Index(fields=["company", "status"], name="sale_company_status_idx"),
            models.Index(fields=["customer", "created_at"], name="sale_customer_time_idx"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["company", "branch", "number"], name="uniq_sale_number_per_branch"),
            models.CheckConstraint(condition=models.Q(grand_total__gte=Decimal("0")), name="sale_total_positive"),
        ]

    def __str__(self):
        return self.number

    @property
    def balance_due(self):
        return self.grand_total - self.paid_total

    @property
    def line_count(self):
        return self.lines.count()


class SaleLine(models.Model):
    """Snapshot line: the catalogue may evolve, the invoice must not."""

    id = models.BigAutoField(primary_key=True)
    sale = models.ForeignKey(Sale, on_delete=models.CASCADE, related_name="lines")
    variant = models.ForeignKey(
        "products.ProductVariant", null=True, blank=True, on_delete=models.PROTECT, related_name="sale_lines"
    )
    product_name = models.CharField(max_length=160)
    variant_name = models.CharField(max_length=128, blank=True)
    sku = models.CharField(max_length=64, blank=True)
    barcode = models.CharField(max_length=64, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    discount_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    promotion = models.ForeignKey(
        Promotion, null=True, blank=True, on_delete=models.SET_NULL, related_name="sale_lines"
    )
    promotion_discount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    tax_rate = models.DecimalField(max_digits=6, decimal_places=3, default=Decimal("0"))
    tax_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    net_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    line_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    returned_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        verbose_name = "ligne de vente"
        verbose_name_plural = "lignes de vente"
        ordering = ["position", "id"]

    def __str__(self):
        return f"{self.sku} x{self.quantity}"

    @property
    def returnable_quantity(self):
        return self.quantity - self.returned_quantity


class SaleLineLot(models.Model):
    """Lot réellement consommé par une ligne de vente, dans l'ordre de péremption.

    Le lot est déduit à la vente (FEFO) et remis au stock au retour ou à l'annulation : sans cette
    trace, le nombre du lot et le stock de la variante divergeaient dès la première vente.
    """

    sale_line = models.ForeignKey(SaleLine, on_delete=models.CASCADE, related_name="lot_lines")
    lot = models.ForeignKey("inventory.Lot", null=True, blank=True, on_delete=models.SET_NULL, related_name="sale_lines")
    code = models.CharField(max_length=64, blank=True)
    expiry_date = models.DateField(null=True, blank=True)
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    returned_quantity = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal("0"))
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))

    class Meta:
        verbose_name = "lot vendu"
        verbose_name_plural = "lots vendus"
        ordering = ["id"]

    def __str__(self):
        return f"{self.sale_line.sku} — {self.code or 'sans lot'} x{self.quantity}"

    @property
    def remaining_quantity(self):
        return self.quantity - self.returned_quantity


class Payment(models.Model):
    """Tender allocated to a sale; several rows per sale for split payments."""

    id = models.BigAutoField(primary_key=True)
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="payments")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="payments")
    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, related_name="payments")
    method = models.CharField(max_length=16, choices=PaymentMethod.choices, db_index=True)
    operator = models.CharField(max_length=16, choices=MOBILE_OPERATORS, blank=True)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    tendered = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    change = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    reference = models.CharField(max_length=64, blank=True, help_text="ID de transaction Mobile Money.")
    card_last4 = models.CharField(max_length=4, blank=True)
    # Multi-devises : `amount`, `tendered` et `change` restent dans la devise de la vente ;
    # les colonnes ci-dessous conservent ce que le client a réellement remis (USD, etc.).
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="payments"
    )
    exchange_rate = models.DecimalField(
        max_digits=18, decimal_places=8, default=Decimal("1"),
        help_text="Unités de la devise de la vente pour 1 unité de la devise du paiement.",
    )
    amount_original = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    tendered_original = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    change_currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="payments_change"
    )
    change_rate = models.DecimalField(
        max_digits=18, decimal_places=8, default=Decimal("1"),
        help_text="Unités de la devise de la vente pour 1 unité de la devise de la monnaie rendue.",
    )
    change_original = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    idempotency_key = models.CharField(max_length=64, null=True, blank=True, unique=True)
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="payments_created"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "paiement"
        verbose_name_plural = "paiements"
        ordering = ["created_at", "id"]
        indexes = [models.Index(fields=["sale", "method"], name="payment_sale_method_idx")]

    def __str__(self):
        return f"{self.get_method_display()} {self.amount}"


class PendingBasket(TimeStampedModel):
    """Cart parked at the register so the cashier can serve another customer."""

    class Status(models.TextChoices):
        OPEN = "open", "En attente"
        CONVERTED = "converted", "Converti en vente"
        DISCARDED = "discarded", "Abandonné"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="pending_baskets")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="pending_baskets")
    register = models.ForeignKey(
        "cash.CashRegister", null=True, blank=True, on_delete=models.SET_NULL, related_name="pending_baskets"
    )
    number = models.CharField(max_length=32, blank=True, default="", db_index=True, help_text="Ex: AT-0001.")
    label = models.CharField(max_length=64, help_text="Repère affiché au guichet, ex: 'Panier 2'.")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.OPEN, db_index=True)
    customer = models.ForeignKey(
        "customers.Customer", null=True, blank=True, on_delete=models.SET_NULL, related_name="pending_baskets"
    )
    held_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="pending_baskets"
    )
    lines = models.JSONField(default=list, help_text="[{'variant': id, 'quantity': '2'}].")
    notes = models.CharField(max_length=255, blank=True)
    total_preview = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    sale = models.ForeignKey(
        Sale, null=True, blank=True, on_delete=models.SET_NULL, related_name="origin_baskets"
    )

    class Meta:
        verbose_name = "panier en attente"
        verbose_name_plural = "paniers en attente"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(
                Lower("label"), models.F("branch"), condition=models.Q(status="open"),
                name="uniq_open_basket_label_per_branch",
            ),
            models.UniqueConstraint(
                fields=["branch", "number"], condition=~models.Q(number=""),
                name="uniq_pending_number_per_branch",
            ),
        ]
        indexes = [models.Index(fields=["branch", "status"], name="basket_branch_status_idx")]

    def __str__(self):
        return f"{self.number or self.label} ({self.branch.code})"


class Proforma(TimeStampedModel):
    """Devis / facture proforma remis au client, convertible en vente au moment de l'encaissement."""

    class Status(models.TextChoices):
        OPEN = "open", "En cours"
        CONVERTED = "converted", "Converti en facture"
        CANCELLED = "cancelled", "Annulé"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="proformas")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="proformas")
    register = models.ForeignKey(
        "cash.CashRegister", null=True, blank=True, on_delete=models.SET_NULL, related_name="proformas"
    )
    number = models.CharField(max_length=32, db_index=True, help_text="Ex: MP-PF-261216-0001.")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.OPEN, db_index=True)
    customer = models.ForeignKey(
        "customers.Customer", null=True, blank=True, on_delete=models.SET_NULL, related_name="proformas"
    )
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="proformas"
    )
    lines = models.JSONField(
        default=list,
        help_text="Instantané des lignes : [{'variant': id, 'name', 'sku', 'quantity', 'unit_price', 'total'}].",
    )
    total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    notes = models.CharField(max_length=255, blank=True)
    sale = models.ForeignKey(Sale, null=True, blank=True, on_delete=models.SET_NULL, related_name="proformas")
    converted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "proforma"
        verbose_name_plural = "proformas"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["company", "number"], name="uniq_proforma_number_per_company"),
        ]
        indexes = [models.Index(fields=["branch", "status"], name="proforma_branch_status_idx")]

    def __str__(self):
        return f"{self.number} ({self.branch.code})"


class Return(TimeStampedModel):
    """Goods coming back from the customer, with an optional refund."""

    class Status(models.TextChoices):
        COMPLETED = "completed", "Validé"
        REJECTED = "rejected", "Rejeté"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="returns")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="returns")
    sale = models.ForeignKey(Sale, on_delete=models.PROTECT, related_name="returns")
    number = models.CharField(max_length=32, db_index=True, help_text="Ex: BLV01-AV-0003.")
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.COMPLETED)
    reason = models.CharField(max_length=255)
    restock = models.BooleanField(default=True, help_text="Réintégrer la marchandise en stock.")
    refund_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    refund_method = models.CharField(max_length=16, choices=PaymentMethod.choices, default=PaymentMethod.CASH)
    session = models.ForeignKey(
        "cash.CashSession", null=True, blank=True, on_delete=models.SET_NULL, related_name="returns"
    )
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="returns_created"
    )
    idempotency_key = models.CharField(max_length=64, null=True, blank=True, unique=True)

    class Meta:
        verbose_name = "retour client"
        verbose_name_plural = "retours clients"
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(fields=["company", "branch", "number"], name="uniq_return_number_per_branch")
        ]

    def __str__(self):
        return self.number


class ReturnLine(models.Model):
    id = models.BigAutoField(primary_key=True)
    return_order = models.ForeignKey(Return, on_delete=models.CASCADE, related_name="lines")
    sale_line = models.ForeignKey(SaleLine, on_delete=models.PROTECT, related_name="return_lines")
    quantity = models.DecimalField(max_digits=14, decimal_places=3)
    amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))

    class Meta:
        verbose_name = "ligne de retour"
        verbose_name_plural = "lignes de retour"
        ordering = ["id"]

    def __str__(self):
        return f"{self.sale_line.sku} x{self.quantity}"


class DiscountApproval(TimeStampedModel):
    """Accord ponctuel du gérant pour une remise au-dessus du seuil toléré en caisse.

    Le code du gérant ne transite jamais dans le corps de la vente : l'accord est demandé
    avant l'encaissement, vérifié côté serveur contre le PIN du compte approuvé, limité dans
    le temps, puis consommé par une seule vente de la même branche et du même caissier.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="discount_approvals")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="discount_approvals")
    cashier = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="discount_approvals_requested"
    )
    approver = models.ForeignKey(
        "accounts.User", on_delete=models.PROTECT, related_name="discount_approvals_given"
    )
    percent = models.DecimalField(max_digits=5, decimal_places=2, help_text="Pourcentage de remise maximal approuvé.")
    amount = models.DecimalField(
        max_digits=14, decimal_places=2, default=Decimal("0"), help_text="Montant de remise maximal approuvé."
    )
    sale = models.ForeignKey(Sale, null=True, blank=True, on_delete=models.SET_NULL, related_name="approvals")
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "accord de remise"
        verbose_name_plural = "accords de remise"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["branch", "created_at"], name="approval_branch_time_idx")]

    def __str__(self):
        return f"Accord {self.percent}% — {self.branch.code} — {self.approver}"


def online_order_token() -> str:
    """Jeton de suivi non énumérable (jamais un numéro séquentiel + téléphone)."""
    return secrets.token_urlsafe(24)


class OnlineStorefront(TimeStampedModel):
    """Vitrine publique d'une branche : réglages et identification par un slug.

    Une branche n'est visible du site client que si sa vitrine existe et est activée. Les
    réglages sont volontairement limités aux informations utiles au client (retrait, livraison,
    frais, numéro Mobile Money) ; aucun coût, stock exact ou donnée interne n'en sort.
    """

    branch = models.OneToOneField(
        "branches.Branch", on_delete=models.CASCADE, related_name="online_storefront"
    )
    slug = models.SlugField(max_length=64, unique=True)
    # Fermée par défaut : le gérant ouvre explicitement sa vitrine depuis les réglages.
    is_enabled = models.BooleanField(default=False, db_index=True)
    pickup_enabled = models.BooleanField(default=True)
    delivery_enabled = models.BooleanField(default=True)
    delivery_fee = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal("0"))
    mobile_money_number = models.CharField(max_length=32, blank=True)
    instructions = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "vitrine commandes en ligne"
        verbose_name_plural = "vitrines commandes en ligne"
        ordering = ["branch__name"]

    def __str__(self):
        return f"{self.branch.name} ({self.slug})"


class OnlineOrder(TimeStampedModel):
    """Commande passée depuis le site client, conservée côté serveur (source de vérité)."""

    class Status(models.TextChoices):
        NEW = "new", "Nouvelle"
        CONFIRMED = "confirmed", "Confirmée"
        READY = "ready", "Prête au comptoir"
        IN_DELIVERY = "in_delivery", "En livraison"
        COMPLETED = "completed", "Encaissée"
        REJECTED = "rejected", "Refusée"

    class Fulfillment(models.TextChoices):
        PICKUP = "pickup", "Retrait au comptoir"
        DELIVERY = "delivery", "Livraison"

    class OnlinePaymentMethod(models.TextChoices):
        MOBILE_MONEY = "mobile_money", "Mobile Money"
        CASH_ON_HANDOVER = "cash_on_handover", "Paiement à la remise"

    company = models.ForeignKey("companies.Company", on_delete=models.PROTECT, related_name="online_orders")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="online_orders")
    number = models.CharField(max_length=32, db_index=True)
    tracking_token = models.CharField(max_length=64, unique=True, default=online_order_token, editable=False)
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.NEW, db_index=True)
    customer_name = models.CharField(max_length=120)
    phone = models.CharField(max_length=30)
    fulfillment = models.CharField(max_length=12, choices=Fulfillment.choices, default=Fulfillment.PICKUP)
    address = models.CharField(max_length=255, blank=True)
    payment_method = models.CharField(
        max_length=20, choices=OnlinePaymentMethod.choices, default=OnlinePaymentMethod.MOBILE_MONEY
    )
    payment_reference = models.CharField(max_length=128, blank=True)
    notes = models.TextField(blank=True)
    prescription_file = models.CharField(max_length=255, blank=True)
    delivery_fee = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    subtotal = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="online_orders"
    )
    reject_reason = models.CharField(max_length=255, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    idempotency_key = models.CharField(max_length=64, null=True, blank=True)
    version = models.PositiveIntegerField(default=1)

    class Meta:
        verbose_name = "commande en ligne"
        verbose_name_plural = "commandes en ligne"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["branch", "status", "updated_at"], name="online_order_branch_status_idx"),
            models.Index(fields=["branch", "created_at"], name="online_order_branch_time_idx"),
            models.Index(fields=["branch", "tracking_token"], name="online_order_tracking_idx"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["company", "branch", "number"], name="uniq_online_order_number"),
            models.UniqueConstraint(
                fields=["branch", "idempotency_key"],
                condition=models.Q(idempotency_key__isnull=False),
                name="uniq_online_order_idempotency",
            ),
        ]

    def __str__(self):
        return f"{self.number} — {self.customer_name} ({self.get_status_display()})"

    def event(self, label: str, *, actor=None, status: str | None = None):
        return OnlineOrderEvent.objects.create(
            order=self,
            status=status or self.status,
            label=label[:200],
            actor=actor,
        )


class OnlineOrderLine(models.Model):
    order = models.ForeignKey(OnlineOrder, on_delete=models.CASCADE, related_name="lines")
    variant = models.ForeignKey(
        "products.ProductVariant", on_delete=models.PROTECT, related_name="online_order_lines"
    )
    product_name = models.CharField(max_length=255)
    variant_name = models.CharField(max_length=120, blank=True)
    sku = models.CharField(max_length=64, blank=True)
    unit_price = models.DecimalField(max_digits=14, decimal_places=2)
    requested_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    confirmed_quantity = models.DecimalField(max_digits=14, decimal_places=3)
    line_total = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal("0"))

    class Meta:
        verbose_name = "ligne de commande en ligne"
        verbose_name_plural = "lignes de commande en ligne"
        ordering = ["id"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(requested_quantity__gt=0), name="online_order_line_qty_positive"
            ),
        ]

    def __str__(self):
        return f"{self.sku} × {self.confirmed_quantity}"


class OnlineOrderEvent(models.Model):
    order = models.ForeignKey(OnlineOrder, on_delete=models.CASCADE, related_name="events")
    status = models.CharField(max_length=16, choices=OnlineOrder.Status.choices)
    label = models.CharField(max_length=200)
    actor = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="online_order_events"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "événement commande en ligne"
        verbose_name_plural = "événements commande en ligne"
        ordering = ["created_at", "id"]

    def __str__(self):
        return f"{self.order.number} — {self.label}"
