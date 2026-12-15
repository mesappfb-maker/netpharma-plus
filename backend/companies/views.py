import uuid

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db.models import Count, Q
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from audit.services import record_audit
from companies.models import Company
from companies.serializers import CompanySerializer, TaxTemplateSerializer
from core import permission_codes as pc
from core import uploads
from core.branch_scope import get_allowed_company_ids
from core.exceptions import InsufficientPermissions
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess
from core.models import TaxTemplate


def _reject(code, message):
    return Response({"error": {"code": code, "message": message, "details": []}}, status=400)


class CompanyViewSet(
    AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet
):
    serializer_class = CompanySerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.COMPANY_VIEW, "*": pc.COMPANY_MANAGE}
    queryset = Company.objects.annotate(branch_count=Count("branches", filter=None)).order_by("name")
    filterset_fields = ["status", "business_type", "base_currency", "country"]
    search_fields = ["name", "legal_name", "tax_id", "city"]
    ordering_fields = ["name", "created_at", "branch_count"]
    pagination_class = DefaultPagination
    export_fields = ["id", "name", "legal_name", "tax_id", "city", "country", "status"]
    export_filename = "entreprises"
    audit_model_label = "Company"
    scope_field = "id"

    def perform_create(self, serializer):
        company = serializer.save(created_by=self.request.user)
        record_audit(
            request=self.request,
            action="create",
            company=company,
            model_name="Company",
            object_id=company.pk,
        )

    def perform_destroy(self, instance):
        if instance.branches.filter(is_active=True).exists():
            raise InsufficientPermissions(
                "Impossible d'archiver une entreprise ayant encore des branches actives."
            )
        super().perform_destroy(instance)

    @action(detail=True, methods=["post"], required_permissions=pc.COMPANY_MANAGE)
    def activate(self, request, pk=None):
        company = self.get_object()
        company.status = Company.Status.ACTIVE
        company.save(update_fields=["status", "updated_at"])
        record_audit(request=request, action="update", company=company, model_name="Company", object_id=company.pk)
        return Response(self.get_serializer(company).data)

    @action(detail=True, methods=["post"], url_path="logo", required_permissions=pc.COMPANY_MANAGE)
    def upload_logo(self, request, pk=None):
        company = self.get_object()
        upload = request.FILES.get("logo")
        extension, failure, content = uploads.read_image(upload, "logo")
        if failure is not None:
            code, message = failure
            return _reject(code, message)
        name = f"logos/{company.pk}-{uuid.uuid4().hex[:8]}{extension}"
        # Chemin relatif : un port local qui change au redémarrage ne doit pas figer l'URL du logo.
        company.logo = default_storage.url(default_storage.save(name, ContentFile(content)))
        company.save(update_fields=["logo", "updated_at"])
        record_audit(
            request=request,
            action="update",
            company=company,
            model_name="Company",
            object_id=company.pk,
            reason="Logo importé",
        )
        return Response(self.get_serializer(company).data)


class TaxTemplateViewSet(AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = TaxTemplateSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SETTINGS_MANAGE, "*": pc.SETTINGS_MANAGE}
    queryset = TaxTemplate.objects.order_by("name")
    pagination_class = DefaultPagination
    audit_model_label = "TaxTemplate"

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.user.is_super_admin:
            return qs
        allowed = get_allowed_company_ids(self.request.user)
        return qs.filter(Q(company_id__in=allowed) | Q(company__isnull=True))
