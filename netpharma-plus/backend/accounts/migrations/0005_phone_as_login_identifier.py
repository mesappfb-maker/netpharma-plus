# Compte caissier sans e-mail : le téléphone peut devenir l'identifiant de connexion.

import django.core.validators
import django.db.models.functions.text
from django.db import migrations, models


def blank_emails_to_null(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    User.objects.filter(email="").update(email=None)


def normalize_existing_phones(apps, schema_editor):
    from accounts.models import normalize_phone

    User = apps.get_model("accounts", "User")
    for row in User.objects.exclude(phone=""):
        canonical = normalize_phone(row.phone)
        if canonical != row.phone:
            User.objects.filter(pk=row.pk).update(phone=canonical)


def refuse_phone_duplicates(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    for phone in User.objects.exclude(phone="").values_list("phone", flat=True).distinct():
        owners = list(User.objects.filter(phone=phone).order_by("id").values_list("id", "email"))
        if len(owners) > 1:
            raise RuntimeError(
                f"Le numéro {phone} identifie déjà {len(owners)} comptes {owners} : "
                "un téléphone ne peut identifier qu'un seul compte, corrigez avant de migrer."
            )


def fill_missing_usernames(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    for row in User.objects.filter(username=""):
        User.objects.filter(pk=row.pk).update(username=(row.email or f"tel{row.phone}" or f"user{row.pk}")[:150])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0004_role_discount_approve_permission"),
        ("auth", "0012_alter_user_first_name_max_length"),
        ("branches", "0003_alter_branch_business_type"),
    ]

    operations = [
        migrations.RunPython(blank_emails_to_null, migrations.RunPython.noop),
        migrations.RunPython(normalize_existing_phones, migrations.RunPython.noop),
        migrations.RunPython(refuse_phone_duplicates, migrations.RunPython.noop),
        migrations.RunPython(fill_missing_usernames, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="user",
            name="email",
            field=models.EmailField(blank=True, max_length=254, null=True, unique=True, verbose_name="adresse e-mail"),
        ),
        migrations.AlterField(
            model_name="user",
            name="phone",
            field=models.CharField(
                blank=True,
                db_index=True,
                max_length=20,
                validators=[django.core.validators.RegexValidator("^\\+?[0-9 ().\\-]{6,20}$", "Numéro de téléphone invalide.")],
                verbose_name="téléphone",
            ),
        ),
        migrations.AddConstraint(
            model_name="user",
            constraint=models.UniqueConstraint(
                django.db.models.functions.text.Lower("phone"),
                condition=models.Q(("phone", ""), _negated=True),
                name="uniq_user_phone_when_set",
            ),
        ),
    ]
