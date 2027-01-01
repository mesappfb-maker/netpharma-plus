"""API achats : fournisseurs et bons de commande avec réception de stock."""

from collections.abc import Mapping
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Prefetch, Q
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.services import record_audit
from core import permission_codes as pc
from core.branch_scope import resolve_active_branch
from core.csv_views import CompanyCsvImportView
from core.exceptions import BusinessRuleViolation
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code
from purchases import services
from purchases.csv_import import import_suppliers
from purchases.entry_import import (
    EntryImportFileSerializer,
    build_import_order_data,
    import_batch_ref,
    resolve_import_branch,
    resolve_import_supplier,
    serialize_import_line,
    split_import_lines,
)
from purchases.requisition import build_requisition
from purchases.filters import PurchaseOrderFilter, SupplierFilter
from purchases.models import GoodsReceipt, PurchaseOrder, PurchaseOrderLine, StockRequest, Supplier
from products.models import ProductVariant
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

    @action(detail=False, methods=["get"], url_path="export")
    def export(self, request, *args, **kwargs):
        if not has_permission_code(request.user, pc.PRODUCT_COST):
            self.export_fields = [field for field in self.export_fields if field != "total"]
        return super().export(request, *args, **kwargs)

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
        services.record_entry_expenses(order, request.user, request=request)
        self._close_stock_requests(order)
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

    @action(detail=False, methods=["post"], url_path="import-entry")
    def import_entry(self, request):
        """Importe une fiche d'entrée préparée sur un autre poste (fichier `.npentree`).

        Import partiel : les lignes dont le SKU existe dans le catalogue local sont importées
        tout de suite ; les lignes inconnues sont renvoyées dans `unknown_lines` pour que
        l'importateur crée les produits manquants puis relance la même fiche. Les SKU déjà
        importés pour cette fiche sont ignorés, ce qui rend chaque relance idempotente.
        Un fournisseur inconnu est créé ; l'écriture en stock exige `stock.adjust` (sinon un bon
        en attente est créé).
        """
        payload = request.data.get("payload") if isinstance(request.data, dict) else None
        if not isinstance(payload, dict):
            raise BusinessRuleViolation("Fiche d'entrée manquante ou illisible.")
        incoming = EntryImportFileSerializer(data=payload)
        incoming.is_valid(raise_exception=True)
        data = incoming.validated_data
        entry = data["entry"]
        file_id = data["file_id"].strip()

        branch = resolve_import_branch(request.user, request.data.get("branch"), entry)
        company = branch.company

        file_orders = list(
            self.get_queryset().filter(
                Q(import_ref__startswith=f"{file_id}#") | Q(import_ref=file_id)
            )
        )
        imported_skus = {
            line.variant.sku.upper()
            for order in file_orders
            for line in order.lines.all()
        }
        pending_lines = [
            line for line in entry["lines"] if line["sku"].upper() not in imported_skus
        ]
        if not pending_lines:
            existing = file_orders[0] if file_orders else None
            return Response(
                {
                    "order": self.get_serializer(existing).data if existing is not None else None,
                    "import_duplicate": True,
                    "supplier_created": False,
                    "imported_skus": [],
                    "already_imported_skus": sorted(imported_skus),
                    "unknown_lines": [],
                },
                status=status.HTTP_200_OK,
            )

        variants, unknown_validated = split_import_lines(company, pending_lines)
        unknown_lines = [serialize_import_line(line) for line in unknown_validated]
        known_lines = [line for line in pending_lines if line["sku"].upper() in variants]

        wants_receive_raw = request.data.get("receive")
        wants_receive = (
            True
            if wants_receive_raw is None
            else str(wants_receive_raw).lower() in ("1", "true", "yes", "on")
        )
        if wants_receive and not request.user.has_permission_code(pc.STOCK_ADJUST):
            raise BusinessRuleViolation(
                "Enregistrer une entrée dans le stock exige la permission « ajuster le stock »."
            )

        order = None
        supplier_created = False
        imported_batch_skus: list[str] = []
        if known_lines:
            with transaction.atomic():
                supplier, supplier_created = resolve_import_supplier(company, entry["supplier"])
                order_data = build_import_order_data(branch, supplier, entry, known_lines, variants)
                order_serializer = self.get_serializer(data=order_data)
                order_serializer.is_valid(raise_exception=True)
                self.perform_create(order_serializer)
                order = order_serializer.instance
                batch_skus = [line["sku"] for line in known_lines]
                order.import_ref = import_batch_ref(file_id, batch_skus)
                order.save(update_fields=["import_ref"])
                self._close_stock_requests(order)
                if wants_receive:
                    services.receive_purchase_order(
                        order,
                        request.user,
                        None,
                        request=request,
                        note="",
                    )
                order = self.get_queryset().get(pk=order.pk)
            imported_batch_skus = batch_skus

        return Response(
            {
                "order": self.get_serializer(order).data if order is not None else None,
                "import_duplicate": False,
                "supplier_created": supplier_created,
                "imported_skus": imported_batch_skus,
                "already_imported_skus": sorted(imported_skus),
                "unknown_lines": unknown_lines,
            },
            status=status.HTTP_201_CREATED if order is not None else status.HTTP_200_OK,
        )

    @staticmethod
    def _close_stock_requests(order):
        """Un produit commandé solde les demandes « en rupture » encore ouvertes sur la branche."""
        variant_ids = list(order.lines.values_list("variant_id", flat=True))
        if not variant_ids:
            return
        now = timezone.now()
        StockRequest.objects.filter(
            branch=order.branch,
            variant_id__in=variant_ids,
            status=StockRequest.Status.OPEN,
        ).update(status=StockRequest.Status.HANDLED, handled_at=now, updated_at=now)

    @action(detail=True, methods=["post"], url_path="cancel-entry", required_permissions=pc.STOCK_ADJUST)
    def cancel_entry(self, request, pk=None):
        """Annule une entrée validée : sortie de stock inverse et frais liés retirés."""
        order = self.get_object()
        reason = str(request.data.get("reason", "")).strip() if isinstance(request.data, Mapping) else ""
        with transaction.atomic():
            services.cancel_received_order(order, request.user, reason=reason, request=request)
        fresh = self.get_queryset().get(pk=order.pk)
        return Response(self.get_serializer(fresh).data)

    @action(detail=True, methods=["post"], url_path="modify-entry", required_permissions=pc.STOCK_ADJUST)
    def modify_entry(self, request, pk=None):
        """Modifie une entrée validée : annule l'ancienne puis enregistre l'entrée corrigée.

        La branche reste celle de l'entrée d'origine ; tout le reste (fournisseur, facture,
        articles, quantités, prix, frais) peut être corrigé. Si l'écriture échoue, l'annulation
        de l'ancienne entrée est annulée avec la transaction : aucune perte de stock.
        """
        order = self.get_object()
        if not order.receipts.exists():
            raise BusinessRuleViolation("Seule une entrée validée peut être modifiée.")
        if order.status == PurchaseOrder.Status.CANCELLED:
            raise BusinessRuleViolation("Cette entrée est déjà annulée.")
        data = request.data.copy() if hasattr(request.data, "copy") else dict(request.data)
        data["branch"] = order.branch_id
        reason = str(data.get("modify_reason", "")).strip()[:200] or "Modification de l'entrée"
        with transaction.atomic():
            services.cancel_received_order(order, request.user, reason=reason, request=request)
            serializer = self.get_serializer(data=data)
            serializer.is_valid(raise_exception=True)
            self.perform_create(serializer)
            replacement = serializer.instance
            services.record_entry_expenses(replacement, request.user, request=request)
            services.receive_purchase_order(
                replacement,
                request.user,
                None,
                request=request,
                note=str(data.get("entry_note", ""))[:255],
            )
            replacement = self.get_queryset().get(pk=replacement.pk)
            record_audit(
                request=request,
                action="purchase_modify",
                company=replacement.company,
                branch=replacement.branch,
                model_name="PurchaseOrder",
                object_id=replacement.pk,
                reason=f"Entrée {order.reference} modifiée et remplacée par {replacement.reference}",
                changes={"replaced_order": order.pk, "replacement_order": replacement.pk},
            )
        return Response(self.get_serializer(replacement).data, status=status.HTTP_201_CREATED)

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

    @action(detail=True, methods=["post"], url_path="order")
    def order(self, request, pk=None):
        """Brouillon → commandée : le bon part chez le fournisseur et ne se modifie plus qu'à la marge."""
        order = self.get_object()
        if order.status == PurchaseOrder.Status.ORDERED:
            return Response(self.get_serializer(order).data)
        if order.status != PurchaseOrder.Status.DRAFT:
            raise BusinessRuleViolation("Seul un bon en brouillon peut être marqué commandé.")
        order.status = PurchaseOrder.Status.ORDERED
        order.save(update_fields=["status", "updated_at"])
        record_audit(
            request=request,
            action="purchase_order",
            company=order.company,
            branch=order.branch,
            model_name="PurchaseOrder",
            object_id=order.pk,
            reason=f"Bon {order.reference} commandé au fournisseur {order.supplier.name}",
        )
        return Response(self.get_serializer(order).data)

    @action(detail=True, methods=["get"], url_path="document", required_permissions=pc.PURCHASE_MANAGE)
    def document(self, request, pk=None):
        """Pièce imprimable du bon de commande : en-têtes, lignes, totaux, conditions et signatures."""
        from sales.receipts import shop_timezone

        can_cost = has_permission_code(request.user, pc.PRODUCT_COST)
        order = self.get_object()
        company = order.company
        branch = order.branch
        supplier = order.supplier
        lines = []
        for line in order.lines.select_related("variant__product").all():
            product_name = line.variant.product.name
            variant_name = (line.variant.name or "").strip()
            name = (
                f"{product_name} · {variant_name}"
                if variant_name and variant_name.lower() not in ("standard", "par défaut", "defaut")
                else product_name
            )
            lines.append(
                {
                    "variant": line.variant_id,
                    "name": name,
                    "sku": line.variant.sku,
                    "quantity": str(line.quantity),
                    "received_quantity": str(line.received_quantity),
                    "unit_cost": str(line.unit_landed_cost) if can_cost else None,
                    "discount_percent": str(line.discount_percent),
                    "line_total": str(line.amount) if can_cost else None,
                }
            )
        return Response(
            {
                "kind": "purchase_order",
                "reference": order.reference,
                "status": order.status,
                "status_label": order.get_status_display(),
                "date": order.order_date.isoformat(),
                "expected_date": order.expected_date.isoformat() if order.expected_date else None,
                "created_at": order.created_at.isoformat(),
                "timezone": shop_timezone(order),
                "company": company.name,
                "company_legal_name": company.legal_name,
                "company_address": company.address,
                "company_city": company.city,
                "company_phone": company.phone,
                "company_email": company.email,
                "company_tax_id": company.tax_id,
                "company_logo": company.logo,
                "branch": branch.name,
                "branch_code": branch.code,
                "branch_address": branch.address,
                "branch_city": branch.city,
                "branch_phone": branch.phone,
                "supplier": supplier.name,
                "supplier_code": supplier.code,
                "supplier_contact": supplier.contact,
                "supplier_phone": supplier.phone,
                "supplier_email": supplier.email,
                "supplier_address": supplier.address,
                "payment_terms": supplier.payment_terms,
                "prepared_by": order.created_by.full_name if order.created_by_id and order.created_by else "",
                "lines": lines,
                "subtotal": str(order.subtotal) if can_cost else None,
                "tax_total": str(order.tax_total) if can_cost else None,
                "total": str(order.total) if can_cost else None,
                "notes": order.notes,
                "supplier_invoice_number": order.supplier_invoice_number,
            }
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


class RequisitionView(APIView):
    """Réquisition des produits sur une branche : ventes de la période, stock, couverture et suggestion."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": [pc.PURCHASE_MANAGE, pc.REPORT_VIEW]}
    scope_by = "company"

    def get(self, request):
        branch = resolve_active_branch(request)
        if branch is None:
            raise BusinessRuleViolation("Sélectionnez une branche pour établir la réquisition.")
        if not branch.is_active:
            raise BusinessRuleViolation("Cette branche est inactive.")
        return Response(
            build_requisition(
                branch,
                request.query_params,
                can_quantity=has_permission_code(request.user, pc.STOCK_QUANTITY),
                can_cost=has_permission_code(request.user, pc.PRODUCT_COST),
            )
        )


class StockRequestView(APIView):
    """Demandes « produit demandé mais en rupture » saisies au comptoir : elles alimentent la réquisition."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": [pc.PURCHASE_MANAGE, pc.REPORT_VIEW], "POST": [pc.SALE_CREATE, pc.PURCHASE_MANAGE]}
    scope_by = "company"

    @staticmethod
    def _resolve_branch(request):
        branch = resolve_active_branch(request)
        if branch is None:
            raise BusinessRuleViolation("Sélectionnez une branche pour gérer les demandes de rupture.")
        if not branch.is_active:
            raise BusinessRuleViolation("Cette branche est inactive.")
        return branch

    @staticmethod
    def _row(row):
        variant = row.variant
        product_name = variant.product.name
        variant_name = (variant.name or "").strip()
        name = (
            f"{product_name} · {variant_name}"
            if variant_name and variant_name.lower() not in ("standard", "par défaut", "defaut")
            else product_name
        )
        return {
            "id": row.pk,
            "variant": variant.pk,
            "sku": variant.sku,
            "name": name,
            "quantity": str(row.quantity),
            "note": row.note,
            "status": row.status,
            "requested_by_name": row.requested_by_name,
            "created_at": row.created_at.isoformat(),
        }

    def get(self, request):
        branch = self._resolve_branch(request)
        rows = (
            StockRequest.objects.filter(branch=branch, status=StockRequest.Status.OPEN)
            .select_related("variant__product")
            .order_by("-created_at", "-id")
        )
        return Response({"count": len(rows), "results": [self._row(row) for row in rows]})

    def post(self, request):
        branch = self._resolve_branch(request)
        try:
            variant_id = int(request.data.get("variant"))
        except (TypeError, ValueError):
            raise BusinessRuleViolation("Produit inconnu pour la demande de rupture.")
        variant = (
            ProductVariant.objects.select_related("product")
            .filter(pk=variant_id, product__company=branch.company)
            .first()
        )
        if variant is None:
            raise BusinessRuleViolation("Ce produit n’appartient pas à l’entreprise de la branche.")
        try:
            quantity = Decimal(str(request.data.get("quantity") or "1"))
        except (InvalidOperation, ValueError):
            raise BusinessRuleViolation("Quantité demandée invalide.")
        if quantity <= 0 or quantity > Decimal("100000"):
            raise BusinessRuleViolation("La quantité demandée doit être comprise entre 1 et 100 000.")
        quantity = quantity.quantize(Decimal("0.001"))
        note = str(request.data.get("note") or "").strip()[:255]
        created = False
        with transaction.atomic():
            existing = (
                StockRequest.objects.select_for_update()
                .filter(branch=branch, variant=variant, status=StockRequest.Status.OPEN)
                .first()
            )
            if existing is not None:
                existing.quantity = existing.quantity + quantity
                if note:
                    existing.note = (f"{existing.note} · {note}" if existing.note else note)[:255]
                existing.save(update_fields=["quantity", "note", "updated_at"])
                row = existing
            else:
                actor_name = (request.user.full_name or request.user.login_identifier or "").strip()[:150]
                row = StockRequest.objects.create(
                    company=branch.company,
                    branch=branch,
                    variant=variant,
                    quantity=quantity,
                    note=note,
                    requested_by=request.user,
                    requested_by_name=actor_name,
                )
                created = True
        record_audit(
            action="create" if created else "update",
            request=request,
            user=request.user,
            company=branch.company,
            branch=branch,
            model_name="StockRequest",
            object_id=row.pk,
            reason=f"Rupture signalée : {variant.sku} × {quantity}",
        )
        return Response(self._row(row), status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
