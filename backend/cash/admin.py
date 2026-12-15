from django.contrib import admin

from cash.models import CashMovement, CashRegister, CashSession, Expense


@admin.register(CashRegister)
class CashRegisterAdmin(admin.ModelAdmin):
    list_display = ["name", "code", "branch", "opening_float", "status"]
    list_filter = ["branch", "status"]
    search_fields = ["name", "code", "device_label"]


@admin.register(CashSession)
class CashSessionAdmin(admin.ModelAdmin):
    list_display = ["register", "branch", "status", "opening_fund", "expected_fund", "difference", "opened_at"]
    list_filter = ["status", "branch"]
    readonly_fields = ["expected_fund", "difference", "closed_at"]


class CashMovementInline(admin.TabularInline):
    model = CashMovement
    extra = 0
    readonly_fields = ["kind", "amount", "balance_after", "reason", "created_at"]


CashSessionAdmin.inlines = [CashMovementInline]


@admin.register(Expense)
class ExpenseAdmin(admin.ModelAdmin):
    list_display = ["label", "amount", "category", "branch", "payment_method", "created_at"]
    list_filter = ["branch", "payment_method", "category"]
    search_fields = ["label", "reason"]
