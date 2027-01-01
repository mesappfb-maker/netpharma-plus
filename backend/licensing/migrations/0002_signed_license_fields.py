import django.db.models.deletion
from django.db import migrations, models

import licensing.models


class Migration(migrations.Migration):

    dependencies = [
        ("licensing", "0001_initial"),
    ]

    operations = [
        migrations.AlterField(
            model_name="license",
            name="key",
            field=models.CharField(default=licensing.models.generate_license_key, max_length=1024, unique=True),
        ),
        migrations.AddField(
            model_name="license",
            name="license_uid",
            field=models.CharField(blank=True, db_index=True, max_length=64),
        ),
        migrations.AddField(
            model_name="license",
            name="machine_code",
            field=models.CharField(blank=True, max_length=32),
        ),
        migrations.AddField(
            model_name="license",
            name="plan_type",
            field=models.CharField(
                blank=True,
                choices=[("lifetime", "À vie"), ("trial", "Essai"), ("subscription", "Abonnement")],
                max_length=16,
            ),
        ),
        migrations.AddField(
            model_name="license",
            name="signed_key",
            field=models.TextField(blank=True),
        ),
    ]
