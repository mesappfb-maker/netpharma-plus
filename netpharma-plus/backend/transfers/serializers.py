"""Sérialiseurs des transferts : validation serveur stricte du périmètre et des lignes."""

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
from transfers.models import StockTransfer, StockTransferLine


class StockTransferLineSerializer(serializers.ModelSerializer):
    variant_sku = serializers.CharField(source="variant.sku", read_only=True)
    variant_name = serializers.CharField(source="variant.name", read_only=True)
    product_name = serializers.CharField(source="variant.product.name", read_only=True)
    quantity = LocalDecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))

    class Meta:
        model = StockTransferLine
        fields = [
            "id",
            "variant",
            "variant_sku",
            "variant_name",
            "product_name",
            "quantity",
            "received_quantity",
            "variance_reason",
            "lot",
        ]
        read_only_fields = [
            "id",
            "received_quantity",
            "variance_reason",
            "variant_sku",
            "variant_name",
            "product_name",
        ]


class StockTransferSerializer(serializers.ModelSerializer):
    from_branch = serializers.PrimaryKeyRelatedField(
        source="source_branch", queryset=Branch.objects.all(), required=False, allow_null=False
    )
    to_branch = serializers.PrimaryKeyRelatedField(
        source="target_branch", queryset=Branch.objects.all(), required=False, allow_null=False
    )
    reference = serializers.CharField(required=False, allow_blank=True, max_length=32)
    source_branch_name = serializers.CharField(source="source_branch.name", read_only=True)
    target_branch_name = serializers.CharField(source="target_branch.name", read_only=True)
    requested_by_name = serializers.CharField(source="requested_by.full_name", read_only=True)
    approved_by_name = serializers.CharField(source="approved_by.full_name", read_only=True)
    received_by_name = serializers.CharField(source="received_by.full_name", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    estimated_value = serializers.SerializerMethodField()
    total_items = serializers.SerializerMethodField()
    lines = StockTransferLineSerializer(many=True, required=False)

    class Meta:
        model = StockTransfer
        fields = [
            "id",
            "company",
            "from_branch",
            "to_branch",
            "source_branch_name",
            "target_branch_name",
            "reference",
            "status",
            "status_label",
            "note",
            "requested_by",
            "requested_by_name",
            "approved_by",
            "approved_by_name",
            "received_by",
            "received_by_name",
            "estimated_value",
            "total_items",
            "lines",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "company",
            "status",
            "requested_by",
            "approved_by",
            "received_by",
            "created_at",
            "updated_at",
        ]

    def get_estimated_value(self, obj):
        return str(obj.estimated_value)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if not has_permission_code(getattr(request, "user", None), pc.PRODUCT_COST):
            # La valeur estimée d'un transfert est calculée sur le coût d'achat des variantes.
            data["estimated_value"] = None
        return data

    def get_total_items(self, obj):
        return len(obj.lines.all())

    def _check_branch(self, branch, field):
        if not branch.is_active:
            raise serializers.ValidationError({field: "Cette branche est inactive."})
        user = self.context["request"].user
        if not user.is_super_admin and branch.id not in get_allowed_branch_ids(user):
            raise serializers.ValidationError({field: "Cette branche est hors de votre périmètre."})
        return branch

    def validate(self, attrs):
        request = self.context["request"]
        source = attrs.get("source_branch")
        target = attrs.get("target_branch")

        if self.instance is None:
            if not source or not target:
                raise serializers.ValidationError({"from_branch": "Deux branches sont requises."})
            self._check_branch(source, "from_branch")
            self._check_branch(target, "to_branch")
            if source.id == target.id:
                raise serializers.ValidationError({"to_branch": "La source et la cible doivent différer."})
            if source.company_id != target.company_id:
                raise serializers.ValidationError({"to_branch": "Les deux branches doivent être de la même entreprise."})
            attrs["company"] = source.company
            if not attrs.get("lines"):
                raise serializers.ValidationError({"lines": "Au moins une ligne est requise."})
        else:
            attrs["company"] = self.instance.company
            if self.instance.status != StockTransfer.Status.PENDING:
                raise BusinessRuleViolation("Seul un transfert en attente peut être modifié.")
            if source and self._branch_differs(source, self.instance.source_branch_id):
                raise serializers.ValidationError({"from_branch": "La branche source est figée après création."})
            if target:
                self._check_branch(target, "to_branch")
                if target.id == self.instance.source_branch_id:
                    raise serializers.ValidationError({"to_branch": "La source et la cible doivent différer."})
                if target.company_id != self.instance.company_id:
                    raise serializers.ValidationError({"to_branch": "Les deux branches doivent être de la même entreprise."})

        company = attrs["company"]
        self._validate_lines(attrs.get("lines"), company)

        reference = (attrs.get("reference") or "").strip().upper()
        if reference:
            clash = StockTransfer.objects.filter(company=company, reference__iexact=reference)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError({"reference": "Cette référence existe déjà dans l'entreprise."})
            attrs["reference"] = reference
        else:
            attrs.pop("reference", None)
        return attrs

    @staticmethod
    def _branch_differs(branch, branch_id):
        return branch.id != branch_id

    def _validate_lines(self, lines, company):
        if lines is None:
            return
        seen = set()
        for line in lines:
            variant = line["variant"]
            if variant.company_id != company.id:
                raise serializers.ValidationError({"lines": f"La variante {variant.sku} est hors de l'entreprise."})
            if variant.id in seen:
                raise serializers.ValidationError({"lines": "Chaque variante ne peut apparaître qu'une fois."})
            seen.add(variant.id)

    @transaction.atomic
    def create(self, validated_data):
        lines = validated_data.pop("lines", [])
        company = validated_data["company"]
        validated_data.setdefault("reference", self._generate_reference(company))
        transfer = StockTransfer.objects.create(
            **validated_data, requested_by=self.context["request"].user
        )
        for line in lines:
            StockTransferLine.objects.create(transfer=transfer, **line)
        return transfer

    @transaction.atomic
    def update(self, instance, validated_data):
        lines = validated_data.pop("lines", None)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save()
        if lines is not None:
            instance.lines.all().delete()
            for line in lines:
                StockTransferLine.objects.create(transfer=instance, **line)
        return instance

    def _generate_reference(self, company):
        prefix = f"TRF-{company.id:05d}-"
        return next_formatted(
            f"stock-transfer:{company.id}",
            prefix,
            5,
            lambda: StockTransfer.objects.filter(
                company=company, reference__startswith=prefix
            ).values_list("reference", flat=True),
        )
