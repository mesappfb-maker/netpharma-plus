from django.db import migrations


def uppercase_product_names(apps, schema_editor):
    """Les désignations du catalogue sont affichées en majuscules, y compris l'existant."""
    Product = apps.get_model("products", "Product")
    batch = []
    for product in Product.objects.only("id", "name").iterator(chunk_size=500):
        cleaned = " ".join(str(product.name or "").split()).upper()
        if cleaned and cleaned != product.name:
            product.name = cleaned
            batch.append(product)
        if len(batch) >= 500:
            Product.objects.bulk_update(batch, ["name"])
            batch.clear()
    if batch:
        Product.objects.bulk_update(batch, ["name"])


class Migration(migrations.Migration):

    dependencies = [
        ("products", "0004_productdocument_product_amm_document_and_more"),
    ]

    operations = [
        migrations.RunPython(uppercase_product_names, migrations.RunPython.noop),
    ]
