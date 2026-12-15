"""Sérialiseurs de l'encaissement : le client envoie des identifiants, jamais des prix."""

from decimal import Decimal

from rest_framework import serializers

from branches.models import Branch
from core.branch_scope import get_allowed_branch_ids, resolve_active_branch
from customers.serializers import CustomerBriefSerializer
from sales.models import (
    DiscountApproval,
    Payment,
    PaymentMethod,
    PendingBasket,
    Return,
    ReturnLine,
    Sale,
    SaleLine,
)


class SaleLineSerializer(serializers.ModelSerializer):
    unit_cost = serializers.SerializerMethodField()

    class Meta:
        model = SaleLine
        fields = [
            "id", "variant", "product_name", "variant_name", "sku", "barcode", "quantity",
            "unit_price", "unit_cost", "discount_total", "tax_rate", "tax_amount", "net_amount",
            "line_total", "returned_quantity", "position",
        ]
        read_only_fields = fields

    def get_unit_cost(self, obj):
        """Le coût d'achat est une donnée de marge : masqué sans la permission dédiée."""
        from core.permissions import has_permission_code

        request = self.context.get("request")
        if request is None or not has_permission_code(request.user, "product.cost"):
            return None
        return str(obj.unit_cost)


class PaymentSerializer(serializers.ModelSerializer):
    method_label = serializers.CharField(source="get_method_display", read_only=True)
    currency_code = serializers.CharField(source="currency.code", read_only=True, default=None)
    change_currency_code = serializers.CharField(source="change_currency.code", read_only=True, default=None)

    class Meta:
        model = Payment
        fields = [
            "id", "sale", "method", "method_label", "operator", "amount", "tendered", "change",
            "reference", "card_last4", "currency_code", "exchange_rate", "amount_original",
            "tendered_original", "change_currency_code", "change_rate", "change_original",
            "created_at",
        ]
        read_only_fields = fields


class SaleSerializer(serializers.ModelSerializer):
    lines = SaleLineSerializer(many=True, read_only=True)
    payments = PaymentSerializer(many=True, read_only=True)
    customer = CustomerBriefSerializer(read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    source_label = serializers.CharField(source="get_source_display", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    cashier_name = serializers.CharField(source="cashier.full_name", read_only=True, default="")
    balance_due = serializers.SerializerMethodField()
    discount_approval = serializers.SerializerMethodField()

    class Meta:
        model = Sale
        fields = [
            "id", "number", "status", "status_label", "source", "source_label", "company", "branch",
            "branch_name", "register",
            "session", "customer", "cashier", "cashier_name", "currency", "subtotal", "discount_total",
            "loyalty_discount", "tax_total", "total_without_tax", "grand_total", "paid_total",
            "cash_total", "change_total", "credit_amount", "balance_due", "points_earned",
            "points_redeemed", "notes", "client_reference", "voided_at", "void_reason", "occurred_at",
            "created_at", "discount_approval",
            "lines", "payments",
        ]
        read_only_fields = fields

    def get_balance_due(self, sale):
        return str(sale.balance_due)

    def get_discount_approval(self, sale):
        """Traces l'accord du gérant quand la remise a dépassé le seuil, None sinon."""
        approval = next(iter(sale.approvals.all()), None)
        if approval is None:
            return None
        return {
            "id": str(approval.pk),
            "percent": str(approval.percent),
            "amount": str(approval.amount),
            "approver": str(approval.approver),
            "approved_at": approval.used_at.isoformat() if approval.used_at else None,
        }


class SaleLineInputSerializer(serializers.Serializer):
    variant = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)
    discount_total = serializers.DecimalField(
        max_digits=14, decimal_places=2, required=False, default=Decimal("0"), min_value=Decimal("0")
    )

    def validate_quantity(self, value):
        if value <= 0:
            raise serializers.ValidationError("La quantité doit être strictement positive.")
        return value


class PaymentInputSerializer(serializers.Serializer):
    method = serializers.ChoiceField(choices=PaymentMethod.choices)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2)
    tendered = serializers.DecimalField(max_digits=14, decimal_places=2, required=False)
    operator = serializers.CharField(required=False, allow_blank=True, max_length=16)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=64)
    card_last4 = serializers.CharField(required=False, allow_blank=True, max_length=4)
    currency = serializers.CharField(
        required=False, allow_blank=True, max_length=3,
        help_text="Devise remise par le client (USD, CDF…). Vide = devise de la vente.",
    )
    change_currency = serializers.CharField(
        required=False, allow_blank=True, max_length=3,
        help_text="Devise de la monnaie rendue. Vide = devise de la vente.",
    )

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("Le montant d'un paiement doit être positif.")
        return value


class SaleCreateSerializer(serializers.Serializer):
    """Payload of the POS checkout; everything monetary is recomputed by the service."""

    branch = serializers.IntegerField(required=False)
    register = serializers.IntegerField(required=False, allow_null=True)
    session = serializers.IntegerField(required=False, allow_null=True)
    customer = serializers.IntegerField(required=False, allow_null=True)
    lines = SaleLineInputSerializer(many=True)
    payments = PaymentInputSerializer(many=True)
    notes = serializers.CharField(required=False, allow_blank=True, max_length=255)
    client_reference = serializers.CharField(required=False, allow_blank=True, max_length=64)
    idempotency_key = serializers.CharField(required=False, allow_blank=True, max_length=64)
    points_redeemed = serializers.IntegerField(required=False, default=0, min_value=0)
    occurred_at = serializers.DateTimeField(
        required=False, help_text="Moment réel du ticket ; ignoré s'il est dans le futur."
    )
    source = serializers.ChoiceField(
        choices=[("online", "En ligne"), ("offline", "Hors-ligne")],
        required=False,
        default="online",
        help_text="« offline » : panier encaissé hors connexion, donc en espèces uniquement.",
    )
    discount_approval = serializers.UUIDField(
        required=False,
        allow_null=True,
        help_text="Accord du gérant obtenu avant l'encaissement ; obligatoire au-delà du seuil de remise.",
    )
    verification_token = serializers.CharField(
        required=False, allow_blank=True, max_length=64,
        help_text="Jeton du QR de vérification, généré par le poste hors-ligne ; sinon le serveur en crée un.",
    )

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError("Le panier est vide.")
        return value

    def validate_payments(self, value):
        if not value:
            raise serializers.ValidationError("Au moins un mode de paiement est requis.")
        return value


class DiscountApprovalInputSerializer(serializers.Serializer):
    """Le gérant approuve un plafond : la vente devra rester sous ce pourcentage et ce montant."""

    branch = serializers.IntegerField(required=False)
    pin = serializers.CharField(write_only=True, max_length=8)
    percent = serializers.DecimalField(
        max_digits=5, decimal_places=2, min_value=Decimal("0.01"), max_value=Decimal("100")
    )
    amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, required=False, default=Decimal("0"), min_value=Decimal("0")
    )

    def validate_pin(self, value):
        value = (value or "").strip()
        if not value.isdigit() or not 4 <= len(value) <= 8:
            raise serializers.ValidationError("Le code PIN doit contenir entre 4 et 8 chiffres.")
        return value


class DiscountApprovalSerializer(serializers.ModelSerializer):
    approver_name = serializers.CharField(source="approver.full_name", read_only=True, default="")

    class Meta:
        model = DiscountApproval
        fields = ["id", "percent", "amount", "approver", "approver_name", "expires_at", "used_at"]
        read_only_fields = fields


class PosRulesInputSerializer(serializers.Serializer):
    """Seuil de remise configurable, en pourcentage du montant de la ligne ou du ticket."""

    branch = serializers.IntegerField(required=False)
    discount_max_percent_without_approval = serializers.DecimalField(
        max_digits=5,
        decimal_places=2,
        min_value=Decimal("0"),
        max_value=Decimal("100"),
        help_text="0 % : toute remise exige le code du gérant.",
    )


class ReturnLineInputSerializer(serializers.Serializer):
    sale_line = serializers.IntegerField(min_value=1)
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)

    def validate_quantity(self, value):
        if value <= 0:
            raise serializers.ValidationError("La quantité retournée doit être positive.")
        return value


class ReturnLineSerializer(serializers.ModelSerializer):
    sku = serializers.CharField(source="sale_line.sku", read_only=True)
    product_name = serializers.CharField(source="sale_line.product_name", read_only=True)

    class Meta:
        model = ReturnLine
        fields = ["id", "sale_line", "sku", "product_name", "quantity", "amount"]
        read_only_fields = fields


class ReturnSerializer(serializers.ModelSerializer):
    lines = ReturnLineSerializer(many=True, read_only=True)
    sale_number = serializers.CharField(source="sale.number", read_only=True)

    class Meta:
        model = Return
        fields = [
            "id", "number", "sale", "sale_number", "company", "branch", "status", "reason", "restock",
            "refund_amount", "refund_method", "session", "created_by", "created_at", "lines",
        ]
        read_only_fields = fields


class ReturnCreateSerializer(serializers.Serializer):
    sale = serializers.IntegerField()
    lines = ReturnLineInputSerializer(many=True)
    reason = serializers.CharField(max_length=255)
    restock = serializers.BooleanField(default=True)
    refund = serializers.BooleanField(default=False)
    refund_method = serializers.ChoiceField(choices=PaymentMethod.choices, default=PaymentMethod.CASH)
    idempotency_key = serializers.CharField(required=False, allow_blank=True, max_length=64)

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError("Sélectionnez au moins une ligne à retourner.")
        return value

    def validate_reason(self, value):
        if not value.strip():
            raise serializers.ValidationError("Un retour client exige un motif.")
        return value.strip()


class PendingBasketSerializer(serializers.ModelSerializer):
    branch = serializers.PrimaryKeyRelatedField(queryset=Branch.objects.all(), required=False, allow_null=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = PendingBasket
        fields = [
            "id", "company", "branch", "branch_name", "register", "label", "status", "status_label",
            "customer", "held_by", "lines", "notes", "total_preview", "sale", "created_at", "updated_at",
        ]
        read_only_fields = ["company", "status", "held_by", "total_preview", "sale", "created_at"]

    def validate_branch(self, value):
        request = self.context.get("request")
        if request is not None and value.id not in get_allowed_branch_ids(request.user):
            raise serializers.ValidationError("Branche hors de votre périmètre.")
        return value

    def validate_lines(self, value):
        if not isinstance(value, list) or not value:
            raise serializers.ValidationError("Le panier doit contenir au moins une ligne.")
        cleaned = []
        for row in value:
            if not isinstance(row, dict):
                raise serializers.ValidationError("Chaque ligne doit être un objet.")
            try:
                variant_id = int(row["variant"])
                quantity = Decimal(str(row["quantity"]))
            except (KeyError, TypeError, ValueError):
                raise serializers.ValidationError("Chaque ligne exige « variant » et « quantity ».")
            if quantity <= 0:
                raise serializers.ValidationError("La quantité doit être strictement positive.")
            cleaned.append({"variant": variant_id, "quantity": str(quantity)})
        return cleaned

    def _scoped_branch(self, attrs):
        """A parked cart always lives in one branch: payload first, then the session header."""
        branch = attrs.get("branch")
        if branch is not None:
            return branch
        if self.instance is not None:
            return self.instance.branch
        request = self.context.get("request")
        return resolve_active_branch(request) if request is not None else None

    def validate(self, attrs):
        branch = self._scoped_branch(attrs)
        if branch is None:
            raise serializers.ValidationError({"branch": "Aucune branche active : envoyez l'en-tête X-Branch-Id."})
        attrs["branch"] = branch
        attrs["company"] = branch.company
        label = attrs.get("label") or getattr(self.instance, "label", "")
        clash = PendingBasket.objects.filter(
            branch=branch, label__iexact=label, status=PendingBasket.Status.OPEN
        ).exclude(pk=self.instance.pk if self.instance else None).exists()
        if clash:
            raise serializers.ValidationError({"label": "Ce repère de panier est déjà en attente ici."})
        return attrs


class VoidInputSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        if not value.strip():
            raise serializers.ValidationError("L'annulation d'une vente exige un motif.")
        return value.strip()
