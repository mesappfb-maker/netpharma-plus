import unicodedata

from rest_framework import serializers

from companies.models import Company
from core.models import TaxTemplate


class CompanySerializer(serializers.ModelSerializer):
    branch_count = serializers.IntegerField(read_only=True)
    business_type_label = serializers.CharField(source="get_business_type_display", read_only=True)
    # Le logo est un chemin /media/... depuis que le port du serveur local ne doit plus être figé
    # dans la base. Un URLField refuserait ce chemin relatif lors d'un simple enregistrement de
    # la fiche entreprise ; on accepte donc aussi le chemin interne, jamais une URL exotique.
    logo = serializers.CharField(required=False, allow_blank=True, max_length=200)
    website = serializers.CharField(required=False, allow_blank=True, max_length=300)
    invoice_initials = serializers.CharField(required=False, allow_blank=True)

    class Meta:
        model = Company
        fields = [
            "id",
            "name",
            "legal_name",
            "email",
            "phone",
            "address",
            "city",
            "country",
            "tax_id",
            "logo",
            "website",
            "invoice_initials",
            "tax_enabled",
            "base_currency",
            "timezone",
            "business_type",
            "business_type_label",
            "enabled_modules",
            "max_branches",
            "status",
            "branch_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at", "status"]

    def validate_name(self, value):
        value = value.strip()
        qs = Company.objects.filter(name__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Une entreprise porte déjà ce nom.")
        return value

    def validate_invoice_initials(self, value):
        normalized = unicodedata.normalize("NFKD", value or "")
        letters = "".join(ch for ch in normalized.upper() if "A" <= ch <= "Z")
        if value.strip() and not letters:
            raise serializers.ValidationError("Indiquez 1 à 4 lettres pour les initiales de la facture.")
        if len(letters) > 4:
            raise serializers.ValidationError("4 lettres au maximum pour les initiales de la facture.")
        return letters

    def validate_logo(self, value):
        value = value.strip()
        if not value:
            return ""
        if value.startswith("/media/") or value.lower().startswith(("http://", "https://")):
            return value
        raise serializers.ValidationError("Le logo doit être une image importée depuis l'application.")

    def validate_website(self, value):
        value = (value or "").strip()
        if not value:
            return ""
        if not value.lower().startswith(("http://", "https://")):
            value = f"https://{value}"
        from django.core.validators import URLValidator

        try:
            URLValidator(schemes=["http", "https"])(value)
        except Exception as exc:  # noqa: BLE001
            raise serializers.ValidationError(
                "Adresse du site invalide : indiquez par exemple https://pharmacie.cd."
            ) from exc
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["branch_count"] = getattr(instance, "branch_count", None) or instance.branches.count()
        return data


class TaxTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = TaxTemplate
        fields = [
            "id",
            "company",
            "name",
            "code",
            "kind",
            "rate",
            "is_default",
            "is_active",
            "created_at",
            "updated_at",
        ]

    def validate_rate(self, value):
        if value < 0 or value > 100:
            raise serializers.ValidationError("Le taux doit être compris entre 0 et 100.")
        return value
