from django.db import migrations

CODE = "notification.manage"
APPROVER_SLUGS = ("super_admin", "manager")


def add_code(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(slug__in=APPROVER_SLUGS):
        permissions = list(role.permissions or [])
        if CODE in permissions:
            continue
        role.permissions = sorted([*permissions, CODE])
        role.save(update_fields=["permissions"])


def remove_code(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(slug__in=APPROVER_SLUGS):
        permissions = [code for code in (role.permissions or []) if code != CODE]
        role.permissions = permissions
        role.save(update_fields=["permissions"])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0011_caissier_sans_quantite_stock"),
    ]

    operations = [
        migrations.RunPython(add_code, remove_code),
    ]
