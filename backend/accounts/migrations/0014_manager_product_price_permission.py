from django.db import migrations

CODE = "product.price"
MANAGER_SLUGS = ("manager",)


def add_code(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(slug__in=MANAGER_SLUGS):
        permissions = list(role.permissions or [])
        if CODE in permissions:
            continue
        role.permissions = sorted([*permissions, CODE])
        role.save(update_fields=["permissions"])


def remove_code(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(slug__in=MANAGER_SLUGS):
        role.permissions = [code for code in (role.permissions or []) if code != CODE]
        role.save(update_fields=["permissions"])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0013_user_pin_lockouts"),
    ]

    operations = [
        migrations.RunPython(add_code, remove_code),
    ]
