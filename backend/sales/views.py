"""API des ventes : encaissement, annulation, ticket, retours et paniers en attente."""

from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.db.models import Prefetch
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from audit.models import AuditAction
from audit.services import record_audit
from branches.models import Branch
from core import permission_codes as pc
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids, resolve_active_branch
from core.exceptions import BusinessRuleViolation
from core.mixins import AuditedModelMixin, CSVExportMixin, ScopedQuerysetMixin
from core.models import SystemSetting, quantize_money
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, RolePermission, ScopedDataAccess, has_permission_code
from sales import services
from sales.filters import PaymentFilter, PendingBasketFilter, ProformaFilter, ReturnFilter, SaleFilter
from sales.models import (
    DiscountApproval,
    Payment,
    PendingBasket,
    Proforma,
    Promotion,
    Return,
    Sale,
    SaleLine,
)
from sales.receipts import (
    build_delivery_note,
    build_return_ticket,
    build_ticket,
    return_ticket_payload,
    ticket_payload,
)
from sales.serializers import (
    DiscountApprovalInputSerializer,
    DiscountApprovalSerializer,
    PaymentSerializer,
    PendingBasketSerializer,
    PosRulesInputSerializer,
    ProformaSerializer,
    PromotionSerializer,
    ReturnCreateSerializer,
    ReturnSerializer,
    SaleCreateSerializer,
    SaleSerializer,
    VoidInputSerializer,
)


class BranchSelectionMixin:
    """The active branch comes from the header; a payload can never widen the perimeter."""

    def pick_branch(self, requested_id=None):
        request = self.request
        active = resolve_active_branch(request)
        parsed_id = None
        if requested_id not in (None, ""):
            try:
                parsed_id = int(requested_id)
            except (TypeError, ValueError):
                raise BusinessRuleViolation("Identifiant de branche invalide.")
        if active is not None:
            if parsed_id is not None and parsed_id != active.id:
                raise BusinessRuleViolation(
                    "La branche demandée diffère de la branche active de votre session."
                )
            return active
        if parsed_id is None:
            raise BusinessRuleViolation("Aucune branche active : envoyez l'en-tête X-Branch-Id.")
        branch = Branch.objects.filter(pk=parsed_id, is_active=True).first()
        if branch is None:
            raise PermissionDenied("Branche introuvable ou inactive.")
        if not request.user.is_super_admin and branch.id not in get_allowed_branch_ids(request.user):
            raise PermissionDenied("Cette branche ne fait pas partie de votre périmètre.")
        return branch

    def pick_scoped(self, model, object_id, branch, label):
        if object_id in (None, ""):
            return None
        try:
            pk = int(object_id)
        except (TypeError, ValueError):
            raise BusinessRuleViolation(f"{label} demandé invalide.")
        obj = model.objects.filter(pk=pk).first()
        if obj is None or obj.branch_id != branch.id:
            raise BusinessRuleViolation(f"{label} demandé incompatible avec la branche active.")
        return obj


class SaleViewSet(BranchSelectionMixin, ScopedQuerysetMixin, CSVExportMixin, viewsets.ModelViewSet):
    serializer_class = SaleSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SALE_VIEW, "*": pc.SALE_CREATE}
    queryset = (
        Sale.objects.select_related("branch", "company", "customer", "cashier", "register", "session")
        .prefetch_related(
            Prefetch("lines", queryset=SaleLine.objects.select_related("promotion")),
            Prefetch(
                "payments",
                queryset=Payment.objects.select_related("currency", "change_currency"),
            ),
            Prefetch("approvals", queryset=DiscountApproval.objects.select_related("approver")),
        )
        .order_by("-occurred_at", "-id")
    )
    filterset_class = SaleFilter
    search_fields = ["number", "notes", "customer__name", "customer__phone", "client_reference"]
    ordering_fields = ["occurred_at", "grand_total", "number"]
    export_fields = [
        "number", "branch_id", "status", "subtotal", "discount_total", "tax_total", "grand_total",
        "paid_total", "cash_total", "credit_amount", "occurred_at",
    ]
    export_filename = "ventes"
    pagination_class = DefaultPagination
    scope_field = "branch_id"
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        qs = super().get_queryset()
        # Un caissier ne voit que ses propres tickets : le chiffre d'affaires global du jour
        # ne doit pas être consultable depuis son compte.
        if not has_permission_code(self.request.user, pc.SALE_VIEW_ALL):
            qs = qs.filter(cashier=self.request.user)
        return qs

    def get_serializer_class(self):
        if self.action == "create":
            return SaleCreateSerializer
        return SaleSerializer

    def create(self, request, *args, **kwargs):
        serializer = SaleCreateSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        branch = self.pick_branch(data.get("branch"))
        customer = self.pick_scoped_customer(data.get("customer"), branch)
        register = self.pick_scoped(_register_model(), data.get("register"), branch, "Tiroir de caisse")
        session = self.pick_scoped(_session_model(), data.get("session"), branch, "Séance de caisse")
        idempotency_key = (data.get("idempotency_key") or "").strip() or None
        basket_id = data.get("basket")
        proforma_id = data.get("proforma")

        # L'encaissement, la conversion du panier et celle du proforma forment une seule
        # transaction : si la conversion échoue, aucune vente orpheline ne reste en base.
        with transaction.atomic():
            basket = None
            if basket_id is not None:
                basket = PendingBasket.objects.select_for_update().filter(pk=basket_id, branch=branch).first()
                if basket is None:
                    raise BusinessRuleViolation("Panier en attente introuvable pour cette branche.")
                if basket.status == PendingBasket.Status.DISCARDED:
                    raise BusinessRuleViolation("Ce panier a été abandonné : il ne peut plus être encaissé.")
                if basket.status == PendingBasket.Status.CONVERTED:
                    replay = bool(
                        idempotency_key
                        and basket.sale_id
                        and Sale.objects.filter(pk=basket.sale_id, idempotency_key=idempotency_key).exists()
                    )
                    if not replay:
                        raise BusinessRuleViolation("Ce panier a déjà été converti en vente.")
            proforma = None
            if proforma_id is not None:
                proforma = Proforma.objects.select_for_update().filter(pk=proforma_id, branch=branch).first()
                if proforma is None:
                    raise BusinessRuleViolation("Proforma introuvable pour cette branche.")
                if proforma.status == Proforma.Status.CANCELLED:
                    raise BusinessRuleViolation("Ce proforma a été annulé : il ne peut plus être encaissé.")
                if proforma.status == Proforma.Status.CONVERTED:
                    replay = bool(
                        idempotency_key
                        and proforma.sale_id
                        and Sale.objects.filter(pk=proforma.sale_id, idempotency_key=idempotency_key).exists()
                    )
                    if not replay:
                        raise BusinessRuleViolation("Ce proforma a déjà été converti en facture.")

            sale, created = services.create_sale(
                branch=branch,
                cashier=request.user,
                lines=[dict(line) for line in data["lines"]],
                payments=[dict(payment) for payment in data["payments"]],
                customer=customer,
                register=register,
                session=session,
                notes=data.get("notes", ""),
                idempotency_key=idempotency_key,
                client_reference=data.get("client_reference", ""),
                points_redeemed=data.get("points_redeemed", 0),
                occurred_at=data.get("occurred_at"),
                source=data.get("source", "online"),
                discount_approval=data.get("discount_approval"),
                verification_token=data.get("verification_token"),
                request=request,
            )
            if created:
                if basket is not None:
                    services.convert_basket(basket, sale, request.user, request=request)
                if proforma is not None:
                    services.convert_proforma(proforma, sale, request.user, request=request)

        output = SaleSerializer(sale, context={"request": request}).data
        return Response(output, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def pick_scoped_customer(self, customer_id, branch):
        if customer_id in (None, ""):
            return None
        from customers.models import Customer

        customer = Customer.objects.filter(pk=customer_id, company_id=branch.company_id).first()
        if customer is None:
            raise BusinessRuleViolation("Client introuvable dans votre entreprise.")
        return customer

    @action(detail=True, methods=["post"], required_permissions=pc.SALE_VOID)
    def void(self, request, pk=None):
        sale = self.get_object()
        serializer = VoidInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        branch = self.pick_branch(sale.branch_id)
        if branch.id != sale.branch_id:
            raise PermissionDenied("Cette vente appartient à une autre branche.")
        sale = services.void_sale(sale, request.user, serializer.validated_data["reason"], request=request)
        return Response(SaleSerializer(sale, context={"request": request}).data)

    @action(detail=True, methods=["get"])
    def ticket(self, request, pk=None):
        """Receipt ready for a thermal printer: ESC/POS bytes plus a plain text fallback."""
        sale = self.get_object()
        return Response(
            {
                "text": build_ticket(sale, request=request),
                "escpos_base64": _escpos_base64(sale, request=request),
                "payload": ticket_payload(sale, request=request),
            }
        )

    @action(detail=True, methods=["get"], url_path="delivery-note")
    def delivery_note(self, request, pk=None):
        """Bon de livraison : quantités et lots remis au client, imprimable ou téléchargeable."""
        sale = self.get_object()
        return Response(
            {
                "text": build_delivery_note(sale, request=request),
                "escpos_base64": _document_base64(build_delivery_note(sale, escpos=True, request=request)),
            }
        )


class VerifySaleView(APIView):
    """Contrôle public d'un ticket par son jeton QR : aucune donnée client n'est exposée."""

    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "verification"

    def get(self, request, token):
        from django.shortcuts import get_object_or_404

        if not isinstance(token, str) or len(token) > 64 or not token.replace("-", "").isalnum():
            return Response({"detail": "Ticket introuvable."}, status=status.HTTP_404_NOT_FOUND)
        sale = get_object_or_404(
            Sale.objects.select_related("company", "branch", "currency"),
            verification_token=token,
        )
        from sales.receipts import SUPPORT_PHONE, company_website

        voided = sale.status == Sale.Status.VOIDED
        return Response(
            {
                "valid": sale.status == Sale.Status.COMPLETED,
                "status": sale.status,
                "status_label": sale.get_status_display(),
                "voided": voided,
                "voided_at": sale.voided_at.isoformat() if sale.voided_at else None,
                "number": sale.number,
                "date": sale.occurred_at.isoformat(),
                "total": str(sale.grand_total),
                "currency": sale.currency.code if sale.currency_id else "",
                "currency_symbol": sale.currency.symbol if sale.currency_id else "",
                "company": sale.company.name,
                "branch": sale.branch.name,
                "website": company_website(sale),
                "phone": (sale.company.phone or sale.branch.phone or "").strip(),
                "support_phone": SUPPORT_PHONE,
                "checked_at": timezone.now().isoformat(),
            }
        )


def _register_model():
    from cash.models import CashRegister

    return CashRegister


def _session_model():
    from cash.models import CashSession

    return CashSession


def _document_base64(text):
    import base64

    return base64.b64encode(text.encode("utf-8", "replace")).decode("ascii")


def _escpos_base64(sale, request=None):
    return _document_base64(build_ticket(sale, escpos=True, request=request))


class ReturnViewSet(BranchSelectionMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = ReturnSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SALE_VIEW, "*": pc.RETURN_MANAGE}
    queryset = (
        Return.objects.select_related("sale", "branch", "company", "created_by")
        .prefetch_related("lines__sale_line")
        .order_by("-created_at")
    )
    filterset_class = ReturnFilter
    search_fields = ["number", "reason", "sale__number"]
    ordering_fields = ["created_at", "refund_amount"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"
    http_method_names = ["get", "post", "head", "options"]

    def get_serializer_class(self):
        if self.action == "create":
            return ReturnCreateSerializer
        return ReturnSerializer

    def create(self, request, *args, **kwargs):
        serializer = ReturnCreateSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        branch = self.pick_branch(request.data.get("branch"))
        sale = Sale.objects.filter(pk=data["sale"], branch=branch).first()
        if sale is None:
            raise BusinessRuleViolation("Vente introuvable dans la branche active.")
        return_order, _ = services.create_return(
            sale,
            lines=[dict(line) for line in data["lines"]],
            reason=data["reason"],
            user=request.user,
            restock=data["restock"],
            refund=data["refund"],
            refund_method=data["refund_method"],
            idempotency_key=(data.get("idempotency_key") or "").strip() or None,
            request=request,
        )
        output = ReturnSerializer(return_order, context={"request": request}).data
        return Response(output, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def ticket(self, request, pk=None):
        """Reçu de remboursement / avoir : texte lisible, octets ESC/POS et payload structuré."""
        return_order = self.get_object()
        return Response(
            {
                "text": build_return_ticket(return_order, request=request),
                "escpos_base64": _document_base64(build_return_ticket(return_order, escpos=True, request=request)),
                "payload": return_ticket_payload(return_order, request=request),
            }
        )


class PendingBasketViewSet(BranchSelectionMixin, AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    serializer_class = PendingBasketSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SALE_VIEW, "*": pc.SALE_CREATE}
    queryset = PendingBasket.objects.select_related("branch", "company", "customer", "held_by").order_by("-created_at")
    filterset_class = PendingBasketFilter
    search_fields = ["label", "notes"]
    ordering_fields = ["created_at", "label"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"
    audit_model_label = "PendingBasket"

    def perform_create(self, serializer):
        from django.db import transaction

        branch = self.pick_branch(serializer.validated_data["branch"].id)
        customer_id = self.request.data.get("customer")
        register = self.pick_scoped(_register_model(), self.request.data.get("register"), branch, "Tiroir")
        with transaction.atomic():
            number = services.next_pending_number(branch)
            label = (serializer.validated_data.get("label") or "").strip() or f"Client {number}"
            return serializer.save(
                branch=branch,
                company=branch.company,
                register=register,
                held_by=self.request.user,
                customer=self.pick_customer(customer_id, branch),
                number=number,
                label=label,
                total_preview=self.preview_total(branch, serializer.validated_data.get("lines", [])),
            )

    def perform_update(self, serializer):
        branch = serializer.validated_data.get("branch") or serializer.instance.branch
        register_value = (
            self.request.data.get("register") if "register" in self.request.data else serializer.instance.register_id
        )
        with transaction.atomic():
            locked = PendingBasket.objects.select_for_update().get(pk=serializer.instance.pk)
            if locked.status != PendingBasket.Status.OPEN:
                raise BusinessRuleViolation("Seul un panier en attente peut être modifié.")
            customer_id = (
                self.request.data.get("customer") if "customer" in self.request.data else locked.customer_id
            )
            register = self.pick_scoped(_register_model(), register_value, branch, "Tiroir")
            lines = serializer.validated_data.get("lines", locked.lines)
            serializer.save(
                branch=branch,
                company=branch.company,
                register=register,
                customer=self.pick_customer(customer_id, branch),
                total_preview=self.preview_total(branch, lines),
            )

    def pick_customer(self, customer_id, branch):
        if customer_id in (None, ""):
            return None
        from customers.models import Customer

        try:
            pk = int(customer_id)
        except (TypeError, ValueError):
            raise BusinessRuleViolation("Client invalide.")
        customer = Customer.objects.filter(pk=pk, company_id=branch.company_id).first()
        if customer is None:
            raise BusinessRuleViolation("Client introuvable dans votre entreprise.")
        return customer

    def preview_total(self, branch, lines):
        """Catalogue prices only: the POS preview is indicative, the checkout recomputes everything."""
        from decimal import Decimal, InvalidOperation

        from products.models import ProductVariant

        if not isinstance(lines, list):
            raise BusinessRuleViolation("Le panier doit contenir une liste de lignes.")
        total = Decimal("0")
        for row in lines:
            if not isinstance(row, dict):
                raise BusinessRuleViolation("Chaque ligne du panier doit être un objet.")
            try:
                variant_id = int(row["variant"])
                quantity = Decimal(str(row["quantity"]))
            except (KeyError, TypeError, ValueError, InvalidOperation):
                raise BusinessRuleViolation("Chaque ligne du panier exige une variante et une quantité.")
            if not quantity.is_finite() or quantity <= 0:
                raise BusinessRuleViolation("La quantité d'une ligne du panier doit être strictement positive.")
            variant = ProductVariant.objects.filter(pk=variant_id, company_id=branch.company_id).first()
            if variant is None:
                raise BusinessRuleViolation("Une variante du panier est introuvable dans votre entreprise.")
            total += quantize_money(variant.price) * quantity
        return quantize_money(total)

    @action(detail=True, methods=["post"], url_path="take")
    def take(self, request, pk=None):
        """A cashier claims the parked cart so two registers do not sell it twice."""
        basket = self.get_object()
        with transaction.atomic():
            basket = PendingBasket.objects.select_for_update().get(pk=basket.pk)
            if basket.status != PendingBasket.Status.OPEN:
                raise BusinessRuleViolation(f"Le panier {basket.label} n'est plus disponible.")
            if basket.held_by_id not in (None, request.user.id):
                raise BusinessRuleViolation(f"Le panier {basket.label} est déjà en cours chez un autre caissier.")
            basket.held_by = request.user
            basket.save(update_fields=["held_by", "updated_at"])
        return Response(self.get_serializer(basket).data)

    def perform_destroy(self, instance):
        services.discard_basket(instance, self.request.user, request=self.request)


class ProformaViewSet(BranchSelectionMixin, AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    """Proformas du point de vente : création depuis le panier, impression, conversion en facture."""

    serializer_class = ProformaSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SALE_VIEW, "*": pc.SALE_CREATE}
    queryset = Proforma.objects.select_related("branch", "company", "customer", "created_by", "sale", "register").order_by("-created_at")
    filterset_class = ProformaFilter
    search_fields = ["number", "customer__name", "notes"]
    ordering_fields = ["created_at", "total", "number"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"
    audit_model_label = "Proforma"

    def perform_create(self, serializer):
        branch = self.pick_branch(serializer.validated_data["branch"].id)
        customer_id = self.request.data.get("customer")
        register = self.pick_scoped(_register_model(), self.request.data.get("register"), branch, "Tiroir")
        from django.db import transaction

        lines, total = services.build_proforma_lines(branch, serializer.validated_data.get("lines", []))
        with transaction.atomic():
            number = services.next_proforma_number(branch)
            proforma = serializer.save(
                branch=branch,
                company=branch.company,
                register=register,
                customer=self._pick_customer(customer_id, branch),
                created_by=self.request.user,
                number=number,
                lines=lines,
                total=total,
            )
        record_audit(
            request=self.request,
            user=self.request.user,
            action=AuditAction.CREATE,
            company=branch.company,
            branch=branch,
            model_name="Proforma",
            object_id=proforma.pk,
            reason=f"Proforma {proforma.number} établi",
            changes={"total": str(total), "lines": len(lines)},
        )
        return proforma

    def perform_update(self, serializer):
        if serializer.instance.status != Proforma.Status.OPEN:
            raise BusinessRuleViolation("Seul un proforma en cours peut être modifié.")
        data = serializer.validated_data
        with transaction.atomic():
            locked = Proforma.objects.select_for_update().get(pk=serializer.instance.pk)
            if locked.status != Proforma.Status.OPEN:
                raise BusinessRuleViolation("Seul un proforma en cours peut être modifié.")
            branch = data.get("branch") or locked.branch
            raw_lines = data["lines"] if "lines" in data else locked.lines
            lines, total = services.build_proforma_lines(branch, raw_lines)
            customer_id = self.request.data.get("customer") if "customer" in self.request.data else locked.customer_id
            register_id = self.request.data.get("register") if "register" in self.request.data else locked.register_id
            register = self.pick_scoped(_register_model(), register_id, branch, "Tiroir")
            serializer.save(
                branch=branch,
                company=branch.company,
                register=register,
                customer=self._pick_customer(customer_id, branch),
                lines=lines,
                total=total,
            )

    def _pick_customer(self, customer_id, branch):
        if customer_id in (None, ""):
            return None
        from customers.models import Customer

        try:
            pk = int(customer_id)
        except (TypeError, ValueError):
            raise BusinessRuleViolation("Client invalide.")
        customer = Customer.objects.filter(pk=pk, company_id=branch.company_id).first()
        if customer is None:
            raise BusinessRuleViolation("Client introuvable dans votre entreprise.")
        return customer

    def perform_destroy(self, instance):
        if instance.status == Proforma.Status.CONVERTED:
            raise BusinessRuleViolation("Un proforma converti en facture ne peut pas être supprimé.")
        if instance.status == Proforma.Status.OPEN:
            services.cancel_proforma(instance, self.request.user, request=self.request)


class PromotionViewSet(AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    """Promotions automatiques : gérées par le siège, lues par la caisse.

    Les promotions vivent au niveau de l'entreprise : elles s'appliquent à toutes ses
    branches. La caisse peut lire la liste active pour afficher l'avantage avant encaissement,
    mais le serveur reste seul juge du calcul final dans ``create_sale``.
    """

    serializer_class = PromotionSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {
        "GET": [pc.PROMOTION_MANAGE, pc.SALE_CREATE],
        "POST": pc.PROMOTION_MANAGE,
        "PUT": pc.PROMOTION_MANAGE,
        "PATCH": pc.PROMOTION_MANAGE,
        "DELETE": pc.PROMOTION_MANAGE,
    }
    queryset = Promotion.objects.select_related("category", "product", "variant").order_by(
        "-is_active", "name", "id"
    )
    pagination_class = DefaultPagination
    audit_model_label = "Promotion"

    def get_queryset(self):
        qs = super().get_queryset()
        active = self.request.query_params.get("is_active")
        if active in ("1", "true", "True"):
            qs = qs.filter(is_active=True)
        elif active in ("0", "false", "False"):
            qs = qs.filter(is_active=False)
        scope = self.request.query_params.get("scope")
        if scope:
            qs = qs.filter(scope=scope)
        return qs

    def _resolve_company(self, requested_company=None):
        branch = resolve_active_branch(self.request)
        if branch is not None:
            return branch.company
        if self.request.user.is_super_admin:
            if requested_company in (None, ""):
                return None
            from companies.models import Company

            company = Company.objects.filter(pk=requested_company).first()
            if company is None:
                raise BusinessRuleViolation("Entreprise introuvable.")
            return company
        from companies.models import Company

        allowed = get_allowed_company_ids(self.request.user)
        return Company.objects.filter(id__in=allowed).order_by("id").first()

    def get_serializer_context(self):
        context = super().get_serializer_context()
        branch = resolve_active_branch(self.request)
        context["company"] = branch.company if branch is not None else None
        return context

    def _audit_snapshot(self, promotion):
        return {
            "name": promotion.name,
            "code": promotion.code,
            "kind": promotion.kind,
            "value": str(promotion.value),
            "scope": promotion.scope,
            "category": promotion.category_id,
            "product": promotion.product_id,
            "variant": promotion.variant_id,
            "min_purchase": str(promotion.min_purchase),
            "starts_at": promotion.starts_at,
            "ends_at": promotion.ends_at,
            "is_active": promotion.is_active,
        }

    def perform_create(self, serializer):
        requested = self.request.data.get("company") if self.request.user.is_super_admin else None
        company = self._resolve_company(requested)
        if company is None:
            raise BusinessRuleViolation(
                "Sélectionnez une branche active ou précisez l'entreprise de la promotion."
            )
        with transaction.atomic():
            promotion = serializer.save(company=company)
            record_audit(
                action=AuditAction.CREATE,
                request=self.request,
                user=self.request.user,
                company=company,
                branch=resolve_active_branch(self.request),
                model_name="Promotion",
                object_id=promotion.pk,
                reason=f"Promotion « {promotion.name} » créée",
                changes=self._audit_snapshot(promotion),
            )

    def perform_update(self, serializer):
        before = self._audit_snapshot(serializer.instance)
        with transaction.atomic():
            instance = serializer.save()
            after = self._audit_snapshot(instance)
            diff = {
                key: {"before": before.get(key), "after": after.get(key)}
                for key in after
                if before.get(key) != after.get(key)
            }
            if diff:
                record_audit(
                    action=AuditAction.UPDATE,
                    request=self.request,
                    user=self.request.user,
                    company=instance.company,
                    branch=resolve_active_branch(self.request),
                    model_name="Promotion",
                    object_id=instance.pk,
                    reason=f"Promotion « {instance.name} » modifiée",
                    changes=diff,
                )

    def perform_destroy(self, instance):
        snapshot = self._audit_snapshot(instance)
        company = instance.company
        name = instance.name
        pk = instance.pk
        instance.delete()
        record_audit(
            action=AuditAction.DELETE,
            request=self.request,
            user=self.request.user,
            company=company,
            branch=resolve_active_branch(self.request),
            model_name="Promotion",
            object_id=pk,
            reason=f"Promotion « {name} » supprimée",
            changes=snapshot,
        )

    @action(detail=False, methods=["get"], url_path="active")
    def active(self, request):
        """Promotions en cours dans la fenêtre courante, pour l'affichage caisse."""
        branch = resolve_active_branch(request)
        if branch is not None:
            company = branch.company
        elif request.user.is_super_admin:
            company_id = request.query_params.get("company")
            from companies.models import Company

            company = Company.objects.filter(pk=company_id).first() if company_id else None
        else:
            from companies.models import Company

            company = Company.objects.filter(id__in=get_allowed_company_ids(request.user)).order_by("id").first()
        if company is None:
            return Response({"count": 0, "results": []})
        promotions = services.active_promotions(company)
        data = self.get_serializer(promotions, many=True).data
        return Response({"count": len(data), "results": data})


class PaymentViewSet(ScopedQuerysetMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = PaymentSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {"GET": pc.SALE_VIEW}
    queryset = Payment.objects.select_related("sale", "branch").order_by("-created_at")
    filterset_class = PaymentFilter
    search_fields = ["reference", "sale__number"]
    ordering_fields = ["created_at", "amount"]
    pagination_class = DefaultPagination
    scope_field = "branch_id"

    def get_queryset(self):
        qs = super().get_queryset()
        if not has_permission_code(self.request.user, pc.SALE_VIEW_ALL):
            qs = qs.filter(sale__cashier=self.request.user)
        return qs


class DiscountApprovalView(BranchSelectionMixin, APIView):
    """Le gérant tape son code en caisse : le serveur vérifie le PIN et livre un accord jetable.

    Throtté comme une connexion PIN : le droit d'approuver ne doit pas se deviner par essais
    successifs, et un code erroné verrouille le compte du gérant après cinq tentatives.
    """

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = pc.SALE_CREATE
    throttle_scope = "pin"

    def post(self, request):
        serializer = DiscountApprovalInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        branch = self.pick_branch(data.get("branch"))
        approval = services.request_discount_approval(
            branch=branch,
            cashier=request.user,
            pin=data["pin"],
            percent=data["percent"],
            amount=data["amount"],
            request=request,
        )
        return Response(DiscountApprovalSerializer(approval).data, status=status.HTTP_201_CREATED)


class PosRulesView(BranchSelectionMixin, APIView):
    """Règles de caisse dont le poste doit connaître l'effet avant d'encaisser une remise."""

    permission_classes = [IsAuthenticated, IsActiveUser]
    throttle_scope = "sensitive"

    def _payload(self, branch, user):
        return {
            "branch": branch.id,
            "discount_max_percent_without_approval": str(services.discount_ceiling(branch)),
            "approval_valid_minutes": int(services.DISCOUNT_APPROVAL_TTL.total_seconds() // 60),
            "can_approve_discount": has_permission_code(user, pc.DISCOUNT_APPROVE),
        }

    def get(self, request):
        branch = self.pick_branch(request.query_params.get("branch") or None)
        return Response(self._payload(branch, request.user))

    def put(self, request):
        """Écrit le seuil au niveau de la branche active ; réservé à la gestion des paramètres."""
        if not has_permission_code(request.user, pc.SETTINGS_MANAGE):
            raise PermissionDenied("Régler le seuil de remise demande la permission « settings.manage ».")
        serializer = PosRulesInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        branch = self.pick_branch(data.get("branch"))
        percent = quantize_money(data["discount_max_percent_without_approval"], places=2)
        row, _ = SystemSetting.objects.update_or_create(
            key=services.DISCOUNT_CEILING_KEY,
            branch=branch,
            company=None,
            defaults={"value": float(percent), "description": "Remise max acceptée en caisse sans accord du gérant."},
        )
        record_audit(
            action=AuditAction.SETTINGS,
            request=request,
            user=request.user,
            company=branch.company,
            branch=branch,
            model_name="SystemSetting",
            object_id=row.pk,
            reason=f"Seuil de remise porté à {percent}% sur {branch.code}",
        )
        return Response(self._payload(branch, request.user))
