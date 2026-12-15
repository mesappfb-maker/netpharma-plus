import django_filters as filters
from rest_framework import serializers

from audit.models import AuditLog


class AuditLogSerializer(serializers.ModelSerializer):
    action_label = serializers.CharField(source="get_action_display", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    company_name = serializers.CharField(source="company.name", read_only=True)

    class Meta:
        model = AuditLog
        fields = [
            "id",
            "company",
            "company_name",
            "branch",
            "branch_name",
            "user",
            "user_label",
            "action",
            "action_label",
            "model_name",
            "object_id",
            "reason",
            "changes",
            "ip_address",
            "user_agent",
            "request_id",
            "created_at",
        ]
        read_only_fields = fields


class AuditLogFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    branch = filters.NumberFilter(field_name="branch_id")
    user = filters.NumberFilter(field_name="user_id")
    action = filters.CharFilter(field_name="action")
    model_name = filters.CharFilter(field_name="model_name")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="lte")

    class Meta:
        model = AuditLog
        fields = ["company", "branch", "user", "action", "model_name"]
