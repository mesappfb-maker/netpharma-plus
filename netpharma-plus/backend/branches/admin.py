from django.contrib import admin

from branches.models import Branch


@admin.register(Branch)
class BranchAdmin(admin.ModelAdmin):
    list_display = ["name", "code", "company", "is_main", "is_active", "city", "manager"]
    list_filter = ["company", "is_active", "is_main", "business_type"]
    search_fields = ["name", "code", "city", "address"]
    autocomplete_fields = ["manager"]
    readonly_fields = ["created_at", "updated_at"]
