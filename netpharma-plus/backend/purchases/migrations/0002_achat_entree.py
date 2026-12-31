# Achats 1.1.0 : facture fournisseur, marge/remise sur les lignes et numéro d'entrée.

import django.core.validators
import django.db.models.functions.text
from decimal import Decimal
from django.conf import settings
from django.db import migrations, models

PREFIX = "ENT"


def backfill_references(apps, schema_editor):
    """Donne un numéro d'entrée aux réceptions déjà en base avant d'imposer l'unicité.

    Sans ce rattrapage, la contrainte UNIQUE échoue dès la deuxième réception historique :
    toutes portent la valeur vide laissée par l'ajout de colonne.
    """
    GoodsReceipt = apps.get_model("purchases", "GoodsReceipt")
    for receipt in GoodsReceipt.objects.filter(reference=""):
        company_id = receipt.order.company_id
        receipt.reference = f"{PREFIX}-{company_id:05d}-{receipt.pk:06d}"
        receipt.save(update_fields=["reference"])


class Migration(migrations.Migration):

    dependencies = [
        ("purchases", "0001_initial"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="goodsreceipt",
            name="reference",
            field=models.CharField(
                blank=True,
                db_index=True,
                help_text="Numéro d'entrée unique, généré à l'enregistrement.",
                max_length=32,
            ),
        ),
        migrations.RunPython(backfill_references, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="goodsreceipt",
            constraint=models.UniqueConstraint(
                django.db.models.functions.text.Lower("reference"), name="uniq_goods_receipt_reference"
            ),
        ),
        migrations.AddField(
            model_name="purchaseorder",
            name="invoice_date",
            field=models.DateField(blank=True, help_text="Date de la facture fournisseur.", null=True),
        ),
        migrations.AddField(
            model_name="purchaseorder",
            name="supplier_invoice_number",
            field=models.CharField(
                blank=True,
                help_text="Numéro de la facture papier du fournisseur, pour retrouver la pièce.",
                max_length=64,
            ),
        ),
        migrations.AddField(
            model_name="purchaseorderline",
            name="discount_percent",
            field=models.DecimalField(
                decimal_places=2,
                default=Decimal("0"),
                help_text="Remise consentie par le fournisseur, en pourcentage du prix d'achat unitaire.",
                max_digits=5,
                validators=[
                    django.core.validators.MinValueValidator(Decimal("0")),
                    django.core.validators.MaxValueValidator(Decimal("100")),
                ],
            ),
        ),
        migrations.AddField(
            model_name="purchaseorderline",
            name="expiry_date",
            field=models.DateField(
                blank=True, help_text="Date de péremption du lot, si l'article périme.", null=True
            ),
        ),
        migrations.AddField(
            model_name="purchaseorderline",
            name="lot_code",
            field=models.CharField(blank=True, help_text="Numéro de lot figurant sur la facture.", max_length=64),
        ),
        migrations.AddField(
            model_name="purchaseorderline",
            name="margin_type",
            field=models.CharField(
                choices=[
                    ("percent", "Pourcentage sur le prix d'achat"),
                    ("amount", "Montant ajouté au prix d'achat"),
                ],
                default="percent",
                max_length=8,
                verbose_name="type de marge",
            ),
        ),
        migrations.AddField(
            model_name="purchaseorderline",
            name="margin_value",
            field=models.DecimalField(
                decimal_places=2,
                default=Decimal("0"),
                help_text="Marge choisie : pourcentage (35 = +35 %) ou montant (260 = +260 FC).",
                max_digits=12,
            ),
        ),
        migrations.AddField(
            model_name="purchaseorderline",
            name="sale_price",
            field=models.DecimalField(
                blank=True,
                decimal_places=2,
                help_text="Prix de vente forcé ; vide = prix calculé depuis la marge.",
                max_digits=12,
                null=True,
            ),
        ),
    ]
