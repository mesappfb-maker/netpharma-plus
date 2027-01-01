from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from core import permission_codes as pc
from core.fields import LocalDecimalField
from core.models import quantize_money
from core.permissions import has_permission_code
from inventory.models import (
    Lot,
    MovementType,
    Stock,
    StockCountLine,
    StockCountSession,
    StockMovement,
    StockSnapshot,
)


def _actor(serializer):
    request = serializer.context.get("request")
    return getattr(request, "user", None)


class StockSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    variant_name = serializers.CharField(source="variant.name", read_only=True)
    product_name = serializers.CharField(source="variant.product.name", read_only=True)
    sku = serializers.CharField(source="variant.sku", read_only=True)
    barcode = serializers.CharField(source="variant.barcode", read_only=True)
    price = serializers.DecimalField(source="variant.price", max_digits=12, decimal_places=2, read_only=True)
    cost = serializers.DecimalField(source="variant.cost", max_digits=12, decimal_places=2, read_only=True)
    available = serializers.DecimalField(max_digits=14, decimal_places=3, read_only=True)
    is_low = serializers.BooleanField(read_only=True)
    value = serializers.SerializerMethodField()

    class Meta:
        model = Stock
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "branch_code",
            "variant",
            "variant_name",
            "product_name",
            "sku",
            "barcode",
            "price",
            "cost",
            "quantity",
            "reserved",
            "available",
            "min_qty",
            "max_qty",
            "is_low",
            "value",
            "last_movement_at",
            "updated_at",
        ]

    def get_value(self, obj):
        return str((obj.quantity * obj.variant.cost).quantize(Decimal("0.01")))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        actor = _actor(self)
        if not has_permission_code(actor, pc.PRODUCT_COST):
            # Le coût et la valeur au coût sont deux expressions du prix d'achat : masqués ensemble.
            data["cost"] = None
            data["value"] = None
        if not has_permission_code(actor, pc.STOCK_QUANTITY):
            # Le caissier voit qu'un produit est en rupture sans jamais lire le niveau exact.
            for field in ("quantity", "reserved", "available", "min_qty", "max_qty", "value"):
                data[field] = None
            data["is_low"] = False
        return data


class StockMovementSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    sku = serializers.CharField(source="variant.sku", read_only=True)
    product_name = serializers.CharField(source="variant.product.name", read_only=True)
    movement_type_label = serializers.CharField(source="get_movement_type_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True)
    lot_code = serializers.SerializerMethodField()
    lot_expiry_date = serializers.SerializerMethodField()

    class Meta:
        model = StockMovement
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "variant",
            "sku",
            "product_name",
            "lot",
            "lot_code",
            "lot_expiry_date",
            "movement_type",
            "movement_type_label",
            "quantity",
            "balance_after",
            "unit_cost",
            "reason",
            "reference_type",
            "reference_id",
            "idempotency_key",
            "created_by",
            "created_by_name",
            "created_at",
        ]
        read_only_fields = fields

    def get_lot_code(self, obj):
        return obj.lot.code if obj.lot_id and obj.lot else ""

    def get_lot_expiry_date(self, obj):
        return obj.lot.expiry_date.isoformat() if obj.lot_id and obj.lot and obj.lot.expiry_date else None

    def validate_movement_type(self, value):
        if value not in MovementType.values:
            raise serializers.ValidationError("Type de mouvement inconnu.")
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        actor = _actor(self)
        if not has_permission_code(actor, pc.PRODUCT_COST):
            data["unit_cost"] = None
        if not has_permission_code(actor, pc.STOCK_QUANTITY):
            data["quantity"] = None
            data["balance_after"] = None
        return data


class StockAdjustmentSerializer(serializers.Serializer):
    variant = serializers.IntegerField()
    quantity = LocalDecimalField(max_digits=14, decimal_places=3)
    mode = serializers.ChoiceField(choices=["delta", "set"], default="delta")
    reason = serializers.CharField(max_length=255)
    branch = serializers.IntegerField(required=False)
    idempotency_key = serializers.CharField(required=False, allow_blank=True, max_length=64)

    def validate_reason(self, value):
        if not value.strip():
            raise serializers.ValidationError("Un ajustement de stock exige un motif.")
        return value.strip()


class BulkAdjustmentSerializer(serializers.Serializer):
    branch = serializers.IntegerField()
    items = StockAdjustmentSerializer(many=True)


class LotSerializer(serializers.ModelSerializer):
    """Lot avec statut de péremption ; la quantité exacte reste masquée sans stock.quantity."""

    branch_name = serializers.CharField(source="branch.name", read_only=True)
    variant_sku = serializers.CharField(source="variant.sku", read_only=True)
    variant_name = serializers.CharField(source="variant.name", read_only=True)
    product_name = serializers.CharField(source="variant.product.name", read_only=True)
    quantity = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    days_to_expiry = serializers.SerializerMethodField()

    class Meta:
        model = Lot
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "variant",
            "variant_sku",
            "variant_name",
            "product_name",
            "code",
            "expiry_date",
            "quantity",
            "unit_cost",
            "supplier_reference",
            "status",
            "days_to_expiry",
        ]
        read_only_fields = fields

    def get_quantity(self, obj):
        user = _actor(self)
        if user is not None and not has_permission_code(user, pc.STOCK_QUANTITY):
            return None
        return str(quantize_money(obj.quantity or 0, places=3))

    def _days(self, obj):
        if obj.expiry_date is None:
            return None
        return (obj.expiry_date - timezone.localdate()).days

    def get_days_to_expiry(self, obj):
        return self._days(obj)

    def get_status(self, obj):
        days = self._days(obj)
        if days is None:
            return "no_expiry"
        if days < 0:
            return "expired"
        if days <= 30:
            return "expiring"
        return "ok"

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not has_permission_code(_actor(self), pc.PRODUCT_COST):
            data["unit_cost"] = None
        return data


class StockSnapshotSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True)

    class Meta:
        model = StockSnapshot
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "branch_code",
            "period",
            "note",
            "total_items",
            "total_units",
            "cost_value",
            "retail_value",
            "lines",
            "created_by",
            "created_by_name",
            "created_at",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not has_permission_code(_actor(self), pc.PRODUCT_COST):
            # L'archive fige aussi le détail par ligne : sans `product.cost`, ni valeur au coût
            # ni coût unitaire ne sortent de l'API.
            data["cost_value"] = None
            lines = data.get("lines")
            if isinstance(lines, list):
                data["lines"] = [
                    {
                        **line,
                        "unit_cost": None,
                        "cost_value": None,
                    }
                    if isinstance(line, dict)
                    else line
                    for line in lines
                ]
        return data


class StockSnapshotCreateSerializer(serializers.Serializer):
    branch = serializers.IntegerField(required=False)
    period = serializers.RegexField(r"^\d{4}-(0[1-9]|1[0-2])$", required=False)
    note = serializers.CharField(max_length=255, required=False, allow_blank=True)


class StockCountLineSerializer(serializers.ModelSerializer):
    """Ligne d'inventaire : le stock théorique et l'écart restent masqués sans stock.quantity."""

    sku = serializers.CharField(source="variant.sku", read_only=True)
    barcode = serializers.CharField(source="variant.barcode", read_only=True)
    product_name = serializers.CharField(source="variant.product.name", read_only=True)
    variant_name = serializers.CharField(source="variant.name", read_only=True)
    counted_by_name = serializers.CharField(source="counted_by.full_name", read_only=True)

    class Meta:
        model = StockCountLine
        fields = [
            "id",
            "variant",
            "sku",
            "barcode",
            "product_name",
            "variant_name",
            "counted_quantity",
            "counted_by_name",
            "counted_at",
            "system_quantity",
            "variance",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        actor = _actor(self)
        if not has_permission_code(actor, pc.STOCK_QUANTITY):
            data["system_quantity"] = None
            data["variance"] = None
        return data


class StockCountSessionSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    branch_code = serializers.CharField(source="branch.code", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True)
    validated_by_name = serializers.CharField(source="validated_by.full_name", read_only=True)
    lines = StockCountLineSerializer(many=True, read_only=True)
    line_count = serializers.SerializerMethodField()

    class Meta:
        model = StockCountSession
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "branch_code",
            "number",
            "status",
            "status_label",
            "note",
            "created_by_name",
            "created_at",
            "validated_by_name",
            "validated_at",
            "line_count",
            "lines",
        ]
        read_only_fields = fields

    def get_line_count(self, obj):
        return len(obj.lines.all())


class StockCountCreateSerializer(serializers.Serializer):
    branch = serializers.IntegerField(required=False)
    note = serializers.CharField(max_length=255, required=False, allow_blank=True)


class StockCountLineInputSerializer(serializers.Serializer):
    variant = serializers.IntegerField(required=False, min_value=1)
    barcode = serializers.CharField(required=False, allow_blank=True, max_length=64)
    counted_quantity = LocalDecimalField(
        max_digits=14, decimal_places=3, min_value=Decimal("0")
    )

    def validate(self, attrs):
        if not attrs.get("variant") and not (attrs.get("barcode") or "").strip():
            raise serializers.ValidationError("Indiquez la variante ou le code-barres compté.")
        return attrs


class StockCountRemoveLineSerializer(serializers.Serializer):
    variant = serializers.IntegerField(min_value=1)
