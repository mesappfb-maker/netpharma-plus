from django.contrib import admin

from purchases.models import GoodsReceipt, GoodsReceiptLine, PurchaseOrder, PurchaseOrderLine, Supplier


@admin.register(Supplier)
class SupplierAdmin(admin.ModelAdmin):
    list_display = ["name", "code", "company", "contact", "payment_terms", "status"]
    list_filter = ["company", "status"]
    search_fields = ["name", "code", "contact", "email"]


class PurchaseOrderLineInline(admin.TabularInline):
    model = PurchaseOrderLine
    extra = 0
    autocomplete_fields = ["variant"]
    readonly_fields = ["received_quantity"]


class GoodsReceiptInline(admin.TabularInline):
    model = GoodsReceipt
    extra = 0
    readonly_fields = ["received_at", "received_by"]


@admin.register(PurchaseOrder)
class PurchaseOrderAdmin(admin.ModelAdmin):
    list_display = ["reference", "company", "branch", "supplier", "status", "order_date", "created_by", "total"]
    list_filter = ["company", "status", "branch", "supplier"]
    search_fields = ["reference", "supplier__name"]
    autocomplete_fields = ["branch", "supplier"]
    date_hierarchy = "order_date"
    inlines = [PurchaseOrderLineInline, GoodsReceiptInline]
    readonly_fields = ["subtotal", "tax_total", "total"]


@admin.register(GoodsReceipt)
class GoodsReceiptAdmin(admin.ModelAdmin):
    list_display = ["id", "order", "received_by", "received_at"]
    list_filter = ["received_at"]
    autocomplete_fields = ["order"]


@admin.register(GoodsReceiptLine)
class GoodsReceiptLineAdmin(admin.ModelAdmin):
    list_display = ["receipt", "order_line", "quantity"]
