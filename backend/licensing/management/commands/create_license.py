"""Crée une licence pour une entreprise et affiche la clé à communiquer au client."""

from datetime import timedelta

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from companies.models import Company
from licensing.models import License


class Command(BaseCommand):
    help = "Crée une licence NetPharma+ (clé NPHA-XXXX-XXXX-XXXX) pour une entreprise."

    def add_arguments(self, parser):
        parser.add_argument("--company", type=int, required=True, help="Identifiant de l'entreprise (admin Django).")
        parser.add_argument("--months", type=int, default=12, help="Durée payée, en mois (défaut : 12).")
        parser.add_argument("--max-devices", type=int, default=1, dest="max_devices", help="Caisses activables.")
        parser.add_argument("--label", default="", help="Formule vendue, ex : « Standard annuelle ».")

    def handle(self, *args, **options):
        company = Company.objects.filter(pk=options["company"]).first()
        if company is None:
            raise CommandError(f"Entreprise {options['company']} introuvable.")
        if options["months"] < 1:
            raise CommandError("--months doit être au moins 1.")

        license_obj = License.objects.create(
            company=company,
            label=options["label"],
            max_devices=options["max_devices"],
            expires_at=timezone.now() + timedelta(days=30 * options["months"]),
        )
        self.stdout.write(self.style.SUCCESS(f"Licence {license_obj.key} — {company.name}"))
        self.stdout.write(
            f"Valide jusqu'au {license_obj.expires_at:%d/%m/%Y} · {license_obj.max_devices} poste(s)"
        )
