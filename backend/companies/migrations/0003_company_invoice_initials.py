from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("companies", "0002_initial"),
    ]

    operations = [
        migrations.AddField(
            model_name="company",
            name="invoice_initials",
            field=models.CharField(
                blank=True,
                help_text="Initiales du numéro de facture ; vide = déduites du nom.",
                max_length=4,
            ),
        ),
    ]
