"""Administration des clients, crédits et fidélité."""

from django.contrib import admin

from customers.models import CreditMovement, Customer, LoyaltyEntry


@admin.register(Customer)
class CustomerAdmin(admin.ModelAdmin):
    list_display = ("code", "name", "phone", "city", "credit_balance", "credit_limit", "loyalty_points", "status")
    list_filter = ("status", "customer_type", "company")
    search_fields = ("name", "phone", "email", "code", "city", "tax_id")
    readonly_fields = ("credit_balance", "loyalty_points", "total_spent", "last_purchase_at", "code")
    date_hierarchy = "created_at"


@admin.register(CreditMovement)
class CreditMovementAdmin(admin.ModelAdmin):
    list_display = ("created_at", "customer", "direction", "amount", "balance_after", "branch", "created_by")
    list_filter = ("direction", "company")
    search_fields = ("customer__name", "reason", "reference_id")
    date_hierarchy = "created_at"

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(LoyaltyEntry)
class LoyaltyEntryAdmin(admin.ModelAdmin):
    list_display = ("created_at", "customer", "accrual", "points", "balance_after", "branch")
    list_filter = ("accrual", "company")
    search_fields = ("customer__name", "reason")
    date_hierarchy = "created_at"

    def has_delete_permission(self, request, obj=None):
        return False
