from django.contrib import admin

from inventory.models import Lot, Stock, StockMovement


@admin.register(Stock)
class StockAdmin(admin.ModelAdmin):
    list_display = ["variant", "branch", "quantity", "reserved", "min_qty", "last_movement_at"]
    list_filter = ["branch", "company"]
    search_fields = ["variant__sku", "variant__barcode", "variant__product__name"]
    readonly_fields = ["created_at", "updated_at", "last_movement_at"]


@admin.register(StockMovement)
class StockMovementAdmin(admin.ModelAdmin):
    list_display = ["created_at", "branch", "variant", "movement_type", "quantity", "balance_after", "reason"]
    list_filter = ["movement_type", "branch", "company"]
    search_fields = ["variant__sku", "reason", "reference_id"]
    date_hierarchy = "created_at"
    readonly_fields = [f.name for f in StockMovement._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(Lot)
class LotAdmin(admin.ModelAdmin):
    list_display = ["code", "variant", "branch", "expiry_date", "quantity"]
    list_filter = ["branch", "company"]
    search_fields = ["code", "variant__sku"]
