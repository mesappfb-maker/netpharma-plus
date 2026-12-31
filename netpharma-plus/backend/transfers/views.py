"""API des transferts de stock entre branches."""

from decimal import Decimal, InvalidOperation

from django.db.models import Prefetch, Q
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids
from core.exceptions import BusinessRuleViolation
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess
from products.models import ProductVariant
from transfers import services
from transfers.filters import StockTransferFilter
from transfers.models import StockTransfer, StockTransferLine
from transfers.serializers import StockTransferSerializer


class StockTransferViewSet(
    AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet
):
    serializer_class = StockTransferSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.TRANSFER_VIEW, "*": pc.TRANSFER_MANAGE}
    queryset = (
        StockTransfer.objects.select_related("company", "source_branch", "target_branch", "requested_by")
        .prefetch_related(Prefetch("lines", queryset=StockTransferLine.objects.select_related("variant__product")))
        .order_by("-created_at")
    )
    filterset_class = StockTransferFilter
    search_fields = ["reference", "source_branch__name", "target_branch__name", "lines__variant__sku"]
    ordering_fields = ["created_at", "updated_at", "status", "reference"]
    export_fields = ["id", "reference", "source_branch_id", "target_branch_id", "status", "created_at"]
    export_filename = "transferts"
    pagination_class = DefaultPagination
    audit_model_label = "StockTransfer"
    scope_field = "company_id"

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.is_super_admin:
            return qs
        allowed = get_allowed_branch_ids(user)
        return qs.filter(Q(source_branch_id__in=allowed) | Q(target_branch_id__in=allowed))

    def _require_branch_side(self, transfer, branch_id):
        user = self.request.user
        if not user.is_super_admin and branch_id not in get_allowed_branch_ids(user):
            raise PermissionDenied("Ce transfert concerne une autre branche : action hors de votre périmètre.")

    @action(detail=True, methods=["post"], url_path="dispatch")
    def do_dispatch(self, request, pk=None):
        obj = self.get_object()
        self._require_branch_side(obj, obj.source_branch_id)
        transfer = services.dispatch_transfer(obj, request.user, request=request)
        return Response(self.get_serializer(transfer).data)

    @action(detail=True, methods=["post"])
    def receive(self, request, pk=None):
        transfer = self.get_object()
        self._require_branch_side(transfer, transfer.target_branch_id)
        received_map, reasons_map = self._parse_received_map(request, transfer)
        transfer = services.receive_transfer(
            transfer, request.user, received_map, request=request, reasons_map=reasons_map
        )
        return Response(self.get_serializer(transfer).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        obj = self.get_object()
        self._require_branch_side(obj, obj.source_branch_id)
        transfer = services.cancel_transfer(obj, request.user, request=request)
        return Response(self.get_serializer(transfer).data)

    def perform_destroy(self, instance):
        self._require_branch_side(instance, instance.source_branch_id)
        services.cancel_transfer(instance, self.request.user, request=self.request)

    def _parse_received_map(self, request, transfer):
        """Construit ({line_id: quantité}, {line_id: motif}) depuis le corps.

        Sans ``lines``, la réception est complète et les deux dictionnaires valent None / {}.
        Chaque ligne accepte ``variance_reason`` (ou ``reason``) pour justifier un écart.
        """
        payload = request.data.get("lines") if isinstance(request.data, dict) else None
        if not payload:
            return None, {}
        line_ids = set(transfer.lines.values_list("id", flat=True))
        received, reasons = {}, {}
        for row in payload:
            if not isinstance(row, dict) or "line" not in row or "quantity" not in row:
                raise BusinessRuleViolation("Chaque réception attend {'line', 'quantity'}.")
            try:
                line_id = int(row["line"])
                quantity = Decimal(str(row["quantity"]))
            except (TypeError, ValueError, InvalidOperation):
                raise BusinessRuleViolation("Identifiant de ligne ou quantité invalide.")
            if line_id not in line_ids:
                raise BusinessRuleViolation("Cette ligne n'appartient pas au transfert.")
            if line_id in received:
                raise BusinessRuleViolation("Cette ligne apparaît deux fois dans la réception.")
            reason = row.get("variance_reason", row.get("reason", "")) or ""
            if not isinstance(reason, str):
                raise BusinessRuleViolation("Le motif d'écart doit être un texte.")
            reason = reason.strip()
            if len(reason) > 255:
                raise BusinessRuleViolation("Le motif d'écart est limité à 255 caractères.")
            received[line_id] = quantity
            if reason:
                reasons[line_id] = reason
        return received, reasons


class TransferAvailabilityView(viewsets.ViewSet):
    """Stock disponible de la source pour les variantes d'un futur transfert."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.TRANSFER_VIEW}

    def list(self, request):
        from core.branch_scope import get_allowed_branch_ids
        from inventory.services import available_quantity

        from branches.models import Branch

        branch_id = request.query_params.get("branch")
        variant_ids = request.query_params.getlist("variant")
        if not branch_id or not variant_ids:
            raise BusinessRuleViolation("Paramètres 'branch' et 'variant' requis.")
        if not request.user.is_super_admin and int(branch_id) not in get_allowed_branch_ids(request.user):
            raise BusinessRuleViolation("Branche hors de votre périmètre.")
        branch = Branch.objects.filter(pk=branch_id, is_active=True).first()
        if branch is None:
            raise BusinessRuleViolation("Branche introuvable ou inactive.")
        rows = []
        for variant in ProductVariant.objects.filter(id__in=variant_ids, company_id=branch.company_id):
            rows.append({"variant": variant.id, "available": str(available_quantity(branch, variant))})
        return Response({"branch": branch.id, "availability": rows})
