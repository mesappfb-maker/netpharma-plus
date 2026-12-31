from decimal import Decimal, InvalidOperation
import uuid

from django.core.files.base import ContentFile
from django.core.files.storage import default_storage
from django.db import transaction
from django.db.models import Count, DecimalField, F, IntegerField, OuterRef, Prefetch, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.http import FileResponse, Http404, HttpResponse
from django.utils import timezone
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action, throttle_scope
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from audit.services import record_audit
from core import permission_codes as pc
from core import uploads
from core.branch_scope import get_allowed_company_ids, resolve_active_branch
from core.csv_views import CompanyCsvImportView
from core.exceptions import BusinessRuleViolation, InsufficientPermissions
from core.mixins import AuditedModelMixin, CSVExportMixin, FichierBinaireMixin, ScopedQuerysetMixin
from core.models import quantize_money
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code
from inventory.models import Stock
from products import documents as document_rules
from products import services
from products.equivalents import equivalents_for, link_products, product_summary, unlink_products
from products.pos_catalog import build_pos_rows, build_pos_select_rows
from products.csv_import import import_products
from products.fiche import build_product_fiche_pdf
from products.filters import CategoryFilter, ProductAttributeFilter, ProductFilter, VariantFilter
from products.models import (
    Category,
    Product,
    ProductAttribute,
    ProductAttributeLink,
    ProductDocument,
    ProductVariant,
)
from products.reference_catalog import (
    CATALOG_LETTERS,
    VALID_CATALOG_LETTERS,
    ExistingIndex,
    cached_existing_index,
    catalog_letter_key,
    catalog_meta,
    catalog_products,
    filter_catalog,
    import_reference_catalog,
    serialize_item,
)
from products.serializers import (
    CategorySerializer,
    GenerateVariantsSerializer,
    ProductAttributeSerializer,
    ProductDocumentSerializer,
    ProductSerializer,
    ProductVariantSerializer,
)


_QUANTITY = DecimalField(max_digits=18, decimal_places=3)
_MONEY = DecimalField(max_digits=18, decimal_places=2)


def _attach_category_extras(categories, branch=None):
    """Stock et unités de base des rayons de la page, en requêtes groupées.

    Deux sous-requêtes corrélées par ligne forçaient SQLite à rebalayer le catalogue pour
    chaque rayon (plusieurs secondes sur 10 000 produits), et précharger tous les produits
    pour lire leur unité en instanciait des milliers d'objets Django : quelques agrégations
    groupées prennent des millisecondes.

    ``branch`` borne la quantité et la valeur au point de vente actif : la page Rayons ne doit
    pas afficher le stock cumulé de tous les magasins quand une succursale est sélectionnée.
    """
    ids = [category.pk for category in categories if category.pk is not None]
    totals = {}
    units = {}
    if ids:
        stock_queryset = Stock.objects.filter(variant__product__category_id__in=ids)
        if branch is not None:
            stock_queryset = stock_queryset.filter(branch=branch)
        rows = (
            stock_queryset
            .values("variant__product__category_id")
            .annotate(
                total_quantity=Sum("quantity"),
                total_value=Sum(F("quantity") * F("variant__cost"), output_field=_MONEY),
            )
        )
        totals = {row["variant__product__category_id"]: row for row in rows}
        for category_id, base_unit in (
            Product.objects.filter(category_id__in=ids, status="active")
            .values_list("category_id", "base_unit")
            .distinct()
        ):
            units.setdefault(category_id, set()).add(base_unit)
    for category in categories:
        row = totals.get(category.pk) or {}
        category.stock_quantity_total = row.get("total_quantity") or Decimal("0")
        category.stock_value_total = row.get("total_value") or Decimal("0")
        category.base_units_codes = units.get(category.pk, set())


_DOCUMENT_COUNT = Coalesce(
    Subquery(
        ProductDocument.objects.filter(product=OuterRef("pk"))
        .values("product")
        .annotate(total=Count("id"))
        .values("total")[:1],
        output_field=IntegerField(),
    ),
    Value(0),
    output_field=IntegerField(),
)


def _company_for_request(request, *, raw_company=None):
    """Entreprise de la branche active (ou entreprise autorisée explicitement)."""
    branch = resolve_active_branch(request)
    if branch is not None:
        return branch.company
    if raw_company not in (None, ""):
        try:
            company_id = int(raw_company)
        except (TypeError, ValueError):
            return None
        if request.user.is_super_admin or company_id in get_allowed_company_ids(request.user):
            from companies.models import Company

            return Company.objects.filter(pk=company_id).first()
    return None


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
        .order_by("sort_order", "name")
    )
    filterset_class = CategoryFilter
    search_fields = ["name", "code"]
    ordering_fields = ["name", "sort_order", "created_at"]
    pagination_class = DefaultPagination
    audit_model_label = "Category"

    def get_serializer(self, *args, **kwargs):
        instance = args[0] if args else kwargs.get("instance")
        branch = resolve_active_branch(self.request) if getattr(self, "request", None) is not None else None
        if isinstance(instance, (list, tuple)):
            _attach_category_extras(instance, branch=branch)
        elif instance is not None and getattr(instance, "pk", None) is not None:
            _attach_category_extras([instance], branch=branch)
        return super().get_serializer(*args, **kwargs)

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


class ProductViewSet(
    ProductContextMixin, FichierBinaireMixin, AuditedModelMixin, CSVExportMixin,
    ScopedQuerysetMixin, viewsets.ModelViewSet
):
    serializer_class = ProductSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "*": pc.PRODUCT_MANAGE}
    queryset = (
        Product.objects.select_related("company", "category", "tax")
        .prefetch_related(
            Prefetch("variants", queryset=ProductVariant.objects.filter(status=ProductVariant.Status.ACTIVE))
        )
        .annotate(variant_count=Count("variants"))
        .annotate(document_count=_DOCUMENT_COUNT)
        .order_by("name")
    )
    filterset_class = ProductFilter
    search_fields = [
        "name", "brand", "dci", "dosage", "form", "packaging", "amm_number", "reference_id",
        "variants__sku", "variants__barcode",
    ]
    ordering_fields = ["name", "created_at", "sale_price", "variant_count"]
    export_fields = [
        "id", "name", "brand", "category_id", "type", "base_unit", "sale_price", "cost_price",
        "dci", "dosage", "form", "packaging", "reference_id", "verification_status", "status",
    ]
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
            .annotate(
                total_stock_value=Coalesce(
                    Subquery(
                        Stock.objects.filter(variant=OuterRef("pk"))
                        .values("variant")
                        .annotate(total=Sum("quantity"))
                        .values("total")[:1],
                        output_field=_QUANTITY,
                    ),
                    Decimal("0"),
                    output_field=_QUANTITY,
                )
            )
        )
        return (
            Product.objects.select_related("company", "category", "tax")
            .prefetch_related(
                Prefetch("variants", queryset=variants),
                Prefetch("attribute_links", queryset=ProductAttributeLink.objects.select_related("attribute")),
            )
            .annotate(variant_count=Count("variants"))
            .annotate(document_count=_DOCUMENT_COUNT)
            .order_by("name")
        )

    def filter_queryset(self, queryset):
        """Le filtre par marge est un oracle de coût : il exige ``product.cost``."""
        if not has_permission_code(self.request.user, pc.PRODUCT_COST):
            params = self.request.query_params
            if (params.get("margin_min") or "").strip() or (params.get("margin_max") or "").strip():
                raise InsufficientPermissions(
                    "Le filtre par marge demande la permission « product.cost »."
                )
        return super().filter_queryset(queryset)

    @action(detail=False, methods=["get"], url_path="pos", required_permissions=pc.PRODUCT_VIEW)
    def pos_catalog(self, request):
        """Catalogue plat et allégé pour la caisse : une requête, aucune variante imbriquée.

        La liste générique ``/products/`` sérialise toute la fiche (documents, attributs, variantes
        complètes) et agrège le stock variante par variante : sur un catalogue de plusieurs milliers
        de références, la caisse mettait une dizaine de secondes à ouvrir. Ici on ne lit que les
        colonnes nécessaires à l'encaissement, avec le stock de la branche active en sous-requête.
        """
        branch = self.get_active_branch()
        queryset = ProductVariant.objects.filter(
            status=ProductVariant.Status.ACTIVE,
            product__status=Product.Status.ACTIVE,
        )
        values_scope = self.scope_values()
        if branch is not None:
            queryset = queryset.filter(company_id=branch.company_id)
        elif values_scope is not None:
            queryset = queryset.filter(company_id__in=values_scope)
        if str(request.query_params.get("light", "")).strip().lower() in {"1", "true", "yes"}:
            results = build_pos_select_rows(queryset)
        else:
            results = build_pos_rows(
                queryset,
                branch=branch,
                can_quantity=has_permission_code(request.user, pc.STOCK_QUANTITY),
                hide_out_of_stock=branch is not None,
            )
        response = Response({"count": len(results), "results": results})
        response["Cache-Control"] = "private, no-store"
        return response

    def _equivalents_target(self, pk):
        """Produit ciblé, cadré sur la branche active (ou les entreprises autorisées)."""
        branch = self.get_active_branch()
        queryset = Product.objects.filter(status=Product.Status.ACTIVE)
        if branch is not None:
            queryset = queryset.filter(company_id=branch.company_id)
        else:
            values_scope = self.scope_values()
            if values_scope is not None:
                queryset = queryset.filter(company_id__in=values_scope)
        return branch, queryset.filter(pk=pk).first()

    def _equivalents_response(self, request, target):
        branch = self.get_active_branch()
        rows = equivalents_for(
            target,
            branch=branch,
            can_quantity=has_permission_code(request.user, pc.STOCK_QUANTITY),
        )
        response = Response(
            {
                "product": product_summary(target),
                "count": len(rows),
                "results": rows,
            }
        )
        response["Cache-Control"] = "private, no-store"
        return response

    @action(
        detail=True,
        methods=["get", "post", "delete"],
        url_path="equivalents",
        required_permissions={"GET": pc.PRODUCT_VIEW, "POST": pc.PRODUCT_MANAGE, "DELETE": pc.PRODUCT_MANAGE},
    )
    def equivalents(self, request, pk=None):
        """Fenêtre « produits en relation » : équivalents par DCI + associations de l'équipe.

        GET liste les produits de remplacement proposables au comptoir. POST associe un produit
        (``related``) et DELETE retire l'association ; les deux renvoient la liste actualisée.
        """
        branch, target = self._equivalents_target(pk)
        if target is None:
            raise Http404
        if request.method == "GET":
            return self._equivalents_response(request, target)

        # Autorisation du pharmacien : associer ou retirer un produit en relation exige le mot de
        # passe du compte connecté, en plus de la permission « product.manage ».
        password = request.data.get("password") if request.method == "POST" else request.query_params.get("password")
        if not isinstance(password, str) or not password or not request.user.check_password(password):
            return Response(
                {"detail": "Autorisation du pharmacien requise : mot de passe du compte incorrect."},
                status=status.HTTP_403_FORBIDDEN,
            )

        other_id = request.data.get("related") if request.method == "POST" else request.query_params.get("related")
        try:
            other_id = int(other_id)
        except (TypeError, ValueError):
            raise serializers.ValidationError({"related": "Produit associé manquant."})
        if other_id == target.pk:
            raise serializers.ValidationError({"related": "Un produit ne peut pas être associé à lui-même."})
        other = Product.objects.filter(
            pk=other_id, company_id=target.company_id, status=Product.Status.ACTIVE
        ).first()
        if other is None:
            raise serializers.ValidationError({"related": "Produit introuvable dans cette entreprise."})
        if request.method == "POST":
            relation, created = link_products(target, other, user=request.user)
            payload = self._equivalents_response(request, target)
            payload.status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
            return payload
        unlink_products(target, other)
        return self._equivalents_response(request, target)

    @action(detail=False, methods=["post"], url_path="bulk-margin", required_permissions=pc.PRODUCT_MANAGE)
    def bulk_margin(self, request):
        """Applique une marge à une sélection de produits ou à un filtre (dont plage de marge actuelle).

        Le prix de vente est recalculé sur le coût de référence (variante active par défaut, sinon fiche)
        et sur celui de chaque variante active : ``mode=set`` fixe la marge (en % du coût), ``mode=add``
        ajoute ou retire des points de marge. ``dry_run=True`` calcule l'aperçu sans rien écrire ;
        l'écriture exige ``confirm_scope=True`` après cet aperçu. Les produits sans coût sont ignorés
        et signalés dans ``skipped``.
        """
        if not has_permission_code(request.user, pc.PRODUCT_PRICE):
            raise InsufficientPermissions(
                "Modifier les prix de vente demande la permission « product.price »."
            )
        if not has_permission_code(request.user, pc.PRODUCT_COST):
            raise InsufficientPermissions(
                "L’aperçu et l’application de marge demandent la permission « product.cost »."
            )
        mode = str(request.data.get("mode") or "set").strip().lower()
        if mode not in {"set", "add"}:
            raise serializers.ValidationError({"mode": "Mode attendu : « set » ou « add »."})
        try:
            value = Decimal(str(request.data.get("value")))
        except (InvalidOperation, TypeError, ValueError):
            raise serializers.ValidationError({"value": "Pourcentage de marge invalide."})
        if not value.is_finite():
            raise serializers.ValidationError({"value": "Pourcentage de marge invalide."})
        if mode == "set" and (value < 0 or value > Decimal("10000")):
            raise serializers.ValidationError({"value": "La marge doit être comprise entre 0 et 10 000 %."})
        if mode == "add" and value == 0:
            raise serializers.ValidationError(
                {"value": "Indiquez le nombre de points à ajouter, ou à retirer avec un signe moins."}
            )
        if mode == "add" and (value < Decimal("-10000") or value > Decimal("10000")):
            raise serializers.ValidationError({"value": "Les points doivent rester entre −10 000 et +10 000."})

        dry_run = request.data.get("dry_run") in (True, "true", "1", 1)
        if not dry_run and request.data.get("confirm_scope") is not True:
            raise serializers.ValidationError(
                {"confirm_scope": "Confirmez l’aperçu avant d’appliquer la marge."}
            )

        base = Product.objects.all()
        values_scope = self.scope_values()
        if values_scope is not None:
            base = base.filter(company_id__in=values_scope)
        has_ids = "ids" in request.data
        if has_ids:
            raw_ids = request.data.get("ids")
            clean_ids = [int(raw) for raw in raw_ids if str(raw).isdigit()] if isinstance(raw_ids, list) else []
            if not clean_ids:
                raise serializers.ValidationError({"ids": "Sélection vide : choisissez au moins un produit."})
            queryset = base.filter(pk__in=clean_ids).order_by("name")
        else:
            queryset = self.filter_queryset(base.order_by("name")).order_by("name")

        products_list = list(
            queryset.prefetch_related(
                Prefetch(
                    "variants",
                    queryset=ProductVariant.objects.filter(status=ProductVariant.Status.ACTIVE),
                    to_attr="_active_variants",
                )
            )
        )
        can_see_cost = has_permission_code(request.user, pc.PRODUCT_COST)
        now = timezone.now()
        product_updates, variant_updates = [], []
        skipped = []
        sample = []
        matched = len(products_list)
        updated = unchanged = 0

        for product in products_list:
            variants = getattr(product, "_active_variants", [])
            cost, current_price = services.reference_pricing(product, variants)
            if cost <= 0:
                skipped.append({"id": product.pk, "name": product.name, "reason": "Coût absent"})
                continue
            current_margin = services.margin_percent(cost, current_price)
            if mode == "add" and (current_price <= 0 or current_margin is None):
                skipped.append({"id": product.pk, "name": product.name, "reason": "Prix de vente absent"})
                continue
            target_margin = value if mode == "set" else max(Decimal("0"), current_margin + value)
            computed_price = quantize_money(cost * (Decimal("100") + target_margin) / Decimal("100"))

            touched = False
            default_new_price = None
            for variant in variants:
                variant_cost = variant.cost if (variant.cost and variant.cost > 0) else cost
                variant_price = variant.price or Decimal("0")
                if variant_cost <= 0:
                    continue
                v_current = services.margin_percent(variant_cost, variant_price)
                if v_current is None:
                    v_current = current_margin
                v_margin = value if mode == "set" else max(Decimal("0"), v_current + value)
                v_new_price = quantize_money(variant_cost * (Decimal("100") + v_margin) / Decimal("100"))
                if variant.is_default and default_new_price is None:
                    default_new_price = v_new_price
                if v_new_price != variant.price:
                    variant.price = v_new_price
                    variant.updated_at = now
                    variant_updates.append(variant)
                    touched = True

            product_new_price = default_new_price if default_new_price is not None else computed_price
            if product_new_price != product.sale_price:
                product.sale_price = product_new_price
                product.updated_at = now
                product_updates.append(product)
                touched = True

            if touched:
                updated += 1
                if len(sample) < 50:
                    sample.append(
                        {
                            "id": product.pk,
                            "name": product.name,
                            "cost": str(cost) if can_see_cost else None,
                            "old_price": str(current_price),
                            "new_price": str(product_new_price),
                            "old_margin": services.format_margin(current_margin),
                            "new_margin": services.format_margin(
                                services.margin_percent(cost, product_new_price)
                            ),
                        }
                    )
            else:
                unchanged += 1

        if not dry_run:
            with transaction.atomic():
                if product_updates:
                    Product.objects.bulk_update(product_updates, ["sale_price", "updated_at"], batch_size=200)
                if variant_updates:
                    ProductVariant.objects.bulk_update(variant_updates, ["price", "updated_at"], batch_size=200)
                if updated:
                    changes = {
                        "mode": mode,
                        "value": str(value),
                        "updated": updated,
                        "unchanged": unchanged,
                        "skipped": len(skipped),
                    }
                    if has_ids:
                        changes["selection_count"] = len(products_list)
                    for key in ("margin_min", "margin_max"):
                        raw_bound = request.query_params.get(key)
                        if raw_bound not in (None, ""):
                            changes[key] = str(raw_bound)
                    record_audit(
                        action="update",
                        request=request,
                        model_name="Product",
                        object_id="bulk-margin",
                        reason="Marge appliquée en lot",
                        changes=changes,
                    )
        response = Response(
            {
                "dry_run": dry_run,
                "matched": matched,
                "updated": updated,
                "unchanged": unchanged,
                "skipped": len(skipped),
                "skipped_details": skipped[:20],
                "sample": sample,
                "mode": mode,
                "value": str(value),
            }
        )
        response["Cache-Control"] = "private, no-store"
        return response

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

    @action(
        detail=True,
        methods=["get", "post"],
        url_path="documents",
        required_permissions={"GET": pc.PRODUCT_VIEW, "POST": pc.PRODUCT_MANAGE},
    )
    def documents(self, request, pk=None):
        """Dossier documentaire du produit : liste des pièces ou ajout d'un PDF / PNG / JPEG."""
        product = self.get_object()
        if request.method == "GET":
            queryset = product.documents.select_related("uploaded_by").order_by("-created_at", "-id")
            return Response(ProductDocumentSerializer(queryset, many=True).data)

        upload = request.FILES.get("file")
        if upload is None:
            return Response(
                {"error": {"code": "missing_file", "message": "Aucun document reçu (champ « file »).", "details": []}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if upload.size and upload.size > document_rules.DOCUMENT_MAX_BYTES:
            return Response(
                {"error": {"code": "file_too_large", "message": "Document trop volumineux : 10 Mo maximum.", "details": []}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        content = upload.read()
        try:
            mime, extension, _kind = document_rules.detect_document(content)
        except ValueError as failure:
            code = "file_too_large" if "trop volumineux" in str(failure) else "invalid_file"
            return Response(
                {"error": {"code": code, "message": str(failure), "details": []}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        original_name = document_rules.clean_original_name(getattr(upload, "name", "document"))
        title = " ".join(str(request.data.get("title") or "").split()).strip()[:160]
        if not title:
            title = document_rules.default_title(original_name, f"Dossier {product.name}")[:160]
        doc_type = document_rules.clean_doc_type(request.data.get("doc_type"))
        source_reference = " ".join(str(request.data.get("source_reference") or "").split()).strip()[:160]
        notes = str(request.data.get("notes") or "").strip()
        document = ProductDocument.objects.create(
            company=product.company,
            product=product,
            title=title,
            doc_type=doc_type,
            file=ContentFile(content, name=f"document{extension}"),
            original_name=original_name,
            mime_type=mime,
            size=len(content),
            source_reference=source_reference,
            notes=notes,
            uploaded_by=request.user,
        )
        record_audit(
            request=request,
            action="create",
            company=product.company,
            model_name="ProductDocument",
            object_id=document.pk,
            reason=f"Document ajouté au produit #{product.pk} : {title}",
            changes={
                "product": product.pk,
                "title": title,
                "doc_type": doc_type,
                "original_name": original_name,
                "mime_type": mime,
                "size": len(content),
                "source_reference": source_reference,
            },
        )
        return Response(
            ProductDocumentSerializer(document).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=["get"], url_path="fiche", required_permissions=pc.PRODUCT_VIEW)
    def fiche(self, request, pk=None):
        """Fiche produit A4 : identification enrichie et sommaire du dossier documentaire."""
        product = self.get_object()
        content = build_product_fiche_pdf(product)
        response = HttpResponse(content, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="fiche-produit-{product.pk}.pdf"'
        response["Content-Length"] = str(len(content))
        response["X-Content-Type-Options"] = "nosniff"
        return response


class ProductDocumentViewSet(
    FichierBinaireMixin, ScopedQuerysetMixin, mixins.RetrieveModelMixin, mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Téléchargement et suppression d'une pièce du dossier produit (jamais rendue inline)."""

    serializer_class = ProductDocumentSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "DELETE": pc.PRODUCT_MANAGE}
    queryset = ProductDocument.objects.select_related("product", "company", "uploaded_by").order_by("-created_at", "-id")
    audit_model_label = "ProductDocument"

    def perform_destroy(self, instance):
        file_name = instance.file.name if instance.file else ""
        summary = {
            "product": instance.product_id,
            "title": instance.title,
            "doc_type": instance.doc_type,
            "original_name": instance.original_name,
            "size": instance.size,
        }
        record_audit(
            request=self.request,
            action="delete",
            company=instance.company,
            model_name=self.audit_model_label,
            object_id=instance.pk,
            reason=f"Document supprimé du produit #{instance.product_id} : {instance.title}",
            changes=summary,
        )
        instance.delete()
        if file_name:
            try:
                default_storage.delete(file_name)
            except OSError:
                pass

    @action(detail=True, methods=["get"], url_path="download", required_permissions=pc.PRODUCT_VIEW)
    def download(self, request, pk=None):
        document = self.get_object()
        filename = document.original_name or f"document-{document.pk}"
        try:
            handle = document.file.open("rb")
        except (FileNotFoundError, OSError):
            return Response(
                {"error": {"code": "not_found", "message": "Fichier introuvable sur ce poste.", "details": []}},
                status=status.HTTP_404_NOT_FOUND,
            )
        response = FileResponse(handle, as_attachment=True, filename=filename, content_type="application/octet-stream")
        response["X-Content-Type-Options"] = "nosniff"
        return response


@throttle_scope("sensitive")
class ReferenceCatalogView(APIView):
    """Catalogue de référence embarqué : recherche, compteurs et import sans doublon."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.PRODUCT_VIEW, "POST": pc.PRODUCT_IMPORT}

    def _company(self, request, raw_company=None):
        company = _company_for_request(request, raw_company=raw_company)
        if company is None:
            return None, Response(
                {
                    "error": {
                        "code": "missing_company",
                        "message": "Sélectionnez une branche active ou précisez une entreprise autorisée.",
                        "details": [],
                    }
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return company, None

    def get(self, request):
        company, error = self._company(request, request.query_params.get("company"))
        if error is not None:
            return error
        catalog = catalog_products()
        index = cached_existing_index(company)
        search = (request.query_params.get("search") or "").strip()
        category = (request.query_params.get("category") or "").strip()
        verification = (request.query_params.get("verification") or "").strip()
        source_doc = (request.query_params.get("source_doc") or "").strip()
        imported = (request.query_params.get("imported") or "").strip()
        has_amm = (request.query_params.get("has_amm") or "").strip().lower() in {"1", "true", "yes"}
        letter = (request.query_params.get("letter") or "").strip().upper()
        sort = (request.query_params.get("sort") or "name").strip()
        if letter and letter not in VALID_CATALOG_LETTERS:
            raise BusinessRuleViolation("Filtre alphabétique invalide (choisissez une lettre de A à Z, ou 0-9).")
        if sort not in {"name", "-name", "ref"}:
            raise BusinessRuleViolation("Tri invalide (choisissez A à Z, Z à A ou l’ordre d’origine).")

        base_rows = filter_catalog(
            catalog,
            search=search,
            category=category,
            verification=verification,
            source_doc=source_doc,
            has_amm=has_amm,
        )
        imported_count = sum(1 for item in base_rows if index.match(item) is not None)
        missing_count = len(base_rows) - imported_count
        pre_letter_rows = base_rows
        if imported in {"yes", "no"}:
            pre_letter_rows = filter_catalog(base_rows, imported=imported, index=index)
        letter_counts = dict.fromkeys(CATALOG_LETTERS, 0)
        for item in pre_letter_rows:
            letter_counts[catalog_letter_key(item)] += 1
        rows = filter_catalog(pre_letter_rows, letter=letter, sort=sort)

        try:
            page_size = int(request.query_params.get("page_size") or 25)
        except (TypeError, ValueError):
            page_size = 25
        page_size = max(10, min(page_size, 200))
        try:
            page = int(request.query_params.get("page") or 1)
        except (TypeError, ValueError):
            page = 1
        pages = max(1, (len(rows) + page_size - 1) // page_size)
        page = max(1, min(page, pages))
        start = (page - 1) * page_size
        results = [serialize_item(item, index) for item in rows[start:start + page_size]]

        meta = dict(catalog_meta())
        meta["company"] = company.pk
        return Response(
            {
                "meta": meta,
                "filters": {
                    "search": search,
                    "category": category,
                    "verification": verification,
                    "source_doc": source_doc,
                    "imported": imported,
                    "has_amm": has_amm,
                    "letter": letter,
                    "sort": sort,
                },
                "counts": {
                    "all": len(catalog),
                    "filtered": len(rows),
                    "base_filtered": len(base_rows),
                    "imported": imported_count,
                    "missing": missing_count,
                    "letters": letter_counts,
                },
                "pagination": {"page": page, "pages": pages, "page_size": page_size, "total": len(rows)},
                "results": results,
            }
        )

    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        company, error = self._company(request, data.get("company"))
        if error is not None:
            return error
        raw_ids = data.get("ids") or []
        if isinstance(raw_ids, str):
            raw_ids = [item.strip() for item in raw_ids.split(",") if item.strip()]
        if not isinstance(raw_ids, list):
            raw_ids = []
        dry_raw = data.get("dry_run", True)
        dry_run = not (dry_raw is False or str(dry_raw).strip().lower() in {"false", "0", "no"})
        letter = str(data.get("letter") or "").strip().upper()
        if letter and letter not in VALID_CATALOG_LETTERS:
            raise BusinessRuleViolation("Filtre alphabétique invalide (choisissez une lettre de A à Z, ou 0-9).")
        try:
            report = import_reference_catalog(
                company=company,
                user=request.user,
                ids=raw_ids,
                all_matching=bool(data.get("all")),
                search=str(data.get("search") or "").strip(),
                category=str(data.get("category") or "").strip(),
                verification=str(data.get("verification") or "").strip(),
                source_doc=str(data.get("source_doc") or "").strip(),
                imported=str(data.get("imported") or "").strip(),
                has_amm=bool(data.get("has_amm")),
                letter=letter,
                dry_run=dry_run,
                request=request,
            )
        except ValueError as failure:
            return Response(
                {"error": {"code": "invalid_request", "message": str(failure), "details": []}},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(report)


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

    def get_base_queryset(self):
        """Stock de la branche active préchargé et total agrégé : pas une requête par variante.

        Le sélecteur des entrées ne lit que 8 variantes à la fois, mais chacune appelait encore
        ``stocks.filter`` puis un agrégat séparé pour son stock et son total.
        """
        branch = self.get_active_branch()
        stocks = Stock.objects.filter(branch=branch) if branch is not None else Stock.objects.none()
        total_stock = Coalesce(
            Subquery(
                Stock.objects.filter(variant=OuterRef("pk"))
                .values("variant")
                .annotate(total=Sum("quantity"))
                .values("total")[:1],
                output_field=_QUANTITY,
            ),
            Decimal("0"),
            output_field=_QUANTITY,
        )
        return (
            super().get_base_queryset()
            .select_related("product", "company", "currency")
            .prefetch_related(Prefetch("stocks", queryset=stocks, to_attr="branch_stock_rows"))
            .annotate(total_stock_value=total_stock)
        )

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
