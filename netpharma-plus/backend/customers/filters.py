"""Filtres clients : recherche, dettes impayées et journaux de crédit/fidélité."""

import django_filters as filters

from customers.models import CreditMovement, Customer, LoyaltyEntry


class CustomerFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    branch = filters.NumberFilter(method="filter_branch")
    debtor = filters.BooleanFilter(method="filter_debtor")
    has_points = filters.BooleanFilter(method="filter_has_points")

    class Meta:
        model = Customer
        fields = ["company", "status", "customer_type", "city", "currency"]

    def filter_branch(self, queryset, name, value):
        return queryset.filter(credit_movements__branch_id=value).distinct()

    def filter_debtor(self, queryset, name, value):
        return queryset.filter(credit_balance__gt=0) if value else queryset.filter(credit_balance=0)

    def filter_has_points(self, queryset, name, value):
        return queryset.filter(loyalty_points__gt=0) if value else queryset.filter(loyalty_points=0)


class CreditMovementFilter(filters.FilterSet):
    customer = filters.NumberFilter(field_name="customer_id")
    company = filters.NumberFilter(field_name="company_id")
    branch = filters.NumberFilter(field_name="branch_id")
    direction = filters.CharFilter(field_name="direction")
    reference_type = filters.CharFilter(field_name="reference_type")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="date__lte")

    class Meta:
        model = CreditMovement
        fields = ["customer", "company", "branch", "direction", "reference_type"]


class LoyaltyEntryFilter(filters.FilterSet):
    customer = filters.NumberFilter(field_name="customer_id")
    company = filters.NumberFilter(field_name="company_id")
    branch = filters.NumberFilter(field_name="branch_id")
    accrual = filters.CharFilter(field_name="accrual")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="date__lte")

    class Meta:
        model = LoyaltyEntry
        fields = ["customer", "company", "branch", "accrual"]
