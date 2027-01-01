from django.utils import timezone
from rest_framework import serializers

from companies.models import BUSINESS_TYPE_CHOICES
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids
from core.models import Currency, ExchangeRate, FiscalProfile, Notification, SystemSetting


class CurrencySerializer(serializers.ModelSerializer):
    class Meta:
        model = Currency
        fields = ["id", "code", "name", "symbol", "decimal_places", "is_active"]

    def validate_code(self, value):
        code = value.upper().strip()
        qs = Currency.objects.filter(code=code)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Cette devise existe déjà.")
        return code


class ExchangeRateSerializer(serializers.ModelSerializer):
    from_code = serializers.CharField(source="from_currency.code", read_only=True)
    to_code = serializers.CharField(source="to_currency.code", read_only=True)

    class Meta:
        model = ExchangeRate
        fields = [
            "id",
            "from_currency",
            "from_code",
            "to_currency",
            "to_code",
            "rate",
            "effective_at",
            "is_active",
            "created_at",
        ]

    def validate(self, attrs):
        # En PATCH partiel, les devises absentes du payload reprennent celles de l'instance.
        from_currency = attrs.get("from_currency", getattr(self.instance, "from_currency", None) if self.instance else None)
        to_currency = attrs.get("to_currency", getattr(self.instance, "to_currency", None) if self.instance else None)
        if from_currency and to_currency and from_currency == to_currency:
            raise serializers.ValidationError("Les deux devises doivent être différentes.")
        return attrs


class SystemSettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = SystemSetting
        fields = ["id", "key", "value", "company", "branch", "description", "updated_at"]
        read_only_fields = ["updated_at"]

    def validate_key(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("La clé est obligatoire.")
        return value

    def validate(self, attrs):
        instance = self.instance
        key = attrs.get("key") or (instance and instance.key)
        company = attrs.get("company", instance.company if instance else None)
        branch = attrs.get("branch", instance.branch if instance else None)
        qs = SystemSetting.objects.filter(key=key, company=company, branch=branch)
        if instance:
            qs = qs.exclude(pk=instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Ce paramètre existe déjà pour ce périmètre.")
        if branch and company and branch.company_id != company.id:
            raise serializers.ValidationError("La branche n'appartient pas à cette entreprise.")
        request = self.context.get("request")
        actor = getattr(request, "user", None)
        if actor is not None and actor.is_authenticated and not actor.is_super_admin:
            # Un réglage global (ni branche ni entreprise) est réservé au super-administrateur ;
            # un réglage d'entreprise ou de branche doit rester dans le périmètre du compte.
            if branch is not None:
                if branch.id not in get_allowed_branch_ids(actor):
                    raise serializers.ValidationError({"branch": "Cette branche est hors de votre périmètre."})
            elif company is not None:
                if company.id not in get_allowed_company_ids(actor):
                    raise serializers.ValidationError({"company": "Cette entreprise est hors de votre périmètre."})
            else:
                raise serializers.ValidationError(
                    {"company": "Un réglage global est réservé au super-administrateur."}
                )
            if company is not None and company.id not in get_allowed_company_ids(actor):
                raise serializers.ValidationError({"company": "Cette entreprise est hors de votre périmètre."})
        return attrs


class SetupSerializer(serializers.Serializer):
    """Champs de l'assistant « Première configuration » : rien de tout cela n'est démonstratif."""

    company = serializers.CharField(max_length=200)
    business_type = serializers.ChoiceField(
        choices=[code for code, _label in BUSINESS_TYPE_CHOICES],
        default="general",
    )
    email = serializers.EmailField()
    owner_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    password = serializers.CharField(max_length=128, required=False, allow_blank=True, write_only=True)
    pin = serializers.RegexField(
        r"^\d{6,8}$",
        error_messages={"invalid": "Le code PIN de caisse doit contenir entre 6 et 8 chiffres."},
    )
    city = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")
    country = serializers.CharField(max_length=120, required=False, allow_blank=True, default="")
    currency_code = serializers.CharField(max_length=3, required=False, default="CDF")
    devices = serializers.IntegerField(min_value=1, max_value=50, required=False, default=1)
    months = serializers.IntegerField(min_value=1, max_value=60, required=False, default=12)
    license_key = serializers.CharField(max_length=2048, required=False, allow_blank=True, default="")

    def validate_password(self, value: str) -> str:
        if value and len(value) < 10:
            raise serializers.ValidationError("10 caractères minimum.")
        return value


class JournalEntrySerializer(serializers.Serializer):
    """Une écriture en attente, telle que la caisse la confie au journal disque du serveur."""

    dedupe_key = serializers.RegexField(r"^[A-Za-z0-9_-]{8,64}$")
    method = serializers.ChoiceField(choices=["POST"], required=False, default="POST")
    # Un chemin interne uniquement : l'écriture sera rejouée par une autre caisse. Une URL
    # absolue, un `..` ou un caractère de contrôle en ferait un vecteur, pas une file d'attente.
    path = serializers.RegexField(r"^/[A-Za-z0-9][A-Za-z0-9/_-]*$", max_length=200)
    label = serializers.CharField(required=False, allow_blank=True, default="", max_length=120)
    branch_id = serializers.IntegerField(required=False, allow_null=True)
    queued_at = serializers.CharField(required=False, allow_blank=True, default="")
    body = serializers.JSONField()


class NotificationSerializer(serializers.ModelSerializer):
    branch_name = serializers.CharField(source="branch.name", read_only=True, default="")
    author_name = serializers.CharField(source="author.full_name", read_only=True, default="")
    level_label = serializers.CharField(source="get_level_display", read_only=True)
    is_read = serializers.SerializerMethodField()

    class Meta:
        model = Notification
        fields = [
            "id",
            "company",
            "branch",
            "branch_name",
            "author",
            "author_name",
            "title",
            "message",
            "level",
            "level_label",
            "expires_at",
            "is_active",
            "is_read",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "company",
            "branch_name",
            "author",
            "author_name",
            "level_label",
            "is_read",
            "created_at",
            "updated_at",
        ]

    def validate_title(self, value):
        value = (value or "").strip()
        if not value:
            raise serializers.ValidationError("Le titre est obligatoire.")
        return value

    def validate_message(self, value):
        return (value or "").strip()

    def validate_expires_at(self, value):
        if value is not None and value <= timezone.now():
            raise serializers.ValidationError("La date d'expiration doit être dans le futur.")
        return value

    def get_is_read(self, obj):
        if hasattr(obj, "_is_read"):
            return bool(obj._is_read)
        request = self.context.get("request")
        if request is None or not request.user.is_authenticated:
            return False
        return obj.reads.filter(user=request.user).exists()


class FiscalProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = FiscalProfile
        fields = [
            "id",
            "company",
            "default_tax",
            "tax_included_in_price",
            "invoice_number_prefix",
            "invoice_series",
            "tax_registration",
            "rounding_increment",
            "status",
        ]
