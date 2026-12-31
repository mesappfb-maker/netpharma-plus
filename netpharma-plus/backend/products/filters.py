import django_filters as filters
from django.db.models import F, Q

from inventory.models import Stock
from products.models import Category, Product, ProductAttribute, ProductVariant
from products.services import margin_range_filter


class CategoryFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    parent = filters.NumberFilter(field_name="parent_id")
    root_only = filters.BooleanFilter(method="filter_root_only")

    class Meta:
        model = Category
        fields = ["company", "parent", "status"]

    def filter_root_only(self, queryset, name, value):
        return queryset.filter(parent__isnull=value)


class ProductFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    category = filters.NumberFilter(field_name="category_id")
    categories = filters.CharFilter(method="filter_categories")
    variant_id = filters.NumberFilter(method="filter_variant_id")
    low_stock_branch = filters.NumberFilter(method="filter_low_stock")
    out_of_stock_branch = filters.NumberFilter(method="filter_out_of_stock")
    search = filters.CharFilter(method="filter_search")
    margin_min = filters.NumberFilter(method="filter_margin_min")
    margin_max = filters.NumberFilter(method="filter_margin_max")

    class Meta:
        model = Product
        fields = ["company", "category", "type", "status", "brand", "track_stock", "has_lots", "tax", "base_unit"]

    def filter_categories(self, queryset, name, value):
        ids = [int(pk) for pk in str(value).split(",") if pk.strip().isdigit()]
        return queryset.filter(category_id__in=ids) if ids else queryset

    def filter_variant_id(self, queryset, name, value):
        return queryset.filter(variants__id=value)

    def _branch_stocks(self, branch_id):
        return Stock.objects.filter(branch_id=branch_id)

    def filter_low_stock(self, queryset, name, value):
        low = set(
            self._branch_stocks(value)
            .filter(quantity__lte=F("min_qty"), min_qty__gt=0)
            .values_list("variant_id", flat=True)
        )
        low |= set(
            self._branch_stocks(value)
            .filter(quantity__lte=F("variant__min_stock"), variant__min_stock__gt=0)
            .values_list("variant_id", flat=True)
        )
        return queryset.filter(variants__id__in=low).distinct() if low else queryset.none()

    def filter_out_of_stock(self, queryset, name, value):
        empty = set(
            self._branch_stocks(value).filter(quantity__lte=0).values_list("variant_id", flat=True)
        )
        return queryset.filter(variants__id__in=empty).distinct() if empty else queryset.none()

    def filter_search(self, queryset, name, value):
        return queryset.filter(
            Q(name__icontains=value) | Q(brand__icontains=value) | Q(variants__sku__icontains=value)
        ).distinct()

    def filter_margin_min(self, queryset, name, value):
        return margin_range_filter(queryset, margin_min=value)

    def filter_margin_max(self, queryset, name, value):
        return margin_range_filter(queryset, margin_max=value)


class VariantFilter(filters.FilterSet):
    company = filters.NumberFilter(field_name="company_id")
    product = filters.NumberFilter(field_name="product_id")
    barcode = filters.CharFilter(field_name="barcode", lookup_expr="iexact")
    sku = filters.CharFilter(field_name="sku", lookup_expr="iexact")
    branch = filters.NumberFilter(method="filter_branch")
    in_stock = filters.BooleanFilter(method="filter_in_stock")

    class Meta:
        model = ProductVariant
        fields = ["company", "product", "status", "barcode", "sku"]

    def filter_branch(self, queryset, name, value):
        return queryset.filter(stocks__branch_id=value)

    def filter_in_stock(self, queryset, name, value):
        if value is None:
            return queryset
        branch = self.request.query_params.get("branch")
        qs = Stock.objects.filter(quantity__gt=0)
        if branch:
            qs = qs.filter(branch_id=branch)
        variant_ids = qs.values_list("variant_id", flat=True)
        return queryset.filter(id__in=list(variant_ids)) if value else queryset.exclude(id__in=list(variant_ids))


class ProductAttributeFilter(filters.FilterSet):
    class Meta:
        model = ProductAttribute
        fields = ["company", "is_active"]
