from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("customers", "0001_initial"),
    ]

    operations = [
        migrations.AddField(
            model_name="customer",
            name="account_group",
            field=models.CharField(blank=True, default="ACCOUNTS RECEIVABLE", max_length=64),
        ),
        migrations.AddField(
            model_name="customer",
            name="area",
            field=models.CharField(blank=True, help_text="Quartier ou zone.", max_length=64),
        ),
        migrations.AddField(
            model_name="customer",
            name="commune",
            field=models.CharField(blank=True, max_length=64),
        ),
        migrations.AddField(
            model_name="customer",
            name="id_nat",
            field=models.CharField(
                blank=True, help_text="Numéro d'Identification Nationale.", max_length=64
            ),
        ),
        migrations.AddField(
            model_name="customer",
            name="rccm",
            field=models.CharField(
                blank=True,
                help_text="Registre du Commerce et du Crédit Mobilier.",
                max_length=64,
            ),
        ),
        migrations.AddField(
            model_name="customer",
            name="sales_person",
            field=models.CharField(
                blank=True, help_text="Commercial rattaché au client.", max_length=120
            ),
        ),
        migrations.AddField(
            model_name="customer",
            name="sub_group",
            field=models.CharField(blank=True, default="LOCAL", max_length=32),
        ),
        migrations.AlterField(
            model_name="customer",
            name="tax_id",
            field=models.CharField(
                blank=True,
                help_text="Numéro d'impôt / identifiant fiscal du client.",
                max_length=64,
            ),
        ),
    ]
