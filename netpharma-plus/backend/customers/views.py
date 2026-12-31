"""API clients : fiche, synthèse, crédit client, remboursements et fidélité."""

from decimal import Decimal

from django.db.models import Count, Sum
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from audit.models import AuditAction
from audit.services import record_audit
from core import permission_codes as pc
from core.branch_scope import resolve_active_branch
from core.csv_views import CompanyCsvImportView
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess
from customers import services
from customers.csv_import import import_customers
from customers.filters import CreditMovementFilter, CustomerFilter, LoyaltyEntryFilter
from customers.models import CreditMovement, Customer, LoyaltyEntry
from customers.serializers import (
    CreditInputSerializer,
    CreditMovementSerializer,
    CustomerSerializer,
    LoyaltyEntrySerializer,
    LoyaltyInputSerializer,
    RepaymentInputSerializer,
)


def _sales_stats(customer):
    """Ventes du client. L'app sales peut être absente d'un déploiement partiel : on dégrade sans casser."""
    try:
        from sales.models import Sale
    except ImportError:
        return None
    row = Sale.objects.filter(customer=customer).exclude(status=Sale.Status.VOIDED).aggregate(
        count=Count("id"), total=Sum("grand_total")
    )
    return {
        "sale_count": row["count"],
        "sale_total": str(row["total"] if row["total"] is not None else Decimal("0")),
    }


class CustomerViewSet(AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = CustomerSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.CUSTOMER_VIEW, "*": pc.CUSTOMER_MANAGE}
    queryset = Customer.objects.select_related("company", "currency", "created_by").order_by("name")
    filterset_class = CustomerFilter
    search_fields = ["name", "phone", "email", "code", "city"]
    ordering_fields = ["name", "code", "created_at", "credit_balance", "credit_limit", "loyalty_points", "total_spent", "last_purchase_at"]
    export_fields = [
        "id", "code", "name", "phone", "email", "city", "customer_type", "credit_limit", "credit_balance",
        "loyalty_points", "total_spent", "last_purchase_at", "status",
    ]
    export_filename = "clients"
    pagination_class = DefaultPagination
    audit_model_label = "Customer"
    scope_field = "company_id"

    def get_active_branch(self):
        if not hasattr(self, "_active_branch"):
            self._active_branch = resolve_active_branch(self.request)
        return self._active_branch

    def _movement_input(self, serializer_class, customer):
        serializer = serializer_class(
            data=self.request.data, context={"request": self.request, "customer": customer}
        )
        serializer.is_valid(raise_exception=True)
        branch = serializer.validated_data.get("branch_object") or self.get_active_branch()
        return serializer.validated_data, branch

    def _movement_response(self, request, movement, reason, customer):
        is_credit = isinstance(movement, CreditMovement)
        record_audit(
            action=AuditAction.UPDATE,
            request=request,
            user=request.user,
            company=customer.company,
            branch=movement.branch,
            model_name=movement.__class__.__name__,
            object_id=movement.pk,
            reason=reason,
            changes={
                "amount": str(movement.amount if is_credit else movement.points),
                "balance_after": str(movement.balance_after),
            },
        )
        payload = (
            CreditMovementSerializer(movement, context={"request": request}).data
            if is_credit
            else LoyaltyEntrySerializer(movement, context={"request": request}).data
        )
        return Response(payload, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=["get"], url_path="debtors")
    def debtors(self, request):
        """Unpaid credits, worst debtors first, with the total still owed."""
        queryset = (
            self.filter_queryset(self.get_queryset())
            .filter(credit_balance__gt=Decimal("0"))
            .order_by("-credit_balance", "name")
        )
        outstanding = queryset.aggregate(total=Sum("credit_balance"))["total"] or Decimal("0")
        page = self.paginate_queryset(queryset)
        serializer = self.get_serializer(page if page is not None else queryset, many=True)
        if page is not None:
            response = self.get_paginated_response(serializer.data)
            response.data["total_outstanding"] = str(outstanding)
            return response
        return Response({"count": queryset.count(), "total_outstanding": str(outstanding),
                         "results": serializer.data})

    @action(detail=True, methods=["get"])
    def summary(self, request, pk=None):
        """Customer card with both ledgers and the credit actually usable."""
        customer = self.get_object()
        movements = customer.credit_movements.order_by("-created_at", "-id")[:20]
        entries = customer.loyalty_entries.order_by("-created_at", "-id")[:20]
        return Response(
            {
                "customer": self.get_serializer(customer).data,
                "available_credit": str(services.available_credit(customer)),
                "credit_movements": CreditMovementSerializer(
                    movements, many=True, context={"request": request}
                ).data,
                "loyalty_entries": LoyaltyEntrySerializer(entries, many=True, context={"request": request}).data,
                "stats": _sales_stats(customer),
            }
        )

    @action(detail=True, methods=["post"], required_permissions=pc.CREDIT_MANAGE)
    def repay(self, request, pk=None):
        """Registers a client payment; the amount can never exceed the debt."""
        from cash.models import CashSession
        from rest_framework.exceptions import ValidationError

        customer = self.get_object()
        data, branch = self._movement_input(RepaymentInputSerializer, customer)
        session = None
        if data.get("session"):
            session = CashSession.objects.filter(pk=data["session"], status=CashSession.Status.OPEN).first()
            if (
                session is None
                or branch is None
                or session.branch_id != branch.id
                or session.company_id != customer.company_id
            ):
                raise ValidationError({"session": "Choisissez une séance de caisse ouverte sur cette branche."})
        movement = services.record_repayment(
            customer,
            data["amount"],
            branch=branch,
            reason=data["reason"],
            created_by=request.user,
            idempotency_key=data.get("idempotency_key") or None,
            payment_method=data.get("payment_method") or "cash",
            session=session,
        )
        return self._movement_response(request, movement, f"Remboursement crédit {customer.name}", customer)

    @action(detail=True, methods=["post"], required_permissions=pc.CREDIT_MANAGE)
    def credit(self, request, pk=None):
        """Debt outside the till (``mode=debt``) or manual balance correction (``mode=adjust``)."""
        customer = self.get_object()
        data, branch = self._movement_input(CreditInputSerializer, customer)
        if data["mode"] == CreditInputSerializer.MODE_ADJUST:
            movement = services.adjust_credit(
                customer, data["amount"], data["reason"], created_by=request.user, branch=branch
            )
        else:
            movement = services.record_debt(
                customer,
                data["amount"],
                branch=branch,
                reason=data.get("reason", ""),
                reference_type=data.get("reference_type") or "Manual",
                reference_id=data.get("reference_id", ""),
                created_by=request.user,
                idempotency_key=data.get("idempotency_key") or None,
            )
        return self._movement_response(request, movement, f"Crédit client {customer.name}", customer)

    @action(detail=True, methods=["post"], required_permissions=pc.LOYALTY_MANAGE)
    def loyalty(self, request, pk=None):
        """Manual points move: positive credits the balance, negative redeems it."""
        customer = self.get_object()
        data, branch = self._movement_input(LoyaltyInputSerializer, customer)
        if data["points"] > 0:
            entry = services.add_points(
                customer, data["points"], reason=data.get("reason", ""), branch=branch, created_by=request.user
            )
        else:
            entry = services.redeem_points(
                customer,
                -data["points"],
                reason=data.get("reason", ""),
                branch=branch,
                created_by=request.user,
            )
        return self._movement_response(request, entry, entry.reason or "Ajustement de fidélité", customer)


class CustomerImportView(CompanyCsvImportView):
    required_permissions = pc.CUSTOMER_MANAGE
    import_func = staticmethod(import_customers)


class CreditMovementViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = CreditMovementSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.CUSTOMER_VIEW}
    queryset = CreditMovement.objects.select_related("customer", "branch", "created_by").order_by(
        "-created_at", "-id"
    )
    filterset_class = CreditMovementFilter
    search_fields = ["reason", "reference_id", "customer__name"]
    ordering_fields = ["created_at", "amount"]
    pagination_class = DefaultPagination
    scope_field = "company_id"


class LoyaltyEntryViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = LoyaltyEntrySerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.CUSTOMER_VIEW}
    queryset = LoyaltyEntry.objects.select_related("customer", "branch", "created_by").order_by(
        "-created_at", "-id"
    )
    filterset_class = LoyaltyEntryFilter
    search_fields = ["reason", "customer__name"]
    ordering_fields = ["created_at", "points"]
    pagination_class = DefaultPagination
    scope_field = "company_id"
