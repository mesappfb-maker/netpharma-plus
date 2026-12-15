"""Rapports de gestion : compte de résultat mensuel, stock valorisé, comparaison de périodes."""

from django.apps import AppConfig


class ReportsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "reports"
    verbose_name = "Rapports"
