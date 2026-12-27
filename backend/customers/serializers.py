"""Sérialiseurs clients : fiche, journal de crédit, journal de fidélité et entrées des actions."""

from decimal import Decimal

from rest_framework import serializers

from branches.models import Branch
from companies.models import Company
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids
from core.fields import LocalDecimalField
from core.models import quantize_money
from core.permissions import has_permission_code
from customers.models import CreditMovement, Customer, LoyaltyEntry


class CustomerBriefSerializer(serializers.ModelSerializer):
    """Version légère embarquée dans les ventes et les écrans de caisse."""

    class Meta:
        model = Customer
        fields = ["id", "name", "phone", "credit_balance", "loyalty_points"]
        read_only_fields = fields


class CustomerSerializer(serializers.ModelSerializer):
    company = serializers.PrimaryKeyRelatedField(
        queryset=Company.objects.all(), required=False, allow_null=True
    )
    name = serializers.CharField(max_length=160, required=False, allow_blank=True)
    credit_limit = LocalDecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"), required=False)
    remaining_credit = serializers.SerializerMethodField()
    is_debtor = serializers.SerializerMethodField()
    customer_type_label = serializers.CharField(source="get_customer_type_display", read_only=True)

    class Meta:
        model = Customer
        fields = [
            "id",
            "code",
            "company",
            "name",
            "first_name",
            "last_name",
            "phone",
            "email",
            "address",
            "area",
            "commune",
            "city",
            "account_group",
            "sub_group",
            "sales_person",
            "birth_date",
            "customer_type",
            "customer_type_label",
            "tax_id",
            "id_nat",
            "rccm",
            "notes",
            "currency",
            "credit_limit",
            "credit_balance",
            "remaining_credit",
            "is_debtor",
            "loyalty_points",
            "total_spent",
            "last_purchase_at",
            "status",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "code",
            "credit_balance",
            "loyalty_points",
            "total_spent",
            "last_purchase_at",
            "created_by",
            "created_at",
            "updated_at",
        ]

    def get_remaining_credit(self, obj):
        return str(obj.remaining_credit)

    def get_is_debtor(self, obj):
        return obj.is_debtor

    def validate_phone(self, value):
        return (value or "").strip()

    def validate_credit_limit(self, value):
        if value < 0:
            raise serializers.ValidationError("Le plafond de crédit ne peut pas être négatif.")
        return quantize_money(value, 2)

    def _resolve_company(self, provided):
        """A non super-admin always lands in its own company, whatever the payload claims."""
        request = self.context.get("request")
        if request is None:
            raise serializers.ValidationError({"company": "Aucune requête authentifiée."})
        if request.user.is_super_admin:
            if provided is None:
                raise serializers.ValidationError({"company": "Choisissez une entreprise."})
            return provided
        allowed = get_allowed_company_ids(request.user)
        if provided is not None and provided.id not in allowed:
            raise serializers.ValidationError({"company": "Entreprise hors de votre périmètre."})
        company = Company.objects.filter(id__in=allowed).order_by("id").first()
        if company is None:
            raise serializers.ValidationError({"company": "Aucune entreprise disponible pour ce compte."})
        return company

    def validate(self, attrs):
        request = self.context.get("request")
        errors = {}
        current_name = self.instance.name if self.instance is not None else ""
        current_first = self.instance.first_name if self.instance is not None else ""
        current_last = self.instance.last_name if self.instance is not None else ""
        name = (attrs["name"] if "name" in attrs else current_name) or ""
        if not name.strip():
            composed = " ".join(
                part
                for part in (
                    (attrs["first_name"] if "first_name" in attrs else current_first or "").strip(),
                    (attrs["last_name"] if "last_name" in attrs else current_last or "").strip(),
                )
                if part
            )
            if not composed:
                errors["name"] = "Le nom du client est obligatoire."
            else:
                attrs["name"] = composed
        if self.instance is None and request is not None and "company" not in errors:
            try:
                attrs["company"] = self._resolve_company(attrs.get("company"))
            except serializers.ValidationError as exc:
                errors["company"] = exc.detail
        company = attrs.get("company") or getattr(self.instance, "company", None)
        phone = attrs.get("phone")
        if phone and company is not None:
            duplicates = Customer.objects.filter(company=company, phone__iexact=phone)
            if self.instance is not None:
                duplicates = duplicates.exclude(pk=self.instance.pk)
            if duplicates.exists():
                errors["phone"] = "Ce numéro de téléphone identifie déjà un client."
        limit = attrs.get("credit_limit")
        if limit is not None and "credit_limit" not in errors:
            changed = self.instance is None and limit != Decimal("0") or (
                self.instance is not None and limit != self.instance.credit_limit
            )
            if changed and not has_permission_code(getattr(request, "user", None), pc.CREDIT_MANAGE):
                errors["credit_limit"] = (
                    "Modifier le plafond de crédit demande la permission « credit.manage »."
                )
            else:
                owed = getattr(self.instance, "credit_balance", Decimal("0"))
                if owed is not None and limit < owed:
                    errors["credit_limit"] = f"Le plafond doit couvrir la dette en cours ({owed})."
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    def create(self, validated_data):
        if validated_data.get("company") is None:
            validated_data["company"] = self._resolve_company(None)
        if validated_data.get("currency") is None:
            validated_data["currency"] = validated_data["company"].base_currency
        user = getattr(self.context.get("request"), "user", None)
        return Customer.objects.create(**validated_data, created_by=user)

    def update(self, instance, validated_data):
        validated_data.pop("company", None)
        return super().update(instance, validated_data)


class CreditMovementSerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    direction_label = serializers.CharField(source="get_direction_display", read_only=True)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = CreditMovement
        fields = [
            "id",
            "customer",
            "customer_name",
            "company",
            "branch",
            "direction",
            "direction_label",
            "amount",
            "balance_after",
            "reason",
            "reference_type",
            "reference_id",
            "idempotency_key",
            "created_by",
            "created_by_name",
            "created_at",
        ]
        read_only_fields = fields

    def get_created_by_name(self, obj):
        return obj.created_by.full_name if obj.created_by_id else ""


class LoyaltyEntrySerializer(serializers.ModelSerializer):
    customer_name = serializers.CharField(source="customer.name", read_only=True)
    accrual_label = serializers.CharField(source="get_accrual_display", read_only=True)
    created_by_name = serializers.SerializerMethodField()

    class Meta:
        model = LoyaltyEntry
        fields = [
            "id",
            "customer",
            "customer_name",
            "company",
            "branch",
            "points",
            "balance_after",
            "reason",
            "accrual",
            "accrual_label",
            "reference_type",
            "reference_id",
            "created_by",
            "created_by_name",
            "created_at",
        ]
        read_only_fields = fields

    def get_created_by_name(self, obj):
        return obj.created_by.full_name if obj.created_by_id else ""


class BranchScopedInputMixin:
    """A branch sent by the frontend has to stay inside the caller perimeter and the client company."""

    def _resolve_branch(self, attrs, customer):
        branch_id = attrs.get("branch")
        if branch_id in (None, ""):
            return None
        request = self.context["request"]
        branch = Branch.objects.filter(pk=branch_id).first()
        if branch is None:
            raise serializers.ValidationError({"branch": "Branche introuvable."})
        if branch.id not in get_allowed_branch_ids(request.user):
            raise serializers.ValidationError({"branch": "Branche hors de votre périmètre."})
        if branch.company_id != customer.company_id:
            raise serializers.ValidationError({"branch": "Cette branche n'appartient pas à l'entreprise du client."})
        return branch


def _positive_amount(value):
    if value <= 0:
        raise serializers.ValidationError("Le montant doit être positif.")
    return quantize_money(value, 2)


def _non_blank_reason(value):
    value = (value or "").strip()
    if not value:
        raise serializers.ValidationError("Cette opération exige un motif.")
    return value


class RepaymentInputSerializer(BranchScopedInputMixin, serializers.Serializer):
    """Body of ``POST /customers/{id}/repay/``."""

    amount = LocalDecimalField(max_digits=14, decimal_places=2)
    reason = serializers.CharField(max_length=255)
    branch = serializers.IntegerField(required=False)
    payment_method = serializers.ChoiceField(
        choices=[
            ("cash", "Espèces"),
            ("mobile_money", "Mobile Money"),
            ("card", "Carte"),
            ("bank", "Virement / chèque"),
        ],
        required=False,
        default="cash",
    )
    session = serializers.IntegerField(required=False, min_value=1)
    idempotency_key = serializers.CharField(max_length=64, required=False, allow_blank=True)

    def validate_amount(self, value):
        return _positive_amount(value)

    def validate_reason(self, value):
        return _non_blank_reason(value)

    def validate(self, attrs):
        attrs["branch_object"] = self._resolve_branch(attrs, self.context["customer"])
        return attrs


class CreditInputSerializer(BranchScopedInputMixin, serializers.Serializer):
    """Body of ``POST /customers/{id}/credit/`` : ``debt`` adds to the balance, ``adjust`` corrects it."""

    MODE_DEBT = "debt"
    MODE_ADJUST = "adjust"

    amount = LocalDecimalField(max_digits=14, decimal_places=2)
    reason = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    mode = serializers.ChoiceField(choices=[MODE_DEBT, MODE_ADJUST], default=MODE_DEBT)
    branch = serializers.IntegerField(required=False)
    reference_type = serializers.CharField(max_length=32, required=False, allow_blank=True, default="Sale")
    reference_id = serializers.CharField(max_length=64, required=False, allow_blank=True, default="")
    idempotency_key = serializers.CharField(max_length=64, required=False, allow_blank=True)

    def validate_reason(self, value):
        return (value or "").strip()

    def validate(self, attrs):
        amount = quantize_money(attrs["amount"], 2)
        if attrs["mode"] == self.MODE_DEBT:
            if amount <= 0:
                raise serializers.ValidationError(
                    {"amount": "Une dette doit être positive ; utilisez le mode ajustement sinon."}
                )
        elif amount == 0:
            raise serializers.ValidationError({"amount": "Un ajustement doit être non nul."})
        if attrs["mode"] == self.MODE_ADJUST and not attrs["reason"]:
            raise serializers.ValidationError({"reason": "Un ajustement de crédit exige un motif."})
        attrs["amount"] = amount
        attrs["branch_object"] = self._resolve_branch(attrs, self.context["customer"])
        return attrs


class LoyaltyInputSerializer(BranchScopedInputMixin, serializers.Serializer):
    """Body of ``POST /customers/{id}/loyalty/``; signed points, negative being a redemption."""

    points = serializers.IntegerField()
    reason = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    branch = serializers.IntegerField(required=False)

    def validate_points(self, value):
        if value == 0:
            raise serializers.ValidationError("Le nombre de points doit être non nul.")
        return value

    def validate(self, attrs):
        attrs["branch_object"] = self._resolve_branch(attrs, self.context["customer"])
        return attrs
