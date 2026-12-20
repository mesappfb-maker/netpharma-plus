"""Reusable viewset mixins: data scoping, audit trail, CSV export."""
import csv
import re

from django.db import transaction
from django.http import HttpResponse
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.renderers import JSONRenderer
from rest_framework.permissions import IsAuthenticated

from audit.services import record_audit
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess


class FichierBinaireMixin:
    """Pièce binaire (PDF, Excel, archive) : le corps est construit à la main.

    La négociation de DRF refuse un ``Accept: application/pdf`` avant d'entrer dans la vue
    puisqu'aucun renderer JSON ne correspond ; ces réponses n'utilisent pas de renderer, on
    choisit donc JSON sans filtrer l'en-tête du téléchargement.
    """

    def perform_content_negotiation(self, request, force=False):
        return JSONRenderer(), "application/json"


class ScopedQuerysetMixin:
    """Every queryset is constrained to the company/branch perimeter of the user.

    Filtering happens server side; a client can never widen it with a query param.
    """

    scope_field = "company_id"

    def scope_values(self):
        user = self.request.user
        if user.is_super_admin:
            return None
        if self.scope_field == "branch_id":
            return set(get_allowed_branch_ids(user))
        return set(get_allowed_company_ids(user))

    def get_base_queryset(self):
        return super().get_queryset()

    def get_queryset(self):
        qs = self.get_base_queryset()
        values = self.scope_values()
        if values is None:
            return qs
        return qs.filter(**{f"{self.scope_field}__in": values})


class AuditedModelMixin:
    """Writes an audit entry for every create/update/delete through the API."""

    audit_model_label = None

    def _label(self):
        return self.audit_model_label or self.get_queryset().model.__name__

    def perform_create(self, serializer):
        with transaction.atomic():
            instance = serializer.save()
            record_audit(
                request=self.request,
                action="create",
                model_name=self._label(),
                object_id=instance.pk,
                changes=serializer.validated_data,
            )

    def perform_update(self, serializer):
        before = {f.name: getattr(serializer.instance, f.name) for f in serializer.instance._meta.fields}
        with transaction.atomic():
            instance = serializer.save()
            after = {f.name: getattr(instance, f.name) for f in instance._meta.fields}
            diff = {k: {"before": before.get(k), "after": after.get(k)} for k, v in after.items() if before.get(k) != v}
            if diff:
                record_audit(
                    request=self.request,
                    action="update",
                    model_name=self._label(),
                    object_id=instance.pk,
                    changes=diff,
                )

    def perform_destroy(self, instance):
        if hasattr(instance, "archive"):
            instance.archive()
            action_name = "archive"
        else:
            instance.delete()
            action_name = "delete"
        record_audit(
            request=self.request,
            action=action_name,
            model_name=self._label(),
            object_id=instance.pk,
        )


def _csv_cell(value):
    """Neutralise les formules tableur (=, +, -, @) sans toucher aux nombres négatifs."""
    if value is None:
        return ""
    text = str(value)
    if text[:1] in ("=", "+", "-", "@", chr(9), chr(13)) and not re.fullmatch(r"-?\d+(\.\d+)?", text):
        return "'" + text
    return text


class CSVExportMixin:
    """``GET /resource/export?format=csv`` reusing the current filters."""

    export_fields = ()
    export_filename = "export"

    def perform_content_negotiation(self, request, force=False):
        """Le CSV est écrit à la main : ne pas laisser DRF négocier ``Accept: text/csv``.

        Sans renderer CSV enregistré, la négociation échoue en 406 avant même d'entrer dans
        l'action. Comme pour les pièces binaires, on traverse la négociation avec JSON et la
        réponse garde son propre ``Content-Type: text/csv``.
        """
        return JSONRenderer(), "application/json"

    @action(detail=False, methods=["get"], url_path="export")
    def export(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="{self.export_filename}.csv"'
        writer = csv.writer(response)
        fields = list(self.export_fields)
        writer.writerow(fields)
        for obj in queryset.iterator(chunk_size=500):
            writer.writerow([_csv_cell(getattr(obj, f, "")) for f in fields])
        return response


class BaseReadOnlyModelViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]


class BaseModelViewSet(
    AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet
):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
