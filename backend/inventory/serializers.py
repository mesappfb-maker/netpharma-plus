from decimal import Decimal

from rest_framework import serializers

from core import permission_codes as pc
from core.permissions import has_permission_code
from inventory.models import Lot, MovementType, Stock, StockMovement, StockSnapshot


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
            data["cost"] = None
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
    quantity = serializers.DecimalField(max_digits=14, decimal_places=3)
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
    class Meta:
        model = Lot
        fields = ["id", "company", "branch", "variant", "code", "expiry_date", "quantity", "unit_cost", "supplier_reference"]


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


class StockSnapshotCreateSerializer(serializers.Serializer):
    branch = serializers.IntegerField(required=False)
    period = serializers.RegexField(r"^\d{4}-(0[1-9]|1[0-2])$", required=False)
    note = serializers.CharField(max_length=255, required=False, allow_blank=True)
