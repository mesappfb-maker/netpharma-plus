from django.contrib import admin

from transfers.models import StockTransfer, StockTransferLine


class StockTransferLineInline(admin.TabularInline):
    model = StockTransferLine
    extra = 0
    autocomplete_fields = ["variant"]
    readonly_fields = ["received_quantity"]


@admin.register(StockTransfer)
class StockTransferAdmin(admin.ModelAdmin):
    list_display = ["reference", "company", "source_branch", "target_branch", "status", "created_at"]
    list_filter = ["company", "status", "source_branch", "target_branch"]
    search_fields = ["reference", "source_branch__name", "target_branch__name"]
    autocomplete_fields = ["source_branch", "target_branch"]
    date_hierarchy = "created_at"
    inlines = [StockTransferLineInline]
