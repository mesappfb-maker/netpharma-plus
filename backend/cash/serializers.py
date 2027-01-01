"""Sérialiseurs de la caisse : séance en cours, mouvements en lecture seule, dépenses."""

import re
from decimal import Decimal

from django.core.validators import URLValidator
from django.db.models import Sum
from rest_framework import serializers

from cash.models import CashMovement, CashRegister, CashSession, Expense
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids
from core.fields import LocalDecimalField
from core.models import quantize_money
from core.permissions import has_permission_code

_RECEIPT_PATH_RE = re.compile(r"^/media/depenses/[0-9a-f]{32}\.(?:png|jpg|pdf)$")


def can_oversee_till(user):
    """Le gérant voit le fond attendu et les écarts ; le caissier clôture à l'aveugle."""
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    if getattr(user, "is_super_admin", False):
        return True
    return has_permission_code(user, pc.CASH_MANAGE) or has_permission_code(user, pc.CASH_CLOSE)


class CashRegisterSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    is_open = serializers.SerializerMethodField()
    open_session = serializers.SerializerMethodField()

    class Meta:
        model = CashRegister
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "name",
            "code",
            "device_label",
            "opening_float",
            "status",
            "is_open",
            "open_session",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["company", "created_at", "updated_at", "status"]

    def validate_opening_float(self, value):
        if value < 0:
            raise serializers.ValidationError("Le fond d'ouverture ne peut pas être négatif.")
        return quantize_money(value, 2)

    def validate_branch(self, value):
        request = self.context.get("request")
        if value is not None:
            if request is not None and value.id not in get_allowed_branch_ids(request.user):
                raise serializers.ValidationError("Branche hors de votre périmètre.")
            if self.instance is not None:
                if value.company_id != self.instance.company_id:
                    raise serializers.ValidationError("Un tiroir ne peut pas changer d'entreprise.")
                if value.id != self.instance.branch_id and self.instance.sessions.exists():
                    raise serializers.ValidationError(
                        "Un tiroir qui porte déjà des séances ne peut pas changer de branche."
                    )
        return value

    def validate(self, attrs):
        """Un code de tiroir doit rester unique dans la branche.

        La contrainte est bien en base, mais remonter une IntegrityError donne un message 409
        incompréhensible pour le gérant : on vérifie ici pour afficher l'erreur sous le champ.
        """
        branch = attrs.get("branch") or (self.instance.branch if self.instance is not None else None)
        code = attrs.get("code")
        if code is None and self.instance is not None:
            code = self.instance.code
        if branch is not None and code:
            clash = CashRegister.objects.filter(branch=branch, code__iexact=code.strip())
            if self.instance is not None:
                clash = clash.exclude(pk=self.instance.pk)
            clash = clash.first()
            if clash is not None:
                raise serializers.ValidationError(
                    {"code": f"Ce code est déjà porté par « {clash.name} » dans cette branche."}
                )
        return attrs

    def get_is_open(self, obj):
        return obj.open_session is not None

    def get_open_session(self, obj):
        session = obj.open_session
        if session is None:
            return None
        return CashSessionSerializer(session, context=self.context).data


class CashSessionSerializer(serializers.ModelSerializer):
    register_name = serializers.CharField(source="register.name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    opened_by_name = serializers.CharField(source="opened_by.full_name", read_only=True)
    closed_by_name = serializers.CharField(source="closed_by.full_name", read_only=True)
    cash_sales = serializers.SerializerMethodField()
    expenses_total = serializers.SerializerMethodField()
    movements_count = serializers.IntegerField(source="movements.count", read_only=True)

    class Meta:
        model = CashSession
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "register",
            "register_name",
            "status",
            "opening_fund",
            "expected_fund",
            "physical_fund",
            "difference",
            "closing_reason",
            "opened_by",
            "opened_by_name",
            "opened_at",
            "closed_by",
            "closed_by_name",
            "closed_at",
            "cash_sales",
            "expenses_total",
            "movements_count",
        ]
        read_only_fields = fields

    def get_cash_sales(self, obj):
        from cash.models import CashKind

        total = obj.movements.filter(kind__in=[CashKind.SALE_CASH, CashKind.CHANGE_GIVEN]).aggregate(
            total=Sum("amount")
        )["total"]
        return str(total or Decimal("0"))

    def get_expenses_total(self, obj):
        from cash.models import CashKind

        total = obj.movements.filter(kind=CashKind.EXPENSE).aggregate(total=Sum("amount"))["total"]
        return str(-total if total else Decimal("0"))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if not can_oversee_till(user):
            # Clôture à l'aveugle : le caissier compte son tiroir sans connaître le fond attendu,
            # les ventes de la journée ni l'écart. Il ne voit que sa propre séance.
            for field in ("expected_fund", "difference", "cash_sales", "expenses_total"):
                data[field] = None
        return data


class OpenSessionSerializer(serializers.Serializer):
    register = serializers.IntegerField(required=False)
    branch = serializers.IntegerField(required=False)
    opening_fund = LocalDecimalField(max_digits=14, decimal_places=2, required=False)

    def validate(self, attrs):
        request = self.context["request"]
        if attrs.get("register"):
            register = CashRegister.objects.filter(pk=attrs["register"], status=CashRegister.Status.ACTIVE).first()
            if register is None:
                raise serializers.ValidationError({"register": "Tiroir introuvable ou inactif."})
            if register.branch_id not in get_allowed_branch_ids(request.user):
                raise serializers.ValidationError({"register": "Ce tiroir est hors de votre périmètre."})
            attrs["register_object"] = register
            return self._with_fund(attrs, register)
        branch_id = attrs.get("branch")
        if not branch_id:
            raise serializers.ValidationError({"register": "Choisissez un tiroir ou une branche."})
        if int(branch_id) not in get_allowed_branch_ids(request.user):
            raise serializers.ValidationError({"branch": "Branche hors de votre périmètre."})
        from branches.models import Branch

        branch = Branch.objects.filter(pk=branch_id, is_active=True).first()
        if branch is None:
            raise serializers.ValidationError({"branch": "Branche introuvable ou inactive."})
        registers = list(
            CashRegister.objects.filter(branch=branch, status=CashRegister.Status.ACTIVE).order_by("name")
        )
        register = next(
            (row for row in registers if not row.sessions.filter(status=CashSession.Status.OPEN).exists()),
            None,
        )
        if register is None:
            # Aucun tiroir libre (ou aucun tiroir du tout) : l'ouverture directe crée le tiroir
            # manquant au lieu de laisser la caisse bloquée derrière un bouton inactif.
            attrs["branch_object"] = branch
            attrs["register_object"] = None
            submitted = attrs.get("opening_fund")
            if has_permission_code(request.user, pc.CASH_MANAGE):
                attrs["opening_fund"] = quantize_money(submitted or 0, 2)
            else:
                attrs["opening_fund"] = Decimal("0.00")
                attrs["fund_fixed_by_manager"] = True
            return attrs
        attrs["register_object"] = register
        return self._with_fund(attrs, register)

    def _with_fund(self, attrs, register):
        """Qui choisit le fond ? Le gérant. Le caissier qui ouvre sa journée reprend celui du registre.

        Un droit `cash.manage` garde la main sur le montant : c'est lui qui appointe le tiroir.
        Un titulaire de `cash.shift` seulement voit son montant ignoré, volontairement ou non — la
        séance démarre avec le fond écrit sur le registre par le gérant, et rien d'autre.
        """
        request = self.context["request"]
        submitted = attrs.get("opening_fund")
        if has_permission_code(request.user, pc.CASH_MANAGE):
            attrs["opening_fund"] = quantize_money(
                register.opening_float if submitted is None else submitted, 2
            )
        else:
            attrs["opening_fund"] = quantize_money(register.opening_float, 2)
            attrs["fund_fixed_by_manager"] = True
        return attrs


class CloseSessionSerializer(serializers.Serializer):
    physical_fund = LocalDecimalField(max_digits=14, decimal_places=2)
    reason = serializers.CharField(required=False, allow_blank=True, max_length=255)


class CashMovementSerializer(serializers.ModelSerializer):
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True)

    class Meta:
        model = CashMovement
        fields = [
            "id",
            "session",
            "branch",
            "kind",
            "kind_label",
            "amount",
            "balance_after",
            "reason",
            "reference_type",
            "reference_id",
            "created_by",
            "created_by_name",
            "created_at",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if not can_oversee_till(user):
            # Sans la vue gérant, un mouvement ne révèle ni son montant ni le solde du tiroir.
            data["amount"] = None
            data["balance_after"] = None
        return data


class MovementInputSerializer(serializers.Serializer):
    amount = LocalDecimalField(max_digits=14, decimal_places=2)
    reason = serializers.CharField(max_length=255)

    def validate_reason(self, value):
        if not value.strip():
            raise serializers.ValidationError("Un mouvement de caisse exige un motif.")
        return value.strip()


class ExpenseSerializer(serializers.ModelSerializer):
    amount = LocalDecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    session = serializers.PrimaryKeyRelatedField(
        queryset=CashSession.objects.all(), required=False, allow_null=True
    )

    class Meta:
        model = Expense
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "session",
            "label",
            "category",
            "amount",
            "reason",
            "payment_method",
            "receipt_url",
            "created_by",
            "created_at",
        ]
        read_only_fields = ["company", "created_by", "created_at"]

    def validate(self, attrs):
        session = attrs.get("session")
        if session is not None:
            branch = attrs.get("branch") or (self.instance.branch if self.instance is not None else None)
            if branch is not None and session.branch_id != branch.id:
                raise serializers.ValidationError({"session": "Cette séance de caisse n'appartient pas à cette branche."})
            if session.status != CashSession.Status.OPEN:
                raise serializers.ValidationError({"session": "Cette séance de caisse est déjà clôturée."})
            request = self.context.get("request")
            if request is not None and session.branch_id not in get_allowed_branch_ids(request.user):
                raise serializers.ValidationError({"session": "Cette séance de caisse est hors de votre périmètre."})
        return attrs

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("Le montant d'une dépense doit être positif.")
        return value

    def validate_reason(self, value):
        if not value.strip():
            raise serializers.ValidationError("Une dépense exige un motif.")
        return value.strip()

    def validate_receipt_url(self, value):
        value = (value or "").strip()
        if not value:
            return ""
        if _RECEIPT_PATH_RE.match(value):
            return value
        if value.startswith(("https://", "http://")):
            URLValidator(message="L'adresse du justificatif n'est pas valide.")(value)
            return value
        raise serializers.ValidationError(
            "Justificatif invalide : importez une photo ou un PDF depuis ce poste, ou collez une adresse https://."
        )

    def validate_branch(self, value):
        request = self.context["request"]
        if value.id not in get_allowed_branch_ids(request.user):
            raise serializers.ValidationError("Branche hors de votre périmètre.")
        return value

    def to_internal_value(self, data):
        validated = super().to_internal_value(data)
        branch = validated.get("branch") or (self.instance.branch if self.instance is not None else None)
        if branch is not None:
            validated["company"] = branch.company
        return validated
