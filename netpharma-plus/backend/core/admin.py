from django.contrib import admin

from core.models import AppProfile, Currency, ExchangeRate, FiscalProfile, SystemSetting, TaxTemplate


@admin.register(Currency)
class CurrencyAdmin(admin.ModelAdmin):
    list_display = ["code", "name", "symbol", "decimal_places", "is_active"]
    search_fields = ["code", "name"]


@admin.register(ExchangeRate)
class ExchangeRateAdmin(admin.ModelAdmin):
    list_display = ["from_currency", "to_currency", "rate", "effective_at", "is_active"]
    list_filter = ["from_currency", "to_currency"]
    date_hierarchy = "effective_at"


@admin.register(TaxTemplate)
class TaxTemplateAdmin(admin.ModelAdmin):
    list_display = ["name", "code", "kind", "rate", "company", "is_default", "is_active"]
    list_filter = ["kind", "company", "is_active"]
    search_fields = ["name", "code"]


@admin.register(FiscalProfile)
class FiscalProfileAdmin(admin.ModelAdmin):
    list_display = ["company", "default_tax", "tax_included_in_price", "invoice_number_prefix"]
    autocomplete_fields = ["default_tax", "company"]


@admin.register(SystemSetting)
class SystemSettingAdmin(admin.ModelAdmin):
    list_display = ["key", "company", "branch", "updated_at"]
    search_fields = ["key", "description"]


@admin.register(AppProfile)
class AppProfileAdmin(admin.ModelAdmin):
    list_display = ["label", "key", "business_type", "is_active"]
    list_filter = ["business_type", "is_active"]
