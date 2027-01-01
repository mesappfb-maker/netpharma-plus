from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("companies", "0004_company_tax_enabled"),
    ]

    operations = [
        migrations.AddField(
            model_name="company",
            name="website",
            field=models.CharField(
                blank=True,
                help_text="Site internet de la pharmacie, affiché sur le QR du ticket.",
                max_length=300,
            ),
        ),
    ]
