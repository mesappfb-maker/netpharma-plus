"""Sérialiseurs de l'encaissement : le client envoie des identifiants, jamais des prix."""

from decimal import Decimal, InvalidOperation

from rest_framework import serializers

from branches.models import Branch
from core.branch_scope import get_allowed_branch_ids, resolve_active_branch
from core.fields import LocalDecimalField
from customers.serializers import CustomerBriefSerializer
from sales.models import (
    DiscountApproval,
    Payment,
    PaymentMethod,
    PendingBasket,
    Proforma,
    Promotion,
    Return,
    ReturnLine,
    Sale,
    SaleLine,
)


class SaleLineSerializer(serializers.ModelSerializer):
    unit_cost = serializers.SerializerMethodField()
    promotion_name = serializers.CharField(source="promotion.name", read_only=True, default="")

    class Meta:
        model = SaleLine
        fields = [
            "id", "variant", "product_name", "variant_name", "sku", "barcode", "quantity",
            "unit_price", "unit_cost", "discount_total", "promotion", "promotion_name",
            "promotion_discount", "tax_rate", "tax_amount", "net_amount", "line_total",
            "returned_quantity", "position",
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
            "promotion_discount", "loyalty_discount", "tax_total", "total_without_tax", "grand_total", "paid_total",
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


class PromotionSerializer(serializers.ModelSerializer):
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    scope_label = serializers.CharField(source="get_scope_display", read_only=True)
    category_name = serializers.CharField(source="category.name", read_only=True, default="")
    product_name = serializers.CharField(source="product.name", read_only=True, default="")
    variant_sku = serializers.CharField(source="variant.sku", read_only=True, default="")

    class Meta:
        model = Promotion
        fields = [
            "id", "company", "name", "code", "kind", "kind_label", "value", "scope", "scope_label",
            "category", "category_name", "product", "product_name", "variant", "variant_sku",
            "min_purchase", "starts_at", "ends_at", "is_active", "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "company", "kind_label", "scope_label", "category_name", "product_name",
            "variant_sku", "created_at", "updated_at",
        ]

    def validate_name(self, value):
        value = (value or "").strip()
        if not value:
            raise serializers.ValidationError("Le nom de la promotion est obligatoire.")
        return value

    def validate_code(self, value):
        return (value or "").strip().upper()

    def validate(self, attrs):
        instance = self.instance
        kind = attrs.get("kind", getattr(instance, "kind", Promotion.Kind.PERCENT))
        value = attrs.get("value", getattr(instance, "value", None))
        if value is not None and kind == Promotion.Kind.PERCENT and value > Decimal("100.00"):
            raise serializers.ValidationError({"value": "Un pourcentage de promotion ne peut pas dépasser 100."})
        scope = attrs.get("scope", getattr(instance, "scope", Promotion.Scope.ALL))
        category = attrs.get("category", getattr(instance, "category", None))
        product = attrs.get("product", getattr(instance, "product", None))
        variant = attrs.get("variant", getattr(instance, "variant", None))
        if scope == Promotion.Scope.CATEGORY and category is None:
            raise serializers.ValidationError({"category": "Choisissez la catégorie concernée."})
        if scope == Promotion.Scope.PRODUCT and product is None:
            raise serializers.ValidationError({"product": "Choisissez le produit concerné."})
        if scope == Promotion.Scope.VARIANT and variant is None:
            raise serializers.ValidationError({"variant": "Choisissez la variante concernée."})
        request = self.context.get("request")
        branch = resolve_active_branch(request) if request is not None else None
        company_id = (
            branch.company_id
            if branch is not None
            else getattr(instance, "company_id", None) or getattr(self.context.get("company"), "id", None)
        )
        if company_id is not None:
            if category is not None and category.company_id != company_id:
                raise serializers.ValidationError({"category": "Cette catégorie appartient à une autre entreprise."})
            if product is not None and product.company_id != company_id:
                raise serializers.ValidationError({"product": "Ce produit appartient à une autre entreprise."})
            if variant is not None and variant.company_id != company_id:
                raise serializers.ValidationError({"variant": "Cette variante appartient à une autre entreprise."})
        if product is not None and variant is not None and variant.product_id != product.id:
            raise serializers.ValidationError({"variant": "Cette variante n'appartient pas au produit choisi."})
        starts_at = attrs.get("starts_at", getattr(instance, "starts_at", None))
        ends_at = attrs.get("ends_at", getattr(instance, "ends_at", None))
        if starts_at and ends_at and ends_at <= starts_at:
            raise serializers.ValidationError({"ends_at": "La fin de la promotion doit suivre son début."})
        # Une promotion ciblée ne garde que la cible correspondant à sa portée.
        attrs["category"] = category if scope == Promotion.Scope.CATEGORY else None
        attrs["product"] = product if scope == Promotion.Scope.PRODUCT else None
        attrs["variant"] = variant if scope == Promotion.Scope.VARIANT else None
        return attrs


class SaleLineInputSerializer(serializers.Serializer):
    variant = serializers.IntegerField(min_value=1)
    quantity = LocalDecimalField(max_digits=14, decimal_places=3)
    discount_total = LocalDecimalField(
        max_digits=14, decimal_places=2, required=False, default=Decimal("0"), min_value=Decimal("0")
    )

    def validate_quantity(self, value):
        if value <= 0:
            raise serializers.ValidationError("La quantité doit être strictement positive.")
        return value


class PaymentInputSerializer(serializers.Serializer):
    method = serializers.ChoiceField(choices=PaymentMethod.choices)
    amount = LocalDecimalField(max_digits=14, decimal_places=2)
    tendered = LocalDecimalField(max_digits=14, decimal_places=2, required=False)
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
    basket = serializers.IntegerField(required=False, allow_null=True)
    proforma = serializers.IntegerField(required=False, allow_null=True)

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
    percent = LocalDecimalField(
        max_digits=5, decimal_places=2, min_value=Decimal("0.01"), max_value=Decimal("100")
    )
    amount = LocalDecimalField(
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
    discount_max_percent_without_approval = LocalDecimalField(
        max_digits=5,
        decimal_places=2,
        min_value=Decimal("0"),
        max_value=Decimal("100"),
        help_text="0 % : toute remise exige le code du gérant.",
    )


class ReturnLineInputSerializer(serializers.Serializer):
    sale_line = serializers.IntegerField(min_value=1)
    quantity = LocalDecimalField(max_digits=14, decimal_places=3)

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
    refund_method = serializers.ChoiceField(
        choices=PaymentMethod.choices, required=False, allow_null=True, default=None
    )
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
    label = serializers.CharField(required=False, allow_blank=True, max_length=64)
    customer_name = serializers.SerializerMethodField()
    held_by_name = serializers.SerializerMethodField()

    class Meta:
        model = PendingBasket
        fields = [
            "id", "company", "branch", "branch_name", "register", "number", "label", "status", "status_label",
            "customer", "customer_name", "held_by", "held_by_name", "lines", "notes", "total_preview", "sale",
            "created_at", "updated_at",
        ]
        read_only_fields = ["company", "number", "status", "held_by", "total_preview", "sale", "created_at"]
        # Le numéro est attribué par le serveur : le validateur d'unicité automatique de DRF
        # exigerait sinon « branch » dans la requête.
        validators = []

    def get_customer_name(self, obj):
        return obj.customer.name if obj.customer_id and obj.customer else ""

    def get_held_by_name(self, obj):
        return obj.held_by.full_name if obj.held_by_id and obj.held_by else ""

    def validate_branch(self, value):
        request = self.context.get("request")
        if value is not None:
            if request is not None and value.id not in get_allowed_branch_ids(request.user):
                raise serializers.ValidationError("Branche hors de votre périmètre.")
            if (
                self.instance is not None
                and getattr(self.instance, "company_id", None) is not None
                and value.company_id != self.instance.company_id
            ):
                raise serializers.ValidationError("Un panier ne peut pas changer d'entreprise.")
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
            except (KeyError, TypeError, ValueError, InvalidOperation):
                raise serializers.ValidationError("Chaque ligne exige « variant » et « quantity ».")
            if not quantity.is_finite() or quantity <= 0:
                raise serializers.ValidationError("La quantité doit être strictement positive.")
            if quantity > Decimal("99999999999.999"):
                raise serializers.ValidationError("La quantité est trop grande.")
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
        label = (attrs.get("label") or getattr(self.instance, "label", "") or "").strip()
        if "label" in attrs or label:
            attrs["label"] = label
        if label:
            clash = PendingBasket.objects.filter(
                branch=branch, label__iexact=label, status=PendingBasket.Status.OPEN
            ).exclude(pk=self.instance.pk if self.instance else None).exists()
            if clash:
                raise serializers.ValidationError({"label": "Ce repère de panier est déjà en attente ici."})
        return attrs


class ProformaSerializer(serializers.ModelSerializer):
    branch = serializers.PrimaryKeyRelatedField(queryset=Branch.objects.all(), required=False, allow_null=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    customer_name = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()
    sale_number = serializers.SerializerMethodField()
    document = serializers.SerializerMethodField()
    lines = serializers.JSONField(required=False)

    class Meta:
        model = Proforma
        fields = [
            "id", "company", "branch", "branch_name", "register", "number", "status", "status_label",
            "customer", "customer_name", "created_by", "created_by_name", "lines", "total", "notes",
            "sale", "sale_number", "converted_at", "created_at", "updated_at", "document",
        ]
        read_only_fields = [
            "company", "number", "status", "created_by", "total", "sale", "converted_at",
            "created_at", "updated_at",
        ]
        validators = []

    def validate_branch(self, value):
        request = self.context.get("request")
        if value is not None:
            if request is not None and value.id not in get_allowed_branch_ids(request.user):
                raise serializers.ValidationError("Branche hors de votre périmètre.")
            if (
                self.instance is not None
                and getattr(self.instance, "company_id", None) is not None
                and value.company_id != self.instance.company_id
            ):
                raise serializers.ValidationError("Un proforma ne peut pas changer d'entreprise.")
        return value

    def validate_lines(self, value):
        if not isinstance(value, list) or not value:
            raise serializers.ValidationError("Le proforma doit contenir au moins une ligne.")
        cleaned = []
        for row in value:
            if not isinstance(row, dict):
                raise serializers.ValidationError("Chaque ligne doit être un objet.")
            try:
                variant_id = int(row["variant"])
                quantity = Decimal(str(row["quantity"]))
            except (KeyError, TypeError, ValueError, InvalidOperation):
                raise serializers.ValidationError("Chaque ligne exige « variant » et « quantity ».")
            if not quantity.is_finite() or quantity <= 0:
                raise serializers.ValidationError("La quantité doit être strictement positive.")
            if quantity > Decimal("99999999999.999"):
                raise serializers.ValidationError("La quantité est trop grande.")
            cleaned.append({"variant": variant_id, "quantity": str(quantity)})
        return cleaned

    def get_customer_name(self, obj):
        return obj.customer.name if obj.customer_id and obj.customer else ""

    def get_created_by_name(self, obj):
        return obj.created_by.full_name if obj.created_by_id and obj.created_by else ""

    def get_sale_number(self, obj):
        return obj.sale.number if obj.sale_id and obj.sale else ""

    def validate(self, attrs):
        branch = attrs.get("branch")
        if branch is None and self.instance is not None:
            branch = self.instance.branch
        if branch is None:
            request = self.context.get("request")
            branch = resolve_active_branch(request) if request is not None else None
        if branch is None:
            raise serializers.ValidationError({"branch": "Aucune branche active : envoyez l'en-tête X-Branch-Id."})
        attrs["branch"] = branch
        if "lines" in attrs:
            if not attrs["lines"]:
                raise serializers.ValidationError({"lines": "Le proforma doit contenir au moins une ligne."})
        elif self.instance is None:
            raise serializers.ValidationError({"lines": "Le proforma doit contenir au moins une ligne."})
        return attrs

    def get_document(self, obj):
        from sales.receipts import proforma_label, shop_timezone

        company = obj.company
        branch = obj.branch
        return {
            "kind": "proforma",
            "number": obj.number,
            "date": obj.created_at.isoformat(),
            "timezone": shop_timezone(obj),
            "company": company.name,
            "company_legal_name": company.legal_name,
            "company_address": company.address,
            "company_city": company.city,
            "company_phone": company.phone,
            "company_email": company.email,
            "company_tax_id": company.tax_id,
            "company_logo": company.logo,
            "branch": branch.name,
            "branch_code": branch.code,
            "branch_address": branch.address,
            "branch_city": branch.city,
            "branch_phone": branch.phone,
            "prepared_by": obj.created_by.full_name if obj.created_by_id and obj.created_by else "",
            "customer": obj.customer.name if obj.customer_id and obj.customer else "",
            "lines": [
                {**line, "name": proforma_label(line.get("name"))}
                for line in (obj.lines or [])
            ],
            "total": str(obj.total),
            "notes": obj.notes,
            "status": obj.status,
            "sale_number": obj.sale.number if obj.sale_id and obj.sale else "",
        }


class VoidInputSerializer(serializers.Serializer):
    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        if not value.strip():
            raise serializers.ValidationError("L'annulation d'une vente exige un motif.")
        return value.strip()
