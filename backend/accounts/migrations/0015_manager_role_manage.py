from django.db import migrations

CODE = "role.manage"


def grant_manage(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug="manager"):
        permissions = set(role.permissions or [])
        permissions.add(CODE)
        role.permissions = sorted(permissions)
        role.save(update_fields=["permissions"])


def revoke_manage(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug="manager"):
        role.permissions = sorted(code for code in (role.permissions or []) if code != CODE)
        role.save(update_fields=["permissions"])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0014_manager_product_price_permission"),
    ]

    operations = [
        migrations.RunPython(grant_manage, revoke_manage),
    ]
