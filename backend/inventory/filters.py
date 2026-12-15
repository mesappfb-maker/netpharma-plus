import django_filters as filters
from django.db.models import F, Q

from inventory.models import Stock, StockMovement, StockSnapshot


class StockFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    company = filters.NumberFilter(field_name="company_id")
    variant = filters.NumberFilter(field_name="variant_id")
    product = filters.NumberFilter(field_name="variant__product_id")
    category = filters.NumberFilter(field_name="variant__product__category_id")
    low_stock = filters.BooleanFilter(method="filter_low_stock")
    out_of_stock = filters.BooleanFilter(method="filter_out_of_stock")
    search = filters.CharFilter(method="filter_search")

    class Meta:
        model = Stock
        fields = ["branch", "company", "variant", "product", "category"]

    def filter_low_stock(self, queryset, name, value):
        if not value:
            return queryset
        ids = set(
            queryset.filter(quantity__lte=F("min_qty"), min_qty__gt=0).values_list("id", flat=True)
        ) | set(
            queryset.filter(quantity__lte=F("variant__min_stock"), variant__min_stock__gt=0).values_list(
                "id", flat=True
            )
        )
        return queryset.filter(id__in=ids)

    def filter_out_of_stock(self, queryset, name, value):
        if not value:
            return queryset
        return queryset.filter(quantity__lte=0)

    def filter_search(self, queryset, name, value):
        return queryset.filter(
            Q(variant__sku__icontains=value)
            | Q(variant__barcode__icontains=value)
            | Q(variant__product__name__icontains=value)
        )


class MovementFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    company = filters.NumberFilter(field_name="company_id")
    variant = filters.NumberFilter(field_name="variant_id")
    product = filters.NumberFilter(field_name="variant__product_id")
    movement_type = filters.CharFilter(field_name="movement_type")
    created_by = filters.NumberFilter(field_name="created_by_id")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="lte")
    positive = filters.BooleanFilter(method="filter_sign")

    class Meta:
        model = StockMovement
        fields = ["branch", "company", "variant", "product", "movement_type", "created_by"]

    def filter_sign(self, queryset, name, value):
        return queryset.filter(quantity__gt=0) if value else queryset.filter(quantity__lt=0)


class SnapshotFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    company = filters.NumberFilter(field_name="company_id")
    period = filters.CharFilter(field_name="period")
    period_from = filters.CharFilter(field_name="period", lookup_expr="gte")
    period_to = filters.CharFilter(field_name="period", lookup_expr="lte")

    class Meta:
        model = StockSnapshot
        fields = ["branch", "company", "period"]
