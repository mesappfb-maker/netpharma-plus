from django.contrib import admin

from companies.models import Company


@admin.register(Company)
class CompanyAdmin(admin.ModelAdmin):
    list_display = ["name", "city", "country", "business_type", "base_currency", "status", "max_branches"]
    list_filter = ["status", "business_type", "country", "base_currency"]
    search_fields = ["name", "legal_name", "tax_id", "city"]
    readonly_fields = ["created_at", "updated_at", "archived_at"]
