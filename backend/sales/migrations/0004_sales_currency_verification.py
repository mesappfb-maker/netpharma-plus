import uuid
from decimal import Decimal

import django.db.models.deletion
from django.db import migrations, models


def fill_tokens(apps, schema_editor):
    Sale = apps.get_model("sales", "Sale")
    for sale in Sale.objects.filter(verification_token__isnull=True).iterator():
        sale.verification_token = uuid.uuid4().hex
        sale.save(update_fields=["verification_token"])


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0001_initial"),
        ("sales", "0003_discountapproval"),
    ]

    operations = [
        migrations.AddField(
            model_name="sale",
            name="verification_token",
            field=models.CharField(
                blank=True, db_index=True, max_length=64, null=True, unique=True,
                help_text="Jeton aléatoire imprimé en QR sur le ticket pour vérifier l'authenticité.",
            ),
        ),
        migrations.AddField(
            model_name="payment",
            name="currency",
            field=models.ForeignKey(
                blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                related_name="payments", to="core.currency",
            ),
        ),
        migrations.AddField(
            model_name="payment",
            name="exchange_rate",
            field=models.DecimalField(
                decimal_places=8,
                default=Decimal("1"),
                help_text="Unités de la devise de la vente pour 1 unité de la devise du paiement.",
                max_digits=18,
            ),
        ),
        migrations.AddField(
            model_name="payment",
            name="amount_original",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=14, null=True),
        ),
        migrations.AddField(
            model_name="payment",
            name="tendered_original",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=14, null=True),
        ),
        migrations.AddField(
            model_name="payment",
            name="change_currency",
            field=models.ForeignKey(
                blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                related_name="payments_change", to="core.currency",
            ),
        ),
        migrations.AddField(
            model_name="payment",
            name="change_rate",
            field=models.DecimalField(
                decimal_places=8,
                default=Decimal("1"),
                help_text="Unités de la devise de la vente pour 1 unité de la devise de la monnaie rendue.",
                max_digits=18,
            ),
        ),
        migrations.AddField(
            model_name="payment",
            name="change_original",
            field=models.DecimalField(blank=True, decimal_places=2, max_digits=14, null=True),
        ),
        migrations.RunPython(fill_tokens, migrations.RunPython.noop),
    ]
