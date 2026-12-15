"""Immutable audit trail of sensitive operations."""

import uuid

from django.conf import settings
from django.db import models


class AuditAction(models.TextChoices):
    LOGIN = "login", "Connexion"
    LOGIN_FAILED = "login_failed", "Échec de connexion"
    LOGOUT = "logout", "Déconnexion"
    PIN_LOGIN = "pin_login", "Connexion PIN"
    CREATE = "create", "Création"
    UPDATE = "update", "Modification"
    DELETE = "delete", "Suppression"
    ARCHIVE = "archive", "Archivage"
    ROLE_CHANGED = "role_changed", "Modification de rôles"
    PASSWORD_RESET = "password_reset", "Réinitialisation de mot de passe"
    SALE = "sale", "Vente"
    SALE_VOID = "sale_void", "Annulation de vente"
    DISCOUNT = "discount", "Remise"
    OUT_OF_STOCK_SALE = "out_of_stock_sale", "Vente hors stock"
    STOCK_ADJUSTMENT = "stock_adjustment", "Ajustement de stock"
    TRANSFER = "transfer", "Transfert"
    CASH_OPEN = "cash_open", "Ouverture de caisse"
    CASH_CLOSE = "cash_close", "Clôture de caisse"
    CASH_MOVEMENT = "cash_movement", "Mouvement de caisse"
    CASH_DISCREPANCY = "cash_discrepancy", "Écart de caisse"
    RETURN = "return", "Retour"
    REFUND = "refund", "Remboursement"
    BACKUP = "backup", "Sauvegarde"
    SETTINGS = "settings", "Paramètres"
    SYNC_CONFLICT = "sync_conflict", "Conflit de synchronisation"
    EXPORT = "export", "Export de données"
    LICENSE = "license", "Licence activée"
    LICENSE_REFUSED = "license_refused", "Activation refusée"
    APP_UPDATE = "app_update", "Mise à jour de l'application"


class AuditLogImmutable(Exception):
    """Le journal d'audit est en écriture seule : ni modification ni suppression."""


class AuditLogQuerySet(models.QuerySet):
    def update(self, **kwargs):
        raise AuditLogImmutable("Le journal d'audit est inaltérable : modification interdite.")

    def delete(self):
        raise AuditLogImmutable("Le journal d'audit est inaltérable : suppression interdite.")


class AuditLog(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    company = models.ForeignKey(
        "companies.Company", null=True, blank=True, on_delete=models.SET_NULL, related_name="audit_logs"
    )
    branch = models.ForeignKey(
        "branches.Branch", null=True, blank=True, on_delete=models.SET_NULL, related_name="audit_logs"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="audit_logs"
    )
    user_label = models.CharField(max_length=150, blank=True, help_text="Snapshot, même si le compte est supprimé.")
    action = models.CharField(max_length=32, choices=AuditAction.choices, db_index=True)
    model_name = models.CharField(max_length=64, blank=True, db_index=True)
    object_id = models.CharField(max_length=64, blank=True, db_index=True)
    reason = models.CharField(max_length=255, blank=True)
    changes = models.JSONField(default=dict, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=255, blank=True)
    request_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    objects = AuditLogQuerySet.as_manager()

    class Meta:
        verbose_name = "entrée d'audit"
        verbose_name_plural = "journal d'audit"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["company", "created_at"], name="audit_company_time_idx"),
            models.Index(fields=["branch", "created_at"], name="audit_branch_time_idx"),
            models.Index(fields=["user", "created_at"], name="audit_user_time_idx"),
            models.Index(fields=["action", "created_at"], name="audit_action_time_idx"),
        ]

    def save(self, *args, **kwargs):
        # Une entrée s'ajoute, ne se réécrit jamais : `save()` sur une ligne existante est refusé.
        if not self._state.adding or kwargs.get("force_update"):
            raise AuditLogImmutable("Le journal d'audit est inaltérable : modification interdite.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise AuditLogImmutable("Le journal d'audit est inaltérable : suppression interdite.")

    def __str__(self):
        return f"[{self.created_at:%Y-%m-%d %H:%M}] {self.action} {self.model_name}#{self.object_id}"
