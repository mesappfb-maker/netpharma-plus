"""Le caissier ouvre et clôt sa caisse du jour, sans mettre la main sur le fond du gérant.

``cash.shift`` remplace ``cash.manage`` et ``cash.close`` dans le rôle caissier livré. Sur un poste
déjà installé, ces deux droits étaient écrits dans la colonne JSON du rôle : sans ce nettoyage, le
caissier continuerait à choisir lui-même son fond de caisse — précisément ce que le gérant ne veut
plus voir arriver. Le droit retiré reste recochable depuis l'écran des rôles, si un patron y tient.

Les rôles personnalisés d'une société ne sont pas touchés : seule la grille livrée avec la
plateforme change de politique ici.
"""

from django.db import migrations

SHIFT = "cash.shift"
VIEW = "cash.view"
MANAGER_ONLY = ("cash.manage", "cash.close", "expense.manage")
SLUGS = ("cashier", "manager")


def apply_shift_permission(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug__in=SLUGS):
        granted = set(role.permissions or [])
        granted.add(SHIFT)
        if role.slug == "cashier":
            granted.add(VIEW)
            granted -= set(MANAGER_ONLY)
        role.permissions = sorted(granted)
        role.save(update_fields=["permissions"])


def revert_shift_permission(apps, schema_editor):
    Role = apps.get_model("accounts", "Role")
    for role in Role.objects.filter(is_system=True, slug__in=SLUGS):
        granted = set(role.permissions or [])
        granted.discard(SHIFT)
        if role.slug == "cashier":
            granted.update({"cash.manage", "cash.close"})
        role.permissions = sorted(granted)
        role.save(update_fields=["permissions"])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0006_alter_loginlog_identifier"),
    ]

    operations = [
        migrations.RunPython(apply_shift_permission, revert_shift_permission),
    ]
