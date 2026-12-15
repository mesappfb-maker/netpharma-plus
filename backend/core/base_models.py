"""Abstract base models shared by every domain app."""

from datetime import datetime, timezone

from django.db import models


class TimeStampedModel(models.Model):
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class ArchivableModel(models.Model):
    """Important commercial data is never physically deleted, only archived."""

    class Status(models.TextChoices):
        ACTIVE = "active", "Actif"
        INACTIVE = "inactive", "Inactif"
        ARCHIVED = "archived", "Archivé"

    status = models.CharField(max_length=16, choices=Status.choices, default=Status.ACTIVE, db_index=True)
    archived_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        abstract = True

    @property
    def is_active(self):
        return self.status == self.Status.ACTIVE

    def archive(self):
        self.status = self.Status.ARCHIVED
        self.archived_at = datetime.now(timezone.utc)
        self.save(update_fields=["status", "archived_at", "updated_at"])
