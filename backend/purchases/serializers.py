"""Sérialiseurs achats : fournisseurs et bons de commande, totaux calculés serveur."""

from decimal import Decimal

from django.db import transaction
from rest_framework import serializers

from branches.models import Branch
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids
from core.exceptions import BusinessRuleViolation
from core.fields import LocalDecimalField
from core.permissions import has_permission_code
from core.sequences import next_formatted
from products.models import ProductVariant
from purchases.models import PurchaseOrder, PurchaseOrderLine, Supplier


def _role_slugs(user):
    """Les rôles actifs du compte, pour que l'écran puisse dire « Awa (caissier) »."""
    if user is None:
        return []
    return [assignment.role.slug for assignment in user.role_assignments.all() if assignment.role.is_active]


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = [
            "id",
            "company",
            "name",
            "code",
            "contact",
            "phone",
            "email",
            "address",
            "notes",
            "payment_terms",
            "status",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "status", "created_at", "updated_at"]

    def validate_name(self, value):
        value = value.strip()
        if len(value) < 2:
            raise serializers.ValidationError("Le nom du fournisseur est trop court.")
        return value

    def validate_company(self, value):
        request = self.context["request"]
        if not request.user.is_super_admin:
            allowed = {branch.company_id for branch in request.user.branches.all()}
            if value.id not in allowed:
                raise serializers.ValidationError("Vous ne pouvez pas gérer un fournisseur pour cette entreprise.")
        return value

    def validate_code(self, value):
        value = value.strip().upper()
        if len(value) < 2:
            raise serializers.ValidationError("Le code fournisseur est trop court.")
        return value

    def validate(self, attrs):
        company = attrs.get("company") or (self.instance and self.instance.company)
        code = attrs.get("code")
        if company and code:
            clash = Supplier.objects.filter(company=company, code__iexact=code)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError({"code": "Ce code fournisseur existe déjà dans l'entreprise."})
        return attrs


class PurchaseOrderLineSerializer(serializers.ModelSerializer):
    variant_sku = serializers.CharField(source="variant.sku", read_only=True)
    product_name = serializers.CharField(source="variant.product.name", read_only=True)
    image_url = serializers.SerializerMethodField()
    quantity = LocalDecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    unit_cost = LocalDecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0"))
    discount_percent = LocalDecimalField(
        max_digits=5, decimal_places=2, required=False, min_value=Decimal("0"), max_value=Decimal("100")
    )
    margin_value = LocalDecimalField(max_digits=12, decimal_places=2, required=False, min_value=Decimal("0"))
    # Trois chiffres que le gérant veut voir avant d'enregistrer, calculés par le serveur.
    unit_landed_cost = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    line_total = serializers.DecimalField(source="amount", max_digits=14, decimal_places=2, read_only=True)
    suggested_sale_price = serializers.DecimalField(max_digits=12, decimal_places=2, read_only=True)
    expected_benefit = serializers.DecimalField(max_digits=14, decimal_places=2, read_only=True)

    class Meta:
        model = PurchaseOrderLine
        fields = [
            "id",
            "variant",
            "variant_sku",
            "product_name",
            "image_url",
            "quantity",
            "received_quantity",
            "unit_cost",
            "discount_percent",
            "expiry_date",
            "lot_code",
            "margin_type",
            "margin_value",
            "sale_price",
            "unit_landed_cost",
            "line_total",
            "suggested_sale_price",
            "expected_benefit",
        ]
        read_only_fields = [
            "id",
            "received_quantity",
            "variant_sku",
            "product_name",
            "image_url",
            "unit_landed_cost",
            "line_total",
            "suggested_sale_price",
            "expected_benefit",
        ]

    def validate_sale_price(self, value):
        if value is not None and value <= 0:
            raise serializers.ValidationError("Le prix de vente doit être supérieur à zéro.")
        return value

    def get_image_url(self, obj):
        """Vignette de la variante, sinon du produit : de quoi reconnaître l'article en réception."""
        for urls in (obj.variant.image_urls, obj.variant.product.image_urls):
            if urls:
                return urls[0]
        return ""

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if not has_permission_code(getattr(request, "user", None), pc.PRODUCT_COST):
            for field in (
                "unit_cost",
                "margin_value",
                "unit_landed_cost",
                "expected_benefit",
                "line_total",
                "suggested_sale_price",
            ):
                data[field] = None
        return data


class PurchaseOrderSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    supplier_name = serializers.CharField(source="supplier.name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    reference = serializers.CharField(required=False, allow_blank=True, max_length=32)
    lines = PurchaseOrderLineSerializer(many=True, required=False)
    transport_cost = LocalDecimalField(
        max_digits=14, decimal_places=2, required=False, min_value=Decimal("0")
    )
    handling_cost = LocalDecimalField(
        max_digits=14, decimal_places=2, required=False, min_value=Decimal("0")
    )
    receipts = serializers.SerializerMethodField()
    created_by_name = serializers.SerializerMethodField()
    created_by_role_slugs = serializers.SerializerMethodField()
    benefit_total = serializers.SerializerMethodField()
    cost_total = serializers.SerializerMethodField()

    class Meta:
        model = PurchaseOrder
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "supplier",
            "supplier_name",
            "reference",
            "status",
            "status_label",
            "order_date",
            "expected_date",
            "supplier_invoice_number",
            "invoice_date",
            "created_by",
            "created_by_name",
            "created_by_role_slugs",
            "notes",
            "subtotal",
            "tax_total",
            "total",
            "transport_cost",
            "handling_cost",
            "cost_total",
            "benefit_total",
            "lines",
            "receipts",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "company",
            "created_by",
            "status",
            "subtotal",
            "tax_total",
            "total",
            "created_at",
            "updated_at",
        ]

    def get_receipts(self, order):
        """Les entrées déjà validées : une entrée enregistrée ne se modifie plus en cachette."""
        return [
            {
                "id": receipt.id,
                "reference": receipt.reference,
                "received_at": receipt.received_at.isoformat(),
                "received_by": str(receipt.received_by) if receipt.received_by else "",
                "received_by_id": receipt.received_by_id,
                "received_by_role_slugs": _role_slugs(receipt.received_by),
            }
            for receipt in order.receipts.all()
        ]

    def get_created_by_name(self, order):
        return str(order.created_by) if order.created_by else ""

    def get_created_by_role_slugs(self, order):
        return _role_slugs(order.created_by)

    def get_benefit_total(self, order):
        return str(sum((line.expected_benefit for line in order.lines.all()), Decimal("0")))

    def get_cost_total(self, order):
        return str(sum((line.amount for line in order.lines.all()), Decimal("0")))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if not has_permission_code(getattr(request, "user", None), pc.PRODUCT_COST):
            for field in (
                "subtotal",
                "tax_total",
                "total",
                "transport_cost",
                "handling_cost",
                "cost_total",
                "benefit_total",
            ):
                data[field] = None
        return data

    def validate_supplier_invoice_number(self, value):
        return (value or "").strip().upper()

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError("Au moins une ligne est requise.")
        seen = set()
        for line in value:
            variant = line["variant"]
            if variant.id in seen:
                raise serializers.ValidationError("Chaque variante ne peut apparaître qu'une fois.")
            seen.add(variant.id)
        return value

    def validate(self, attrs):
        request = self.context["request"]
        branch = attrs.get("branch")
        supplier = attrs.get("supplier")

        if self.instance is None and not (branch and supplier):
            raise serializers.ValidationError({"branch": "Une branche et un fournisseur sont requis."})
        branch = branch or self.instance.branch
        supplier = supplier or self.instance.supplier

        if not branch.is_active:
            raise serializers.ValidationError({"branch": "Cette branche est inactive."})
        if not request.user.is_super_admin and branch.id not in get_allowed_branch_ids(request.user):
            raise serializers.ValidationError({"branch": "Cette branche est hors de votre périmètre."})
        if branch.company_id != supplier.company_id:
            raise serializers.ValidationError({"branch": "La branche et le fournisseur doivent être de la même entreprise."})

        company = branch.company
        for line in attrs.get("lines", []):
            if line["variant"].company_id != company.id:
                raise serializers.ValidationError({"lines": f"Variante hors de l'entreprise: {line['variant'].sku}."})

        reference = (attrs.get("reference") or "").strip().upper()
        if reference:
            clash = PurchaseOrder.objects.filter(company=company, reference__iexact=reference)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError({"reference": "Cette référence existe déjà dans l'entreprise."})
            attrs["reference"] = reference
        else:
            attrs.pop("reference", None)

        attrs["company"] = company
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        company = validated_data["company"]
        validated_data.setdefault("reference", self._generate_reference(company))
        # Qui a saisi le bon : la pièce doit dire d'où elle vient, même quand le journal
        # d'audit n'est pas ouvert aux gérants de boutique.
        validated_data.setdefault("created_by", self.context["request"].user)
        order = PurchaseOrder.objects.create(**validated_data)
        for line in lines:
            PurchaseOrderLine.objects.create(order=order, **line)
        order.recalculate_totals()
        return order

    @transaction.atomic
    def update(self, instance, validated_data):
        if instance.status not in (PurchaseOrder.Status.DRAFT, PurchaseOrder.Status.ORDERED):
            raise BusinessRuleViolation("Seule une commande non réceptionnée peut être modifiée.")
        lines = validated_data.pop("lines", None)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            for line in lines:
                PurchaseOrderLine.objects.create(order=instance, **line)
        instance.recalculate_totals()
        return instance

    def _generate_reference(self, company):
        """Référence unique `PO-00001-00001` attribuée par compteur atomique."""
        prefix = f"PO-{company.id:05d}-"
        return next_formatted(
            f"purchase-order:{company.id}",
            prefix,
            5,
            lambda: PurchaseOrder.objects.filter(
                company=company, reference__startswith=prefix
            ).values_list("reference", flat=True),
        )


class ReceiveOrderSerializer(serializers.Serializer):
    """Corps optionnel de l'action receive : quantités reçues ligne par ligne."""

    lines = serializers.ListField(child=serializers.DictField(), required=False)
    note = serializers.CharField(required=False, allow_blank=True, max_length=255)
