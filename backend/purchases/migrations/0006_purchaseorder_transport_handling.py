from decimal import Decimal

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("purchases", "0005_purchaseorder_import_ref"),
    ]

    operations = [
        migrations.AddField(
            model_name="purchaseorder",
            name="transport_cost",
            field=models.DecimalField(
                decimal_places=2,
                default=Decimal("0"),
                help_text="Frais de transport payés pour cette entrée, enregistrés en dépense.",
                max_digits=14,
            ),
        ),
        migrations.AddField(
            model_name="purchaseorder",
            name="handling_cost",
            field=models.DecimalField(
                decimal_places=2,
                default=Decimal("0"),
                help_text="Frais de manutention (déchargement, porteurs) payés pour cette entrée, en dépense.",
                max_digits=14,
            ),
        ),
    ]
