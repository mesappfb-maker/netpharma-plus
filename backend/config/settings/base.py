"""Shared settings for NetPharma+."""

import secrets
from datetime import timedelta
from pathlib import Path

import environ
from corsheaders.defaults import default_headers

BASE_DIR = Path(__file__).resolve().parents[2]

env = environ.Env()
env_file = BASE_DIR.parent / ".env"
if env_file.exists():
    environ.Env.read_env(str(env_file))
backend_env_file = BASE_DIR / ".env"
if backend_env_file.exists():
    environ.Env.read_env(str(backend_env_file), overwrite=False)


def _local_secret_key():
    """Clé aléatoire persistée sur le poste quand DJANGO_SECRET_KEY n'est pas posée (dév local)."""
    key_file = BASE_DIR / "secret.key"
    try:
        if key_file.exists():
            existing = key_file.read_text(encoding="utf-8").strip()
            if len(existing) >= 32:
                return existing
        value = secrets.token_urlsafe(50)
        key_file.write_text(value, encoding="utf-8")
        return value
    except OSError:
        return secrets.token_urlsafe(50)


SECRET_KEY = env("DJANGO_SECRET_KEY", default="").strip() or _local_secret_key()
DEBUG = env.bool("DJANGO_DEBUG", default=False)
ALLOWED_HOSTS = env.list("DJANGO_ALLOWED_HOSTS", default=["localhost", "127.0.0.1"])

# Surfaces d'administration : fermées par défaut. Un serveur exposé sur Internet ne doit pas
# publier Swagger ni l'admin Django sans décision explicite de l'exploitant.
ENABLE_ADMIN = env.bool("NETPHARMA_ENABLE_ADMIN", default=DEBUG)
ENABLE_API_DOCS = env.bool("NETPHARMA_ENABLE_API_DOCS", default=DEBUG)
# Chemin de l'admin, sans slash initial ni final : un chemin non devinable complète le mot de
# passe fort du super-administrateur quand l'admin est réellement activée.
ADMIN_PATH = env("NETPHARMA_ADMIN_PATH", default="admin").strip("/") or "admin"

# L'interface gérant peut être servie par le serveur local (accès réseau / VPN privé) : le
# dossier est fourni par l'installeur, jamais par une URL arbitraire.
SERVE_WEB_APP = env.bool("NETPHARMA_SERVE_WEB_APP", default=False)
WEB_APP_DIR = env("NETPHARMA_WEB_DIR", default="")

# Verrouillage des mots de passe : cinq essais ratés d'affilée, puis quinze minutes d'attente.
# Le PIN de caisse a son propre verrou dans le modèle User.
LOGIN_MAX_FAILED_ATTEMPTS = env.int("LOGIN_MAX_FAILED_ATTEMPTS", default=5)
LOGIN_LOCK_MINUTES = env.int("LOGIN_LOCK_MINUTES", default=15)

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "django.contrib.humanize",
    # third party
    "rest_framework",
    "rest_framework_simplejwt",
    "rest_framework_simplejwt.token_blacklist",
    "corsheaders",
    "django_filters",
    "drf_spectacular",
    # local
    "core",
    "audit",
    "companies",
    "branches",
    "accounts",
    "products",
    "inventory",
    "customers",
    "sales",
    "cash",
    "transfers",
    "purchases",
    "reports",
    "licensing",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "core.security.SecurityHeadersMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "audit.middleware.AuditContextMiddleware",
    "licensing.middleware.LicenseGateMiddleware",
]

# Verrou serveur : l'API refuse toute requête sans jeton de licence valide (X-License-Token).
# Activé par le profil local (poste client), laissé fermé ailleurs.
LICENSE_GATE_ENABLED = env.bool("LICENSE_GATE_ENABLED", default=False)

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

_default_database = env.db(
    "DATABASE_URL",
    default=f"sqlite:///{BASE_DIR / 'netpharma.db'}",
)
if (
    _default_database.get("ENGINE") == "django.db.backends.sqlite3"
    and str(_default_database.get("NAME", "")) != ":memory:"
):
    _default_database["OPTIONS"] = {
        "timeout": 30,
        "transaction_mode": "IMMEDIATE",
        "init_command": "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL",
        **_default_database.get("OPTIONS", {}),
    }
DATABASES = {"default": _default_database}

AUTH_USER_MODEL = "accounts.User"

PASSWORD_HASHERS = [
    "django.contrib.auth.hashers.Argon2PasswordHasher",
    "django.contrib.auth.hashers.BCryptSHA256PasswordHasher",
    "django.contrib.auth.hashers.PBKDF2PasswordHasher",
]

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
        "OPTIONS": {"min_length": 10},
    },
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "fr-fr"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "/media/"
MEDIA_ROOT = BASE_DIR / "media"

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_FILTER_BACKENDS": (
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ),
    "DEFAULT_PAGINATION_CLASS": "core.pagination.DefaultPagination",
    "PAGE_SIZE": 25,
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
    "EXCEPTION_HANDLER": "core.exceptions.api_exception_handler",
    "DEFAULT_THROTTLE_CLASSES": (
        "rest_framework.throttling.ScopedRateThrottle",
    ),
    "DEFAULT_THROTTLE_RATES": {
        "login": env("THROTTLE_LOGIN", default="10/min"),
        "pin": env("THROTTLE_PIN", default="15/min"),
        "password_reset": env("THROTTLE_RESET", default="5/hour"),
        "sensitive": env("THROTTLE_SENSITIVE", default="60/min"),
        "sync": env("THROTTLE_SYNC", default="120/min"),
        "licensing": env("THROTTLE_LICENSING", default="10/min"),
        "verification": env("THROTTLE_VERIFICATION", default="60/min"),
        "public_catalog": env("THROTTLE_PUBLIC_CATALOG", default="120/min"),
        "public_orders": env("THROTTLE_PUBLIC_ORDERS", default="20/min"),
        "public_tracking": env("THROTTLE_PUBLIC_TRACKING", default="60/min"),
    },
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=env.int("JWT_ACCESS_MINUTES", default=15)),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=env.int("JWT_REFRESH_DAYS", default=7)),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "UPDATE_LAST_LOGIN": True,
    "ALGORITHM": "HS256",
    # Un mot de passe changé invalide immédiatement les jetons déjà émis (y compris un refresh
    # volé) : le jeton porte l'empreinte du hash et simplejwt la compare à chaque requête.
    "CHECK_REVOKE_TOKEN": True,
    # Pas de « SIGNING_KEY » ici : les profils `local` et `test` redéfinissent SECRET_KEY après
    # ce `from .base import *`, et une clé recopiée à l'import resterait la placeholder du dépôt —
    # n'importe qui lisant le code pourrait alors forger un jeton Bearer. simplejwt relit
    # settings.SECRET_KEY à son propre import, donc la clé finale du poste.
    "AUTH_HEADER_TYPES": ("Bearer",),
    "USER_ID_FIELD": "id",
    "USER_ID_CLAIM": "user_id",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "NetPharma+ API",
    "DESCRIPTION": "API de gestion commerciale multi-boutique, multi-branche et omnicanale.",
    "VERSION": "1.1.3.1",
    "SERVE_INCLUDE_SCHEMA": False,
    "COMPONENT_SPLIT_REQUEST": True,
    "SORT_OPERATIONS": False,
    # `check --deploy` doit rester un contrôle de sécurité lisible. La génération OpenAPI y
    # ajoutait 84 avertissements de documentation (APIView sans serializer_class) qui noyaient
    # les vrais avertissements Django. Le schéma se génère explicitement avec
    # `manage.py spectacular --file docs/openapi.yaml`.
    "ENABLE_DJANGO_DEPLOY_CHECK": False,
}

CORS_ALLOWED_ORIGINS = sorted(
    {
        *env.list("CORS_ALLOWED_ORIGINS", default=["http://localhost:5173", "http://127.0.0.1:5173"]),
        # L'application desktop (Tauri 2) appelle l'API depuis son propre origin : toujours autorisé,
        # sinon un .env de production qui fixe CORS_ALLOWED_ORIGINS casserait le .exe.
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
        # Origine réelle du webview Tauri 2 sous Windows (app caisse ET générateur de clés).
        "http://ipc.localhost",
    }
)
CORS_ALLOW_CREDENTIALS = False
# L'app desktop envoie X-Branch-Id et X-License-Token : sans ces en-têtes supplémentaires, le préflight CORS échoue.
CORS_ALLOW_HEADERS = (*default_headers, "x-branch-id", "x-license-token")

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "no-referrer"
X_FRAME_OPTIONS = "DENY"

CELERY_BROKER_URL = env("REDIS_URL", default="redis://localhost:6379/0")
CELERY_RESULT_BACKEND = CELERY_BROKER_URL
CELERY_ACCEPT_CONTENT = ["json"]
CELERY_TASK_SERIALIZER = "json"
CELERY_TIMEZONE = TIME_ZONE

EMAIL_BACKEND = env("EMAIL_BACKEND", default="django.core.mail.backends.console.EmailBackend")
EMAIL_HOST = env("EMAIL_HOST", default="localhost")
EMAIL_PORT = env.int("EMAIL_PORT", default=25)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = env.bool("EMAIL_USE_TLS", default=False)
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", default="noreply@netpharma.local")

FRONTEND_BASE_URL = env("FRONTEND_BASE_URL", default="http://localhost:5173")

# Money is always handled with a fixed 2 decimal quantisation to avoid drift.
MONETARY_DECIMAL_PLACES = 2
MONETARY_MAX_DIGITS = 12
