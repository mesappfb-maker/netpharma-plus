from decimal import Decimal
import re

from django.db import transaction
from django.db.models.functions import Lower
from rest_framework import serializers

from core import permission_codes as pc
from core.branch_scope import get_allowed_company_ids
from core.fields import MONEY_FIELD_KWARGS, LocalDecimalField
from core.models import quantize_money
from core.permissions import has_permission_code
from products.models import (
    UNIT_CHOICES,
    Category,
    Product,
    ProductAttribute,
    ProductAttributeLink,
    ProductDocument,
    ProductVariant,
)
from products.services import ensure_default_variant, format_margin, generate_variants, margin_percent, reference_pricing


def _actor(serializer):
    request = serializer.context.get("request")
    return getattr(request, "user", None)


def _check_company_allowed(serializer, company, field="company"):
    """Refuse une entreprise hors du périmètre du compte (super-administrateur excepté)."""
    actor = _actor(serializer)
    if actor is None or not actor.is_authenticated or actor.is_super_admin:
        return
    if company is None or company.id not in get_allowed_company_ids(actor):
        raise serializers.ValidationError({field: "Cette entreprise est hors de votre périmètre."})


class CategorySerializer(serializers.ModelSerializer):
    full_path = serializers.CharField(read_only=True)
    product_count = serializers.IntegerField(read_only=True)
    stock_quantity = serializers.SerializerMethodField()
    stock_value = serializers.SerializerMethodField()
    base_units = serializers.SerializerMethodField()

    class Meta:
        model = Category
        fields = [
            "id",
            "company",
            "parent",
            "name",
            "code",
            "icon",
            "color",
            "sort_order",
            "allow_negative_stock",
            "status",
            "full_path",
            "product_count",
            "base_units",
            "stock_quantity",
            "stock_value",
            "created_at",
        ]
        read_only_fields = ["created_at", "status"]

    def validate_color(self, value):
        clean = (value or "").strip()
        if not clean:
            return ""
        if not re.fullmatch(r"#?[0-9A-Fa-f]{6}", clean):
            raise serializers.ValidationError("Couleur attendue en hexadécimal, par exemple #F97316.")
        return f"#{clean.lstrip('#').upper()}"

    def get_stock_quantity(self, category):
        """Porté par l'annotation de la vue ; sans elle (objet fraichement créé) on reste à zéro."""
        if not has_permission_code(_actor(self), pc.STOCK_QUANTITY):
            return None
        return str(getattr(category, "stock_quantity_total", None) or Decimal("0"))

    def get_stock_value(self, category):
        actor = _actor(self)
        if not has_permission_code(actor, pc.STOCK_QUANTITY) or not has_permission_code(actor, pc.PRODUCT_COST):
            return None
        return str(getattr(category, "stock_value_total", None) or Decimal("0"))

    def get_base_units(self, category):
        """Les unités de base réellement rangées dans ce rayon, dans l'ordre du catalogue.

        Le gérant doit voir « Alimentation : Kilogramme, Lot / pack » ici : c'est ce qui lui dit si
        ses produits se pèsent ou se comptent en caisse.
        """
        units = getattr(category, "base_units_codes", None)
        if units is None:
            units = set(category.products.filter(status="active").values_list("base_unit", flat=True))
        order = {code: index for index, (code, _) in enumerate(UNIT_CHOICES)}
        return sorted(units, key=lambda code: order.get(code, len(order)))

    def validate_company(self, value):
        _check_company_allowed(self, value)
        if self.instance is not None and self.instance.company_id != value.id:
            raise serializers.ValidationError("L'entreprise d'une catégorie n'est pas modifiable.")
        return value

    def validate_parent(self, value):
        if value and self.instance and value.pk == self.instance.pk:
            raise serializers.ValidationError("Une catégorie ne peut pas être son propre parent.")
        if value and self.instance:
            node = value
            while node is not None:
                if node.pk == self.instance.pk:
                    raise serializers.ValidationError("Cycle détecté dans la hiérarchie des catégories.")
                node = node.parent
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        company = attrs.get("company") or (self.instance.company if self.instance is not None else None)
        parent = attrs.get("parent", self.instance.parent if self.instance is not None else None)
        if parent is not None and company is not None and parent.company_id != company.id:
            raise serializers.ValidationError(
                {"parent": "La catégorie parente doit appartenir à la même entreprise."}
            )
        return attrs


class ProductAttributeSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProductAttribute
        fields = ["id", "company", "name", "code", "values", "sort_order", "is_active", "created_at"]
        read_only_fields = ["created_at"]

    def validate_values(self, value):
        if not isinstance(value, list) or not value:
            raise serializers.ValidationError("Au moins une valeur est requise.")
        cleaned = [str(item).strip() for item in value if str(item).strip()]
        if len(cleaned) != len(set(cleaned)):
            raise serializers.ValidationError("Les valeurs d'un attribut doivent être distinctes.")
        return cleaned

    def validate_company(self, value):
        _check_company_allowed(self, value)
        if self.instance is not None and self.instance.company_id != value.id:
            raise serializers.ValidationError("L'entreprise d'un attribut n'est pas modifiable.")
        return value


class ProductAttributeLinkSerializer(serializers.ModelSerializer):
    attribute_name = serializers.CharField(source="attribute.name", read_only=True)

    class Meta:
        model = ProductAttributeLink
        fields = ["id", "attribute", "attribute_name", "values", "generate_variants"]


class ProductVariantSerializer(serializers.ModelSerializer):
    price = LocalDecimalField(required=False, **MONEY_FIELD_KWARGS)
    cost = LocalDecimalField(required=False, **MONEY_FIELD_KWARGS)
    min_stock = LocalDecimalField(
        max_digits=12, decimal_places=3, min_value=Decimal("0"), required=False
    )
    product_name = serializers.CharField(source="product.name", read_only=True)
    category = serializers.IntegerField(source="product.category_id", read_only=True)
    product_type = serializers.CharField(source="product.type", read_only=True)
    is_weighted = serializers.BooleanField(source="product.is_weighted", read_only=True)
    track_stock = serializers.BooleanField(source="product.track_stock", read_only=True)
    unit = serializers.CharField(source="product.base_unit", read_only=True)
    stock = serializers.SerializerMethodField()
    total_stock = serializers.SerializerMethodField()
    stock_state = serializers.SerializerMethodField()

    class Meta:
        model = ProductVariant
        fields = [
            "id",
            "product",
            "product_name",
            "category",
            "product_type",
            "is_weighted",
            "track_stock",
            "unit",
            "company",
            "name",
            "sku",
            "barcode",
            "attributes",
            "price",
            "cost",
            "currency",
            "unit_weight",
            "is_default",
            "min_stock",
            "max_stock",
            "image_urls",
            "status",
            "stock",
            "total_stock",
            "stock_state",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["company", "created_at", "updated_at", "is_default"]

    def _can(self, code):
        """Permission lue une fois par requete, pas une fois par variante serialisee."""
        cache = self.context.setdefault("_product_permission_cache", {})
        if code not in cache:
            cache[code] = has_permission_code(_actor(self), code)
        return cache[code]

    def _branch_stock_row(self, obj, branch):
        rows = getattr(obj, "branch_stock_rows", None)
        if rows is not None:
            return rows[0] if rows else None
        return obj.stocks.filter(branch=branch).first()

    def get_stock(self, obj):
        """Quantity inside the caller's active branch, when one is selected."""
        branch = self.context.get("branch")
        if branch is None:
            return None
        row = self._branch_stock_row(obj, branch)
        return str(row.quantity) if row else "0.000"

    def get_stock_state(self, obj):
        """Disponibilité lisible sans dévoiler la quantité exacte : rupture, en stock ou non suivi."""
        if not obj.product.track_stock:
            return "untracked"
        branch = self.context.get("branch")
        if branch is None:
            return None
        row = self._branch_stock_row(obj, branch)
        return "out" if row is None or row.quantity <= 0 else "in"

    def get_total_stock(self, obj):
        from django.db.models import Sum

        if not self._can(pc.STOCK_QUANTITY):
            return None
        annotated = getattr(obj, "total_stock_value", None)
        if annotated is not None:
            return str(quantize_money(annotated, places=3))
        total = obj.stocks.aggregate(total=Sum("quantity"))["total"]
        return str(total or Decimal("0.000"))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not self._can(pc.PRODUCT_COST):
            data["cost"] = None
        if not self._can(pc.STOCK_QUANTITY):
            # Sans droit sur les quantités (caissier, inventaire à l'aveugle), aucun niveau de stock.
            for field in ("stock", "total_stock", "min_stock", "max_stock"):
                data[field] = None
        return data

    def validate_product(self, value):
        request = self.context["request"]
        if not request.user.is_super_admin and value.company_id not in {
            branch.company_id for branch in request.user.branches.all()
        }:
            raise serializers.ValidationError("Produit hors de votre périmètre.")
        return value

    def validate_sku(self, value):
        value = value.strip().upper()
        if len(value) < 3:
            raise serializers.ValidationError("Un SKU doit contenir au moins 3 caractères.")
        return value

    def validate(self, attrs):
        product = attrs.get("product") or (self.instance and self.instance.product)
        company = attrs.get("company") or (product and product.company)
        errors = {}
        barcode = (attrs.get("barcode") or "").strip()
        sku = attrs.get("sku")
        if sku:
            qs = ProductVariant.objects.filter(company=company, sku__iexact=sku)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                errors["sku"] = "Ce SKU existe déjà dans l'entreprise."
        if barcode:
            qs = ProductVariant.objects.filter(company=company, barcode=barcode)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                errors["barcode"] = "Ce code-barres existe déjà dans l'entreprise."
        actor = _actor(self)
        if not has_permission_code(actor, pc.PRODUCT_PRICE):
            for field in ("price", "cost"):
                if field not in attrs or attrs[field] is None:
                    continue
                reference = Decimal("0") if self.instance is None else Decimal(getattr(self.instance, field))
                if Decimal(attrs[field]) != reference:
                    errors[field] = (
                        "Modifier un prix de vente ou d'achat demande la permission « product.price »."
                        if self.instance is not None
                        else "Définir un prix de vente ou d'achat demande la permission « product.price »."
                    )
        if errors:
            raise serializers.ValidationError(errors)
        attrs["company"] = company
        return attrs


class ProductDocumentSerializer(serializers.ModelSerializer):
    doc_type_label = serializers.CharField(source="get_doc_type_display", read_only=True)
    uploaded_by_name = serializers.SerializerMethodField()

    class Meta:
        model = ProductDocument
        fields = [
            "id",
            "product",
            "title",
            "doc_type",
            "doc_type_label",
            "original_name",
            "mime_type",
            "size",
            "source_reference",
            "notes",
            "uploaded_by_name",
            "created_at",
        ]
        read_only_fields = fields

    def get_uploaded_by_name(self, obj):
        user = obj.uploaded_by
        if user is None:
            return ""
        return user.full_name or user.email or user.username or ""


class ProductSerializer(serializers.ModelSerializer):
    sale_price = LocalDecimalField(required=False, **MONEY_FIELD_KWARGS)
    cost_price = LocalDecimalField(required=False, **MONEY_FIELD_KWARGS)
    min_stock = LocalDecimalField(
        max_digits=12, decimal_places=3, min_value=Decimal("0"), required=False
    )
    sku = serializers.CharField(write_only=True, required=False, allow_blank=True, max_length=64)
    matrix_variants = serializers.ListField(
        child=serializers.DictField(), write_only=True, required=False
    )
    category_name = serializers.CharField(source="category.name", read_only=True)
    variants = serializers.SerializerMethodField()
    attribute_links = ProductAttributeLinkSerializer(many=True, required=False)
    variant_count = serializers.IntegerField(read_only=True)
    default_price = serializers.SerializerMethodField()
    reference_cost = serializers.SerializerMethodField()
    reference_price = serializers.SerializerMethodField()
    margin = serializers.SerializerMethodField()
    document_count = serializers.SerializerMethodField()
    documentation_status = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = [
            "id",
            "company",
            "category",
            "category_name",
            "name",
            "description",
            "brand",
            "dci",
            "dosage",
            "form",
            "packaging",
            "amm_number",
            "amm_document",
            "reference_id",
            "reference_source",
            "reference_item",
            "reference_page",
            "verification_status",
            "catalog_note",
            "sale_mode",
            "package_size",
            "document_count",
            "documentation_status",
            "type",
            "base_unit",
            "tax",
            "track_stock",
            "is_weighted",
            "has_lots",
            "has_expiry",
            "min_stock",
            "cost_price",
            "sale_price",
            "default_price",
            "reference_cost",
            "reference_price",
            "margin",
            "currency",
            "tags",
            "image_urls",
            "status",
            "variants",
            "variant_count",
            "attribute_links",
            "sku",
            "matrix_variants",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "created_at",
            "updated_at",
            "status",
            "reference_id",
            "reference_source",
            "reference_item",
            "reference_page",
            "document_count",
            "documentation_status",
        ]

    def get_document_count(self, obj):
        cached = getattr(obj, "document_count", None)
        if isinstance(cached, int):
            return cached
        return obj.documents.count()

    def get_documentation_status(self, obj):
        return "documente" if self.get_document_count(obj) > 0 else "a-completer"

    def get_variants(self, obj):
        cached = getattr(obj, "_prefetched_objects_cache", {}).get("variants")
        queryset = cached if cached is not None else obj.variants.filter(status=ProductVariant.Status.ACTIVE)
        return ProductVariantSerializer(queryset, many=True, context=self.context).data

    def get_default_price(self, obj):
        cached = getattr(obj, "_prefetched_objects_cache", {}).get("variants")
        variants = list(cached) if cached is not None else list(obj.variants.all())
        default = next((variant for variant in variants if variant.is_default), None) or (variants[0] if variants else None)
        return str(default.price) if default else str(obj.sale_price)

    def get_reference_cost(self, obj):
        cost, _ = reference_pricing(obj)
        return str(cost)

    def get_reference_price(self, obj):
        _, price = reference_pricing(obj)
        return str(price)

    def get_margin(self, obj):
        cost, price = reference_pricing(obj)
        return format_margin(margin_percent(cost, price))

    def to_representation(self, instance):
        can_see_cost = has_permission_code(_actor(self), pc.PRODUCT_COST)
        data = super().to_representation(instance)
        if not can_see_cost:
            data["cost_price"] = None
            data["reference_cost"] = None
            data["margin"] = None
        return data

    def validate(self, attrs):
        attrs = super().validate(attrs)
        errors = {}
        company = attrs.get("company") or (self.instance.company if self.instance is not None else None)
        category = attrs.get("category", self.instance.category if self.instance is not None else None)
        if category is not None and company is not None and category.company_id != company.id:
            errors["category"] = "La catégorie doit appartenir à l'entreprise du produit."
        tax = attrs.get("tax", self.instance.tax if self.instance is not None else None)
        if tax is not None and company is not None and tax.company_id not in (None, company.id):
            errors["tax"] = "Le modèle de TVA doit appartenir à l'entreprise du produit."
        if "attribute_links" in attrs:
            seen_attributes = set()
            for link in attrs.get("attribute_links") or []:
                attribute = link.get("attribute")
                if attribute is None:
                    continue
                if company is not None and attribute.company_id != company.id:
                    errors.setdefault(
                        "attribute_links", "Un attribut doit appartenir à l'entreprise du produit."
                    )
                    break
                if attribute.id in seen_attributes:
                    errors.setdefault(
                        "attribute_links", "Un même attribut ne peut être lié qu'une fois au produit."
                    )
                    break
                seen_attributes.add(attribute.id)
        actor = _actor(self)
        if not has_permission_code(actor, pc.PRODUCT_PRICE):
            for field in ("sale_price", "cost_price"):
                if field not in attrs or attrs[field] is None:
                    continue
                reference = Decimal("0") if self.instance is None else Decimal(getattr(self.instance, field))
                target_price = Decimal(attrs[field])
                changed = target_price != reference
                if self.instance is not None:
                    variant = self._default_variant(self.instance)
                    variant_ref = (
                        Decimal(variant.price if field == "sale_price" else (variant.cost or 0))
                        if variant is not None
                        else reference
                    )
                    if target_price != variant_ref:
                        changed = True
                if changed:
                    errors[field] = (
                        "Modifier un prix de vente ou d'achat demande la permission « product.price »."
                        if self.instance is not None
                        else "Définir un prix de vente ou d'achat demande la permission « product.price »."
                    )
        name = attrs.get("name")
        name_changed = self.instance is None or name != self.instance.name
        if company is not None and name and name_changed:
            duplicates = Product.objects.filter(
                company=company,
                status=Product.Status.ACTIVE,
                name__iexact=name,
            )
            if self.instance is not None:
                duplicates = duplicates.exclude(pk=self.instance.pk)
            if duplicates.exists():
                errors.setdefault(
                    "name",
                    "Un produit actif porte déjà ce nom dans l'entreprise : "
                    "modifiez sa fiche plutôt que de créer un doublon.",
                )
        default_variant = self._default_variant(self.instance) if self.instance is not None else None
        if "sku" in attrs:
            clean_sku = str(attrs.get("sku") or "").strip().upper()
            if clean_sku:
                if len(clean_sku) < 3:
                    errors.setdefault(
                        "sku", "Le code article (SKU) doit contenir au moins 3 caractères."
                    )
                else:
                    taken = ProductVariant.objects.filter(company=company, sku__iexact=clean_sku)
                    if default_variant is not None:
                        taken = taken.exclude(pk=default_variant.pk)
                    if taken.exists():
                        errors.setdefault(
                            "sku", "Ce code article (SKU) est déjà utilisé dans l'entreprise."
                        )
            attrs["sku"] = clean_sku
        if "matrix_variants" in attrs:
            rows = attrs.get("matrix_variants") or []
            matrix_error = None
            if self.instance is not None and rows:
                matrix_error = (
                    "matrix_variants",
                    "La matrice de variantes se définit à la création de la fiche.",
                )
            elif len(rows) > 500:
                matrix_error = (
                    "matrix_variants",
                    "Une création par matrice est limitée à 500 variantes à la fois.",
                )
            cleaned_rows = []
            seen_skus = set()
            if matrix_error is None:
                for row in rows:
                    row_name = " ".join(str(row.get("name") or "").split()).strip()
                    row_sku = str(row.get("sku") or "").strip().upper()
                    if not row_name:
                        matrix_error = (
                            "matrix_variants",
                            "Chaque variante de la matrice doit avoir un nom.",
                        )
                        break
                    if len(row_name) > 128:
                        matrix_error = (
                            "matrix_variants",
                            f"Le nom de variante « {row_name[:40]}… » dépasse 128 caractères.",
                        )
                        break
                    if len(row_sku) < 3:
                        matrix_error = (
                            "sku",
                            f"Le code article « {row_sku or '(vide)'} » doit contenir au moins 3 caractères.",
                        )
                        break
                    if row_sku.lower() in seen_skus:
                        matrix_error = (
                            "sku",
                            f"Le code article « {row_sku} » apparaît plusieurs fois dans la matrice.",
                        )
                        break
                    seen_skus.add(row_sku.lower())
                    cleaned_rows.append({"name": row_name, "sku": row_sku})
            if matrix_error is None and cleaned_rows and company is not None:
                existing = set(
                    ProductVariant.objects.filter(company=company)
                    .annotate(sku_lower=Lower("sku"))
                    .filter(sku_lower__in=list(seen_skus))
                    .values_list("sku_lower", flat=True)
                )
                conflicts = [row["sku"] for row in cleaned_rows if row["sku"].lower() in existing]
                if conflicts:
                    shown = ", ".join(conflicts[:5])
                    more = f" (+{len(conflicts) - 5} autre(s))" if len(conflicts) > 5 else ""
                    matrix_error = (
                        "sku",
                        f"Code(s) article déjà utilisé(s) : {shown}{more}. Choisissez une autre base de SKU.",
                    )
            if matrix_error is not None:
                field, message = matrix_error
                errors.setdefault(field, message)
            else:
                attrs["matrix_variants"] = cleaned_rows
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    @staticmethod
    def _default_variant(product):
        if product is None:
            return None
        return (
            product.variants.filter(status=ProductVariant.Status.ACTIVE, is_default=True).first()
            or product.variants.filter(status=ProductVariant.Status.ACTIVE).first()
        )

    def validate_name(self, value):
        value = " ".join(str(value or "").split()).strip().upper()
        if len(value) < 2:
            raise serializers.ValidationError("Le nom du produit est trop court.")
        if len(value) > 160:
            raise serializers.ValidationError("Le nom du produit ne peut pas dépasser 160 caractères.")
        return value

    def validate_company(self, value):
        _check_company_allowed(self, value)
        if self.instance is not None and self.instance.company_id != value.id:
            raise serializers.ValidationError("L'entreprise d'un produit n'est pas modifiable.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        links = validated_data.pop("attribute_links", [])
        sku = validated_data.pop("sku", "")
        matrix_variants = validated_data.pop("matrix_variants", None) or []
        company = validated_data["company"]
        request = self.context.get("request")
        actor = getattr(request, "user", None) if request is not None else None
        product = Product.objects.create(**validated_data, created_by=actor)
        for link in links:
            ProductAttributeLink.objects.create(product=product, **link)
        if matrix_variants:
            for index, row in enumerate(matrix_variants):
                ProductVariant.objects.create(
                    product=product,
                    company=company,
                    name=row["name"],
                    sku=row["sku"],
                    price=product.sale_price or Decimal("0"),
                    cost=product.cost_price or Decimal("0"),
                    min_stock=product.min_stock,
                    currency=product.currency,
                    is_default=index == 0,
                    attributes={},
                    barcode="",
                )
        elif links:
            generate_variants(product, created_by=actor)
        else:
            variant = ensure_default_variant(product)
            if sku:
                variant.sku = sku
                variant.save(update_fields=["sku", "updated_at"])
        product.refresh_from_db()
        product._prefetched_objects_cache = {}
        product.variant_count = product.variants.count()
        return product

    @transaction.atomic
    def update(self, instance, validated_data):
        links = validated_data.pop("attribute_links", None)
        sku = validated_data.pop("sku", None)
        validated_data.pop("matrix_variants", None)
        old_sale = instance.sale_price
        old_cost = instance.cost_price
        old_min = instance.min_stock
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save()
        if links is not None:
            instance.attribute_links.all().delete()
            for link in links:
                ProductAttributeLink.objects.create(product=instance, **link)
        default_variant = self._default_variant(instance)
        new_sale = validated_data.get("sale_price")
        new_cost = validated_data.get("cost_price")
        # Le prix vendu en caisse est celui de la variante par défaut : même si
        # product.sale_price n'a pas changé, on resynchronise la variante si elle a dérivé.
        sync_price = new_sale is not None and (
            new_sale != old_sale
            or default_variant is None
            or Decimal(default_variant.price or 0) != Decimal(new_sale)
        )
        sync_cost = new_cost is not None and (
            new_cost != old_cost
            or default_variant is None
            or Decimal(default_variant.cost or 0) != Decimal(new_cost)
        )
        sync_min = "min_stock" in validated_data and validated_data["min_stock"] != old_min
        if sku or sync_price or sync_cost or sync_min:
            variant = default_variant
            if variant is None and (sku or sync_price or sync_cost):
                variant = ensure_default_variant(instance)
            if variant is not None:
                if sync_price:
                    variant.price = validated_data["sale_price"]
                if sync_cost:
                    variant.cost = validated_data["cost_price"]
                if sync_min:
                    variant.min_stock = validated_data["min_stock"]
                if sku:
                    variant.sku = sku
                variant.save(update_fields=["price", "cost", "min_stock", "sku", "updated_at"])
        instance.refresh_from_db()
        instance._prefetched_objects_cache = {}
        instance.variant_count = instance.variants.count()
        return instance


class GenerateVariantsSerializer(serializers.Serializer):
    attributes = serializers.ListField(
        child=serializers.IntegerField(), required=False, allow_empty=True,
        help_text="Identifiants d'attributs à combiner. Vide = tous les attributs actifs du produit.",
    )

    def validate_attributes(self, value):
        product = self.context["product"]
        available = set(product.attributes.values_list("id", flat=True))
        unknown = [pk for pk in value if pk not in available]
        if unknown:
            raise serializers.ValidationError(f"Attributs inconnus pour ce produit: {unknown}.")
        return value


def build_variant_matrix(product, attribute_ids=None):
    """Preview of the SKU matrix that generate_variants() would create."""
    from itertools import product as cartesian

    links = product.attribute_links.filter(generate_variants=True).select_related("attribute")
    if attribute_ids:
        links = links.filter(attribute_id__in=attribute_ids)
    axes = [(link.attribute.code, [str(v) for v in link.values if str(v)]) for link in links]
    axes = [(code, values) for code, values in axes if values]
    if not axes:
        return []
    return [
        dict(zip([code for code, _ in axes], combination))
        for combination in cartesian(*[values for _, values in axes])
    ]
