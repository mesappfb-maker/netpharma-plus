from decimal import Decimal

from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.services import record_audit
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, resolve_active_branch
from core.exceptions import BusinessRuleViolation, InsufficientPermissions
from core.mixins import ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code
from inventory import services
from inventory.filters import MovementFilter, SnapshotFilter, StockFilter
from inventory.models import MovementType, Stock, StockMovement, StockSnapshot
from inventory.serializers import (
    BulkAdjustmentSerializer,
    StockAdjustmentSerializer,
    StockMovementSerializer,
    StockSerializer,
    StockSnapshotCreateSerializer,
    StockSnapshotSerializer,
)


class BranchResolveMixin:
    """Resolve the branch a stock operation targets, enforcing the user's perimeter."""

    def branch_or_fail(self, requested_id=None):
        from branches.models import Branch

        if requested_id is None:
            branch = resolve_active_branch(self.request)
            if branch is None:
                raise BusinessRuleViolation(
                    "Sélectionnez une branche active (en-tête X-Branch-Id) ou précisez 'branch'."
                )
            return branch
        if int(requested_id) not in get_allowed_branch_ids(self.request.user):
            raise InsufficientPermissions("Branche hors de votre périmètre.")
        branch = Branch.objects.filter(pk=requested_id, is_active=True).first()
        if branch is None:
            raise BusinessRuleViolation("Branche introuvable ou inactive.")
        return branch

    def variant_for(self, variant_id, branch):
        from products.models import ProductVariant

        variant = ProductVariant.objects.select_related("product").filter(pk=variant_id).first()
        if variant is None:
            raise BusinessRuleViolation(f"Variante {variant_id} introuvable.")
        if variant.company_id != branch.company_id:
            raise InsufficientPermissions("Cette variante n'appartient pas à l'entreprise de la branche.")
        return variant


class StockViewSet(BranchResolveMixin, ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = StockSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.STOCK_VIEW}
    queryset = Stock.objects.select_related("branch", "variant", "variant__product", "company").order_by(
        "branch__name", "variant__sku"
    )
    filterset_class = StockFilter
    search_fields = ["variant__sku", "variant__barcode", "variant__product__name", "branch__name"]
    ordering_fields = ["quantity", "updated_at", "variant__sku"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"

    @action(detail=False, methods=["get"])
    def alerts(self, request):
        if not has_permission_code(request.user, pc.STOCK_QUANTITY):
            raise InsufficientPermissions("Les alertes de stock demandent la permission « stock.quantity ».")
        qs = self.filter_queryset(self.get_queryset())
        branch_id = request.query_params.get("branch")
        if branch_id:
            qs = qs.filter(branch_id=branch_id)
        rows = list(qs)
        return Response(
            {
                "low_stock": self.get_serializer([row for row in rows if row.is_low], many=True).data,
                "out_of_stock": self.get_serializer([row for row in rows if row.quantity <= 0], many=True).data,
            }
        )

    @action(detail=False, methods=["get"])
    def valuation(self, request):
        if not has_permission_code(request.user, pc.STOCK_QUANTITY) or not has_permission_code(
            request.user, pc.PRODUCT_COST
        ):
            raise InsufficientPermissions(
                "La valorisation du stock demande les permissions « stock.quantity » et « product.cost »."
            )
        branch = None
        if request.query_params.get("branch"):
            branch = self.branch_or_fail(request.query_params["branch"])
        return Response(services.valuation(branch=branch))

    @action(detail=False, methods=["post"], required_permissions=pc.STOCK_ADJUST)
    def adjust(self, request):
        """Single or bulk stock adjustment. A written reason is always mandatory."""
        if isinstance(request.data.get("items"), list):
            serializer = BulkAdjustmentSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            items = serializer.validated_data["items"]
            default_branch_id = serializer.validated_data["branch"]
        else:
            serializer = StockAdjustmentSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            items = [serializer.validated_data]
            default_branch_id = serializer.validated_data.get("branch")

        allow_negative = request.user.has_permission_code(pc.STOCK_OUT_OF_STOCK_SALE)
        applied, errors = [], []
        for item in items:
            branch = self.branch_or_fail(item.get("branch") or default_branch_id)
            variant = self.variant_for(item["variant"], branch)
            previous = Stock.objects.filter(branch=branch, variant=variant).first()
            before_quantity = previous.quantity if previous is not None else Decimal("0")
            try:
                movement = self._apply(item, branch, variant, request, allow_negative)
            except services.DuplicateMovement as exc:
                errors.append({"variant": variant.sku, "message": "Mouvement déjà synchronisé."})
                applied.append(_row(exc.movement))
                continue
            except (BusinessRuleViolation, InsufficientPermissions, ValueError) as exc:
                errors.append({"variant": variant.sku, "message": str(exc)})
                continue
            applied.append(_row(movement))
            record_audit(
                request=request,
                action="stock_adjustment",
                company=branch.company,
                branch=branch,
                model_name="Stock",
                object_id=getattr(movement, "id", None),
                reason=item["reason"],
                changes={
                    "mode": item["mode"],
                    "delta": str(getattr(movement, "quantity", "")),
                    "quantity": {
                        "before": str(before_quantity.quantize(Decimal("0.001"))),
                        "after": str(Decimal(movement.balance_after).quantize(Decimal("0.001"))),
                    },
                    "variant": variant.sku,
                },
            )
        if not applied and errors:
            return Response(
                {"error": {"code": "business_rule", "message": "Aucun ajustement appliqué.", "details": errors}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"applied": applied, "errors": errors}, status=status.HTTP_201_CREATED)

    def _apply(self, item, branch, variant, request, allow_negative):
        if item["mode"] == "set":
            movement = services.set_stock(
                branch, variant, item["quantity"], reason=item["reason"], created_by=request.user
            )
            if movement is None:
                stock = Stock.objects.filter(branch=branch, variant=variant).first()
                quantity = stock.quantity if stock else 0
                return _NoMovement(variant=variant, id=None, quantity=0, balance_after=quantity)
            return movement
        return services.apply_movement(
            branch=branch,
            variant=variant,
            quantity=item["quantity"],
            movement_type=MovementType.ADJUSTMENT,
            reason=item["reason"],
            created_by=request.user,
            allow_negative=allow_negative,
            idempotency_key=(item.get("idempotency_key") or None),
        )


class _NoMovement:
    """Returned when an inventory count matches the recorded quantity exactly."""

    def __init__(self, *, variant, id, quantity, balance_after):
        self.variant = variant
        self.id = id
        self.quantity = quantity
        self.balance_after = balance_after


def _row(movement):
    return {
        "variant": movement.variant.sku,
        "movement_id": movement.id,
        "quantity": str(movement.quantity),
        "balance_after": str(movement.balance_after),
    }


class StockMovementViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = StockMovementSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.STOCK_VIEW}
    queryset = StockMovement.objects.select_related("branch", "variant", "variant__product", "created_by").order_by(
        "-created_at"
    )
    filterset_class = MovementFilter
    search_fields = ["variant__sku", "variant__product__name", "reason", "reference_id"]
    ordering_fields = ["created_at", "quantity"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"


class StockSnapshotViewSet(BranchResolveMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    """Monthly stock archives: freeze the current picture, then read it back forever."""

    serializer_class = StockSnapshotSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.STOCK_VIEW, "POST": pc.STOCK_ADJUST}
    queryset = StockSnapshot.objects.select_related("branch", "created_by").order_by("-period", "branch__name")
    filterset_class = SnapshotFilter
    search_fields = ["branch__name", "branch__code", "note"]
    ordering_fields = ["period", "created_at", "cost_value"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        if not has_permission_code(self.request.user, pc.STOCK_QUANTITY):
            return qs.none()
        return qs

    def create(self, request, *args, **kwargs):
        serializer = StockSnapshotCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        branch = self.branch_or_fail(data.get("branch"))
        period = data.get("period") or timezone.localdate().strftime("%Y-%m")
        if StockSnapshot.objects.filter(branch=branch, period=period).exists():
            raise BusinessRuleViolation(f"Le mois {period} est déjà archivé pour {branch.name}.")
        snapshot_data = services.build_snapshot_lines(branch)
        snapshot = StockSnapshot.objects.create(
            company=branch.company,
            branch=branch,
            period=period,
            note=(data.get("note") or "").strip(),
            total_items=snapshot_data["total_items"],
            total_units=snapshot_data["total_units"],
            cost_value=snapshot_data["cost_value"],
            retail_value=snapshot_data["retail_value"],
            lines=snapshot_data["lines"],
            created_by=request.user,
        )
        record_audit(
            request=request,
            action="archive",
            company=branch.company,
            branch=branch,
            model_name="StockSnapshot",
            object_id=snapshot.id,
            reason=f"Archivage du stock {period}",
            changes={
                "period": period,
                "total_items": snapshot.total_items,
                "cost_value": str(snapshot.cost_value),
            },
        )
        return Response(StockSnapshotSerializer(snapshot).data, status=status.HTTP_201_CREATED)


class StockInitialView(BranchResolveMixin, APIView):
    """Opening quantity of a variant in one branch (go-live / migration)."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = pc.STOCK_VALIDATE

    def post(self, request):
        serializer = StockAdjustmentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        branch = self.branch_or_fail(data.get("branch"))
        variant = self.variant_for(data["variant"], branch)
        if services.available_quantity(branch, variant) != 0:
            raise BusinessRuleViolation(
                "Un stock existe déjà pour cette variante: utilisez un ajustement plutôt qu'un stock initial."
            )
        movement = services.initial_stock(
            branch, variant, data["quantity"], created_by=request.user, reason=data["reason"]
        )
        record_audit(
            request=request,
            action="stock_adjustment",
            company=branch.company,
            branch=branch,
            model_name="Stock",
            object_id=movement.id,
            reason="Stock initial",
            changes={"quantity": str(movement.quantity)},
        )
        return Response(StockMovementSerializer(movement).data, status=status.HTTP_201_CREATED)
