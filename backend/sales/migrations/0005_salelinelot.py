import django.db.models.deletion
from decimal import Decimal
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("inventory", "0002_stocksnapshot"),
        ("sales", "0004_sales_currency_verification"),
    ]

    operations = [
        migrations.CreateModel(
            name="SaleLineLot",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("code", models.CharField(blank=True, max_length=64)),
                ("expiry_date", models.DateField(blank=True, null=True)),
                ("quantity", models.DecimalField(decimal_places=3, max_digits=14)),
                ("returned_quantity", models.DecimalField(decimal_places=3, default=Decimal("0"), max_digits=14)),
                ("unit_cost", models.DecimalField(decimal_places=2, default=Decimal("0"), max_digits=12)),
                (
                    "lot",
                    models.ForeignKey(
                        blank=True,
                        null=True,
                        on_delete=django.db.models.deletion.SET_NULL,
                        related_name="sale_lines",
                        to="inventory.lot",
                    ),
                ),
                (
                    "sale_line",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="lot_lines",
                        to="sales.saleline",
                    ),
                ),
            ],
            options={
                "verbose_name": "lot vendu",
                "verbose_name_plural": "lots vendus",
                "ordering": ["id"],
            },
        ),
    ]
