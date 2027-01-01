from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("purchases", "0004_stockrequest"),
    ]

    operations = [
        migrations.AddField(
            model_name="purchaseorder",
            name="import_ref",
            field=models.CharField(
                blank=True,
                db_index=True,
                help_text="Identifiant de la fiche d'entrée importée (anti-doublon).",
                max_length=64,
            ),
        ),
        migrations.AddConstraint(
            model_name="purchaseorder",
            constraint=models.UniqueConstraint(
                condition=models.Q(("import_ref", ""), _negated=True),
                fields=("company", "import_ref"),
                name="uniq_purchase_import_ref_per_company",
            ),
        ),
    ]
