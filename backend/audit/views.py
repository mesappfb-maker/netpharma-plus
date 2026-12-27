from rest_framework import viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.models import AuditAction, AuditLog
from audit.serializers import AuditLogFilter, AuditLogSerializer
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids
from core.mixins import CSVExportMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission


class AuditLogViewSet(CSVExportMixin, viewsets.ReadOnlyModelViewSet):
    """Read-only journal. Rows are append-only and can never be edited here."""

    serializer_class = AuditLogSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    # Toute méthode exige la lecture du journal ; les écritures n'existent pas dans ce
    # viewset en lecture seule et répondent donc 405 (et non 403) au gérant habilité.
    required_permissions = {"*": pc.AUDIT_VIEW}
    filterset_class = AuditLogFilter
    ordering_fields = ["created_at"]
    pagination_class = DefaultPagination
    export_fields = [
        "created_at",
        "action",
        "model_name",
        "object_id",
        "user_label",
        "reason",
        "company_id",
        "branch_id",
        "ip_address",
        "request_id",
    ]
    export_filename = "journal-audit"

    def get_queryset(self):
        qs = AuditLog.objects.select_related("company", "branch", "user").order_by("-created_at")
        user = self.request.user
        if user.is_super_admin:
            return qs
        companies = set(get_allowed_company_ids(user))
        branches = set(get_allowed_branch_ids(user))
        # Les lignes sans entreprise ni branche (échecs de licence, réglages globaux) ne
        # concernent pas un utilisateur d'entreprise : les lui montrer fuiterait des
        # identifiants ou des empreintes d'autres installations.
        from django.db.models import Q

        return qs.filter(Q(company_id__in=companies) | Q(branch_id__in=branches))


class AuditActionListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"results": [{"code": code, "label": label} for code, label in AuditAction.choices]})
