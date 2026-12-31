"""Le caissier voit les quantités en stock : sans ce droit, la caisse affiche tout à zéro.

Le rôle ``cashier`` livré donnait ``stock.view`` mais pas ``stock.quantity`` : les sérialiseurs
remplaçaient chaque quantité par ``null`` et l'écran de vente en déduisait « rupture » sur tout le
catalogue. Le socle du rôle porte désormais le droit, et la colonne JSON est remise à jour pour
les rôles système déjà installés.
"""

from django.db import migrations

QUANTITY = "stock.quantity"


def grant_quantity(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug="cashier"):
        granted = set(role.permissions or [])
        granted.add(QUANTITY)
        role.permissions = sorted(granted)
        role.save(update_fields=["permissions"])


def revoke_quantity(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug="cashier"):
        granted = set(role.permissions or [])
        granted.discard(QUANTITY)
        role.permissions = sorted(granted)
        role.save(update_fields=["permissions"])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0009_role_update_manage_permission"),
    ]

    operations = [
        migrations.RunPython(grant_quantity, revoke_quantity),
    ]
