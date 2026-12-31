from django.contrib import admin

from products.models import Category, Product, ProductAttribute, ProductAttributeLink, ProductVariant


class VariantInline(admin.TabularInline):
    model = ProductVariant
    extra = 0
    fields = ["name", "sku", "barcode", "price", "cost", "status", "is_default"]


class AttributeLinkInline(admin.TabularInline):
    model = ProductAttributeLink
    extra = 0


@admin.register(Product)
class ProductAdmin(admin.ModelAdmin):
    list_display = ["name", "company", "category", "type", "base_unit", "sale_price", "status"]
    list_filter = ["company", "status", "type", "base_unit", "track_stock", "has_lots"]
    search_fields = ["name", "brand", "variants__sku", "variants__barcode"]
    inlines = [AttributeLinkInline, VariantInline]
    autocomplete_fields = ["category"]


@admin.register(ProductVariant)
class ProductVariantAdmin(admin.ModelAdmin):
    list_display = ["sku", "barcode", "product", "name", "price", "cost", "status"]
    list_filter = ["company", "status"]
    search_fields = ["sku", "barcode", "name", "product__name"]


@admin.register(Category)
class CategoryAdmin(admin.ModelAdmin):
    list_display = ["name", "company", "parent", "sort_order", "status"]
    list_filter = ["company"]
    search_fields = ["name", "code"]
    autocomplete_fields = ["parent"]


@admin.register(ProductAttribute)
class ProductAttributeAdmin(admin.ModelAdmin):
    list_display = ["name", "code", "company", "is_active"]
    list_filter = ["company", "is_active"]
    search_fields = ["name", "code"]
