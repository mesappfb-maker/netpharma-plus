"""Catalogue: categories, attributes, products, variants and documentation."""

import uuid
from decimal import Decimal
from pathlib import Path

from django.core.validators import MinValueValidator, RegexValidator
from django.db import models
from django.db.models.functions import Lower

from core.base_models import ArchivableModel, TimeStampedModel

ean_validator = RegexValidator(r"^[0-9A-Za-z\-]{4,64}$", "Code-barres invalide.")

PHARMACY_UNIT_CHOICES = [
    ("boite", "Boîte"),
    ("comprime", "Comprimé"),
    ("gelule", "Gélule"),
    ("plaquette", "Plaquette"),
    ("ampoule", "Ampoule"),
    ("flacon", "Flacon"),
    ("sachet", "Sachet"),
    ("tube", "Tube"),
    ("suppositoire", "Suppositoire"),
    ("goutte", "Goutte"),
    ("seringue", "Seringue"),
    ("colis", "Colis"),
]

UNIT_CHOICES = [
    ("unit", "Unité"),
    ("pc", "Pièce"),
    ("kg", "Kilogramme"),
    ("g", "Gramme"),
    ("l", "Litre"),
    ("ml", "Millilitre"),
    ("m", "Mètre"),
    ("pack", "Lot / pack"),
    ("carton", "Carton"),
    ("sac", "Sac"),
    ("bidon", "Bidon"),
    ("botte", "Botte"),
    ("douzaine", "Douzaine"),
    ("plateau", "Plateau"),
    *PHARMACY_UNIT_CHOICES,
]


class Category(ArchivableModel, TimeStampedModel):
    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="categories")
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.CASCADE, related_name="children"
    )
    name = models.CharField(max_length=128, db_index=True)
    code = models.CharField(max_length=32, blank=True)
    icon = models.CharField(max_length=64, blank=True)
    color = models.CharField(
        max_length=7, blank=True, help_text="Couleur d'affichage du rayon, en hexadécimal (ex. #F97316)."
    )
    sort_order = models.IntegerField(default=0)
    allow_negative_stock = models.BooleanField(
        default=False, help_text="Autorise la vente sous zéro pour cette catégorie (avec permission dédiée)."
    )

    class Meta:
        verbose_name = "catégorie"
        verbose_name_plural = "catégories"
        ordering = ["sort_order", "name"]
        constraints = [
            models.UniqueConstraint(
                Lower("name"), models.F("company"), models.F("parent"), name="uniq_category_name_per_parent"
            )
        ]
        indexes = [models.Index(fields=["company", "parent"], name="cat_company_parent_idx")]

    def __str__(self):
        return self.name

    def full_path(self):
        parts = [self.name]
        node = self.parent
        while node is not None:
            parts.append(node.name)
            node = node.parent
        return " › ".join(reversed(parts))


class ProductAttribute(TimeStampedModel):
    """Reusable attribute definition such as Taille, Couleur, Format."""

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="attributes")
    name = models.CharField(max_length=64, db_index=True)
    code = models.SlugField(max_length=32)
    values = models.JSONField(default=list, help_text="Valeurs disponibles, ex: ['S','M','L'].")
    sort_order = models.IntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        verbose_name = "attribut produit"
        verbose_name_plural = "attributs produits"
        ordering = ["sort_order", "name"]
        constraints = [models.UniqueConstraint(Lower("code"), models.F("company"), name="uniq_attr_code_per_company")]

    def __str__(self):
        return self.name


class Product(ArchivableModel, TimeStampedModel):
    class Type(models.TextChoices):
        SIMPLE = "simple", "Produit simple"
        WEIGHTED = "weighted", "Produit pondéré"
        BATCH = "batch", "Produit avec lot / péremption"
        SERVICE = "service", "Service (sans stock)"
        COMBO = "combo", "Ensemble"

    class Verification(models.TextChoices):
        VERIFIED = "verifie", "Vérifié"
        TO_CONFIRM = "a-confirmer", "À confirmer"
        NOT_VERIFIED = "non-verifie", "Non vérifié"

    class SaleMode(models.TextChoices):
        DETAIL = "detail", "Détail"
        WHOLE = "whole", "Gros"

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="products")
    category = models.ForeignKey(
        Category, null=True, blank=True, on_delete=models.SET_NULL, related_name="products"
    )
    name = models.CharField(max_length=160, db_index=True)
    description = models.TextField(blank=True)
    brand = models.CharField(max_length=80, blank=True, db_index=True)
    type = models.CharField(max_length=16, choices=Type.choices, default=Type.SIMPLE)
    base_unit = models.CharField(max_length=16, choices=UNIT_CHOICES, default="unit")
    tax = models.ForeignKey(
        "core.TaxTemplate", null=True, blank=True, on_delete=models.SET_NULL, related_name="products"
    )
    track_stock = models.BooleanField(default=True)
    is_weighted = models.BooleanField(default=False)
    has_lots = models.BooleanField(default=False)
    has_expiry = models.BooleanField(default=False)
    min_stock = models.DecimalField(
        max_digits=12,
        decimal_places=3,
        default=Decimal("0"),
        validators=[MinValueValidator(Decimal("0"))],
        help_text="Seuil d'alerte de stock bas.",
    )
    cost_price = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(Decimal("0"))]
    )
    sale_price = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(Decimal("0"))]
    )
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="products"
    )
    attributes = models.ManyToManyField(ProductAttribute, through="ProductAttributeLink", related_name="products")
    tags = models.JSONField(default=list, blank=True)
    image_urls = models.JSONField(default=list, blank=True)
    # Fiche d'identification pharmaceutique enrichie (catalogue de référence ou saisie locale).
    dci = models.CharField(max_length=160, blank=True, db_index=True, help_text="Dénomination commune internationale.")
    dosage = models.CharField(max_length=80, blank=True, help_text="Dosage affiché, ex. 500 mg.")
    form = models.CharField(max_length=80, blank=True, help_text="Forme galénique, ex. Comprimé.")
    packaging = models.CharField(max_length=120, blank=True, help_text="Conditionnement, ex. Boîte de 20.")
    amm_number = models.CharField(max_length=80, blank=True, help_text="Numéro d'AMM quand la source le fournit.")
    amm_document = models.CharField(max_length=120, blank=True, help_text="Document source de l'AMM.")
    reference_id = models.CharField(max_length=32, blank=True, db_index=True, help_text="Identifiant stable du catalogue de référence.")
    reference_source = models.CharField(max_length=80, blank=True)
    reference_item = models.CharField(max_length=120, blank=True)
    reference_page = models.CharField(max_length=16, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=Verification.choices, default=Verification.NOT_VERIFIED
    )
    catalog_note = models.TextField(blank=True, help_text="Note de traçabilité de la source, jamais une posologie.")
    sale_mode = models.CharField(max_length=12, choices=SaleMode.choices, blank=True)
    package_size = models.PositiveIntegerField(null=True, blank=True, help_text="Nombre d'unités du colis source.")
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="products_created"
    )

    class Meta:
        verbose_name = "produit"
        verbose_name_plural = "produits"
        ordering = ["name"]
        indexes = [
            models.Index(fields=["company", "status"], name="product_company_status_idx"),
            models.Index(fields=["company", "reference_id"], name="product_company_ref_idx"),
            models.Index(Lower("name"), name="product_name_lower_idx"),
            models.Index(Lower("brand"), name="product_brand_lower_idx"),
            models.Index(fields=["category"], name="product_category_idx"),
        ]
        constraints = [
            models.UniqueConstraint(
                Lower("reference_id"),
                models.F("company"),
                condition=~models.Q(reference_id=""),
                name="uniq_product_reference_per_company",
            )
        ]

    def __str__(self):
        return self.name

    @property
    def is_batch_tracked(self):
        return self.has_lots or self.type == self.Type.BATCH

    def display_variant_name(self):
        return "Standard"


class ProductAttributeLink(models.Model):
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="attribute_links")
    attribute = models.ForeignKey(ProductAttribute, on_delete=models.CASCADE, related_name="product_links")
    values = models.JSONField(default=list, help_text="Sous-ensemble de valeurs utilisé par ce produit.")
    generate_variants = models.BooleanField(default=True)

    class Meta:
        verbose_name = "attribut du produit"
        verbose_name_plural = "attributs du produit"
        constraints = [models.UniqueConstraint(fields=["product", "attribute"], name="uniq_product_attribute")]
        ordering = ["attribute__sort_order"]

    def __str__(self):
        return f"{self.product.name} → {self.attribute.name}"


class ProductVariant(ArchivableModel, TimeStampedModel):
    """Sellable SKU: unique barcode/SKU, own price and own stock per branch."""

    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="variants")
    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="variants")
    name = models.CharField(max_length=128, help_text="Libellé de variante, ex: 'Rouge / L'.")
    sku = models.CharField(max_length=64, db_index=True)
    barcode = models.CharField(max_length=64, blank=True, db_index=True, validators=[ean_validator])
    attributes = models.JSONField(default=dict, help_text="Ex: {'taille': 'L', 'couleur': 'Rouge'}.")
    price = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(Decimal("0"))]
    )
    cost = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0"), validators=[MinValueValidator(Decimal("0"))]
    )
    currency = models.ForeignKey(
        "core.Currency", null=True, blank=True, on_delete=models.SET_NULL, related_name="variants"
    )
    unit_weight = models.DecimalField(max_digits=10, decimal_places=3, null=True, blank=True)
    is_default = models.BooleanField(default=False, help_text="Variante créée automatiquement si aucune autre.")
    min_stock = models.DecimalField(
        max_digits=12, decimal_places=3, default=Decimal("0"), validators=[MinValueValidator(Decimal("0"))]
    )
    max_stock = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal("0"))
    image_urls = models.JSONField(default=list, blank=True)

    class Meta:
        verbose_name = "variante de produit"
        verbose_name_plural = "variantes de produits"
        ordering = ["name"]
        indexes = [
            models.Index(Lower("sku"), name="variant_sku_lower_idx"),
            models.Index(Lower("barcode"), name="variant_barcode_lower_idx"),
            models.Index(fields=["company", "status"], name="variant_company_status_idx"),
        ]
        constraints = [
            models.UniqueConstraint(Lower("sku"), models.F("company"), name="uniq_sku_per_company"),
            models.UniqueConstraint(
                Lower("barcode"),
                models.F("company"),
                condition=~models.Q(barcode=""),
                name="uniq_barcode_per_company",
            ),
        ]

    def __str__(self):
        return f"{self.product.name} — {self.name}"

    def save(self, *args, **kwargs):
        if not self.company_id:
            self.company_id = self.product.company_id
        super().save(*args, **kwargs)


class GeneratedVariantRequest(TimeStampedModel):
    """Trace of an automatic variant matrix generation (size x color)."""

    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="generation_runs")
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    created_skus = models.JSONField(default=list)
    skipped_skus = models.JSONField(default=list)

    class Meta:
        verbose_name = "génération de variantes"
        verbose_name_plural = "générations de variantes"
        ordering = ["-created_at"]

    def __str__(self):
        return f"Génération variantes {self.product_id}"


def product_document_path(instance, filename):
    """Rangement par entreprise et produit, nom uuid : jamais le nom déclaré par le navigateur."""
    suffix = Path(str(filename or "")).suffix.lower()[:12] or ".bin"
    return f"produits/documents/{instance.company_id}/{instance.product_id}/{uuid.uuid4().hex}{suffix}"


class ProductDocument(TimeStampedModel):
    """Pièce du dossier produit : notice, AMM, certificat, photo ou autre document joint."""

    class DocType(models.TextChoices):
        NOTICE = "notice", "Notice / prospectus"
        AMM = "amm", "AMM / autorisation"
        CERTIFICATE = "certificate", "Certificat / analyse"
        PHOTO = "photo", "Photo / emballage"
        PRICE_LIST = "price_list", "Liste de prix fournisseur"
        OTHER = "other", "Autre pièce"

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="product_documents")
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="documents")
    title = models.CharField(max_length=160)
    doc_type = models.CharField(max_length=16, choices=DocType.choices, default=DocType.OTHER)
    file = models.FileField(upload_to=product_document_path, max_length=255)
    original_name = models.CharField(max_length=255, blank=True)
    mime_type = models.CharField(max_length=100, blank=True)
    size = models.PositiveIntegerField(default=0)
    source_reference = models.CharField(max_length=160, blank=True)
    notes = models.TextField(blank=True)
    uploaded_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        verbose_name = "document produit"
        verbose_name_plural = "documents produit"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["company", "product"], name="product_doc_company_idx"),
        ]

    def __str__(self):
        return f"{self.product_id} — {self.title}"


class ProductRelation(TimeStampedModel):
    """Lien d'équivalence établi par l'équipe entre deux produits (même usage, même formule).

    La paire est stockée une seule fois, toujours du plus petit identifiant vers le plus grand :
    la relation est symétrique et se lit dans les deux sens au comptoir.
    """

    company = models.ForeignKey("companies.Company", on_delete=models.CASCADE, related_name="product_relations")
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="relations_from")
    related = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="relations_to")
    created_by = models.ForeignKey(
        "accounts.User", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        verbose_name = "relation entre produits"
        verbose_name_plural = "relations entre produits"
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["company", "product"], name="product_relation_from_idx"),
            models.Index(fields=["company", "related"], name="product_relation_to_idx"),
        ]
        constraints = [
            models.UniqueConstraint(fields=["product", "related"], name="uniq_product_relation"),
            models.CheckConstraint(
                condition=~models.Q(product=models.F("related")), name="product_relation_not_self"
            ),
            models.CheckConstraint(
                condition=models.Q(product__lt=models.F("related")), name="product_relation_canonical_order"
            ),
        ]

    def __str__(self):
        return f"{self.product_id} ↔ {self.related_id}"
