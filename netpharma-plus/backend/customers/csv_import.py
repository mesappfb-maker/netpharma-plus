"""Import CSV des clients, avec aperçu sans écriture et relance sans doublon.

Le fichier d'un gérant vient d'Excel : colonnes séparées par des virgules ou des
points-virgules, accents, téléphones avec espaces. Une ligne est rattachée au client
existant par son téléphone (unique par entreprise), sinon par son nom ; relancer le
même fichier met donc les fiches à jour au lieu de créer des doublons.
"""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation

from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction

from core.csv_io import EXTRA_KEY, ROW_KEY, cell, check_required_columns, table_reader
from core.fields import normalize_decimal_text
from customers.models import Customer, CustomerType

REQUIRED_COLUMNS = {"name"}
MAX_ROWS = 20000
PHONE_RE = re.compile(r"^\+?[0-9 ()\-\.]{6,20}$")

TYPE_ALIASES = {
    "individual": CustomerType.INDIVIDUAL,
    "particulier": CustomerType.INDIVIDUAL,
    "personne": CustomerType.INDIVIDUAL,
    "client": CustomerType.INDIVIDUAL,
    "company": CustomerType.COMPANY,
    "societe": CustomerType.COMPANY,
    "société": CustomerType.COMPANY,
    "entreprise": CustomerType.COMPANY,
}


def _decimal(value, field, row, errors):
    if value in (None, ""):
        return None
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return Decimal(str(value))
        return Decimal(normalize_decimal_text(str(value)))
    except (InvalidOperation, ValueError):
        errors.append({"row": row, "field": field, "message": "Valeur numérique invalide."})
        return None


def _customer_type(raw, row, errors):
    value = (raw or "").strip().lower()
    if not value:
        return None
    if value in TYPE_ALIASES:
        return TYPE_ALIASES[value]
    errors.append(
        {
            "row": row,
            "field": "customer_type",
            "message": "Type inconnu : écrivez « particulier » ou « société ».",
        }
    )
    return None


def _clean_phone(raw, row, errors):
    value = (raw or "").strip()
    if value and not PHONE_RE.match(value):
        errors.append({"row": row, "field": "phone", "message": "Numéro de téléphone invalide."})
        return None
    return value


def _clean_email(raw, row, errors):
    value = (raw or "").strip()
    if value:
        try:
            validate_email(value)
        except ValidationError:
            errors.append({"row": row, "field": "email", "message": "Adresse e-mail invalide."})
            return None
    return value


def _find_existing(company, name, phone):
    if phone:
        found = Customer.objects.filter(company=company, phone__iexact=phone).first()
        if found is not None:
            return found
    return Customer.objects.filter(company=company, name__iexact=name).order_by("id").first()


@transaction.atomic
def import_customers(*, file_stream, company, user=None, dry_run=False):
    reader = table_reader(file_stream, restkey=EXTRA_KEY)
    check_required_columns(reader.fieldnames, REQUIRED_COLUMNS)

    errors, created, updated, skipped = [], [], [], []
    seen_keys = set()

    for position, row in enumerate(reader, start=2):
        index = row.pop(ROW_KEY, position)
        if index - 2 > MAX_ROWS:
            errors.append({"row": index, "field": "file", "message": f"Trop de lignes (max {MAX_ROWS})."})
            break
        if row.get(EXTRA_KEY):
            errors.append(
                {
                    "row": index,
                    "field": "ligne",
                    "message": "Ligne plus longue que l'en-tête : une valeur contenant le séparateur "
                    "doit être entre guillemets.",
                }
            )
            continue

        name = cell(row, "name")
        if not name:
            errors.append({"row": index, "field": "name", "message": "Nom manquant."})
            continue
        if len(name) > 160:
            errors.append({"row": index, "field": "name", "message": "Nom trop long (160 caractères maximum)."})
            continue

        phone = _clean_phone(cell(row, "phone"), index, errors)
        email = _clean_email(cell(row, "email"), index, errors)
        raw_type = cell(row, "customer_type")
        customer_type = _customer_type(raw_type, index, errors)
        raw_credit = cell(row, "credit_limit")
        credit_limit = _decimal(raw_credit or None, "credit_limit", index, errors) if raw_credit else None
        if phone is None or email is None or (raw_type and customer_type is None):
            continue
        if credit_limit is not None and credit_limit < 0:
            errors.append({"row": index, "field": "credit_limit", "message": "Le plafond ne peut pas être négatif."})
            continue

        key = phone.lower() if phone else name.lower()
        if key in seen_keys:
            skipped.append({"row": index, "name": name, "reason": "Doublon dans le fichier."})
            continue
        seen_keys.add(key)

        existing = _find_existing(company, name, phone)
        code = existing.code if existing is not None else ""

        if existing is not None and phone and existing.phone.lower() != phone.lower():
            conflict = Customer.objects.filter(company=company, phone__iexact=phone).exclude(pk=existing.pk).exists()
            if conflict:
                errors.append(
                    {"row": index, "field": "phone", "message": "Ce téléphone appartient déjà à un autre client."}
                )
                continue

        if dry_run:
            (updated if existing is not None else created).append(
                {"row": index, "name": name, "code": code}
            )
            continue

        if existing is not None:
            existing.name = name
            fields = ["name", "updated_at"]
            if phone:
                existing.phone = phone
                fields.append("phone")
            if email:
                existing.email = email
                fields.append("email")
            city = cell(row, "city")
            if city:
                existing.city = city
                fields.append("city")
            address = cell(row, "address")
            if address:
                existing.address = address
                fields.append("address")
            if customer_type is not None:
                existing.customer_type = customer_type
                fields.append("customer_type")
            if credit_limit is not None:
                existing.credit_limit = credit_limit
                fields.append("credit_limit")
            notes = cell(row, "notes")
            if notes:
                existing.notes = notes
                fields.append("notes")
            existing.save(update_fields=fields)
            updated.append({"row": index, "name": name, "code": existing.code})
            continue

        customer = Customer.objects.create(
            company=company,
            name=name,
            phone=phone,
            email=email,
            city=cell(row, "city"),
            address=cell(row, "address"),
            customer_type=customer_type or CustomerType.INDIVIDUAL,
            credit_limit=credit_limit if credit_limit is not None else Decimal("0"),
            notes=cell(row, "notes"),
            created_by=user,
        )
        created.append({"row": index, "name": name, "code": customer.code})

    return {
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "summary": {
            "created": len(created),
            "updated": len(updated),
            "skipped": len(skipped),
            "errors": len(errors),
            "categories": 0,
        },
    }
