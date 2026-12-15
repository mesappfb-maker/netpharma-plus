"""Entrées des endpoints d'activation : validation stricte avant toute logique."""

from rest_framework import serializers

from licensing.models import License


class ActivateSerializer(serializers.Serializer):
    key = serializers.CharField(max_length=64, trim_whitespace=True)
    fingerprint = serializers.CharField(max_length=128, min_length=8, trim_whitespace=True)
    device_name = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")

    def validate_key(self, value):
        return value.upper()


class HeartbeatSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=4096, trim_whitespace=True)


class ResumeSerializer(serializers.Serializer):
    """Reprise d'un poste déjà activé : l'empreinte seule, pas la clé de licence."""

    fingerprint = serializers.CharField(max_length=128, min_length=8, trim_whitespace=True)


class LicenseCreateSerializer(serializers.Serializer):
    """Création d'une licence par le générateur de clés (super-admin uniquement)."""

    company = serializers.IntegerField(min_value=1)
    months = serializers.IntegerField(min_value=1, max_value=120, default=12)
    max_devices = serializers.IntegerField(min_value=1, max_value=500, default=1)
    label = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class LicenseSerializer(serializers.ModelSerializer):
    company_name = serializers.CharField(source="company.name", read_only=True)
    seats_used = serializers.ReadOnlyField()

    class Meta:
        model = License
        fields = [
            "id", "key", "company", "company_name", "label", "max_devices", "seats_used",
            "expires_at", "notes", "status", "created_at",
        ]
