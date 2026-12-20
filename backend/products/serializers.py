from decimal import Decimal
import re

from django.db import transaction
from rest_framework import serializers

from core import permission_codes as pc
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
from products.services import ensure_default_variant, generate_variants


def _actor(serializer):
    request = serializer.context.get("request")
    return getattr(request, "user", None)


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


class ProductAttributeLinkSerializer(serializers.ModelSerializer):
    attribute_name = serializers.CharField(source="attribute.name", read_only=True)

    class Meta:
        model = ProductAttributeLink
        fields = ["id", "attribute", "attribute_name", "values", "generate_variants"]


class ProductVariantSerializer(serializers.ModelSerializer):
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

        if not has_permission_code(_actor(self), pc.STOCK_QUANTITY):
            return None
        annotated = getattr(obj, "total_stock_value", None)
        if annotated is not None:
            return str(annotated)
        total = obj.stocks.aggregate(total=Sum("quantity"))["total"]
        return str(total or Decimal("0"))

    def to_representation(self, instance):
        data = super().to_representation(instance)
        actor = _actor(self)
        if not has_permission_code(actor, pc.PRODUCT_COST):
            data["cost"] = None
        if not has_permission_code(actor, pc.STOCK_QUANTITY):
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
        barcode = (attrs.get("barcode") or "").strip()
        sku = attrs.get("sku")
        if sku:
            qs = ProductVariant.objects.filter(company=company, sku__iexact=sku)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError({"sku": "Ce SKU existe déjà dans l'entreprise."})
        if barcode:
            qs = ProductVariant.objects.filter(company=company, barcode=barcode)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError({"barcode": "Ce code-barres existe déjà dans l'entreprise."})
        if self.instance is not None:
            actor = _actor(self)
            if not has_permission_code(actor, pc.PRODUCT_PRICE):
                for field in ("price", "cost"):
                    if field in attrs and Decimal(attrs[field]) != Decimal(getattr(self.instance, field)):
                        raise serializers.ValidationError(
                            {field: "Modifier un prix de vente ou d'achat demande la permission « product.price »."}
                        )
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
    category_name = serializers.CharField(source="category.name", read_only=True)
    variants = serializers.SerializerMethodField()
    attribute_links = ProductAttributeLinkSerializer(many=True, required=False)
    variant_count = serializers.IntegerField(read_only=True)
    default_price = serializers.SerializerMethodField()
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
            "currency",
            "tags",
            "image_urls",
            "status",
            "variants",
            "variant_count",
            "attribute_links",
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

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not has_permission_code(_actor(self), pc.PRODUCT_COST):
            data["cost_price"] = None
        return data

    def validate(self, attrs):
        attrs = super().validate(attrs)
        actor = _actor(self)
        if self.instance is not None and not has_permission_code(actor, pc.PRODUCT_PRICE):
            for field in ("sale_price", "cost_price"):
                if field in attrs and Decimal(attrs[field]) != Decimal(getattr(self.instance, field)):
                    raise serializers.ValidationError(
                        {field: "Modifier un prix de vente ou d'achat demande la permission « product.price »."}
                    )
        company = attrs.get("company") or (self.instance.company if self.instance is not None else None)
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
                raise serializers.ValidationError(
                    {
                        "name": "Un produit actif porte déjà ce nom dans l'entreprise : "
                        "modifiez sa fiche plutôt que de créer un doublon."
                    }
                )
        return attrs

    def validate_name(self, value):
        value = " ".join(str(value or "").split()).strip().upper()
        if len(value) < 2:
            raise serializers.ValidationError("Le nom du produit est trop court.")
        if len(value) > 160:
            raise serializers.ValidationError("Le nom du produit ne peut pas dépasser 160 caractères.")
        return value

    def validate_company(self, value):
        request = self.context["request"]
        if request.user.is_super_admin:
            return value
        allowed = {branch.company_id for branch in request.user.branches.all()}
        if value.id not in allowed:
            raise serializers.ValidationError("Vous ne pouvez pas créer un produit pour cette entreprise.")
        return value

    @transaction.atomic
    def create(self, validated_data):
        links = validated_data.pop("attribute_links", [])
        company = validated_data["company"]
        product = Product.objects.create(
            **validated_data, created_by=self.context["request"].user
        )
        for link in links:
            ProductAttributeLink.objects.create(product=product, **link)
        if links:
            generate_variants(product, created_by=self.context["request"].user)
        else:
            ensure_default_variant(product)
        product.refresh_from_db()
        return product

    @transaction.atomic
    def update(self, instance, validated_data):
        links = validated_data.pop("attribute_links", None)
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.save()
        if links is not None:
            instance.attribute_links.all().delete()
            for link in links:
                ProductAttributeLink.objects.create(product=instance, **link)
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
