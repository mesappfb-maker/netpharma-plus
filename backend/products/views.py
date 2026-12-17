from decimal import Decimal
import uuid

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db.models import Count, DecimalField, F, OuterRef, Prefetch, Q, Subquery, Sum
from django.db.models.functions import Coalesce
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.services import record_audit
from core import permission_codes as pc
from core import uploads
from core.branch_scope import resolve_active_branch
from core.csv_views import CompanyCsvImportView
from core.exceptions import InsufficientPermissions
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code
from inventory.models import Stock
from products import services
from products.csv_import import import_products
from products.filters import CategoryFilter, ProductAttributeFilter, ProductFilter, VariantFilter
from products.models import Category, Product, ProductAttribute, ProductAttributeLink, ProductVariant
from products.serializers import (
    CategorySerializer,
    GenerateVariantsSerializer,
    ProductAttributeSerializer,
    ProductSerializer,
    ProductVariantSerializer,
)


_MONEY = DecimalField(max_digits=18, decimal_places=2)
_QUANTITY = DecimalField(max_digits=18, decimal_places=3)

# Le stock d'un rayon se lit dans les dépôts : quantité en stock et valeur d'achat correspondante.
_STOCK_QUANTITY = Coalesce(
    Subquery(
        Stock.objects.filter(variant__product__category=OuterRef("pk"))
        .values("variant__product__category")
        .annotate(total=Sum("quantity"))
        .values("total")[:1]
    ),
    Decimal("0"),
    output_field=_QUANTITY,
)
_STOCK_VALUE = Coalesce(
    Subquery(
        Stock.objects.filter(variant__product__category=OuterRef("pk"))
        .values("variant__product__category")
        .annotate(total=Sum(F("quantity") * F("variant__cost"), output_field=_MONEY))
        .values("total")[:1]
    ),
    Decimal("0"),
    output_field=_MONEY,
)


class ProductContextMixin:
    """Provides the active branch to serializers so stock can be shown inline."""

    def get_serializer_context(self):
        context = super().get_serializer_context()
        context["branch"] = self.get_active_branch()
        return context

    def get_active_branch(self):
        if not hasattr(self, "_active_branch"):
            self._active_branch = resolve_active_branch(self.request)
        return self._active_branch


class CategoryViewSet(AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = CategorySerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "*": pc.PRODUCT_MANAGE}
    queryset = (
        Category.objects.select_related("company", "parent")
        .annotate(product_count=Count("products"))
        # Sous-requêtes et non des jointures : deux agrégats sur la même requête multiplient
        # les lignes et faux-montent les totaux du rayon.
        .annotate(stock_quantity_total=_STOCK_QUANTITY)
        .annotate(stock_value_total=_STOCK_VALUE)
        # Une seule requête pour les unités de tous les rayons : la liste ne doit pas interroger
        # la base une fois par ligne.
        .prefetch_related(
            Prefetch("products", queryset=Product.objects.only("id", "base_unit", "status"), to_attr="units_products")
        )
        .order_by("sort_order", "name")
    )
    filterset_class = CategoryFilter
    search_fields = ["name", "code"]
    ordering_fields = ["name", "sort_order", "created_at"]
    pagination_class = DefaultPagination
    audit_model_label = "Category"

    def perform_destroy(self, instance):
        if instance.products.exists() or instance.children.exists():
            instance.archive()
            return
        super().perform_destroy(instance)


class ProductAttributeViewSet(AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = ProductAttributeSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "*": pc.PRODUCT_MANAGE}
    queryset = ProductAttribute.objects.order_by("sort_order", "name")
    filterset_class = ProductAttributeFilter
    search_fields = ["name", "code"]
    pagination_class = DefaultPagination
    audit_model_label = "ProductAttribute"


class ProductViewSet(ProductContextMixin, AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = ProductSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "*": pc.PRODUCT_MANAGE}
    queryset = (
        Product.objects.select_related("company", "category", "tax")
        .prefetch_related(
            Prefetch("variants", queryset=ProductVariant.objects.filter(status=ProductVariant.Status.ACTIVE))
        )
        .annotate(variant_count=Count("variants"))
        .order_by("name")
    )
    filterset_class = ProductFilter
    search_fields = ["name", "brand", "variants__sku", "variants__barcode"]
    ordering_fields = ["name", "created_at", "sale_price", "variant_count"]
    export_fields = ["id", "name", "brand", "category_id", "type", "base_unit", "sale_price", "cost_price", "status"]
    export_filename = "produits"
    pagination_class = DefaultPagination
    audit_model_label = "Product"

    def get_base_queryset(self):
        branch = self.get_active_branch()
        stocks = Stock.objects.filter(branch=branch) if branch is not None else Stock.objects.none()
        variants = (
            ProductVariant.objects.filter(status=ProductVariant.Status.ACTIVE)
            .select_related("product", "company", "currency")
            .prefetch_related(Prefetch("stocks", queryset=stocks, to_attr="branch_stock_rows"))
        )
        return (
            Product.objects.select_related("company", "category", "tax")
            .prefetch_related(
                Prefetch("variants", queryset=variants),
                Prefetch("attribute_links", queryset=ProductAttributeLink.objects.select_related("attribute")),
            )
            .annotate(variant_count=Count("variants"))
            .order_by("name")
        )

    @action(detail=True, methods=["post"], url_path="image", required_permissions=pc.PRODUCT_MANAGE)
    def upload_image(self, request, pk=None):
        """Vignette du produit : la photo que la caisse affiche, remplacée à chaque import.

        Le gérant choisit le fichier avec « Parcourir » sur son poste ; l'image est écrite sur le
        serveur de la boutique (jamais dans le navigateur) pour que les autres caisses et les
        sauvegardes la retrouvent.
        """
        product = self.get_object()
        upload = request.FILES.get("image")
        extension, failure, content = uploads.read_image(upload, "image")
        if failure is not None:
            code, message = failure
            return Response({"error": {"code": code, "message": message, "details": []}}, status=400)
        name = f"produits/{product.pk}-{uuid.uuid4().hex[:8]}{extension}"
        # Même raison que le logo : la vignette reste joignable quel que soit le port du serveur.
        url = default_storage.url(default_storage.save(name, ContentFile(content)))
        product.image_urls = [url]
        product.save(update_fields=["image_urls", "updated_at"])
        record_audit(
            request=request,
            action="update",
            company=product.company,
            model_name="Product",
            object_id=product.pk,
            reason="Vignette importée",
        )
        return Response(self.get_serializer(product).data)

    @action(detail=False, methods=["get"], url_path="export")
    def export(self, request, *args, **kwargs):
        if not has_permission_code(request.user, pc.PRODUCT_COST):
            raise InsufficientPermissions(
                "L'export du catalogue avec les prix d'achat demande la permission « product.cost »."
            )
        return super().export(request, *args, **kwargs)

    @action(detail=True, methods=["get"], url_path="history")
    def history(self, request, pk=None):
        """Fiche d'historique : arrivées, ventes, lots et mouvements du produit sur le point de vente."""
        if not has_permission_code(request.user, pc.STOCK_VIEW):
            raise InsufficientPermissions(
                "L'historique du produit demande la permission « stock.view »."
            )
        from core.branch_scope import get_allowed_branch_ids
        from branches.models import Branch
        from products.history import build_history

        product = self.get_object()
        branch = self.get_active_branch()
        if branch is None:
            wanted = request.query_params.get("branch") or request.query_params.get("branche")
            allowed = get_allowed_branch_ids(request.user)
            candidates = Branch.objects.filter(company_id=product.company_id, id__in=allowed, is_active=True)
            if wanted and str(wanted).isdigit():
                branch = candidates.filter(id=int(wanted)).first()
            else:
                branch = candidates.order_by("-is_main", "id").first()
        if branch is None:
            raise InsufficientPermissions("Aucun point de vente accessible pour ce produit.")
        return Response(build_history(product, branch, request))


class VariantViewSet(
    ProductContextMixin, AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin, viewsets.ModelViewSet
):
    serializer_class = ProductVariantSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "*": pc.PRODUCT_MANAGE}
    queryset = ProductVariant.objects.select_related("product", "company", "currency").order_by("sku")
    filterset_class = VariantFilter
    search_fields = ["sku", "barcode", "name", "product__name"]
    ordering_fields = ["sku", "price", "created_at"]
    export_fields = ["id", "sku", "barcode", "name", "product_id", "price", "cost", "status"]
    export_filename = "variantes"
    pagination_class = DefaultPagination
    audit_model_label = "ProductVariant"

    @action(detail=False, methods=["get"], url_path="export")
    def export(self, request, *args, **kwargs):
        if not has_permission_code(request.user, pc.PRODUCT_COST):
            raise InsufficientPermissions(
                "L'export des variantes avec les prix d'achat demande la permission « product.cost »."
            )
        return super().export(request, *args, **kwargs)

    @action(detail=False, methods=["get"], url_path="scan")
    def scan(self, request):
        """Barcode or SKU lookup used by the POS scanner."""
        term = (request.query_params.get("barcode") or request.query_params.get("code")
                or request.query_params.get("sku") or "").strip()
        if not term:
            return Response(
                {"error": {"code": "missing_argument", "message": "barcode ou sku requis.", "details": []}},
                status=400,
            )
        qs = self.filter_queryset(self.get_queryset())
        variant = qs.filter(Q(barcode__iexact=term) | Q(sku__iexact=term)).first()
        if variant is None:
            return Response(
                {"error": {"code": "not_found", "message": "Aucun produit pour ce code.", "details": []}},
                status=404,
            )
        return Response(self.get_serializer(variant).data)


class GenerateVariantsView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = pc.PRODUCT_MANAGE

    def post(self, request, pk):
        product = Product.objects.filter(pk=pk).first()
        if product is None:
            return Response(
                {"error": {"code": "not_found", "message": "Produit introuvable.", "details": []}}, status=404
            )
        if not request.user.is_super_admin and product.company_id not in {
            branch.company_id for branch in request.user.branches.all()
        }:
            return Response(
                {"error": {"code": "permission_denied", "message": "Produit hors périmètre.", "details": []}},
                status=403,
            )
        serializer = GenerateVariantsSerializer(data=request.data, context={"product": product, "request": request})
        serializer.is_valid(raise_exception=True)
        preview = request.query_params.get("preview") == "1"
        if preview:
            from products.serializers import build_variant_matrix

            return Response(
                {
                    "product": product.id,
                    "matrix": build_variant_matrix(product, serializer.validated_data.get("attributes")),
                }
            )
        created, skipped = services.generate_variants(product, created_by=request.user)
        return Response({"created": created, "skipped": skipped, "variants": product.variants.count()})


class ProductImportView(CompanyCsvImportView):
    required_permissions = pc.PRODUCT_IMPORT
    import_func = staticmethod(import_products)
