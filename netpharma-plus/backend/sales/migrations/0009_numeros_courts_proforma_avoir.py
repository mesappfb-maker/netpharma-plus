"""Renumérote les proformas et avoirs déjà enregistrés au format long
(CODE-PF-AAMMJJ-0001 / CODE-AV-AAMMJJ-0001) vers le format court
initiales + P|A + jour/mois + séquence (FAP1912001 / FAA1912001).
"""

import re
import unicodedata

from django.db import migrations

_OLD_NUMBER = re.compile(r"^.+-(?P<marker>PF|AV)-(?P<date>\d{6})-(?P<sequence>\d+)$")


def _initials(company):
    def letters(value):
        normalized = unicodedata.normalize("NFKD", value or "")
        return "".join(ch for ch in normalized.upper() if "A" <= ch <= "Z")

    configured = letters(getattr(company, "invoice_initials", ""))
    if configured:
        return configured[:4]
    derived = letters(company.name)
    return derived[:2] if derived else "NP"


def _renumber(model, company_ids, old_marker, new_marker, unique_scope):
    taken = {}
    for existing in model.objects.all():
        taken.setdefault(unique_scope(existing), set()).add(existing.number)
    rows = []
    for row in model.objects.all().iterator(chunk_size=500):
        match = _OLD_NUMBER.match(row.number or "")
        if not match or match.group("marker") != old_marker:
            continue
        rows.append((row, match))
    rows.sort(key=lambda item: item[0].pk)
    for row, match in rows:
        day_month = match.group("date")[4:6] + match.group("date")[2:4]
        sequence = int(match.group("sequence"))
        stem = f"{company_ids[row.company_id]}{new_marker}{day_month}"
        scope = unique_scope(row)
        numbers = taken.setdefault(scope, set())
        number = f"{stem}{sequence:03d}"
        while number in numbers:
            sequence += 1
            number = f"{stem}{sequence:03d}"
        row.number = number
        row.save(update_fields=["number"])
        numbers.add(number)


def forwards(apps, schema_editor):
    Company = apps.get_model("companies", "Company")
    Proforma = apps.get_model("sales", "Proforma")
    Return = apps.get_model("sales", "Return")

    company_ids = {company.pk: _initials(company) for company in Company.objects.all()}
    if not company_ids:
        return

    # Proforma : unique à l'échelle de l'entreprise.
    _renumber(
        Proforma,
        company_ids,
        old_marker="PF",
        new_marker="P",
        unique_scope=lambda row: row.company_id,
    )
    # Avoir : unique à l'échelle de la branche.
    _renumber(
        Return,
        company_ids,
        old_marker="AV",
        new_marker="A",
        unique_scope=lambda row: (row.company_id, row.branch_id),
    )


class Migration(migrations.Migration):

    dependencies = [
        ("sales", "0008_sale_promotion_discount_saleline_promotion_discount_and_more"),
    ]

    operations = [
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
