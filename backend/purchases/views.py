"""API achats : fournisseurs et bons de commande avec réception de stock."""

from decimal import Decimal, InvalidOperation

from django.db.models import Prefetch
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from audit.services import record_audit
from core import permission_codes as pc
from core.csv_views import CompanyCsvImportView
from core.exceptions import BusinessRuleViolation
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess
from purchases import services
from purchases.csv_import import import_suppliers
from purchases.filters import PurchaseOrderFilter, SupplierFilter
from purchases.models import GoodsReceipt, PurchaseOrder, PurchaseOrderLine, Supplier
from purchases.serializers import (
    PurchaseOrderSerializer,
    ReceiveOrderSerializer,
    SupplierSerializer,
)


class SupplierViewSet(AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = SupplierSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SUPPLIER_MANAGE, "*": pc.SUPPLIER_MANAGE}
    queryset = Supplier.objects.select_related("company").order_by("name")
    filterset_class = SupplierFilter
    search_fields = ["name", "code", "contact", "email"]
    ordering_fields = ["name", "code", "created_at"]
    export_fields = ["id", "name", "code", "contact", "phone", "email", "payment_terms", "status"]
    export_filename = "fournisseurs"
    pagination_class = DefaultPagination
    audit_model_label = "Supplier"
    scope_field = "company_id"


class SupplierImportView(CompanyCsvImportView):
    required_permissions = pc.SUPPLIER_MANAGE
    import_func = staticmethod(import_suppliers)


class PurchaseOrderViewSet(AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = PurchaseOrderSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.REPORT_VIEW, "*": pc.PURCHASE_MANAGE}
    queryset = (
        PurchaseOrder.objects.select_related("company", "branch", "supplier", "created_by")
        .prefetch_related(
            Prefetch("lines", queryset=PurchaseOrderLine.objects.select_related("variant__product")),
            # Les entrées portent l'heure et le compte qui a réceptionné : leurs rôles suivent
            # dans la même rafale, pour que la liste ne parte pas en une requête par ligne.
            Prefetch(
                "receipts",
                queryset=GoodsReceipt.objects.select_related("received_by").prefetch_related(
                    "received_by__role_assignments__role"
                ),
            ),
            "created_by__role_assignments__role",
        )
        .order_by("-order_date", "-created_at")
    )
    filterset_class = PurchaseOrderFilter
    search_fields = ["reference", "supplier__name", "branch__name", "lines__variant__sku"]
    ordering_fields = ["order_date", "created_at", "total", "status"]
    export_fields = ["id", "reference", "company_id", "branch_id", "supplier_id", "status", "total"]
    export_filename = "commandes_achat"
    pagination_class = DefaultPagination
    audit_model_label = "PurchaseOrder"
    scope_field = "company_id"

    def create(self, request, *args, **kwargs):
        """Écran « Nouvelle entrée » : la marchandise est déjà payée et rangée, un seul aller-retour.

        `receive=true` enchaîne la réception dans la même requête. La règle reste celle de l'action
        receive : écrire dans le stock demande stock.adjust, un magasinier qui dresse un bon ne peut
        pas, par le même geste, augmenter le stock.
        """
        wants_receive = str(request.data.get("receive", "")).lower() in ("1", "true", "yes", "on")
        if wants_receive and not request.user.has_permission_code(pc.STOCK_ADJUST):
            raise BusinessRuleViolation(
                "Enregistrer une entrée dans le stock exige la permission « ajuster le stock »."
            )
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        order = serializer.instance
        if wants_receive:
            services.receive_purchase_order(
                order,
                request.user,
                None,
                request=request,
                note=str(request.data.get("entry_note", ""))[:255],
            )
            order = self.get_queryset().get(pk=order.pk)
            serializer = self.get_serializer(order)
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], required_permissions=pc.STOCK_ADJUST)
    def receive(self, request, pk=None):
        # La réception écrit dans le stock : réservée à l'admin (même règle que les ajustements).
        order = self.get_object()
        serializer = ReceiveOrderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        received_map = self._build_received_map(order, serializer.validated_data)
        services.receive_purchase_order(
            order,
            request.user,
            received_map,
            request=request,
            note=serializer.validated_data.get("note", ""),
        )
        fresh = self.get_queryset().get(pk=order.pk)
        return Response(self.get_serializer(fresh).data)

    def perform_destroy(self, instance):
        if instance.status == PurchaseOrder.Status.RECEIVED:
            raise BusinessRuleViolation("Une commande réceptionnée ne peut plus être annulée.")
        if instance.status == PurchaseOrder.Status.CANCELLED:
            return
        instance.status = PurchaseOrder.Status.CANCELLED
        instance.save(update_fields=["status", "updated_at"])
        record_audit(
            request=self.request,
            action="purchase_cancel",
            company=instance.company,
            branch=instance.branch,
            model_name="PurchaseOrder",
            object_id=instance.pk,
            reason=f"Annulation de la commande {instance.reference}",
        )

    def _build_received_map(self, order, validated):
        """Renvoie {line_id: quantité} ou None pour réceptionner tout le reliquat."""
        rows = validated.get("lines")
        if not rows:
            return None
        line_ids = set(order.lines.values_list("id", flat=True))
        received = {}
        for row in rows:
            if not isinstance(row, dict) or "line" not in row or "quantity" not in row:
                raise BusinessRuleViolation("Chaque réception attend {'line', 'quantity'}.")
            try:
                line_id = int(row["line"])
                quantity = Decimal(str(row["quantity"]))
            except (TypeError, ValueError, InvalidOperation):
                raise BusinessRuleViolation("Identifiant de ligne ou quantité invalide.")
            if line_id not in line_ids:
                raise BusinessRuleViolation("Cette ligne n'appartient pas à la commande.")
            received[line_id] = quantity
        return received
