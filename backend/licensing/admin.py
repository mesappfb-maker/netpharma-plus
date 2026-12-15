from django.contrib import admin
from django.utils import timezone

from licensing.models import Activation, License


@admin.register(License)
class LicenseAdmin(admin.ModelAdmin):
    list_display = ["key", "company", "label", "status", "expires_at", "max_devices", "seats_used", "created_at"]
    list_filter = ["status", "company"]
    search_fields = ["key", "company__name", "label"]
    readonly_fields = ["key", "created_at", "updated_at", "archived_at"]
    actions = ["suspendre", "reactiver", "revoquer"]

    @admin.action(description="Suspendre les licences sélectionnées")
    def suspendre(self, request, queryset):
        queryset.update(status=License.Status.INACTIVE)

    @admin.action(description="Réactiver les licences sélectionnées")
    def reactiver(self, request, queryset):
        queryset.update(status=License.Status.ACTIVE)

    @admin.action(description="Révoquer les licences sélectionnées")
    def revoquer(self, request, queryset):
        for license_obj in queryset:
            license_obj.archive()


@admin.register(Activation)
class ActivationAdmin(admin.ModelAdmin):
    list_display = ["license", "device_name", "fingerprint", "last_seen_at", "deactivated_at", "created_at"]
    list_filter = ["deactivated_at", "license"]
    search_fields = ["fingerprint", "device_name", "license__key"]
    readonly_fields = ["license", "fingerprint", "last_seen_at", "last_ip", "created_at", "updated_at"]
    actions = ["deconnecter"]

    @admin.action(description="Désactiver les postes sélectionnés (libère un siège)")
    def deconnecter(self, request, queryset):
        queryset.update(deactivated_at=timezone.now())
