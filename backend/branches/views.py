from django.db.models import Count
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from audit.services import record_audit
from branches.models import Branch
from branches.serializers import BranchSerializer
from core import permission_codes as pc
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess


class BranchViewSet(AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = BranchSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.BRANCH_VIEW, "*": pc.BRANCH_MANAGE}
    queryset = Branch.objects.select_related("company", "manager").annotate(user_count=Count("users"))
    filterset_fields = ["company", "is_active", "is_main", "business_type"]
    search_fields = ["name", "code", "city", "address"]
    ordering_fields = ["name", "code", "created_at"]
    export_fields = ["id", "company", "name", "code", "city", "phone", "is_active"]
    export_filename = "branches"
    pagination_class = DefaultPagination
    audit_model_label = "Branch"

    def perform_update(self, serializer):
        was_active = serializer.instance.is_active
        branch = serializer.save()
        if was_active and not branch.is_active:
            record_audit(
                request=self.request,
                action="update",
                branch=branch,
                company=branch.company,
                model_name="Branch",
                object_id=branch.pk,
                reason="Désactivation de branche",
            )

    @action(detail=True, methods=["post"], required_permissions=pc.BRANCH_MANAGE)
    def activate(self, request, pk=None):
        branch = self.get_object()
        branch.is_active = True
        branch.archived_at = None
        branch.save(update_fields=["is_active", "archived_at", "updated_at"])
        record_audit(
            request=request, branch=branch, company=branch.company, model_name="Branch", object_id=branch.pk,
            reason="Activation de branche",
        )
        return Response(self.get_serializer(branch).data)

    @action(detail=True, methods=["post"], required_permissions=pc.BRANCH_MANAGE)
    def deactivate(self, request, pk=None):
        branch = self.get_object()
        if branch.is_main:
            return Response(
                {
                    "error": {
                        "code": "business_rule",
                        "message": "La branche principale d'une entreprise ne peut pas être désactivée.",
                        "details": [],
                    }
                },
                status=400,
            )
        branch.is_active = False
        branch.save(update_fields=["is_active", "updated_at"])
        record_audit(
            request=request, branch=branch, company=branch.company, model_name="Branch", object_id=branch.pk,
            reason="Désactivation de branche",
        )
        return Response(self.get_serializer(branch).data)

    @action(detail=True, methods=["get"], required_permissions=pc.BRANCH_VIEW)
    def stats(self, request, pk=None):
        from inventory.models import Stock
        from inventory.services import valuation

        branch = self.get_object()
        return Response(
            {
                "branch": branch.id,
                "users": branch.users.count(),
                "stock_references": Stock.objects.filter(branch=branch).count(),
                "stock": valuation(branch=branch),
            }
        )
