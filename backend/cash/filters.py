"""Filtres caisse : séances par branche/statut/période, mouvements, dépenses."""

import django_filters as filters

from cash.models import CashMovement, CashSession, Expense


class CashSessionFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    register = filters.NumberFilter(field_name="register_id")
    date_from = filters.DateFilter(field_name="opened_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="opened_at", lookup_expr="date__lte")

    class Meta:
        model = CashSession
        fields = ["branch", "register", "status"]


class CashMovementFilter(filters.FilterSet):
    session = filters.NumberFilter(field_name="session_id")
    branch = filters.NumberFilter(field_name="branch_id")
    kind = filters.CharFilter(field_name="kind")
    reference_type = filters.CharFilter(field_name="reference_type")

    class Meta:
        model = CashMovement
        fields = ["session", "branch", "kind", "reference_type"]


class ExpenseFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    category = filters.CharFilter(field_name="category", lookup_expr="iexact")
    payment_method = filters.CharFilter(field_name="payment_method")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="date__lte")

    class Meta:
        model = Expense
        fields = ["branch", "category", "payment_method"]
