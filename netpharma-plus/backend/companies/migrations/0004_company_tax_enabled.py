from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("companies", "0003_company_invoice_initials"),
    ]

    operations = [
        migrations.AddField(
            model_name="company",
            name="tax_enabled",
            field=models.BooleanField(
                default=True,
                help_text="Désactivée : ventes sans TVA et factures/tickets sans ligne TVA.",
            ),
        ),
    ]
