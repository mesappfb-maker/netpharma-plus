import os

from .base import *  # noqa: F403

DEBUG = True
ALLOWED_HOSTS = ["*"]

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.development")
