"""Import CSV des fournisseurs : code facultatif, relance sans doublon.

Un fournisseur est rattaché par son code s'il est fourni, sinon par son nom. Sans
code dans le fichier, le serveur en fabrique un à partir du nom (unique dans
l'entreprise), pour qu'une liste préparée dans Excel reste importable telle quelle.
"""

from __future__ import annotations

import re
import unicodedata

from django.db import transaction

from core.csv_io import EXTRA_KEY, ROW_KEY, cell, check_required_columns, table_reader
from purchases.models import Supplier

REQUIRED_COLUMNS = {"name"}
MAX_ROWS = 20000
PHONE_RE = re.compile(r"^\+?[0-9 ()\-\.]{6,20}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
CODE_FALLBACK = "FOU"


def _clean_code(raw: str) -> str:
    value = unicodedata.normalize("NFKD", raw or "").encode("ascii", "ignore").decode("ascii")
    value = re.sub(r"[^A-Za-z0-9]+", "-", value).strip("-").upper()
    return value[:32]


def _unique_code(company, base: str, *, ignore_id: int | None = None) -> str:
    root = _clean_code(base) or CODE_FALLBACK
    candidate = root
    suffix = 2
    while (
        Supplier.objects.filter(company=company, code__iexact=candidate)
        .exclude(pk=ignore_id)
        .exists()
    ):
        tail = f"-{suffix}"
        candidate = f"{root[: 32 - len(tail)]}{tail}"
        suffix += 1
    return candidate


def _find_existing(company, name, code):
    if code:
        found = Supplier.objects.filter(company=company, code__iexact=code).first()
        if found is not None:
            return found
    return Supplier.objects.filter(company=company, name__iexact=name).order_by("id").first()


@transaction.atomic
def import_suppliers(*, file_stream, company, user=None, dry_run=False):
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

        raw_code = cell(row, "code")
        code = _clean_code(raw_code) if raw_code else ""
        if raw_code and not code:
            errors.append({"row": index, "field": "code", "message": "Code invalide : lettres et chiffres attendus."})
            continue

        phone = cell(row, "phone")
        if phone and not PHONE_RE.match(phone):
            errors.append({"row": index, "field": "phone", "message": "Numéro de téléphone invalide."})
            continue
        email = cell(row, "email")
        if email and not EMAIL_RE.match(email):
            errors.append({"row": index, "field": "email", "message": "Adresse e-mail invalide."})
            continue

        key = (code or name).lower()
        if key in seen_keys:
            skipped.append({"row": index, "name": name, "reason": "Doublon dans le fichier."})
            continue
        seen_keys.add(key)

        existing = _find_existing(company, name, code)
        if existing is not None and code and existing.code.lower() != code.lower():
            conflict = Supplier.objects.filter(company=company, code__iexact=code).exclude(pk=existing.pk).exists()
            if conflict:
                errors.append(
                    {"row": index, "field": "code", "message": "Ce code est déjà utilisé par un autre fournisseur."}
                )
                continue

        if dry_run:
            (updated if existing is not None else created).append(
                {
                    "row": index,
                    "name": name,
                    "code": existing.code if existing is not None else (code or _unique_code(company, name)),
                }
            )
            continue

        if existing is not None:
            existing.name = name
            fields = ["name", "updated_at"]
            if code:
                existing.code = code
                fields.append("code")
            for field, key_name, limit in (
                ("contact", "contact", 128),
                ("phone", "phone", 20),
                ("email", "email", 254),
                ("address", "address", 255),
                ("payment_terms", "payment_terms", 64),
                ("notes", "notes", None),
            ):
                value = cell(row, key_name)
                if value:
                    setattr(existing, field, value[:limit] if limit else value)
                    fields.append(field)
            existing.save(update_fields=fields)
            updated.append({"row": index, "name": name, "code": existing.code})
            continue

        supplier = Supplier.objects.create(
            company=company,
            name=name,
            code=code or _unique_code(company, name),
            contact=cell(row, "contact")[:128],
            phone=phone,
            email=email,
            address=cell(row, "address")[:255],
            notes=cell(row, "notes"),
            payment_terms=cell(row, "payment_terms")[:64],
        )
        created.append({"row": index, "name": name, "code": supplier.code})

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
