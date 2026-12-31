"""Catalogue de référence pharmaceutique embarqué et import sans doublon.

Le fichier ``data/catalogue_reference.json.gz`` est construit par
``packaging/generer_catalogue_reference.py`` à partir du dictionnaire enrichi. Il contient
l'identification des produits (DCI, dosage, forme, marque, conditionnement, code-barres, AMM,
source et niveau de vérification) mais **aucun prix** et **aucun contenu médical** (posologie,
indications, contre-indications) : ces informations restent à compléter par le pharmacien.
"""

from __future__ import annotations

import gzip
import json
import re
import sys
import unicodedata
from functools import lru_cache
from pathlib import Path

from django.db import transaction
from django.db.models import Count, Max, Q

from audit.services import record_audit
from products.models import Category, Product, ProductVariant
from products.presentations import abbreviate_form, default_pharmacy_unit
from products.services import ensure_default_variant

DATA_FILE = "catalogue_reference.json.gz"
NON_ALNUM = re.compile(r"[^A-Z0-9]+")
MAX_REPORT_ROWS = 100
MAX_SELECTION = 10000


def _data_candidates() -> list[Path]:
    candidates = [Path(__file__).resolve().parent / "data" / DATA_FILE]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "products" / "data" / DATA_FILE)
    return candidates


@lru_cache(maxsize=1)
def load_catalog() -> dict:
    for candidate in _data_candidates():
        if candidate.exists():
            with gzip.open(candidate, "rt", encoding="utf-8") as handle:
                data = json.load(handle)
            return {"meta": data.get("meta", {}), "products": list(data.get("products", []))}
    return {
        "meta": {"total": 0, "categories": [], "notice": "Catalogue de référence indisponible."},
        "products": [],
    }


def catalog_meta() -> dict:
    return load_catalog()["meta"]


def catalog_products() -> list[dict]:
    return load_catalog()["products"]


def normalize_text(value) -> str:
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    return NON_ALNUM.sub(" ", text.upper()).strip()


def signature(value) -> str:
    """Clé de comparaison robuste pour le catalogue et les doublons.

    Casse, accents, espaces et ponctuation sont indifférents ; la frontière chiffre/lettre
    est marquée (« 250mg » = « 250 mg ») mais « 1,5 % » reste distinct de « 15 % ».
    """
    text = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    text = NON_ALNUM.sub(" ", text.upper()).strip()
    text = re.sub(r"(?<=[0-9])(?=[A-Z])|(?<=[A-Z])(?=[0-9])", " ", text)
    return " ".join(text.split())


def compact_key(value) -> str:
    """Clé de comparaison robuste des noms, dosages, formes et conditionnements."""
    return signature(value)


def display_upper_name(value) -> str:
    return " ".join(str(value or "").split()).strip().upper()


def candidate_keys(name, dosage="", form="", packaging="") -> set[str]:
    base = str(name or "").strip()
    dosage = str(dosage or "").strip()
    form = abbreviate_form(str(form or "").strip())
    packaging = str(packaging or "").strip()
    names = [base]
    values = [base]
    if dosage:
        values.append(f"{base} {dosage}")
    if form:
        values.append(f"{base} {form}")
    if dosage and form:
        values.append(f"{base} {dosage} {form}")
    if packaging:
        for value in list(values):
            values.append(f"{value} {packaging}")
    return {key for key in (compact_key(value) for value in values) if key}


def _compatible(existing: Product, item: dict) -> bool:
    """Compare les champs pharmaceutiques quand le produit existant les porte déjà."""
    pairs = (
        (existing.dosage, item.get("dosage")),
        (abbreviate_form(existing.form), abbreviate_form(item.get("form"))),
        (existing.packaging, item.get("packaging")),
    )
    for left, right in pairs:
        left_key, right_key = compact_key(left), compact_key(right)
        if left_key and right_key and left_key != right_key:
            return False
    return True


class ExistingIndex:
    """Instantané des produits de l'entreprise pour reconnaître sans requête par ligne."""

    def __init__(self, company):
        self.company = company
        self.by_reference: dict[str, Product] = {}
        self.by_barcode: dict[str, Product] = {}
        self.by_name: dict[str, list[Product]] = {}
        products = list(
            Product.objects.filter(company=company)
            .prefetch_related("variants")
            .order_by("id")
        )
        for product in products:
            self._register(product)
            for variant in product.variants.all():
                barcode = (variant.barcode or "").strip()
                if barcode and barcode not in self.by_barcode:
                    self.by_barcode[barcode] = product

    def _keys_for(self, product: Product) -> set[str]:
        return candidate_keys(product.name, product.dosage, product.form, product.packaging)

    def _register(self, product: Product) -> None:
        if product.reference_id:
            self.by_reference[product.reference_id.upper()] = product
        for key in self._keys_for(product):
            bucket = self.by_name.setdefault(key, [])
            if product not in bucket:
                bucket.append(product)

    def add_product(self, product: Product) -> None:
        self._register(product)
        for variant in product.variants.all():
            barcode = (variant.barcode or "").strip()
            if barcode:
                self.by_barcode[barcode] = product

    def add_simulated(self, product: Product) -> None:
        """Aperçu : enregistre un produit fictif dans l'index sans toucher à la base."""
        self._register(product)

    def add_barcode(self, barcode: str, product: Product) -> None:
        if barcode:
            self.by_barcode[barcode.strip()] = product

    def barcode_used(self, barcode: str, *, exclude_product_id: int | None = None) -> bool:
        if not barcode:
            return False
        owner = self.by_barcode.get(barcode.strip())
        return owner is not None and owner.pk != exclude_product_id

    def match(self, item: dict) -> Product | None:
        ref = str(item.get("id") or "").upper()
        if ref and ref in self.by_reference:
            return self.by_reference[ref]
        barcodes = [item.get("barcode") or "", *(item.get("alternate_barcodes") or [])]
        for barcode in barcodes:
            code = str(barcode or "").strip()
            if code and code in self.by_barcode:
                return self.by_barcode[code]
        keys = candidate_keys(
            item.get("name"), item.get("dosage"), item.get("form"), item.get("packaging")
        )
        for key in keys:
            for product in self.by_name.get(key, []):
                if _compatible(product, item):
                    return product
        return None

    def variant_for(self, product: Product) -> ProductVariant | None:
        variants = list(product.variants.all())
        if not variants:
            return None
        return next((variant for variant in variants if variant.is_default), variants[0])

    def barcode_for_variant(self, product: Product) -> str:
        variant = self.variant_for(product)
        return (variant.barcode or "").strip() if variant else ""


_INDEX_CACHE: dict[int, tuple[tuple, "ExistingIndex"]] = {}


def _index_fingerprint(company) -> tuple:
    products = Product.objects.filter(company=company).aggregate(
        count=Count("id"), last_id=Max("id"), updated=Max("updated_at")
    )
    variants = ProductVariant.objects.filter(product__company=company).aggregate(
        count=Count("id"), last_id=Max("id"), updated=Max("updated_at")
    )
    return (
        products["count"],
        products["last_id"],
        products["updated"],
        variants["count"],
        variants["last_id"],
        variants["updated"],
    )


def cached_existing_index(company) -> "ExistingIndex":
    """Index en lecture seule, réutilisé tant que produits et variantes n'ont pas bougé.

    Sa construction parcourt tout le catalogue (plusieurs secondes sur des milliers de
    références) : sans cache, chaque changement de filtre du référentiel la refaisait.
    """
    cached = _INDEX_CACHE.get(company.pk)
    if cached is not None and cached[0] == _index_fingerprint(company):
        return cached[1]
    index = ExistingIndex(company)
    _INDEX_CACHE[company.pk] = (_index_fingerprint(company), index)
    return index


def serialize_item(item: dict, index: ExistingIndex) -> dict:
    product = index.match(item)
    source = item.get("source") or {}
    return {
        "id": item["id"],
        "n": item["n"],
        "name": item["name"],
        "category": item["category"],
        "barcode": item.get("barcode") or "",
        "alternate_barcodes": list(item.get("alternate_barcodes") or []),
        "sale_mode": item.get("sale_mode") or "detail",
        "sale_mode_label": "Gros" if item.get("sale_mode") == "whole" else "Détail",
        "package_size": item.get("package_size"),
        "dci": item.get("dci") or "",
        "dosage": item.get("dosage") or "",
        "form": abbreviate_form(item.get("form") or ""),
        "brand": item.get("brand") or "",
        "packaging": item.get("packaging") or "",
        "verification": item.get("verification") or "a-confirmer",
        "verification_label": "Vérifié" if item.get("verification") == "verifie" else "À confirmer",
        "source_doc": source.get("doc") or "",
        "source_item": source.get("item") or "",
        "source_page": source.get("page"),
        "source_note": source.get("note") or "",
        "amm": source.get("amm") or "",
        "amm_doc": source.get("amm_doc") or "",
        "imported": product is not None,
        "product_id": product.pk if product is not None else None,
        "product_status": product.status if product is not None else None,
    }


CATALOG_LETTERS = tuple("ABCDEFGHIJKLMNOPQRSTUVWXYZ") + ("#",)
VALID_CATALOG_LETTERS = frozenset(CATALOG_LETTERS)


def catalog_letter_key(item: dict) -> str:
    initial = (normalize_text(item.get("name"))[:1] or "#")
    return initial if initial in VALID_CATALOG_LETTERS and initial != "#" else "#"


def catalog_sort_key(item: dict):
    return (
        normalize_text(item.get("name")),
        normalize_text(item.get("dosage")),
        int(item.get("n") or 0),
    )


def _search_blob(item: dict) -> str:
    source = item.get("source") or {}
    parts = [
        item.get("id"), item.get("name"), item.get("dci"), item.get("dosage"), item.get("form"),
        item.get("form_full"), item.get("brand"), item.get("packaging"), item.get("category"),
        item.get("barcode"), " ".join(item.get("alternate_barcodes") or []), source.get("doc"),
        source.get("item"), source.get("amm"), source.get("note"),
    ]
    return normalize_text(" ".join(str(part or "") for part in parts))


def filter_catalog(
    items: list[dict] | None = None,
    *,
    search: str = "",
    category: str = "",
    verification: str = "",
    source_doc: str = "",
    imported: str = "",
    has_amm: bool = False,
    letter: str = "",
    sort: str = "",
    index: ExistingIndex | None = None,
) -> list[dict]:
    rows = list(items if items is not None else catalog_products())
    tokens = [token for token in normalize_text(search).split() if token]
    if tokens:
        rows = [item for item in rows if all(token in _search_blob(item) for token in tokens)]
    if category:
        rows = [item for item in rows if item.get("category") == category]
    if verification:
        rows = [item for item in rows if item.get("verification") == verification]
    if source_doc:
        rows = [item for item in rows if (item.get("source") or {}).get("doc") == source_doc]
    if has_amm:
        rows = [item for item in rows if (item.get("source") or {}).get("amm")]
    if imported and index is not None:
        if imported == "yes":
            rows = [item for item in rows if index.match(item) is not None]
        elif imported == "no":
            rows = [item for item in rows if index.match(item) is None]
    if letter:
        wanted_letter = letter.strip().upper()
        rows = [item for item in rows if catalog_letter_key(item) == wanted_letter]
    if sort == "name":
        rows.sort(key=catalog_sort_key)
    elif sort == "-name":
        rows.sort(key=catalog_sort_key, reverse=True)
    return rows


def _category_for(name: str, company, cache: dict, created_names: set[str], dry_run: bool):
    clean_name = " ".join(str(name or "Autres").split())[:128] or "Autres"
    key = (None, clean_name.lower())
    node = cache.get(key)
    if node is not None:
        return node
    if dry_run:
        node = Category(company=company, name=clean_name)
    else:
        node = Category.objects.create(company=company, name=clean_name)
    cache[key] = node
    created_names.add(clean_name)
    return node


def _append_limited(bucket: list[dict], entry: dict) -> None:
    if len(bucket) < MAX_REPORT_ROWS:
        bucket.append(entry)


@transaction.atomic
def import_reference_catalog(
    *,
    company,
    user=None,
    ids: list[str] | None = None,
    all_matching: bool = False,
    search: str = "",
    category: str = "",
    verification: str = "",
    source_doc: str = "",
    imported: str = "",
    has_amm: bool = False,
    letter: str = "",
    dry_run: bool = True,
    request=None,
) -> dict:
    """Importe tout ou partie du catalogue embarqué, sans doublon.

    La correspondance suit cet ordre : identifiant de référence, code-barres (principal puis
    alternatifs), puis clé de nom normalisée avec contrôle de compatibilité dosage/forme/
    conditionnement. Un produit déjà rattaché à une autre référence n'est jamais écrasé.
    """
    catalog = catalog_products()
    by_id = {item["id"]: item for item in catalog}
    index = ExistingIndex(company)
    if all_matching:
        selection = filter_catalog(
            catalog,
            search=search,
            category=category,
            verification=verification,
            source_doc=source_doc,
            imported=imported,
            has_amm=has_amm,
            letter=letter,
            index=index,
        )
    else:
        wanted = []
        seen_ids = set()
        for raw in ids or []:
            ref = str(raw or "").strip().upper()
            if ref and ref not in seen_ids and ref in by_id:
                wanted.append(ref)
                seen_ids.add(ref)
        selection = [by_id[ref] for ref in wanted]
    if len(selection) > MAX_SELECTION:
        selection = selection[:MAX_SELECTION]
    if not selection:
        raise ValueError("Aucune référence sélectionnée : choisissez au moins un produit du catalogue.")

    index = ExistingIndex(company)
    category_cache = {
        (existing.parent_id, existing.name.lower()): existing
        for existing in Category.objects.filter(company=company).select_related("parent")
    }
    categories_created: set[str] = set()
    created: list[dict] = []
    updated: list[dict] = []
    skipped: list[dict] = []
    errors: list[dict] = []
    counts = {"created": 0, "updated": 0, "skipped": 0, "errors": 0}
    claimed: set[int] = set()
    pending_barcodes: set[str] = set()
    simulated_id = 0

    for item in selection:
        ref_id = item["id"]
        item_barcode = str(item.get("barcode") or "").strip()
        try:
            product = index.match(item)
            if product is not None:
                if product.pk < 0:
                    # Aperçu : ce produit fictif vient d'être créé plus haut dans la sélection.
                    counts["skipped"] += 1
                    _append_limited(
                        skipped,
                        {
                            "id": ref_id,
                            "name": item["name"],
                            "reason": f"Déjà rattaché à la référence {product.reference_id}.",
                        },
                    )
                    continue
                if product.pk in claimed:
                    counts["skipped"] += 1
                    _append_limited(
                        skipped,
                        {"id": ref_id, "name": item["name"], "reason": "Doublon : déjà rattaché à une autre référence."},
                    )
                    continue
                if product.status == Product.Status.ARCHIVED:
                    counts["skipped"] += 1
                    _append_limited(
                        skipped,
                        {"id": ref_id, "name": item["name"], "reason": "Produit archivé : import ignoré."},
                    )
                    continue
                if product.reference_id and product.reference_id.upper() != ref_id:
                    counts["skipped"] += 1
                    _append_limited(
                        skipped,
                        {
                            "id": ref_id,
                            "name": item["name"],
                            "reason": f"Déjà rattaché à la référence {product.reference_id}.",
                        },
                    )
                    continue
                claimed.add(product.pk)
                planned = _planned_changes(product, item)
                needs_category = product.category_id is None
                variant = index.variant_for(product)
                current_barcode = (variant.barcode or "").strip() if variant else ""
                needs_barcode = bool(
                    item_barcode
                    and variant is not None
                    and not current_barcode
                    and not index.barcode_used(item_barcode, exclude_product_id=product.pk)
                    and item_barcode not in pending_barcodes
                )
                if not planned and not needs_category and not needs_barcode:
                    counts["skipped"] += 1
                    _append_limited(
                        skipped,
                        {"id": ref_id, "name": item["name"], "reason": "Déjà à jour : aucune modification."},
                    )
                    continue
                counts["updated"] += 1
                _append_limited(
                    updated,
                    {
                        "id": ref_id,
                        "product_id": product.pk,
                        "name": product.name,
                        "reference_name": item["name"],
                        "barcode": item_barcode if needs_barcode else current_barcode,
                        "fields": sorted([*planned.keys(), *(["category"] if needs_category else [])]),
                    },
                )
                if dry_run:
                    continue
                changed = _apply_catalog_fields(
                    product, item, category_cache, categories_created, index, company, planned=planned
                )
                if changed:
                    product.save(update_fields=[*changed, "updated_at"])
                _attach_barcode(product, item, index, pending_barcodes)
                continue

            # Aucun produit existant : création (ou simulation en aperçu).
            if item_barcode and (index.barcode_used(item_barcode) or item_barcode in pending_barcodes):
                counts["skipped"] += 1
                _append_limited(
                    skipped,
                    {"id": ref_id, "name": item["name"], "reason": "Code-barres déjà présent dans le catalogue."},
                )
                continue
            counts["created"] += 1
            if dry_run:
                simulated_id -= 1
                dummy = Product(
                    pk=simulated_id,
                    company=company,
                    name=display_upper_name(item["name"])[:160],
                    reference_id=ref_id,
                    dosage=(item.get("dosage") or "")[:80],
                    form=abbreviate_form(item.get("form") or "")[:80],
                    packaging=(item.get("packaging") or "")[:120],
                )
                index.add_simulated(dummy)
                if item_barcode:
                    pending_barcodes.add(item_barcode)
                    index.by_barcode[item_barcode] = dummy
                _append_limited(
                    created,
                    {"id": ref_id, "name": item["name"], "barcode": item_barcode, "category": item["category"]},
                )
                # Les catégories à créer sont comptées sans écriture.
                _category_for(item["category"], company, category_cache, categories_created, dry_run=True)
                continue

            category = _category_for(
                item["category"], company, category_cache, categories_created, dry_run=False
            )
            product = Product.objects.create(
                company=company,
                category=category,
                name=display_upper_name(item["name"])[:160],
                description="",
                brand=(item.get("brand") or "")[:80],
                type=Product.Type.BATCH,
                base_unit=default_pharmacy_unit(item.get("form"), item.get("packaging")),
                track_stock=True,
                has_lots=True,
                has_expiry=True,
                is_weighted=False,
                min_stock=0,
                cost_price=0,
                sale_price=0,
                currency=company.base_currency,
                dci=(item.get("dci") or "")[:160],
                dosage=(item.get("dosage") or "")[:80],
                form=abbreviate_form(item.get("form") or "")[:80],
                packaging=(item.get("packaging") or "")[:120],
                amm_number=((item.get("source") or {}).get("amm") or "")[:80],
                amm_document=((item.get("source") or {}).get("amm_doc") or "")[:120],
                reference_id=ref_id,
                reference_source=((item.get("source") or {}).get("doc") or "")[:80],
                reference_item=((item.get("source") or {}).get("item") or "")[:120],
                reference_page=str((item.get("source") or {}).get("page") or "")[:16],
                verification_status=(
                    Product.Verification.VERIFIED
                    if item.get("verification") == "verifie"
                    else Product.Verification.TO_CONFIRM
                ),
                catalog_note=((item.get("source") or {}).get("note") or ""),
                sale_mode=item.get("sale_mode") or "",
                package_size=item.get("package_size"),
                created_by=user,
            )
            variant = ensure_default_variant(product)
            variant.price = 0
            variant.cost = 0
            if not variant.currency_id:
                variant.currency = company.base_currency
            if item_barcode and not index.barcode_used(item_barcode) and item_barcode not in pending_barcodes:
                variant.barcode = item_barcode
                pending_barcodes.add(item_barcode)
                index.add_barcode(item_barcode, product)
            variant.save()
            index.add_product(product)
            _append_limited(
                created,
                {
                    "id": ref_id,
                    "product_id": product.pk,
                    "name": product.name,
                    "barcode": variant.barcode,
                    "category": category.name,
                },
            )
        except Exception as exc:  # une ligne ne doit pas faire perdre tout le rapport
            counts["errors"] += 1
            _append_limited(errors, {"id": ref_id, "name": item.get("name", ""), "message": str(exc)[:240]})

    warnings = []
    if counts["created"] > 0:
        warnings.append(
            "Prix laissés à 0 : le catalogue de référence ne contient aucun prix. "
            "Renseignez le prix d'achat et le prix de vente avant la première vente."
        )
    if counts["created"] > 0 or counts["updated"] > 0:
        warnings.append(
            "Aucune posologie ni indication n'est générée automatiquement : complétez la fiche "
            "et joignez les documents validés (notice, AMM) dans le dossier du produit."
        )
    if counts["created"] + counts["updated"] + counts["skipped"] + counts["errors"] > (
        len(created) + len(updated) + len(skipped) + len(errors)
    ):
        warnings.append(
            f"Rapport tronqué à {MAX_REPORT_ROWS} lignes par liste ; les totaux du résumé restent complets."
        )

    report = {
        "dry_run": dry_run,
        "selected": len(selection),
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
        "warnings": warnings,
        "summary": {
            "selected": len(selection),
            "created": counts["created"],
            "updated": counts["updated"],
            "skipped": counts["skipped"],
            "errors": counts["errors"],
            "categories": len(categories_created),
        },
    }
    if not dry_run:
        record_audit(
            request=request,
            user=user,
            company=company,
            action="create",
            model_name="ReferenceCatalog",
            object_id=str(company.pk),
            reason=f"Import catalogue de référence : {counts['created']} créé(s), {counts['updated']} mis à jour",
            changes={
                "selected": len(selection),
                "created": counts["created"],
                "updated": counts["updated"],
                "skipped": counts["skipped"],
                "errors": counts["errors"],
                "categories": len(categories_created),
                "prices_left_zero": True,
            },
        )
    return report


def _planned_changes(product: Product, item: dict) -> dict:
    """Champs que l'import modifierait réellement — sert aussi à l'aperçu sans écriture."""
    source = item.get("source") or {}
    changes: dict = {}
    upper_name = display_upper_name(product.name)[:160]
    if product.name != upper_name:
        changes["name"] = upper_name
    newly_referenced = not product.reference_id
    if product.reference_id != item["id"]:
        changes["reference_id"] = item["id"]
    values = {
        "dci": (item.get("dci") or "")[:160],
        "dosage": (item.get("dosage") or "")[:80],
        "form": abbreviate_form(item.get("form") or "")[:80],
        "packaging": (item.get("packaging") or "")[:120],
        "amm_number": (source.get("amm") or "")[:80],
        "amm_document": (source.get("amm_doc") or "")[:120],
        "reference_source": (source.get("doc") or "")[:80],
        "reference_item": (source.get("item") or "")[:120],
        "reference_page": str(source.get("page") or "")[:16],
        "catalog_note": source.get("note") or "",
        "sale_mode": item.get("sale_mode") or "",
    }
    for field, value in values.items():
        current = getattr(product, field)
        if newly_referenced:
            # Produit déjà présent (import P-Connect ou saisie) : on enrichit sans écraser.
            if not current and value:
                changes[field] = value
        elif value and current != value:
            changes[field] = value
    verification = (
        Product.Verification.VERIFIED
        if item.get("verification") == "verifie"
        else Product.Verification.TO_CONFIRM
    )
    if product.verification_status != verification:
        changes["verification_status"] = verification
    if not product.brand and item.get("brand"):
        changes["brand"] = (item.get("brand") or "")[:80]
    if product.package_size is None and item.get("package_size"):
        changes["package_size"] = item.get("package_size")
    return changes


def _apply_catalog_fields(
    product: Product,
    item: dict,
    category_cache: dict,
    categories_created: set[str],
    index: ExistingIndex,
    company,
    *,
    planned: dict | None = None,
) -> list[str]:
    changes = planned if planned is not None else _planned_changes(product, item)
    for field, value in changes.items():
        setattr(product, field, value)
    changed = list(changes.keys())
    if product.category_id is None:
        category = _category_for(item["category"], company, category_cache, categories_created, dry_run=False)
        product.category = category
        changed.append("category")
    return changed


def _attach_barcode(product: Product, item: dict, index: ExistingIndex, pending_barcodes: set[str]) -> None:
    barcode = str(item.get("barcode") or "").strip()
    if not barcode:
        return
    variant = index.variant_for(product)
    if variant is None or (variant.barcode or "").strip():
        return
    if index.barcode_used(barcode, exclude_product_id=product.pk) or barcode in pending_barcodes:
        return
    variant.barcode = barcode
    variant.save(update_fields=["barcode", "updated_at"])
    pending_barcodes.add(barcode)
    index.add_barcode(barcode, product)


def catalog_stats() -> dict:
    meta = dict(catalog_meta())
    return meta
