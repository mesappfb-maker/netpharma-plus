"""Users, roles, permission assignments and security logs."""

import hashlib
import re
import secrets
import threading
import weakref
from datetime import timedelta

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.auth.models import AbstractUser, BaseUserManager
from django.core.exceptions import ValidationError
from django.core.validators import RegexValidator
from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

from core import permission_codes as pc
from core.base_models import TimeStampedModel

PHONE_RE = re.compile(r"^\+?[0-9 ().\-]{6,20}$")
phone_validator = RegexValidator(PHONE_RE.pattern, "Numéro de téléphone invalide.")

PIN_MIN_LENGTH = 6
PIN_MAX_LENGTH = 8
PIN_MAX_ATTEMPTS = 5
PIN_LOCK_BASE_MINUTES = 5
PIN_LOCK_MAX_MINUTES = 240

# Les droits d'un utilisateur sont lus des dizaines de fois par requête (une fois par ligne
# de ticket ou de commande). On les mémorise sur l'instance Python et on invalide toutes les
# instances vivantes dès qu'un rôle ou une affectation change — aucun droit périmé ne survit.
_PERMISSION_CACHE_LOCK = threading.RLock()
# Clé = id(instance Python), jamais WeakSet : Django compare les modèles par clé primaire, ce qui
# regrouperait plusieurs instances distinctes du même utilisateur et priverait les autres d'invalidation.
_PERMISSION_CACHE_USERS: dict = {}


def _register_permission_cache_user(user):
    key = id(user)
    with _PERMISSION_CACHE_LOCK:
        if key in _PERMISSION_CACHE_USERS:
            return

        def _forget(ref, _key=key):
            with _PERMISSION_CACHE_LOCK:
                entry = _PERMISSION_CACHE_USERS.get(_key)
                if entry is ref:
                    _PERMISSION_CACHE_USERS.pop(_key, None)

        _PERMISSION_CACHE_USERS[key] = weakref.ref(user, _forget)


def _invalidate_permission_caches():
    with _PERMISSION_CACHE_LOCK:
        refs = list(_PERMISSION_CACHE_USERS.values())
    for ref in refs:
        cached_user = ref()
        if cached_user is not None:
            cached_user.invalidate_permission_cache()


def pin_lock_duration(lockouts: int) -> int:
    """Durée du verrouillage PIN après le ``lockouts``-ième blocage : 5, 10, 20… 240 minutes."""
    return min(PIN_LOCK_MAX_MINUTES, PIN_LOCK_BASE_MINUTES * 2 ** max(0, lockouts - 1))

# Un compte peut être ouvert sans e-mail (caissier avec un simple numéro) : l'e-mail
# stocké est NULL quand il est vide, pour que la contrainte d'unicité reste valide.
RDC_DIGITS = "243"


def is_phone(value):
    return bool(PHONE_RE.match(str(value or "").strip()))


def phone_digits(value):
    return re.sub(r"\D", "", str(value or ""))


def normalize_phone(value):
    """Store phones in one canonical form so '+243 81 234 5678' and '00243812345678' collide."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    digits = phone_digits(raw)
    has_plus = raw.startswith("+")
    if digits.startswith("00"):
        digits = digits[2:]
        has_plus = True
    if not has_plus and len(digits) == 10 and digits.startswith("0"):
        # Format local congolais (0 8x …) : la même ligne que +243 8x …
        return f"+{RDC_DIGITS}{digits[1:]}"
    return f"+{digits}" if has_plus else digits


def phone_candidates(value):
    """Formes canoniques que le numéro tapé peut désigner, à tester dans l'ordre."""
    raw = str(value or "").strip()
    digits = phone_digits(raw)
    if not digits:
        return []
    forms = [normalize_phone(raw), digits]
    if digits.startswith(RDC_DIGITS) and len(digits) > len(RDC_DIGITS) + 8:
        forms.append(f"0{digits[len(RDC_DIGITS):]}")
    if not digits.startswith(("0", RDC_DIGITS)) and len(digits) == 9:
        forms.append(f"+{RDC_DIGITS}{digits}")
    ordered, seen = [], set()
    for form in forms:
        if form and form not in seen:
            seen.add(form)
            ordered.append(form)
    return ordered


ROLE_SYSTEM_NAMES = ("super_admin", "manager", "cashier", "stock_keeper", "accountant", "viewer")

DEFAULT_ROLE_PERMISSIONS = {
    "super_admin": sorted(pc.ALL_PERMISSIONS),
    "manager": [
        pc.BRANCH_VIEW,
        pc.USER_VIEW,
        pc.ROLE_MANAGE,
        pc.PRODUCT_VIEW,
        pc.PRODUCT_MANAGE,
        pc.PRODUCT_IMPORT,
        pc.PRODUCT_COST,
        pc.PRODUCT_PRICE,
        pc.STOCK_VIEW,
        pc.STOCK_QUANTITY,
        pc.STOCK_COUNT,
        # Règle client : tout le monde peut commander (achats), mais seules les
        # manipulations de stock (ajustements, réception d'achat) sont réservées à l'admin.
        pc.PURCHASE_MANAGE,
        pc.TRANSFER_VIEW,
        pc.TRANSFER_MANAGE,
        pc.SUPPLIER_MANAGE,
        pc.SALE_VIEW,
        pc.SALE_VIEW_ALL,
        pc.SALE_CREATE,
        pc.SALE_VOID,
        pc.DISCOUNT_APPLY,
        pc.DISCOUNT_APPROVE,
        pc.CASH_VIEW,
        pc.CASH_SHIFT,
        pc.CASH_MANAGE,
        pc.CASH_CLOSE,
        pc.EXPENSE_MANAGE,
        pc.CUSTOMER_VIEW,
        pc.CUSTOMER_MANAGE,
        pc.CREDIT_MANAGE,
        pc.LOYALTY_MANAGE,
        pc.RETURN_MANAGE,
        pc.PROMOTION_MANAGE,
        pc.NOTIFICATION_MANAGE,
        pc.REPORT_VIEW,
        pc.REPORT_FINANCIAL,
        pc.AUDIT_VIEW,
        pc.PRINT_MANAGE,
        pc.UPDATE_MANAGE,
    ],
    "cashier": [
        pc.PRODUCT_VIEW,
        pc.STOCK_VIEW,
        pc.STOCK_COUNT,
        pc.SALE_CREATE,
        pc.SALE_VIEW,
        pc.DISCOUNT_APPLY,
        pc.CASH_VIEW,
        pc.CASH_SHIFT,
        pc.CUSTOMER_VIEW,
        pc.CUSTOMER_MANAGE,
        pc.PRINT_MANAGE,
    ],
    "stock_keeper": [
        pc.PRODUCT_VIEW,
        pc.PRODUCT_MANAGE,
        pc.PRODUCT_COST,
        pc.STOCK_VIEW,
        pc.STOCK_QUANTITY,
        pc.STOCK_COUNT,
        pc.TRANSFER_VIEW,
        pc.TRANSFER_MANAGE,
        pc.REPORT_VIEW,
    ],
    "accountant": [
        pc.SALE_VIEW,
        pc.SALE_VIEW_ALL,
        pc.CASH_VIEW,
        pc.CUSTOMER_VIEW,
        pc.CREDIT_MANAGE,
        pc.REPORT_VIEW,
        pc.REPORT_FINANCIAL,
        pc.AUDIT_VIEW,
        pc.STOCK_QUANTITY,
        pc.PRODUCT_COST,
    ],
    "viewer": [pc.PRODUCT_VIEW, pc.STOCK_VIEW, pc.SALE_VIEW, pc.CUSTOMER_VIEW, pc.REPORT_VIEW],
}

# Socle incompressible des rôles système. Un gérant qui décoche une case par erreur ne doit pas
# se réveiller avec une boutique incapable d'encaisser : la vente reste possible pendant son
# absence, et c'est lui qui remettra la main sur les droits sensibles (fond de caisse, stock, achats).
# `cash.shift` est dans le socle parce qu'une caisse espèces ne s'ouvre qu'avec une séance : sans ce
# droit, le caissier qui arrive avant son patron reste dehors. Le droit ne donne ni le choix du
# fond, ni les entrées/sorties d'argent — seulement démarrer et terminer SA journée.
SYSTEM_ROLE_FLOOR = {
    "cashier": [
        pc.PRODUCT_VIEW,
        pc.STOCK_VIEW,
        pc.STOCK_COUNT,
        pc.SALE_CREATE,
        pc.SALE_VIEW,
        pc.CUSTOMER_VIEW,
        pc.PRINT_MANAGE,
        pc.CASH_SHIFT,
    ],
    "manager": [
        pc.PRODUCT_VIEW,
        pc.PRODUCT_COST,
        pc.PRODUCT_PRICE,
        pc.ROLE_MANAGE,
        pc.STOCK_VIEW,
        pc.STOCK_QUANTITY,
        pc.STOCK_COUNT,
        pc.SALE_CREATE,
        pc.SALE_VIEW,
        pc.SALE_VIEW_ALL,
        pc.CUSTOMER_VIEW,
        pc.REPORT_VIEW,
        pc.REPORT_FINANCIAL,
    ],
    "stock_keeper": [pc.PRODUCT_VIEW, pc.PRODUCT_COST, pc.STOCK_VIEW, pc.STOCK_QUANTITY, pc.STOCK_COUNT],
    "accountant": [pc.SALE_VIEW, pc.SALE_VIEW_ALL, pc.REPORT_VIEW, pc.REPORT_FINANCIAL, pc.PRODUCT_COST, pc.STOCK_QUANTITY],
}


def role_permissions(slug, granted):
    """Les droits effectifs d'un rôle système : ce qui est coché, plus le socle incompressible."""
    return sorted(set(granted or []) | set(SYSTEM_ROLE_FLOOR.get(slug or "", [])))


class UserManager(BaseUserManager):
    use_in_migrations = True

    def _create_user(self, email, password, **extra_fields):
        cleaned = self.normalize_email(str(email or "")).strip().lower()
        extra_fields["phone"] = normalize_phone(extra_fields.get("phone", ""))
        if not cleaned and not extra_fields["phone"]:
            raise ValueError("Un compte doit avoir une adresse e-mail ou un numéro de téléphone.")
        username = extra_fields.pop("username", None) or cleaned or f"tel{extra_fields['phone']}"[:150]
        user = self.model(email=cleaned or None, username=username[:150], **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_user(self, email, password=None, **extra_fields):
        extra_fields.setdefault("is_staff", False)
        extra_fields.setdefault("is_superuser", False)
        extra_fields.setdefault("is_super_admin", False)
        return self._create_user(email, password, **extra_fields)

    def create_superuser(self, email, password=None, **extra_fields):
        if not email:
            raise ValueError("L'adresse e-mail est obligatoire pour un super-administrateur.")
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        extra_fields.setdefault("is_super_admin", True)
        if extra_fields.get("is_staff") is not True:
            raise ValueError("Un super-administrateur doit avoir is_staff=True.")
        return self._create_user(email, password, **extra_fields)

    def by_identifier(self, identifier):
        """Find the account behind a typed login: e-mail, téléphone (formats locaux inclus) ou username.

        Renvoie ``None`` plutôt qu'une exception ``MultipleObjectsReturned`` : l'authentification
        Django 6.1 n'attrape que ``DoesNotExist``.
        """
        cleaned = str(identifier or "").strip()
        if not cleaned:
            return None
        manager = self.get_queryset()
        user = manager.filter(email=cleaned.lower()).first()
        if user is not None:
            return user
        for form in phone_candidates(cleaned):
            user = manager.filter(phone=form).first()
            if user is not None:
                return user
        return manager.filter(username__iexact=cleaned[:150]).first()

    def get_by_natural_key(self, identifier):
        user = self.by_identifier(identifier)
        if user is None:
            raise self.model.DoesNotExist("Aucun compte pour cet identifiant.")
        return user


class RoleQuerySet(models.QuerySet):
    def delete(self):
        result = super().delete()
        _invalidate_permission_caches()
        return result

    def _raw_delete(self, using):
        result = super()._raw_delete(using)
        _invalidate_permission_caches()
        return result

    def update(self, **kwargs):
        result = super().update(**kwargs)
        _invalidate_permission_caches()
        return result


class RoleManager(models.Manager.from_queryset(RoleQuerySet)):
    pass


class Role(TimeStampedModel):
    """A named set of permission codes, global or scoped to one company."""

    name = models.CharField(max_length=64, db_index=True)
    slug = models.SlugField(max_length=64)
    description = models.CharField(max_length=255, blank=True)
    company = models.ForeignKey(
        "companies.Company", null=True, blank=True, on_delete=models.CASCADE, related_name="roles"
    )
    permissions = models.JSONField(default=list, help_text="Liste de codes de permission.")
    is_system = models.BooleanField(default=False, help_text="Rôle livré avec la plateforme, non supprimable.")
    is_active = models.BooleanField(default=True)

    objects = RoleManager()

    class Meta:
        verbose_name = "rôle"
        verbose_name_plural = "rôles"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(Lower("slug"), models.F("company"), name="uniq_role_slug_per_company"),
        ]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        # Le socle est réécrit dans la colonne : une lecture brute de la base, un export ou une
        # réinstallation retrouvent le même rôle qu'à l'écran.
        if self.is_system:
            self.permissions = role_permissions(self.slug, self.permissions)
        super().save(*args, **kwargs)
        _invalidate_permission_caches()

    def delete(self, *args, **kwargs):
        result = super().delete(*args, **kwargs)
        _invalidate_permission_caches()
        return result

    def effective_permissions(self):
        return role_permissions(self.slug, self.permissions) if self.is_system else list(self.permissions or [])

    def permission_labels(self):
        return [pc.ALL_PERMISSIONS.get(code, code) for code in self.effective_permissions()]


class User(AbstractUser):
    email = models.EmailField("adresse e-mail", unique=True, null=True, blank=True)
    full_name = models.CharField(max_length=128, blank=True)
    phone = models.CharField(
        "téléphone", max_length=20, blank=True, db_index=True, validators=[phone_validator]
    )
    job_title = models.CharField(max_length=64, blank=True)
    avatar_url = models.URLField(blank=True)
    language = models.CharField(max_length=8, default="fr")
    theme = models.CharField(max_length=8, choices=[("light", "Clair"), ("dark", "Sombre")], default="light")
    is_super_admin = models.BooleanField(
        default=False, help_text="Voit toutes les entreprises, branches et données."
    )
    pin_hash = models.CharField(max_length=255, blank=True)
    pin_updated_at = models.DateTimeField(null=True, blank=True)
    failed_pin_attempts = models.PositiveIntegerField(default=0)
    pin_locked_until = models.DateTimeField(null=True, blank=True)
    pin_lockouts = models.PositiveIntegerField(
        default=0, help_text="Nombre de verrouillages PIN successifs : la durée double à chaque fois."
    )
    # Verrou du mot de passe, distinct du PIN : un poste exposé au réseau ne doit pas pouvoir
    # essayer des mots de passe en boucle. Les deux compteurs restent dans la base pour survivre
    # à un redémarrage du serveur.
    failed_login_attempts = models.PositiveIntegerField(default=0)
    login_locked_until = models.DateTimeField(null=True, blank=True)
    branches = models.ManyToManyField("branches.Branch", related_name="users", blank=True)
    default_branch = models.ForeignKey(
        "branches.Branch",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="default_for_users",
    )
    must_change_password = models.BooleanField(default=False)
    password_changed_at = models.DateTimeField(default=timezone.now)
    is_active = models.BooleanField(default=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS: list[str] = []

    class Meta:
        verbose_name = "utilisateur"
        verbose_name_plural = "utilisateurs"
        ordering = ["full_name", "email"]
        indexes = [
            models.Index(Lower("full_name"), name="user_fullname_lower_idx"),
            models.Index(fields=["phone"], name="user_phone_idx"),
        ]
        constraints = [
            # Le téléphone identifie un compte à la caisse : il ne peut pas servir deux personnes.
            models.UniqueConstraint(
                Lower("phone"), condition=~models.Q(phone=""), name="uniq_user_phone_when_set"
            ),
        ]

    def save(self, **kwargs):
        if self.phone:
            self.phone = normalize_phone(self.phone)
        if not self.username:
            self.username = (self.email or f"tel{self.phone}" or f"user{self.pk or ''}")[:150]
        super().save(**kwargs)
        self.invalidate_permission_cache()

    def refresh_from_db(self, *args, **kwargs):
        super().refresh_from_db(*args, **kwargs)
        self.invalidate_permission_cache()

    def delete(self, *args, **kwargs):
        result = super().delete(*args, **kwargs)
        _invalidate_permission_caches()
        return result

    def invalidate_permission_cache(self):
        self.__dict__.pop("_permission_codes_cache", None)

    def clean(self):
        super().clean()
        if not self.email and not self.phone:
            raise ValidationError("Une adresse e-mail ou un numéro de téléphone est requis pour ce compte.")

    @property
    def login_identifier(self):
        """Ce que la personne tape à la connexion : e-mail sinon téléphone."""
        return self.email or self.phone or self.username

    def __str__(self):
        return self.full_name or self.login_identifier

    # -- permissions -------------------------------------------------------
    @property
    def active_roles(self):
        return Role.objects.filter(user_assignments__user=self, is_active=True).distinct()

    def permission_codes(self):
        cached = self.__dict__.get("_permission_codes_cache")
        if cached is None:
            if self.is_super_admin:
                cached = set(pc.ALL_PERMISSIONS)
            else:
                codes = set()
                for role in self.active_roles:
                    # effective_permissions et non role.permissions : les installations déjà en place
                    # retrouvent le socle sans migration de données.
                    codes.update(role.effective_permissions())
                cached = codes
            self.__dict__["_permission_codes_cache"] = cached
            _register_permission_cache_user(self)
        return set(cached)

    def has_permission_code(self, code):
        return self.is_super_admin or code in self.permission_codes()

    def has_branch(self, branch_id):
        if self.is_super_admin:
            return True
        return self.branches.filter(id=branch_id).exists()

    # -- cash register PIN -------------------------------------------------
    def set_pin(self, pin):
        if not (isinstance(pin, str) and pin.isdigit() and PIN_MIN_LENGTH <= len(pin) <= PIN_MAX_LENGTH):
            raise ValueError(
                f"Le code PIN de caisse doit contenir entre {PIN_MIN_LENGTH} et {PIN_MAX_LENGTH} chiffres."
            )
        self.pin_hash = make_password(pin)
        self.pin_updated_at = timezone.now()
        self.failed_pin_attempts = 0
        self.pin_locked_until = None
        self.pin_lockouts = 0

    def pin_lock_minutes(self) -> int:
        """Minutes restantes avant la fin du verrouillage PIN (0 si le PIN n'est pas verrouillé)."""
        if not (self.pin_locked_until and self.pin_locked_until > timezone.now()):
            return 0
        seconds = (self.pin_locked_until - timezone.now()).total_seconds()
        return max(1, int((seconds + 59) // 60))

    def check_pin(self, pin):
        if not self.pin_hash:
            return False
        now = timezone.now()
        if self.pin_locked_until and self.pin_locked_until > now:
            return False
        if not check_password(pin or "", self.pin_hash):
            self.failed_pin_attempts += 1
            if self.failed_pin_attempts >= PIN_MAX_ATTEMPTS:
                self.pin_lockouts += 1
                minutes = pin_lock_duration(self.pin_lockouts)
                self.pin_locked_until = now + timedelta(minutes=minutes)
                self.failed_pin_attempts = 0
            self.save(update_fields=["failed_pin_attempts", "pin_locked_until", "pin_lockouts"])
            return False
        self.failed_pin_attempts = 0
        self.pin_lockouts = 0
        self.pin_locked_until = None
        self.save(update_fields=["failed_pin_attempts", "pin_lockouts", "pin_locked_until"])
        return True

    # -- verrou du mot de passe -------------------------------------------
    @property
    def login_is_locked(self) -> bool:
        return bool(self.login_locked_until and self.login_locked_until > timezone.now())

    def login_lock_minutes(self) -> int:
        """Minutes restantes, arrondies au supérieur : « 1 minute » vaut mieux que « 0 »."""
        if not self.login_is_locked:
            return 0
        seconds = (self.login_locked_until - timezone.now()).total_seconds()
        return max(1, int(seconds // 60) + 1)

    def register_failed_login(self) -> bool:
        """Compte un échec et verrouille le compte au seuil. Vrai si le compte est verrouillé."""
        now = timezone.now()
        if self.login_locked_until and self.login_locked_until > now:
            return True
        if self.login_locked_until:
            # Le verrou précédent est expiré : la série repart de zéro.
            self.login_locked_until = None
            self.failed_login_attempts = 0
        self.failed_login_attempts += 1
        fields = ["failed_login_attempts"]
        threshold = max(1, int(getattr(settings, "LOGIN_MAX_FAILED_ATTEMPTS", 5)))
        locked = self.failed_login_attempts >= threshold
        if locked:
            minutes = max(1, int(getattr(settings, "LOGIN_LOCK_MINUTES", 15)))
            self.login_locked_until = now + timedelta(minutes=minutes)
            fields.append("login_locked_until")
        self.save(update_fields=fields)
        return locked

    def reset_login_failures(self) -> None:
        if self.failed_login_attempts or self.login_locked_until:
            self.failed_login_attempts = 0
            self.login_locked_until = None
            self.save(update_fields=["failed_login_attempts", "login_locked_until"])

    @property
    def has_pin(self):
        return bool(self.pin_hash)


def generate_temporary_password():
    """Random password handed to a manager when resetting a user account."""
    return secrets.token_urlsafe(12) + "Aa1"


class UserRoleQuerySet(models.QuerySet):
    def delete(self):
        result = super().delete()
        _invalidate_permission_caches()
        return result

    def _raw_delete(self, using):
        result = super()._raw_delete(using)
        _invalidate_permission_caches()
        return result

    def update(self, **kwargs):
        result = super().update(**kwargs)
        _invalidate_permission_caches()
        return result


class UserRoleManager(models.Manager.from_queryset(UserRoleQuerySet)):
    pass


class UserRole(TimeStampedModel):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="role_assignments")
    role = models.ForeignKey(Role, on_delete=models.CASCADE, related_name="user_assignments")

    objects = UserRoleManager()

    class Meta:
        verbose_name = "affectation de rôle"
        verbose_name_plural = "affectations de rôles"
        constraints = [models.UniqueConstraint(fields=["user", "role"], name="uniq_user_role")]

    def save(self, *args, **kwargs):
        result = super().save(*args, **kwargs)
        _invalidate_permission_caches()
        return result

    def delete(self, *args, **kwargs):
        result = super().delete(*args, **kwargs)
        _invalidate_permission_caches()
        return result

    def __str__(self):
        return f"{self.user} → {self.role}"


class LoginLog(TimeStampedModel):
    user = models.ForeignKey(
        User, null=True, blank=True, on_delete=models.SET_NULL, related_name="login_logs"
    )
    identifier = models.CharField(
        max_length=150, db_index=True, help_text="E-mail ou téléphone saisi à la connexion, même inconnu."
    )
    method = models.CharField(
        max_length=12, choices=[("password", "Mot de passe"), ("pin", "PIN caisse"), ("token", "Jeton")]
    )
    success = models.BooleanField(default=False)
    reason = models.CharField(max_length=128, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=255, blank=True)

    class Meta:
        verbose_name = "journal de connexion"
        verbose_name_plural = "historique des connexions"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["user", "created_at"], name="login_user_time_idx")]

    def __str__(self):
        return f"{self.identifier} {'OK' if self.success else 'ÉCHEC'}"


class PasswordResetRequest(TimeStampedModel):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="password_resets")
    token_hash = models.CharField(max_length=128, unique=True, db_index=True)
    expires_at = models.DateTimeField(db_index=True)
    used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "demande de réinitialisation"
        verbose_name_plural = "demandes de réinitialisation"
        ordering = ["-created_at"]

    @staticmethod
    def generate_token():
        return secrets.token_urlsafe(32)

    @staticmethod
    def hash_token(raw_token):
        return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()

    def is_valid(self):
        return self.used_at is None and self.expires_at > timezone.now()

    def __str__(self):
        return f"Réinitialisation {self.user_id}"
