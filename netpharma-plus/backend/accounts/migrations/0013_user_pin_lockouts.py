from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0012_notification_manage_permission"),
    ]

    operations = [
        migrations.AddField(
            model_name="user",
            name="pin_lockouts",
            field=models.PositiveIntegerField(
                default=0,
                help_text="Nombre de verrouillages PIN successifs : la durée double à chaque fois.",
            ),
        ),
    ]
