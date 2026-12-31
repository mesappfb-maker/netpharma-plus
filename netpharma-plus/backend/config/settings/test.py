import tempfile

from .base import *  # noqa: F403

DEBUG = False
SECRET_KEY = "test-key-only-not-for-production"

DATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}}

# Les uploads de test (logos, imports CSV) partent dans un dossier temporaire, jamais dans backend/media.
MEDIA_ROOT = tempfile.mkdtemp(prefix="netpharma-media-test-")

# Throttling would only make the suite flaky; the rates themselves are asserted in
# a dedicated test with the development settings.
REST_FRAMEWORK.pop("DEFAULT_THROTTLE_CLASSES", None)  # noqa: F405

PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
CELERY_TASK_ALWAYS_EAGER = True
CELERY_TASK_EAGER_PROPAGATES = True
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
