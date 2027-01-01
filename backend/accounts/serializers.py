"""Serializers for authentication, users and roles."""

import re
from datetime import timedelta

from django.contrib.auth import authenticate
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils import timezone
from rest_framework import serializers
from rest_framework_simplejwt.tokens import RefreshToken

from accounts.models import (
    DEFAULT_ROLE_PERMISSIONS,
    PIN_MAX_LENGTH,
    PIN_MIN_LENGTH,
    LoginLog,
    PasswordResetRequest,
    Role,
    User,
    UserRole,
    generate_temporary_password,
    is_phone,
    normalize_phone,
)
from audit.services import client_ip, record_audit
from branches.models import Branch
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids


class BranchBriefSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    code = serializers.CharField()
    company = serializers.IntegerField(source="company_id")
    company_name = serializers.CharField(source="company.name")
    company_logo = serializers.CharField(source="company.logo", read_only=True)
    is_main = serializers.BooleanField()
    business_type = serializers.CharField(source="effective_business_type")
    currency_code = serializers.CharField(source="effective_currency.code", read_only=True)
    currency_symbol = serializers.CharField(source="effective_currency.symbol", read_only=True)
    enabled_modules = serializers.SerializerMethodField()

    def get_enabled_modules(self, obj):
        return obj.effective_modules()


class RoleSerializer(serializers.ModelSerializer):
    permission_labels = serializers.SerializerMethodField()

    class Meta:
        model = Role
        fields = [
            "id",
            "name",
            "slug",
            "description",
            "company",
            "permissions",
            "permission_labels",
            "is_system",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["is_system", "created_at", "updated_at"]

    def get_permission_labels(self, obj):
        return obj.permission_labels()

    def validate_permissions(self, value):
        if not isinstance(value, list):
            raise serializers.ValidationError("Liste de codes attendue.")
        unknown = [code for code in value if code not in pc.ALL_PERMISSIONS]
        if unknown:
            raise serializers.ValidationError(f"Codes de permission inconnus: {', '.join(unknown)}.")
        cleaned = sorted(set(value))
        instance = self.instance
        # Un rôle système (hors super_admin verrouillé côté vue) peut être ajusté par le
        # propriétaire ou le gérant après confirmation de son mot de passe ; le socle minimal
        # est de toute façon réécrit par Role.save() via role_permissions().
        if instance is not None and instance.slug == "super_admin":
            raise serializers.ValidationError("Le rôle super-administrateur garde tous les droits.")
        request = self.context.get("request")
        actor = getattr(request, "user", None)
        if actor is not None and actor.is_authenticated and not actor.is_super_admin:
            # Principe de délégation : on ne peut accorder que des droits que l'on détient déjà.
            existing = set(instance.effective_permissions()) if instance is not None else set()
            missing = sorted((set(cleaned) - existing) - set(actor.permission_codes()))
            if missing:
                raise serializers.ValidationError(
                    "Vous ne pouvez pas accorder un droit que vous ne détenez pas : " + ", ".join(missing) + "."
                )
        return cleaned

    def validate_slug(self, value):
        slug = (value or "").strip().lower()
        if not slug:
            raise serializers.ValidationError("Un identifiant de rôle est requis.")
        if self.instance is not None and slug != self.instance.slug:
            raise serializers.ValidationError(
                "L'identifiant d'un rôle n'est plus modifiable : il sert de référence au journal d'audit."
            )
        company_id = self.instance.company_id if self.instance is not None else None
        if self.instance is None:
            raw = self.initial_data.get("company") if isinstance(self.initial_data, dict) else None
            try:
                company_id = int(raw) if raw not in (None, "") else None
            except (TypeError, ValueError):
                company_id = None
        if slug in DEFAULT_ROLE_PERMISSIONS:
            raise serializers.ValidationError(
                "Cet identifiant est réservé à un rôle système de la plateforme."
            )
        qs = Role.objects.filter(slug__iexact=slug)
        qs = qs.filter(company__isnull=True) if company_id is None else qs.filter(company_id=company_id)
        if self.instance is not None:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Un rôle utilise déjà cet identifiant dans cette entreprise.")
        return slug

    def validate(self, attrs):
        attrs = super().validate(attrs)
        actor = self.context["request"].user
        if self.instance is None and not actor.is_super_admin and attrs.get("company") is None:
            raise serializers.ValidationError(
                {
                    "company": "Choisissez votre entreprise : un rôle global est réservé au super-administrateur."
                }
            )
        return attrs

    def validate_company(self, value):
        request = self.context["request"]
        actor = request.user
        if actor.is_super_admin:
            if self.instance is not None and self.instance.company_id != (value.id if value else None):
                raise serializers.ValidationError("Un rôle ne peut pas changer d'entreprise.")
            return value
        if value is None:
            raise serializers.ValidationError(
                "Choisissez votre entreprise : un rôle global est réservé au super-administrateur."
            )
        if value.id not in get_allowed_company_ids(actor):
            raise serializers.ValidationError("Ce rôle doit appartenir à l'une de vos entreprises.")
        if self.instance is not None and self.instance.company_id != value.id:
            raise serializers.ValidationError("Un rôle ne peut pas changer d'entreprise.")
        return value

    def update(self, instance, validated_data):
        if instance.slug == "super_admin" and "permissions" in validated_data:
            raise serializers.ValidationError({"permissions": "Le rôle super-administrateur garde tous les droits."})
        return super().update(instance, validated_data)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Un poste déjà installé a pu écrire la colonne avant le socle incompressible : l'écran des
        # rôles doit afficher les droits réellement accordés, sinon l'admin croit sa caisse bridée.
        if instance.is_system:
            data["permissions"] = instance.effective_permissions()
        return data


class UserRoleSerializer(serializers.ModelSerializer):
    role_name = serializers.CharField(source="role.name", read_only=True)
    role_slug = serializers.CharField(source="role.slug", read_only=True)

    class Meta:
        model = UserRole
        fields = ["id", "role", "role_name", "role_slug"]


class UserSerializer(serializers.ModelSerializer):
    roles = serializers.SerializerMethodField()
    branches = serializers.PrimaryKeyRelatedField(many=True, queryset=Branch.objects.all(), required=False)
    permissions = serializers.SerializerMethodField()
    has_pin = serializers.BooleanField(read_only=True)
    email = serializers.EmailField(required=False, allow_blank=True, allow_null=True)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=20)
    username = serializers.CharField(required=False, allow_blank=True, max_length=48)
    login_identifier = serializers.SerializerMethodField()
    generated_password = None

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "username",
            "login_identifier",
            "full_name",
            "phone",
            "job_title",
            "avatar_url",
            "language",
            "theme",
            "is_active",
            "is_super_admin",
            "is_staff",
            "branches",
            "default_branch",
            "roles",
            "permissions",
            "has_pin",
            "must_change_password",
            "last_login",
            "date_joined",
        ]
        read_only_fields = ["last_login", "date_joined", "is_staff"]

    def get_roles(self, obj):
        return [
            {"id": assignment.role_id, "slug": assignment.role.slug, "name": assignment.role.name}
            for assignment in obj.role_assignments.select_related("role")
        ]

    def get_permissions(self, obj):
        return sorted(obj.permission_codes())

    def get_login_identifier(self, obj):
        return obj.login_identifier

    def validate_email(self, value):
        email = str(value or "").strip().lower()
        if not email:
            return None
        if "@" not in email or "." not in email.split("@")[-1]:
            raise serializers.ValidationError("Format d’adresse e-mail invalide.")
        qs = User.objects.filter(email=email)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Un compte existe déjà avec cette adresse e-mail.")
        return email

    def validate_phone(self, value):
        raw = str(value or "").strip()
        if not raw:
            return ""
        if not is_phone(raw):
            raise serializers.ValidationError("Numéro de téléphone invalide (ex. +243 81 234 5678).")
        phone = normalize_phone(raw)
        qs = User.objects.filter(phone=phone)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Ce numéro de téléphone identifie déjà un compte.")
        return phone

    def validate_username(self, value):
        username = str(value or "").strip()
        if not username:
            return ""
        if not re.fullmatch(r"[A-Za-z0-9._-]{3,48}", username):
            raise serializers.ValidationError(
                "3 à 48 caractères : lettres, chiffres, point, tiret ou souligné, sans espace."
            )
        qs = User.objects.filter(username__iexact=username)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("Ce nom d’utilisateur est déjà pris.")
        return username

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if "email" not in attrs and "phone" not in attrs:
            return attrs
        email = attrs["email"] if "email" in attrs else (self.instance.email if self.instance else None)
        phone = attrs["phone"] if "phone" in attrs else (self.instance.phone if self.instance else None)
        if not email and not phone:
            raise serializers.ValidationError(
                {"phone": "Indiquez au moins une adresse e-mail ou un numéro de téléphone."}
            )
        return attrs

    def validate_branches(self, value):
        request = self.context["request"]
        if request.user.is_super_admin:
            return value
        allowed = set(request.user.branches.values_list("id", flat=True))
        if {branch.id for branch in value} - allowed:
            raise serializers.ValidationError("Vous ne pouvez pas attribuer une branche hors de votre périmètre.")
        return value

    def validate_default_branch(self, value):
        if value is None:
            return value
        raw_branches = self.initial_data.get("branches") if isinstance(self.initial_data, dict) else None
        if raw_branches is not None:
            try:
                branch_ids = {int(branch_id) for branch_id in raw_branches}
            except (TypeError, ValueError):
                branch_ids = set()
            if value.id not in branch_ids:
                raise serializers.ValidationError("La branche par défaut doit faire partie des branches autorisées.")
        elif self.instance is not None and not self.instance.branches.filter(id=value.id).exists():
            raise serializers.ValidationError("La branche par défaut doit faire partie des branches du compte.")
        request = self.context.get("request")
        actor = getattr(request, "user", None)
        if actor is not None and actor.is_authenticated and not actor.is_super_admin:
            if value.id not in get_allowed_branch_ids(actor):
                raise serializers.ValidationError("Cette branche est hors de votre périmètre.")
        return value

    def validate_is_super_admin(self, value):
        request = self.context["request"]
        if request.user.is_super_admin:
            return value
        if self.instance is not None and self.instance.is_super_admin == value:
            return value
        raise serializers.ValidationError(
            "Seul un super-administrateur peut changer le niveau de contrôle d’un compte."
        )

    def _assignable_roles(self, role_ids, target):
        """Renvoie les rôles que la personne demandeuse a le droit d'attribuer."""
        request = self.context["request"]
        cleaned_ids = list(dict.fromkeys(int(role_id) for role_id in role_ids))
        wanted = list(Role.objects.select_related("company").filter(id__in=cleaned_ids))
        if len(wanted) != len(cleaned_ids):
            raise serializers.ValidationError({"roles": "Un ou plusieurs rôles sont inconnus."})
        by_id = {role.id: role for role in wanted}
        inactive = [role for role in wanted if not role.is_active]
        if inactive:
            raise serializers.ValidationError({"roles": f"Le rôle « {inactive[0].name} » est désactivé."})
        if request.user.is_super_admin:
            return [by_id[role_id] for role_id in cleaned_ids]
        companies = get_allowed_company_ids(request.user)
        granted = request.user.permission_codes()
        for role in wanted:
            if role.company_id is not None and role.company_id not in companies:
                raise serializers.ValidationError({"roles": "Ce rôle appartient à une autre entreprise."})
            # Les droits effectifs comptent, pas la seule colonne : un rôle système peut porter un
            # socle plus large que ce qui est stocké en base.
            if role.slug == "super_admin" or not set(role.effective_permissions()) <= granted:
                raise serializers.ValidationError(
                    {"roles": f"Vous ne pouvez pas attribuer le rôle « {role.name} » à {target}."}
                )
        return [by_id[role_id] for role_id in cleaned_ids]

    def _set_roles(self, user, roles):
        wanted = self._assignable_roles(roles, user.full_name or user.login_identifier)
        before = list(user.role_assignments.select_related("role").order_by("role_id"))
        before_ids = sorted(assignment.role_id for assignment in before)
        wanted_ids = sorted(role.id for role in wanted)
        if before_ids == wanted_ids:
            return
        user.role_assignments.exclude(role__in=wanted_ids).delete()
        for role in wanted:
            UserRole.objects.get_or_create(user=user, role=role)
        request = self.context.get("request")
        branch = user.default_branch
        # L'auteur de l'audit est la personne connectée (request.user), jamais le compte modifié.
        record_audit(
            action="role_changed",
            request=request,
            company=branch.company if branch is not None else None,
            branch=branch,
            model_name="User",
            object_id=user.pk,
            reason=f"Rôles de {user.full_name or user.login_identifier}",
            changes={
                "target": {"id": user.pk, "identifier": user.login_identifier, "name": user.full_name},
                "roles": {
                    "before": sorted(assignment.role.slug for assignment in before),
                    "after": sorted(role.slug for role in wanted),
                },
            },
        )

    def create(self, validated_data):
        password = validated_data.pop("password", None) or generate_temporary_password()
        self.generated_password = password
        roles = validated_data.pop("roles", [])
        branches = validated_data.pop("branches", [])
        pin = validated_data.pop("pin", None)
        email = validated_data.pop("email", None) or ""
        validated_data.pop("login_identifier", None)
        user = User.objects.create_user(email, password, **validated_data)
        user.is_staff = user.is_super_admin
        if pin:
            user.set_pin(pin)
        user.save()
        user.branches.set(branches)
        self._set_roles(user, roles)
        return user

    def update(self, instance, validated_data):
        roles = validated_data.pop("roles", None)
        branches = validated_data.pop("branches", None)
        password = validated_data.pop("password", None)
        pin = validated_data.pop("pin", None)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        if password:
            instance.set_password(password)
            # Réinitialisation par un gestionnaire : le mot de passe est temporaire et le
            # titulaire doit le changer à sa prochaine connexion (jamais un « False » silencieux).
            instance.must_change_password = True
            instance.password_changed_at = timezone.now()
            instance.failed_login_attempts = 0
            instance.login_locked_until = None
        if pin:
            instance.set_pin(pin)
        instance.save()
        if branches is not None:
            instance.branches.set(branches)
        if roles is not None:
            self._set_roles(instance, roles)
        return instance


class UserCreateSerializer(UserSerializer):
    password = serializers.CharField(write_only=True, required=False, allow_blank=True)
    pin = serializers.CharField(write_only=True, required=False, allow_blank=True)
    roles = serializers.ListField(child=serializers.IntegerField(), write_only=True)

    class Meta(UserSerializer.Meta):
        fields = UserSerializer.Meta.fields + ["password", "pin", "roles"]

    def validate_password(self, value):
        if value:
            validate_password(value)
        return value

    def validate_pin(self, value):
        if value and not (value.isdigit() and PIN_MIN_LENGTH <= len(value) <= PIN_MAX_LENGTH):
            raise serializers.ValidationError(
                f"Le code PIN de caisse doit contenir entre {PIN_MIN_LENGTH} et {PIN_MAX_LENGTH} chiffres."
            )
        return value

    def validate_roles(self, value):
        if not value:
            raise serializers.ValidationError("Choisissez au moins un rôle : sans rôle, le compte ne peut rien faire.")
        return list(dict.fromkeys(value))


class UserUpdateSerializer(UserSerializer):
    pin = serializers.CharField(write_only=True, required=False, allow_blank=True)
    roles = serializers.ListField(child=serializers.IntegerField(), write_only=True, required=False)

    class Meta(UserSerializer.Meta):
        fields = UserSerializer.Meta.fields + ["pin", "roles"]

    def validate_roles(self, value):
        if not value:
            raise serializers.ValidationError("Choisissez au moins un rôle : sans rôle, le compte ne peut rien faire.")
        return list(dict.fromkeys(value))

    def validate_pin(self, value):
        if value and not (value.isdigit() and PIN_MIN_LENGTH <= len(value) <= PIN_MAX_LENGTH):
            raise serializers.ValidationError(
                f"Le code PIN de caisse doit contenir entre {PIN_MIN_LENGTH} et {PIN_MAX_LENGTH} chiffres."
            )
        return value


class PasswordChangeSerializer(serializers.Serializer):
    old_password = serializers.CharField()
    new_password = serializers.CharField()

    def validate_old_password(self, value):
        user = self.context["request"].user
        if not user.check_password(value):
            raise serializers.ValidationError("Mot de passe actuel incorrect.")
        return value

    def validate_new_password(self, value):
        validate_password(value, self.context["request"].user)
        return value

    def save(self, **kwargs):
        user = self.context["request"].user
        user.set_password(self.validated_data["new_password"])
        user.must_change_password = False
        user.password_changed_at = timezone.now()
        user.failed_login_attempts = 0
        user.login_locked_until = None
        user.save(
            update_fields=[
                "password",
                "must_change_password",
                "password_changed_at",
                "failed_login_attempts",
                "login_locked_until",
            ]
        )
        record_audit(
            action="update",
            request=self.context["request"],
            user=user,
            model_name="User",
            object_id=user.pk,
            reason="Changement de mot de passe",
        )
        return user


class PasswordResetRequestSerializer(serializers.Serializer):
    """Un compte sans e-mail ne peut pas s'auto-réinitialiser : le gérant change le mot de passe."""

    identifier = serializers.CharField(max_length=150)

    def get_reset_token(self):
        user = User.objects.by_identifier(self.validated_data["identifier"])
        if user is None or not user.email:
            return None, None
        raw_token = PasswordResetRequest.generate_token()
        PasswordResetRequest.objects.create(
            user=user,
            token_hash=PasswordResetRequest.hash_token(raw_token),
            expires_at=timezone.now() + timedelta(hours=1),
        )
        return raw_token, user


class PasswordResetConfirmSerializer(serializers.Serializer):
    token = serializers.CharField()
    new_password = serializers.CharField()

    def validate_token(self, value):
        request_obj = PasswordResetRequest.objects.filter(
            token_hash=PasswordResetRequest.hash_token(value)
        ).first()
        if request_obj is None or not request_obj.is_valid():
            raise serializers.ValidationError("Lien de réinitialisation invalide ou expiré.")
        self.reset_request = request_obj
        return value

    def validate_new_password(self, value):
        validate_password(value, self.reset_request.user)
        return value

    def save(self, **kwargs):
        user = self.reset_request.user
        user.set_password(self.validated_data["new_password"])
        user.must_change_password = False
        user.password_changed_at = timezone.now()
        user.failed_login_attempts = 0
        user.login_locked_until = None
        user.save(
            update_fields=[
                "password",
                "must_change_password",
                "password_changed_at",
                "failed_login_attempts",
                "login_locked_until",
            ]
        )
        self.reset_request.used_at = timezone.now()
        self.reset_request.save(update_fields=["used_at"])
        record_audit(
            action="password_reset",
            user=user,
            model_name="User",
            object_id=user.pk,
            reason="Réinitialisation via e-mail",
        )
        return user


class PinPasswordResetSerializer(serializers.Serializer):
    """Le propriétaire qui a oublié son mot de passe le refait avec son code PIN de caisse :
    personne au-dessus de lui ne peut le dépanner, et ce code lui sert déjà à ouvrir la caisse."""

    REFUS = "Identifiant ou code PIN incorrect."

    identifier = serializers.CharField(max_length=150)
    pin = serializers.CharField(write_only=True)
    new_password = serializers.CharField(write_only=True)

    def _log(self, user, identifier, success, reason):
        request = self.context.get("request")
        LoginLog.objects.create(
            user=user,
            identifier=identifier,
            method="pin",
            success=success,
            reason=reason,
            ip_address=client_ip(request),
            user_agent=(request.META.get("HTTP_USER_AGENT", "") if request else "")[:255],
        )

    def validate(self, attrs):
        identifier = str(attrs["identifier"]).strip()
        user = User.objects.by_identifier(identifier)
        if user is None or not user.is_active or not user.is_super_admin or not user.has_pin:
            self._log(user if user is not None and user.is_active else None, identifier, False, "Réinitialisation refusée")
            raise serializers.ValidationError(self.REFUS)
        if user.pin_locked_until and user.pin_locked_until > timezone.now():
            minutes = user.pin_lock_minutes()
            self._log(user, identifier, False, "Compte verrouillé après cinq codes erronés")
            raise serializers.ValidationError(
                f"Compte verrouillé par sécurité après cinq codes erronés. Réessayez dans {minutes} minute(s)."
            )
        if not user.check_pin(attrs["pin"]):
            if user.pin_locked_until and user.pin_locked_until > timezone.now():
                minutes = user.pin_lock_minutes()
                self._log(user, identifier, False, "Compte verrouillé après cinq codes erronés")
                raise serializers.ValidationError(
                    f"Cinq codes erronés d’affilée : ce compte est verrouillé {minutes} minute(s) pour éviter les essais au hasard."
                )
            self._log(user, identifier, False, "Code PIN de réinitialisation incorrect")
            raise serializers.ValidationError(self.REFUS)
        try:
            validate_password(attrs["new_password"], user)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"new_password": list(exc.messages)})
        self.user = user
        self.identifier = identifier
        return attrs

    def save(self, **kwargs):
        user = self.user
        user.set_password(self.validated_data["new_password"])
        user.must_change_password = False
        user.password_changed_at = timezone.now()
        user.failed_login_attempts = 0
        user.login_locked_until = None
        user.save(
            update_fields=[
                "password",
                "must_change_password",
                "password_changed_at",
                "failed_login_attempts",
                "login_locked_until",
            ]
        )
        self._log(user, self.identifier, True, "Réinitialisation du mot de passe par code PIN")
        record_audit(
            action="password_reset",
            request=self.context.get("request"),
            user=user,
            model_name="User",
            object_id=user.pk,
            reason="Réinitialisation par le code PIN du propriétaire",
        )
        return user


class LoginSerializer(serializers.Serializer):
    """Le compte d'un caissier peut n'avoir qu'un téléphone : l'identifiant est e-mail OU téléphone."""

    identifier = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        identifier = str(attrs["identifier"]).strip()
        password = attrs["password"]
        request = self.context.get("request")

        # Le verrou est vérifié avant le mot de passe : même le bon mot de passe est refusé
        # pendant l'attente, sinon cinq essais ratés ne protégeraient rien.
        candidate = User.objects.by_identifier(identifier)
        if candidate is not None and candidate.is_active and candidate.login_is_locked:
            minutes = candidate.login_lock_minutes()
            reason = "Compte verrouillé après plusieurs échecs"
            self._log_failure(request, identifier, reason, user=candidate)
            raise serializers.ValidationError(
                f"Trop de tentatives sur ce compte. Réessayez dans {minutes} minute(s), "
                "ou demandez au gérant de réinitialiser votre mot de passe."
            )

        user = authenticate(request=request, username=identifier, password=password)
        if user is None:
            # Un identifiant inconnu ne crée aucun verrou : il n'y a pas de compte à protéger.
            locked = False
            if candidate is not None and candidate.is_active:
                locked = candidate.register_failed_login()
            if locked and candidate is not None:
                minutes = candidate.login_lock_minutes()
                reason = "Compte verrouillé après plusieurs échecs"
                self._log_failure(request, identifier, reason, user=candidate)
                raise serializers.ValidationError(
                    f"Cinq tentatives erronées d’affilée : ce compte est verrouillé {minutes} minute(s) "
                    "pour éviter les essais au hasard. Le gérant peut aussi le réinitialiser."
                )
            self._log_failure(request, identifier, "Identifiants invalides", user=candidate)
            raise serializers.ValidationError("Identifiants invalides.")
        if not user.is_active:
            self._log_failure(request, identifier, "Compte désactivé", user=user)
            raise serializers.ValidationError("Ce compte est désactivé.")

        user.reset_login_failures()
        attrs["identifier"] = identifier
        self.user = user
        return attrs

    @staticmethod
    def _log_failure(request, identifier, reason, user=None):
        LoginLog.objects.create(
            user=user,
            identifier=identifier,
            method="password",
            success=False,
            reason=reason,
            ip_address=client_ip(request),
            user_agent=(request.META.get("HTTP_USER_AGENT", "") if request else "")[:255],
        )
        record_audit(
            action="login_failed",
            request=request,
            company=None,
            model_name="LoginLog",
            reason=reason,
            changes={"identifier": identifier},
        )

    def issue_tokens(self):
        refresh = RefreshToken.for_user(self.user)
        return {
            "access": str(refresh.access_token),
            "refresh": str(refresh),
        }


class PinLoginSerializer(serializers.Serializer):
    user = serializers.IntegerField()
    pin = serializers.CharField(write_only=True)

    def validate(self, attrs):
        request = self.context.get("request")
        user = User.objects.filter(id=attrs["user"], is_active=True).first()
        if user is None or not user.has_pin:
            raise serializers.ValidationError("Compte indisponible pour une connexion PIN.")
        locked_until = user.pin_locked_until
        reason = "PIN incorrect ou verrouillé"
        if locked_until and locked_until > timezone.now():
            minutes = user.pin_lock_minutes()
            reason = "Compte verrouillé après cinq codes erronés"
            self._log_pin_failure(request, user, reason)
            raise serializers.ValidationError(
                f"Compte verrouillé par sécurité après cinq codes erronés. Réessayez dans {minutes} minute(s), "
                "ou faites saisir un nouveau PIN par le gérant."
            )
        if not user.check_pin(attrs["pin"]):
            if user.pin_locked_until and user.pin_locked_until > timezone.now():
                minutes = user.pin_lock_minutes()
                reason = "Compte verrouillé après cinq codes erronés"
                self._log_pin_failure(request, user, reason)
                raise serializers.ValidationError(
                    f"Cinq codes erronés d’affilée : ce compte est verrouillé {minutes} minute(s) pour éviter les essais "
                    "au hasard. Prévenez le gérant."
                )
            self._log_pin_failure(request, user, reason)
            raise serializers.ValidationError("Code PIN incorrect.")
        LoginLog.objects.create(
            user=user, identifier=user.login_identifier, method="pin", success=True, ip_address=client_ip(request)
        )
        self.user = user
        return attrs

    @staticmethod
    def _log_pin_failure(request, user, reason):
        LoginLog.objects.create(
            user=user, identifier=user.login_identifier, method="pin", success=False, reason=reason,
            ip_address=client_ip(request),
        )
        record_audit(
            action="pin_login", request=request, user=user, model_name="LoginLog", object_id=user.pk, reason=reason
        )

    def issue_tokens(self):
        refresh = RefreshToken.for_user(self.user)
        return {"access": str(refresh.access_token), "refresh": str(refresh)}


class UserSessionSerializer(serializers.ModelSerializer):
    """Payload describing the authenticated session, used to bootstrap the UI."""

    branches = serializers.SerializerMethodField()
    permissions = serializers.SerializerMethodField()
    roles = serializers.SerializerMethodField()
    available_companies = serializers.SerializerMethodField()
    login_identifier = serializers.CharField(read_only=True)

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "username",
            "login_identifier",
            "full_name",
            "phone",
            "avatar_url",
            "language",
            "theme",
            "is_super_admin",
            "must_change_password",
            "permissions",
            "roles",
            "branches",
            "default_branch",
            "available_companies",
        ]

    def get_branches(self, obj):
        from branches.models import Branch

        if obj.is_super_admin:
            qs = Branch.objects.select_related("company").filter(is_active=True)
        else:
            qs = obj.branches.select_related("company").filter(is_active=True)
        return BranchBriefSerializer(qs.order_by("company__name", "name"), many=True).data

    def get_permissions(self, obj):
        return sorted(obj.permission_codes())

    def get_roles(self, obj):
        return [assignment.role.slug for assignment in obj.role_assignments.select_related("role")]

    def get_available_companies(self, obj):
        from branches.models import Branch
        from companies.models import Company

        if obj.is_super_admin:
            return [{"id": c.id, "name": c.name} for c in Company.objects.filter(status="active")]
        company_ids = Branch.objects.filter(id__in=obj.branches.values_list("id", flat=True)).values_list(
            "company_id", flat=True
        )
        return [{"id": c.id, "name": c.name} for c in Company.objects.filter(id__in=set(company_ids))]


class LoginLogSerializer(serializers.ModelSerializer):
    user_label = serializers.CharField(source="user.login_identifier", read_only=True)

    class Meta:
        model = LoginLog
        fields = ["id", "user", "user_label", "identifier", "method", "success", "reason", "ip_address", "created_at"]


class SystemRoleImportSerializer(serializers.Serializer):
    """Create or refresh the roles shipped with the platform."""

    company = serializers.IntegerField(required=False)

    def create(self, validated_data):
        from companies.models import Company

        company = None
        if validated_data.get("company"):
            company = Company.objects.get(pk=validated_data["company"])
        created = []
        for slug, permissions in DEFAULT_ROLE_PERMISSIONS.items():
            if slug == "super_admin" and company is not None:
                continue
            role, was_created = Role.objects.update_or_create(
                slug=slug,
                company=company,
                defaults={
                    "name": slug.replace("_", " ").title(),
                    "permissions": sorted(set(permissions)),
                    "is_system": True,
                    "is_active": True,
                    "description": "Rôle système NetPharma+",
                },
            )
            created.append({"id": role.id, "slug": role.slug, "created": was_created})
        return created
