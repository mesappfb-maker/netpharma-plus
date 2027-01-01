"""Fiches d'entrée `.npentree` : validation et préparation d'un import venu d'un autre poste.

Une fiche est un fichier JSON auto-porteur (format `netpharma.entree`, version 1) qui décrit
l'en-tête de l'entrée et ses lignes par SKU. Elle ne contient aucun identifiant de base :
l'import retrouve la branche, le fournisseur et les variantes sur l'installation qui reçoit.

Import partiel : les lignes dont le SKU existe déjà sont importées tout de suite ; les lignes
inconnues sont renvoyées à l'écran pour que l'importateur crée les produits manquants puis
relance la même fiche. Les SKU déjà importés pour cette fiche sont ignorés à la relance.
"""

import hashlib
from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from branches.models import Branch
from core.branch_scope import get_allowed_branch_ids
from core.fields import LocalDecimalField
from products.models import ProductVariant
from purchases.models import Supplier

ENTRY_FILE_FORMAT = "netpharma.entree"
ENTRY_FILE_VERSION = 1


class EntryImportLineSerializer(serializers.Serializer):
    sku = serializers.CharField(max_length=64)
    product_name = serializers.CharField(required=False, allow_blank=True, max_length=200)
    variant_name = serializers.CharField(required=False, allow_blank=True, max_length=200)
    quantity = LocalDecimalField(max_digits=14, decimal_places=3, min_value=Decimal("0.001"))
    unit_cost = LocalDecimalField(max_digits=12, decimal_places=2, min_value=Decimal("0"))
    discount_percent = LocalDecimalField(
        max_digits=5,
        decimal_places=2,
        required=False,
        default=Decimal("0"),
        min_value=Decimal("0"),
        max_value=Decimal("100"),
    )
    margin_type = serializers.ChoiceField(
        choices=["percent", "amount"], required=False, default="percent"
    )
    margin_value = LocalDecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        default=Decimal("0"),
        min_value=Decimal("0"),
    )
    sale_price = LocalDecimalField(
        max_digits=12,
        decimal_places=2,
        required=False,
        allow_null=True,
        min_value=Decimal("0.01"),
    )
    expiry_date = serializers.DateField(required=False, allow_null=True)
    lot_code = serializers.CharField(required=False, allow_blank=True, max_length=64)

    def validate_sku(self, value):
        sku = value.strip()
        if not sku:
            raise serializers.ValidationError("Le SKU est obligatoire.")
        return sku


class EntryImportSupplierSerializer(serializers.Serializer):
    code = serializers.CharField(max_length=32)
    name = serializers.CharField(max_length=160)
    contact = serializers.CharField(required=False, allow_blank=True, max_length=128)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=20)
    email = serializers.EmailField(required=False, allow_blank=True)
    address = serializers.CharField(required=False, allow_blank=True, max_length=255)

    def validate_code(self, value):
        code = value.strip().upper()
        if len(code) < 2:
            raise serializers.ValidationError("Le code fournisseur est trop court.")
        return code

    def validate_name(self, value):
        name = value.strip()
        if len(name) < 2:
            raise serializers.ValidationError("Le nom du fournisseur est trop court.")
        return name


class EntryImportEntrySerializer(serializers.Serializer):
    branch_code = serializers.CharField(required=False, allow_blank=True, max_length=32)
    branch_name = serializers.CharField(required=False, allow_blank=True, max_length=150)
    supplier = EntryImportSupplierSerializer()
    order_date = serializers.DateField(required=False, allow_null=True)
    invoice_date = serializers.DateField(required=False, allow_null=True)
    supplier_invoice_number = serializers.CharField(
        required=False, allow_blank=True, max_length=64
    )
    notes = serializers.CharField(required=False, allow_blank=True, max_length=2000)
    lines = EntryImportLineSerializer(many=True)

    def validate_lines(self, value):
        if not value:
            raise serializers.ValidationError("La fiche ne contient aucun article.")
        if len(value) > 500:
            raise serializers.ValidationError("La fiche contient trop d'articles (500 maximum).")
        seen = set()
        for line in value:
            key = line["sku"].upper()
            if key in seen:
                raise serializers.ValidationError(
                    f"L'article « {line['sku']} » figure plusieurs fois dans la fiche."
                )
            seen.add(key)
        return value


class EntryImportFileSerializer(serializers.Serializer):
    format = serializers.CharField()
    version = serializers.IntegerField()
    file_id = serializers.CharField(max_length=48)
    exported_at = serializers.CharField(required=False, allow_blank=True, max_length=40)
    app = serializers.CharField(required=False, allow_blank=True, max_length=64)
    source = serializers.DictField(required=False)
    entry = EntryImportEntrySerializer()

    def validate_format(self, value):
        if value != ENTRY_FILE_FORMAT:
            raise serializers.ValidationError(
                "Ce fichier n'est pas une fiche d'entrée NetPharma+ (.npentree)."
            )
        return value

    def validate_version(self, value):
        if value != ENTRY_FILE_VERSION:
            raise serializers.ValidationError(
                "Cette version de fiche d'entrée n'est pas prise en charge."
            )
        return value

    def validate_file_id(self, value):
        file_id = value.strip()
        if not file_id:
            raise serializers.ValidationError("Identifiant de fiche manquant.")
        if not all(ch.isalnum() or ch in "._-" for ch in file_id):
            raise serializers.ValidationError("Identifiant de fiche invalide.")
        return file_id


def resolve_import_branch(user, requested_branch, entry) -> Branch:
    """Branche qui reçoit : celle demandée par l'écran, sinon celle écrite dans la fiche."""
    branch = None
    if requested_branch not in (None, ""):
        try:
            branch_id = int(requested_branch)
        except (TypeError, ValueError):
            raise serializers.ValidationError({"branch": "Branche de destination invalide."})
        branch = Branch.objects.select_related("company").filter(pk=branch_id).first()
        if branch is None:
            raise serializers.ValidationError({"branch": "Branche de destination introuvable."})
    else:
        code = (entry.get("branch_code") or "").strip()
        if code:
            candidates = Branch.objects.select_related("company").filter(code__iexact=code)
            if not user.is_super_admin:
                candidates = candidates.filter(id__in=get_allowed_branch_ids(user))
            branch = candidates.first()
        if branch is None:
            raise serializers.ValidationError(
                {
                    "branch": "La branche de la fiche est introuvable sur cette installation. "
                    "Choisissez la branche qui reçoit la marchandise."
                }
            )
    if not branch.is_active:
        raise serializers.ValidationError({"branch": "Cette branche est inactive."})
    if not user.is_super_admin and branch.id not in get_allowed_branch_ids(user):
        raise serializers.ValidationError({"branch": "Cette branche est hors de votre périmètre."})
    return branch


def resolve_import_supplier(company, data) -> tuple[Supplier, bool]:
    """Retrouve le fournisseur par son code, ou le crée s'il n'existe pas encore ici."""
    code = data["code"].strip().upper()
    supplier = Supplier.objects.filter(company=company, code__iexact=code).first()
    if supplier is not None:
        return supplier, False
    supplier = Supplier.objects.create(
        company=company,
        code=code,
        name=data["name"].strip()[:160],
        contact=(data.get("contact") or "").strip()[:128],
        phone=(data.get("phone") or "").strip()[:20],
        email=(data.get("email") or "").strip(),
        address=(data.get("address") or "").strip()[:255],
    )
    return supplier, True


def split_import_lines(company, lines) -> tuple[dict[str, ProductVariant], list[dict]]:
    """Sépare les lignes reconnues (SKU présent dans le catalogue local) des inconnues."""
    variants: dict[str, ProductVariant] = {}
    unknown_lines: list[dict] = []
    for line in lines:
        key = line["sku"].upper()
        if key in variants:
            continue
        variant = ProductVariant.objects.filter(company=company, sku__iexact=line["sku"]).first()
        if variant is None:
            unknown_lines.append(line)
        else:
            variants[key] = variant
    return variants, unknown_lines


def serialize_import_line(line) -> dict:
    """Forme JSON d'une ligne inconnue renvoyée à l'écran pour créer le produit manquant."""
    sale_price = line.get("sale_price")
    expiry_date = line.get("expiry_date")
    return {
        "sku": line["sku"],
        "product_name": line.get("product_name") or "",
        "variant_name": line.get("variant_name") or "",
        "quantity": str(line["quantity"]),
        "unit_cost": str(line["unit_cost"]),
        "discount_percent": str(line.get("discount_percent", Decimal("0"))),
        "margin_type": line.get("margin_type", "percent"),
        "margin_value": str(line.get("margin_value", Decimal("0"))),
        "sale_price": str(sale_price) if sale_price is not None else None,
        "expiry_date": expiry_date.isoformat() if expiry_date else None,
        "lot_code": line.get("lot_code") or "",
    }


def import_batch_ref(file_id: str, skus) -> str:
    """Référence anti-doublon du lot importé : fiche + empreinte des SKU de ce lot.

    Un même fichier peut être relancé après création des produits manquants : le lot suivant
    reçoit une empreinte différente et les SKU déjà importés sont écartés avant.
    """
    digest = hashlib.sha1(",".join(sorted(sku.upper() for sku in skus)).encode("utf-8")).hexdigest()[:12]
    return f"{file_id}#{digest}"


def build_import_order_data(branch, supplier, entry, lines, variants) -> dict:
    """Construit le corps attendu par PurchaseOrderSerializer (calculs laissés au serveur)."""
    payload_lines = []
    for line in lines:
        variant = variants[line["sku"].upper()]
        payload = {
            "variant": variant.id,
            "quantity": line["quantity"],
            "unit_cost": line["unit_cost"],
            "discount_percent": line.get("discount_percent", Decimal("0")),
            "margin_type": line.get("margin_type", "percent"),
            "margin_value": line.get("margin_value", Decimal("0")),
        }
        if line.get("sale_price") is not None:
            payload["sale_price"] = line["sale_price"]
        if line.get("expiry_date") is not None:
            payload["expiry_date"] = line["expiry_date"]
        lot_code = (line.get("lot_code") or "").strip()
        if lot_code:
            payload["lot_code"] = lot_code[:64]
        payload_lines.append(payload)
    return {
        "branch": branch.id,
        "supplier": supplier.id,
        "order_date": entry.get("order_date") or timezone.localdate(),
        "invoice_date": entry.get("invoice_date"),
        "supplier_invoice_number": entry.get("supplier_invoice_number") or "",
        "notes": entry.get("notes") or "",
        "lines": payload_lines,
    }
