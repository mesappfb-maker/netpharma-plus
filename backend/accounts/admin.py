from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin

from accounts.models import LoginLog, PasswordResetRequest, Role, User, UserRole


@admin.register(User)
class UserAdmin(BaseUserAdmin):
    ordering = ["email"]
    list_display = ["email", "full_name", "phone", "is_super_admin", "is_active", "has_pin", "last_login"]
    list_filter = ["is_active", "is_super_admin", "role_assignments__role", "branches"]
    search_fields = ["email", "full_name", "phone", "username"]
    filter_horizontal = ["branches", "user_permissions", "groups"]
    fieldsets = (
        (None, {"fields": ("email", "password")}),
        ("Identité", {"fields": ("username", "full_name", "phone", "job_title", "avatar_url")}),
        ("Rattachement", {"fields": ("branches", "default_branch")}),
        ("Caisse", {"fields": ("pin_hash", "pin_updated_at", "failed_pin_attempts", "pin_locked_until", "pin_lockouts")}),
        ("Préférences", {"fields": ("language", "theme", "must_change_password", "password_changed_at")}),
        ("Statut", {"fields": ("is_active", "is_staff", "is_superuser", "is_super_admin", "deleted_at")}),
        ("Permissions Django", {"fields": ("groups", "user_permissions")}),
    )
    add_fieldsets = (
        (
            None,
            {
                "classes": ("wide",),
                "fields": ("email", "full_name", "username", "password1", "password2", "is_super_admin"),
            },
        ),
    )

    @admin.display(boolean=True)
    def has_pin(self, obj):
        return obj.has_pin


class UserRoleInline(admin.TabularInline):
    model = UserRole
    extra = 0


@admin.register(Role)
class RoleAdmin(admin.ModelAdmin):
    list_display = ["name", "slug", "company", "is_system", "is_active"]
    list_filter = ["is_system", "is_active", "company"]
    search_fields = ["name", "slug"]
    inlines = [UserRoleInline]


@admin.register(LoginLog)
class LoginLogAdmin(admin.ModelAdmin):
    list_display = ["created_at", "identifier", "method", "success", "reason", "ip_address"]
    list_filter = ["method", "success"]
    search_fields = ["identifier", "ip_address"]
    readonly_fields = [f.name for f in LoginLog._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(PasswordResetRequest)
class PasswordResetAdmin(admin.ModelAdmin):
    list_display = ["user", "expires_at", "used_at", "created_at"]
    readonly_fields = ["token_hash", "created_at"]
