from django.db import transaction
from rest_framework import serializers

from branches.models import Branch
from companies.models import Company


class BranchSerializer(serializers.ModelSerializer):
    company_name = serializers.CharField(source="company.name", read_only=True)
    business_type_label = serializers.SerializerMethodField()
    user_count = serializers.IntegerField(read_only=True)
    effective_currency = serializers.CharField(source="effective_currency.code", read_only=True)

    class Meta:
        model = Branch
        fields = [
            "id",
            "company",
            "company_name",
            "name",
            "code",
            "address",
            "city",
            "phone",
            "email",
            "is_main",
            "is_active",
            "timezone",
            "currency",
            "effective_currency",
            "business_type",
            "business_type_label",
            "enabled_modules",
            "receipt_footer",
            "manager",
            "user_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def get_business_type_label(self, obj):
        return obj.get_business_type_display() or obj.company.get_business_type_display()

    def validate_code(self, value):
        value = value.strip().upper()
        company = self.initial_data.get("company") or (self.instance and self.instance.company_id)
        qs = Branch.objects.filter(company_id=company, code__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Ce code de branche existe déjà dans l'entreprise.")
        return value

    def validate_company(self, value):
        request = self.context["request"]
        if not request.user.is_super_admin:
            allowed = {branch.company_id for branch in request.user.branches.all()}
            if value.id not in allowed:
                raise serializers.ValidationError("Vous ne pouvez pas rattacher une branche à cette entreprise.")
        if self.instance and self.instance.company_id == value.id:
            return value
        limit = value.max_branches
        if Branch.objects.filter(company=value).count() >= limit:
            raise serializers.ValidationError(
                f"Cette entreprise a atteint son maximum de branches ({limit})."
            )
        return value

    def validate_manager(self, value):
        if value is None:
            return value
        request = self.context["request"]
        if not value.is_super_admin and not value.branches.exists():
            raise serializers.ValidationError("Le gérant doit être rattaché à au moins une branche.")
        raw = self.initial_data.get("company") if isinstance(self.initial_data, dict) else None
        if raw not in (None, ""):
            company = Company.objects.filter(pk=raw).first() if str(raw).isdigit() else None
        else:
            company = self.instance.company if self.instance is not None else None
        if company is None:
            return value
        if not request.user.is_super_admin:
            allowed = {branch.company_id for branch in request.user.branches.all()}
            if company.id not in allowed:
                raise serializers.ValidationError("Cette entreprise est hors de votre périmètre.")
        # Le gérant doit appartenir à l'entreprise de la branche qu'il pilote, sauf super-administrateur.
        if not value.is_super_admin and not value.branches.filter(company=company).exists():
            raise serializers.ValidationError("Le gérant doit être rattaché à une branche de cette entreprise.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        branch = super().create(validated_data)
        company = branch.company
        if not company.branches.exclude(pk=branch.pk).exists():
            branch.is_main = True
            branch.save(update_fields=["is_main", "updated_at"])
        self._sync_company_membership(branch)
        return branch

    def update(self, instance, validated_data):
        branch = super().update(instance, validated_data)
        self._sync_company_membership(branch)
        return branch

    def _sync_company_membership(self, branch):
        """The branch manager must be able to open their own branch."""
        if branch.manager_id:
            branch.manager.branches.add(branch)
        if branch.is_main:
            others = branch.company.branches.filter(is_main=True).exclude(pk=branch.pk)
            others.update(is_main=False)
