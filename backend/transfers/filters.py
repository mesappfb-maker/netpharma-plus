"""Filtres des transferts : branche (source ou cible), statut et produit."""

import django_filters as filters
from django.db.models import Q

from transfers.models import StockTransfer


class StockTransferFilter(filters.FilterSet):
    branch = filters.NumberFilter(method="filter_branch")
    source_branch = filters.NumberFilter(field_name="source_branch_id")
    target_branch = filters.NumberFilter(field_name="target_branch_id")
    company = filters.NumberFilter(field_name="company_id")
    product = filters.NumberFilter(method="filter_product")
    variant = filters.NumberFilter(method="filter_variant")

    class Meta:
        model = StockTransfer
        fields = ["status", "company", "reference"]

    def filter_branch(self, queryset, name, value):
        return queryset.filter(Q(source_branch_id=value) | Q(target_branch_id=value))

    def filter_product(self, queryset, name, value):
        return queryset.filter(lines__variant__product_id=value).distinct()

    def filter_variant(self, queryset, name, value):
        return queryset.filter(lines__variant_id=value).distinct()
