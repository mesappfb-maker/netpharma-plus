"""Le caissier voit la disponibilité sans la quantité exacte du stock.

Le rôle ``cashier`` livré portait ``stock.quantity`` depuis 0010 parce que la caisse déduisait la
rupture d'une quantité ``null``. Le catalogue expose désormais ``stock_state`` (rupture / en stock /
non suivi) dès ``stock.view`` : le caissier n'a plus besoin de la quantité exacte, et le socle du
rôle cesse de la lui rendre.
"""

from django.db import migrations

QUANTITY = "stock.quantity"


def revoke_quantity(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug="cashier"):
        granted = set(role.permissions or [])
        if QUANTITY in granted:
            granted.discard(QUANTITY)
            role.permissions = sorted(granted)
            role.save(update_fields=["permissions"])


def grant_quantity(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug="cashier"):
        granted = set(role.permissions or [])
        granted.add(QUANTITY)
        role.permissions = sorted(granted)
        role.save(update_fields=["permissions"])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0010_caissier_quantites_stock"),
    ]

    operations = [
        migrations.RunPython(revoke_quantity, grant_quantity),
    ]
