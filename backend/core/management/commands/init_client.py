"""Initialise une installation cliente PROPRE : référentiels, société, magasin, caisse,
compte propriétaire et première licence — sans aucune donnée de démonstration.

À exécuter une seule fois par serveur, juste après ``migrate``. Si des utilisateurs
existent déjà, la commande s'arrête pour ne rien écraser. La même création est disponible
sans terminal par l'assistant « Première configuration » (voir ``core.bootstrap``).
"""

import secrets

from django.core.management.base import BaseCommand, CommandError

from companies.models import BUSINESS_TYPE_CHOICES
from core.bootstrap import bootstrap_client


class Command(BaseCommand):
    help = "Initialise une installation cliente (société, propriétaire, licence) sans donnée démo."

    def add_arguments(self, parser):
        parser.add_argument("--company", required=True, help="Nom de la société cliente.")
        parser.add_argument("--email", required=True, help="E-mail du compte propriétaire (super-admin).")
        parser.add_argument("--password", default="", help="Mot de passe temporaire (sinon : généré).")
        parser.add_argument("--pin", default="", help="PIN caisse du propriétaire, 6 à 8 chiffres (sinon : généré).")
        parser.add_argument("--city", default="Kinshasa", help="Ville du magasin principal.")
        parser.add_argument("--country", default="RD Congo", help="Pays de la société.")
        parser.add_argument(
            "--business-type",
            default="general",
            choices=[code for code, _label in BUSINESS_TYPE_CHOICES],
            help="Profil d'activité (défaut : general).",
        )
        parser.add_argument("--months", type=int, default=12, help="Durée de la première licence (mois).")
        parser.add_argument("--devices", type=int, default=1, help="Nombre de caisses activables.")

    def handle(self, *args, **options):
        pin = options["pin"] or f"{secrets.randbelow(900000) + 100000}"
        try:
            result = bootstrap_client(
                company_name=options["company"],
                email=options["email"],
                pin=pin,
                password=options["password"],
                city=options["city"],
                country=options["country"],
                business_type=options["business_type"],
                months=options["months"],
                devices=options["devices"],
            )
        except RuntimeError as exc:
            raise CommandError(
                f"{exc} Utilisez le générateur de clés pour créer d'autres licences."
            ) from exc

        license_obj = result.license
        self.stdout.write(self.style.SUCCESS(f"Installation initialisée : {result.company.name}"))
        self.stdout.write(f"  Clé de licence  : {license_obj.key}")
        self.stdout.write(f"  Valide jusqu'au : {license_obj.expires_at:%d/%m/%Y} · {license_obj.max_devices} poste(s)")
        self.stdout.write(f"  Compte          : {result.owner.email}")
        self.stdout.write(f"  Mot de passe    : {result.password}  (à changer à la première connexion)")
        self.stdout.write(f"  PIN caisse      : {pin}")
