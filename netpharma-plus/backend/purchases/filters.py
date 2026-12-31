"""Filtres achats : fournisseurs et bons de commande."""

import django_filters as filters
from django.db.models import Q

from purchases.models import PurchaseOrder, Supplier


class SupplierFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    is_active = filters.BooleanFilter(method="filter_active")

    class Meta:
        model = Supplier
        fields = ["company", "status", "payment_terms"]

    def filter_active(self, queryset, name, value):
        return queryset.filter(status=Supplier.Status.ACTIVE) if value else queryset.exclude(
            status=Supplier.Status.ACTIVE
        )


class PurchaseOrderFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    branch = filters.NumberFilter(field_name="branch_id")
    supplier = filters.NumberFilter(field_name="supplier_id")
    product = filters.NumberFilter(method="filter_product")
    date_from = filters.DateFilter(field_name="order_date", lookup_expr="gte")
    date_to = filters.DateFilter(field_name="order_date", lookup_expr="lte")

    class Meta:
        model = PurchaseOrder
        fields = ["company", "branch", "supplier", "status", "reference"]

    def filter_product(self, queryset, name, value):
        return queryset.filter(lines__variant__product_id=value).distinct()
