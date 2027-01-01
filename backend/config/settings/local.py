"""Profil « serveur local » : l'API tourne sur le poste du client, sans terminal.

Diffère de `production.py` sur trois points : la base SQLite vit dans le dossier de données
du poste, la clé secrète est créée et relue depuis ce dossier (jamais une valeur partagée),
et les fichiers statiques sont servis par WhiteNoise car aucun nginx n'épaule l'application.
"""

import secrets

from core import local_paths, network

from .base import *  # noqa: F403
from .base import BASE_DIR, MIDDLEWARE, env

DATA_DIR = local_paths.ensure_dirs()["root"]
EDITION = "local"
# Le poste du client n'ouvre son API qu'à un client portant un jeton de licence valide.
# Le verrou n'est désactivable que sur un poste de développement explicite : une variable
# d'environnement posée par un attaquant local ne doit pas ouvrir l'API.
# NB 1.1.3.1 : les clés signées Ed25519 restent en préparation pour 1.1.4 ; cette version
# intermédiaire conserve le fonctionnement de licence de 1.1.3 pour ne pas bloquer le poste.
_DEV_MODE = env.bool("NETPHARMA_DEV", default=False)
LICENSE_GATE_ENABLED = env.bool("LICENSE_GATE_ENABLED", default=True) if _DEV_MODE else True
LICENSE_SIGNED_ONLY = env.bool("LICENSE_SIGNED_ONLY", default=False) if _DEV_MODE else False

DEBUG = False
# Le poste écoute sur le réseau local : les caisses l'adressent en IP, pas en nom. On énumère
# les adresses réelles du poste au lieu d'accepter n'importe quel en-tête Host (`*`) : un site
# hostile ne doit pas pouvoir faire fabriquer un lien de réinitialisation vers son domaine.
ALLOWED_HOSTS = network.allowed_hosts(env.list("NETPHARMA_EXTRA_HOSTS", default=[]))
# Tailscale Serve termine le TLS et conserve le nom MagicDNS du poste dans l'en-tête Host.
# Django exige alors cette origine pour les formulaires de l'admin ; l'application de gestion,
# elle, s'authentifie par JWT. Les adresses purement IP restent hors de cette liste.
CSRF_TRUSTED_ORIGINS = sorted(
    f"https://{host}"
    for host in ALLOWED_HOSTS
    if "." in host and not host.replace(".", "").isdigit()
)

# L'interface gérant est servie par ce même serveur, en plus de la caisse Windows : un
# navigateur du réseau (ou du VPN) ouvre l'application sans installer quoi que ce soit.
SERVE_WEB_APP = env.bool("NETPHARMA_SERVE_WEB_APP", default=True)
WEB_APP_DIR = env("NETPHARMA_WEB_DIR", default=str(local_paths.web_dir()))
# Le PIN de caisse n'est pas concerné : le verrou mot de passe protège l'accès distant.
LOGIN_MAX_FAILED_ATTEMPTS = env.int("LOGIN_MAX_FAILED_ATTEMPTS", default=5)
LOGIN_LOCK_MINUTES = env.int("LOGIN_LOCK_MINUTES", default=15)

_key_file = local_paths.secret_file()
if not _key_file.exists():
    _key_file.write_text(secrets.token_urlsafe(50), encoding="utf-8")
SECRET_KEY = env("DJANGO_SECRET_KEY", default=_key_file.read_text(encoding="utf-8").strip())
# ProgramData est lisible par « Users » par défaut : on restreint le dossier avant d'y écrire
# la base et la clé. L'opération est idempotente et ne bloque jamais le démarrage.
local_paths.harden_permissions()

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(local_paths.db_path()),
        "OPTIONS": {
            "timeout": 30,
            "transaction_mode": "IMMEDIATE",
            "init_command": "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL",
        },
    }
}

MEDIA_ROOT = DATA_DIR / "media"
# WhiteNoise sert l'admin Django depuis le dossier de données : collectstatic y écrit au
# premier lancement, un bundle PyInstaller en lecture seule ne peut pas accueillir de statiques.
STATIC_ROOT = DATA_DIR / "static"
# Depuis Django 5.1, STATICFILES_STORAGE n'existe plus : le stockage se déclare dans STORAGES.
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
}
# Ne jamais exposer DATA_DIR/media comme racine WhiteNoise : cela servait /logos/... et
# /depenses/... directement à la racine, hors du contrôle de licence et hors /media/. Les
# médias publics passent par la route /media/ protégée ; les pièces privées par l'API.

MIDDLEWARE = [  # noqa: F811
    *MIDDLEWARE[:2],
    "whitenoise.middleware.WhiteNoiseMiddleware",
    *MIDDLEWARE[2:],
]

# L'application de caisse tourne dans un webview Tauri et en PWA installée : aucune cookie
# de session n'est partagée, l'origine est toujours déclarée dans base.py.
SESSION_COOKIE_SAMESITE = "Lax"
CSRF_COOKIE_SAMESITE = "Lax"
CORS_ALLOWED_ORIGINS = [
    *CORS_ALLOWED_ORIGINS,  # noqa: F405
    *env.list("NETPHARMA_EXTRA_CORS_ORIGINS", default=[]),
]
# Le poste n'ouvre plus son API à toute page web : le webview du shell et une PWA servie par
# le moteur lui-même sont sur des origines connues (base.py). Une caisse distante du réseau
# reste couverte par les origines Tauri ; l'ouverture complète ne se fait que sur demande
# explicite, pour un déploiement navigateur particulier.
CORS_ALLOW_ALL_ORIGINS = env.bool("NETPHARMA_CORS_ALL_ORIGINS", default=False)

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {
        "file": {
            # Rotation : un poste de caisse ouvert toute l'année ne doit pas remplir son disque
            # avec un serveur.log qui grossit sans fin (5 Mo × 5 archives).
            "class": "logging.handlers.RotatingFileHandler",
            "filename": str(DATA_DIR / "logs" / "serveur.log"),
            "maxBytes": 5 * 1024 * 1024,
            "backupCount": 5,
            "encoding": "utf-8",
            "formatter": "simple",
        },
    },
    "formatters": {"simple": {"format": "{levelname} {asctime} {name} {message}", "style": "{"}},
    "root": {"handlers": ["file"], "level": "INFO"},
}
