"""Health check, module catalogue, currencies, settings and the dashboard feed."""

import logging
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import PermissionDenied, ValidationError as DjangoValidationError
from django.http import FileResponse
from django.db import connection, transaction
from django.db.models import Count, Exists, OuterRef, Q, Sum
from django.db.models.functions import TruncDate
from django.utils import timezone
from rest_framework import status as http_status, viewsets
from rest_framework.decorators import action, throttle_scope
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import User
from audit.models import AuditAction, AuditLog
from audit.services import record_audit
from branches.models import Branch
from companies.models import Company
from core import (
    backup,
    bootstrap,
    ecommerce,
    journal,
    module_catalog,
    netshare,
    permission_codes as pc,
    product,
    remote_access,
    updates,
)
from core.branch_scope import get_allowed_branch_ids, get_allowed_company_ids, resolve_active_branch
from core.exceptions import BusinessRuleViolation
from core.mixins import AuditedModelMixin, FichierBinaireMixin, ScopedQuerysetMixin
from core.models import Currency, ExchangeRate, Notification, NotificationRead, SystemSetting, quantize_money
from core.net_guard import is_loopback_host
from core.pagination import DefaultPagination
from core.permissions import IsActiveUser, IsSuperAdmin, RolePermission, ScopedDataAccess, has_permission_code
from core.serializers import (
    CurrencySerializer,
    ExchangeRateSerializer,
    JournalEntrySerializer,
    NotificationSerializer,
    SetupSerializer,
    SystemSettingSerializer,
)
from inventory.models import Lot, Stock, StockMovement
from inventory.services import valuation
from products.models import Product, ProductVariant

DAY_LABELS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"]


def _sales_feed(branch_ids, *, cashier=None):
    """Sept derniers jours d'encaissement : KPI, courbe, mix de paiement et meilleures ventes.

    ``cashier`` limite tout le flux aux ventes de ce compte : un caissier ne voit que ses
    propres tickets, le gérant (``sale.view.all``) voit toute la branche et la ventilation par
    caissier.
    """
    from cash.models import CashSession, Expense
    from customers.models import Customer
    from sales.models import Payment, PaymentMethod, Sale, SaleLine

    today = timezone.localdate()
    days = [today - timedelta(days=offset) for offset in range(6, -1, -1)]
    window_start = timezone.make_aware(
        timezone.datetime.combine(days[0], timezone.datetime.min.time())
    )
    sales = Sale.objects.filter(branch_id__in=branch_ids, occurred_at__gte=window_start).exclude(
        status=Sale.Status.VOIDED
    )
    if cashier is not None:
        sales = sales.filter(cashier=cashier)
    per_day = {
        row["day"]: row
        for row in sales.annotate(day=TruncDate("occurred_at")).values("day").annotate(
            total=Sum("grand_total"), count=Count("id")
        )
    }
    series = [
        {
            "date": day.isoformat(),
            "label": DAY_LABELS[day.weekday()],
            "total": str((per_day.get(day) or {}).get("total") or Decimal("0")),
            "count": (per_day.get(day) or {}).get("count") or 0,
        }
        for day in days
    ]

    todays = sales.filter(occurred_at__date=today)
    payment_rows = (
        Payment.objects.filter(sale__in=sales)
        .values("method")
        .annotate(amount=Sum("amount"), count=Count("id"))
        .order_by("-amount")
    )
    method_labels = dict(PaymentMethod.choices)
    top_rows = (
        SaleLine.objects.filter(sale__in=sales)
        .values("sku", "product_name")
        .annotate(units=Sum("quantity"), revenue=Sum("line_total"))
        .order_by("-revenue")[:5]
    )
    today_lines = SaleLine.objects.filter(sale__in=todays)
    today_top_rows = (
        today_lines.values("sku", "product_name")
        .annotate(units=Sum("quantity"), revenue=Sum("line_total"))
        .order_by("-revenue")[:20]
    )
    units_today = today_lines.aggregate(total=Sum("quantity"))["total"] or Decimal("0")
    cashier_rows = (
        todays.values("cashier_id", "cashier__full_name")
        .annotate(total=Sum("grand_total"), count=Count("id"))
        .order_by("-total", "cashier__full_name")
    )
    month_start = timezone.make_aware(
        timezone.datetime.combine(today - timedelta(days=29), timezone.datetime.min.time())
    )
    branch_performance = (
        Sale.objects.filter(branch_id__in=branch_ids, occurred_at__gte=month_start)
        .exclude(status=Sale.Status.VOIDED)
        .values("branch_id", "branch__name")
        .annotate(total=Sum("grand_total"), count=Count("id"))
        .order_by("-total")
    )

    return {
        "scope": "own" if cashier is not None else "all",
        "sales_today": str(todays.aggregate(total=Sum("grand_total"))["total"] or Decimal("0")),
        "sales_count_today": todays.count(),
        "units_sold_today": str(units_today),
        "cash_today": str(todays.aggregate(total=Sum("cash_total"))["total"] or Decimal("0")),
        "open_sessions": CashSession.objects.filter(branch_id__in=branch_ids, status=CashSession.Status.OPEN).count(),
        "expenses_today": str(
            Expense.objects.filter(branch_id__in=branch_ids, created_at__date=today).aggregate(
                total=Sum("amount")
            )["total"]
            or Decimal("0")
        ),
        "debtors": Customer.objects.filter(
            company_id__in=set(Branch.objects.filter(id__in=branch_ids).values_list("company_id", flat=True)),
            credit_balance__gt=Decimal("0"),
        ).count(),
        "series": series,
        "payment_mix": [
            {
                "method": row["method"],
                "label": method_labels.get(row["method"], row["method"]),
                "amount": str(row["amount"] or Decimal("0")),
                "count": row["count"],
            }
            for row in payment_rows
        ],
        "top_products": [
            {
                "sku": row["sku"],
                "name": row["product_name"],
                "units": str(row["units"] or Decimal("0")),
                "revenue": str(row["revenue"] or Decimal("0")),
            }
            for row in top_rows
        ],
        "today_products": [
            {
                "sku": row["sku"],
                "name": row["product_name"],
                "units": str(row["units"] or Decimal("0")),
                "revenue": str(row["revenue"] or Decimal("0")),
            }
            for row in today_top_rows
        ],
        "by_cashier": [
            {
                "cashier": row["cashier_id"],
                "name": row["cashier__full_name"] or "—",
                "tickets": row["count"],
                "total": str(row["total"] or Decimal("0")),
            }
            for row in cashier_rows
        ],
        "branch_performance": [
            {
                "branch": row["branch_id"],
                "name": row["branch__name"],
                "total": str(row["total"] or Decimal("0")),
                "count": row["count"],
            }
            for row in branch_performance
        ],
    }



class HealthView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        try:
            connection.ensure_connection()
            database = "ok"
        except Exception:
            # Le détail d'une erreur de connexion peut contenir l'hôte, l'utilisateur ou le nom
            # de la base. Cet endpoint est public : le journal serveur garde la trace, la
            # réponse se contente d'un état lisible.
            logging.getLogger(__name__).exception("Health check : base de données injoignable")
            database = "error"
        company = Company.objects.order_by("name").first()
        from licensing.machine import server_machine_code

        return Response(
            {
                "status": "ok",
                "product": product.PRODUCT,
                "label": product.LABEL,
                "version": product.VERSION,
                "edition": getattr(settings, "EDITION", "serveur"),
                "database": database,
                "configured": company is not None,
                "company": company.name if company else None,
                "machine_code": server_machine_code(),
                "license_gate": bool(getattr(settings, "LICENSE_GATE_ENABLED", False)),
            }
        )


class SetupView(APIView):
    """Assistant « Première configuration » : le gérant initialise sa boutique sans terminal.

    Deux verrous : l'URL ne répond que sur le profil « local » (le poste serveur du client), et
    elle se ferme dès qu'un compte existe. Sur une installation hébergée, l'initialisation reste
    faite par l'administrateur avec ``manage.py init_client``.
    """

    permission_classes = [AllowAny]
    authentication_classes: list = []

    # Derrière Tailscale Serve ou un reverse proxy local, REMOTE_ADDR vaut 127.0.0.1 pour
    # tout le monde : ces en-têtes trahissent un appel distant et interdisent l'initialisation.
    _PROXY_HEADERS = ("HTTP_X_FORWARDED_FOR", "HTTP_X_REAL_IP", "HTTP_FORWARDED", "HTTP_X_FORWARDED_HOST")

    def _local_caller(self, request) -> bool:
        return is_loopback_host(request.META.get("REMOTE_ADDR", "")) and not any(
            request.META.get(header) for header in self._PROXY_HEADERS
        )

    def _browser_origin_allowed(self, request) -> bool:
        """Refuse une page tierce qui posterait un formulaire vers le poste (prise de contrôle).

        - ``Origin`` absent : client natif (curl, lanceur, tests) déjà filtré par la boucle locale.
        - ``Origin`` présent : doit être le serveur lui-même ou une origine déclarée (webview Tauri).
        Le couple requête JSON + contrôle d'origine bloque aussi le CSRF « simple ».
        """
        origin = (request.headers.get("Origin") or "").strip().rstrip("/")
        if not origin:
            return True
        if origin == "null":
            return False
        host = request.get_host()
        allowed = {
            f"http://{host}",
            f"https://{host}",
            *[str(value).rstrip("/") for value in getattr(settings, "CORS_ALLOWED_ORIGINS", [])],
        }
        return origin in allowed

    def get(self, request):
        return Response({"configured": bootstrap.is_configured()})

    def post(self, request):
        if getattr(settings, "EDITION", "") != "local":
            return Response({"detail": "L'initialisation par l'interface est réservée au poste principal."}, status=404)
        if not self._local_caller(request):
            return Response(
                {"detail": "L'initialisation se fait uniquement depuis le poste principal."},
                status=http_status.HTTP_403_FORBIDDEN,
            )
        # Un formulaire HTML tiers envoie du form-urlencoded sans préflight CORS : on exige
        # explicitement du JSON, ce qui force un contrôle CORS et bloque la prise de contrôle
        # à distance depuis un simple site web visité par le gérant.
        if request.content_type != "application/json":
            return Response(
                {"detail": "L'initialisation exige une requête JSON."},
                status=http_status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            )
        # Le WebView Tauri charge l'interface depuis http://tauri.localhost et appelle l'API sur
        # http://127.0.0.1:<port> : Chromium qualifie cet appel de « cross-site » alors que
        # l'origine est explicitement autorisée. Seule une requête sans origine reste suspecte.
        origin = (request.headers.get("Origin") or "").strip()
        cross_site = request.headers.get("Sec-Fetch-Site", "").lower() == "cross-site"
        if (cross_site and not origin) or not self._browser_origin_allowed(request):
            return Response(
                {"detail": "Origine refusée pour l'initialisation."},
                status=http_status.HTTP_403_FORBIDDEN,
            )
        serializer = SetupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        fields = serializer.validated_data

        license_key = (fields.get("license_key") or "").strip()
        license_payload = None
        if getattr(settings, "LICENSE_SIGNED_ONLY", False):
            if not license_key:
                return Response(
                    {"license_key": ["Saisissez la clé de licence fournie par l'éditeur."]},
                    status=http_status.HTTP_400_BAD_REQUEST,
                )
            from licensing.services import LicenseRefused, verify_signed_license_for_machine

            try:
                license_payload = verify_signed_license_for_machine(license_key)
            except LicenseRefused as refusal:
                return Response(
                    {"license_key": [str(refusal.detail)]},
                    status=http_status.HTTP_400_BAD_REQUEST,
                )

        owner = User(email=fields["email"], username=fields["email"], full_name=fields["owner_name"])
        if fields.get("password"):
            try:
                validate_password(fields["password"], owner)
            except DjangoValidationError as exc:
                return Response({"password": exc.messages}, status=400)
        try:
            result = bootstrap.bootstrap_client(
                company_name=fields["company"],
                email=fields["email"],
                pin=fields["pin"],
                password=fields.get("password", ""),
                city=fields["city"] or "Kinshasa",
                country=fields["country"] or "RD Congo",
                currency_code=fields["currency_code"],
                business_type=fields["business_type"],
                owner_name=fields["owner_name"] or "Propriétaire",
                months=fields["months"],
                devices=fields["devices"],
                license_key=license_key,
                license_payload=license_payload,
            )
        except RuntimeError:
            # Seul cas attendu : l'installation vient d'être configurée (course ou double clic).
            return Response({"detail": "Cette installation est déjà configurée."}, status=409)
        except Exception:  # noqa: BLE001 - l'exception reste dans les journaux, pas sur le réseau
            logging.getLogger(__name__).exception("Initialisation de l'installation impossible")
            return Response(
                {"detail": "Initialisation impossible : vérifiez les informations saisies et réessayez."},
                status=400,
            )
        return Response(result.as_dict(), status=201)


class ModuleCatalogView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser]

    def get(self, request):
        branch = resolve_active_branch(request)
        return Response(
            {
                "modules": [{"key": key, "label": label} for key, label in module_catalog.MODULES.items()],
                "profiles": [
                    {"key": key, "modules": values} for key, values in module_catalog.PROFILE_MODULES.items()
                ],
                "active_branch": branch.id if branch else None,
                "enabled_modules": module_catalog.enabled_for(branch, branch.company) if branch else None,
            }
        )


class CurrencyViewSet(AuditedModelMixin, viewsets.ModelViewSet):
    """Référentiel global des devises : hors périmètre entreprise, gardé par RolePermission."""

    serializer_class = CurrencySerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"*": pc.SETTINGS_MANAGE}
    queryset = Currency.objects.order_by("code")
    pagination_class = DefaultPagination
    audit_model_label = "Currency"


class ExchangeRateViewSet(AuditedModelMixin, viewsets.ModelViewSet):
    serializer_class = ExchangeRateSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"GET": None, "*": pc.SETTINGS_MANAGE}
    queryset = ExchangeRate.objects.select_related("from_currency", "to_currency").order_by("-effective_at")
    pagination_class = DefaultPagination
    audit_model_label = "ExchangeRate"

    @action(detail=False, methods=["get"], url_path="current")
    def current(self, request):
        """Taux du jour pour une paire de devises, ex. ?from=USD&to=CDF.

        La caisse interroge ce point à l'ouverture et avant chaque paiement en devise :
        le taux appliqué est toujours celui posé par le gérant, jamais celui du terminal.
        """
        from core import currency as currency_service

        source_code = request.query_params.get("from") or ""
        target_code = request.query_params.get("to") or ""
        if not source_code or not target_code:
            return Response(
                {"error": {"code": "missing_argument", "message": "Les paramètres from et to sont requis.", "details": []}},
                status=http_status.HTTP_400_BAD_REQUEST,
            )
        payload = currency_service.rate_payload(source_code, target_code)
        if payload is None:
            return Response(
                {"error": {"code": "not_found", "message": "Devise inconnue.", "details": []}},
                status=http_status.HTTP_404_NOT_FOUND,
            )
        return Response(payload)

    @action(detail=False, methods=["post"], url_path="set-daily")
    def set_daily(self, request):
        """Fixe (ou remplace) le taux du jour pour une paire, réservé à settings.manage."""
        from core import currency as currency_service

        if not has_permission_code(request.user, pc.SETTINGS_MANAGE):
            raise PermissionDenied("Régler le taux du jour demande la permission « settings.manage ».")
        source = currency_service.find_currency(request.data.get("from"))
        target = currency_service.find_currency(request.data.get("to"))
        if source is None or target is None or source.pk == target.pk:
            return Response(
                {"error": {"code": "validation_error", "message": "Deux devises différentes sont requises.", "details": []}},
                status=http_status.HTTP_400_BAD_REQUEST,
            )
        try:
            rate = quantize_money(Decimal(str(request.data.get("rate", ""))), places=8)
        except Exception:  # noqa: BLE001
            return Response(
                {"error": {"code": "validation_error", "message": "Taux invalide.", "details": []}},
                status=http_status.HTTP_400_BAD_REQUEST,
            )
        if rate <= 0:
            return Response(
                {"error": {"code": "validation_error", "message": "Le taux doit être positif.", "details": []}},
                status=http_status.HTTP_400_BAD_REQUEST,
            )
        eff = request.data.get("effective_at") or timezone.localdate().isoformat()
        try:
            effective_at = timezone.datetime.fromisoformat(str(eff)[:10]).date()
        except ValueError:
            effective_at = timezone.localdate()
        row, created = ExchangeRate.objects.update_or_create(
            from_currency=source,
            to_currency=target,
            effective_at=effective_at,
            defaults={"rate": rate, "is_active": True},
        )
        record_audit(
            request=request,
            action=AuditAction.SETTINGS,
            user=request.user,
            model_name="ExchangeRate",
            object_id=row.pk,
            reason=f"Taux du jour 1 {source.code} = {rate} {target.code}",
            changes={"from": source.code, "to": target.code, "rate": str(rate), "effective_at": effective_at.isoformat()},
        )
        return Response(
            {
                "id": row.id,
                "from": source.code,
                "to": target.code,
                "rate": str(row.rate),
                "effective_at": row.effective_at.isoformat(),
                "created": created,
            },
            status=http_status.HTTP_201_CREATED if created else http_status.HTTP_200_OK,
        )


class SystemSettingViewSet(AuditedModelMixin, viewsets.ModelViewSet):
    """Réglages : le queryset et le sérialiseur bornent lecture et écriture au périmètre."""

    serializer_class = SystemSettingSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"*": pc.SETTINGS_MANAGE}
    queryset = SystemSetting.objects.select_related("company", "branch").order_by("key")
    pagination_class = DefaultPagination
    audit_model_label = "SystemSetting"

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.is_super_admin:
            return qs
        branches = set(get_allowed_branch_ids(user))
        companies = set(get_allowed_company_ids(user))
        return qs.filter(
            Q(branch_id__in=branches) | Q(company_id__in=companies) | Q(company__isnull=True, branch__isnull=True)
        )


class DashboardSummaryView(APIView):
    """Role aware KPI feed. Sales KPIs join in with the POS module."""

    permission_classes = [IsAuthenticated, IsActiveUser]

    def get(self, request):
        user = request.user
        branch = resolve_active_branch(request)
        allowed_branches = set(get_allowed_branch_ids(user))

        branches = Branch.objects.filter(is_active=True)
        products = Product.objects.filter(status=Product.Status.ACTIVE)
        variants = ProductVariant.objects.filter(status=ProductVariant.Status.ACTIVE)
        stocks = Stock.objects.select_related("variant", "variant__product", "branch")
        movements = StockMovement.objects.select_related("variant", "variant__product")
        users = User.objects.filter(is_active=True)

        if not user.is_super_admin:
            branches = branches.filter(id__in=allowed_branches)
            stocks = stocks.filter(branch_id__in=allowed_branches)
            movements = movements.filter(branch_id__in=allowed_branches)
            users = users.filter(branches__id__in=allowed_branches).distinct()
            products = products.filter(company_id__in=set(get_allowed_company_ids(user)))
            variants = variants.filter(company_id__in=set(get_allowed_company_ids(user)))
        if branch is not None:
            stocks = stocks.filter(branch=branch)
            movements = movements.filter(branch=branch)
            products = products.filter(company=branch.company)
            variants = variants.filter(company=branch.company)

        stock_rows = list(stocks)
        low = [row for row in stock_rows if row.is_low]
        empty = [row for row in stock_rows if row.quantity <= 0]
        if branch is not None:
            value = valuation(branch=branch)
        elif user.is_super_admin:
            value = valuation()
        else:
            value = valuation(branch_ids=allowed_branches)

        if user.is_super_admin:
            audit_qs = AuditLog.objects.select_related("branch", "user")
        elif branch is not None:
            audit_qs = AuditLog.objects.select_related("branch", "user").filter(branch=branch)
        else:
            audit_qs = AuditLog.objects.select_related("branch", "user").filter(
                Q(branch_id__in=allowed_branches) | Q(user=user)
            )

        sales_scope = [branch.id] if branch is not None else list(allowed_branches)
        # Un compte sans `sale.view.all` (caissier) ne lit que ses propres ventes ; le gérant
        # et l'administrateur voient toute la branche avec la ventilation par caissier.
        financial = has_permission_code(user, pc.REPORT_FINANCIAL)
        can_view_all_sales = user.is_super_admin or has_permission_code(user, pc.SALE_VIEW_ALL)
        can_view_own_sales = has_permission_code(user, pc.SALE_VIEW) or has_permission_code(user, pc.SALE_CREATE)
        show_sales = financial or can_view_own_sales
        scoped_cashier = None if can_view_all_sales else (user if can_view_own_sales else None)
        feed = _sales_feed(sales_scope, cashier=scoped_cashier)
        if not show_sales:
            feed = {**feed, "series": [], "payment_mix": [], "top_products": [], "today_products": [],
                    "by_cashier": [], "branch_performance": [], "sales_today": "0.00",
                    "sales_count_today": 0, "units_sold_today": "0.000", "cash_today": "0.00",
                    "expenses_today": "0.00", "debtors": 0}

        # Lots encore en stock dont la péremption tombe dans les 30 jours (ou est déjà passée) :
        # le téléphone du gérant doit voir ce qui demande une action, pas seulement le stock bas.
        today = timezone.localdate()
        expiring = Lot.objects.select_related("variant", "variant__product", "branch").filter(
            quantity__gt=0,
            expiry_date__isnull=False,
            expiry_date__lte=today + timedelta(days=30),
        )
        if not user.is_super_admin:
            expiring = expiring.filter(branch_id__in=allowed_branches)
        if branch is not None:
            expiring = expiring.filter(branch=branch)
        expiring_rows = list(expiring.order_by("expiry_date", "code")[:20])
        stock_quantity = has_permission_code(user, pc.STOCK_QUANTITY)
        product_cost = has_permission_code(user, pc.PRODUCT_COST)
        audit_view = has_permission_code(user, pc.AUDIT_VIEW)
        stock_view = has_permission_code(user, pc.STOCK_VIEW)

        return Response(
            {
                "branch": branch.id if branch else None,
                "enabled_modules": module_catalog.enabled_for(branch, branch.company) if branch else [],
                "kpis": {
                    "branches": branches.count(),
                    "active_users": users.count(),
                    "products": products.count(),
                    "variants": variants.count(),
                    "stock_units": str(value["total_units"]) if stock_quantity else "0",
                    "stock_cost_value": str(value["cost_value"]) if stock_quantity and product_cost else "0.00",
                    "stock_retail_value": str(value["retail_value"]) if stock_quantity else "0.00",
                    "low_stock": len(low) if stock_quantity else 0,
                    "out_of_stock": len(empty) if stock_quantity else 0,
                    "sales_today": feed["sales_today"] if show_sales else "0.00",
                    "sales_count_today": feed["sales_count_today"] if show_sales else 0,
                    "units_sold_today": feed["units_sold_today"] if show_sales else "0.000",
                    "cash_today": feed["cash_today"] if financial else "0.00",
                    "expenses_today": feed["expenses_today"] if financial else "0.00",
                    "open_sessions": feed["open_sessions"],
                    "debtors": feed["debtors"] if financial else 0,
                },
                "sales": {
                    "scope": feed["scope"] if show_sales else "none",
                    "series": feed["series"] if financial else [],
                    "payment_mix": feed["payment_mix"] if financial else [],
                    "top_products": feed["top_products"] if financial else [],
                    "today_products": feed["today_products"] if show_sales else [],
                    "by_cashier": feed["by_cashier"] if show_sales else [],
                    "branch_performance": feed["branch_performance"] if financial else [],
                },
                "alerts": {
                    "low_stock": [
                        {
                            "variant": row.variant_id,
                            "sku": row.variant.sku,
                            "product": row.variant.product.name,
                            "branch": row.branch_id,
                            "branch_name": row.branch.name,
                            "quantity": str(row.quantity) if stock_quantity else None,
                            "threshold": str(row.min_qty or row.variant.min_stock) if stock_quantity else None,
                        }
                        for row in low[:20]
                    ],
                    "out_of_stock": [
                        {
                            "variant": row.variant_id,
                            "sku": row.variant.sku,
                            "product": row.variant.product.name,
                            "branch": row.branch_id,
                            "branch_name": row.branch.name,
                        }
                        for row in empty[:20]
                    ],
                    "expiring_lots": [
                        {
                            "lot": lot.id,
                            "code": lot.code,
                            "variant": lot.variant_id,
                            "sku": lot.variant.sku,
                            "product": lot.variant.product.name,
                            "branch": lot.branch_id,
                            "branch_name": lot.branch.name,
                            "expiry_date": lot.expiry_date.isoformat(),
                            "days_left": (lot.expiry_date - today).days,
                            "quantity": str(lot.quantity) if stock_quantity else None,
                        }
                        for lot in expiring_rows
                    ],
                },
                "recent_activity": [
                    {
                        "id": str(entry.id),
                        "action": entry.action,
                        "label": entry.get_action_display(),
                        "user": entry.user_label,
                        "model": entry.model_name,
                        "created_at": entry.created_at.isoformat(),
                    }
                    for entry in (audit_qs.order_by("-created_at")[:15] if audit_view else [])
                ],
                "recent_movements": [
                    {
                        "id": movement.id,
                        "sku": movement.variant.sku,
                        "product": movement.variant.product.name,
                        "quantity": str(movement.quantity) if stock_quantity else None,
                        "type": movement.movement_type,
                        "created_at": movement.created_at.isoformat(),
                    }
                    for movement in (movements.order_by("-created_at")[:15] if stock_view else [])
                ],
            }
        )


class OutboxJournalView(APIView):
    """Copie sur disque des écritures que la caisse n'a pas pu transmettre.

    Le poste reste la source de jeu : ici on ne range qu'un double, dans le dossier de données du
    serveur, pour qu'un IndexedDB vidé par un nettoyeur ou un changement de navigateur ne coûte
    pas les tickets de la journée. Chaque écriture porte sa branche : un caissier ne voit ni ne
    rejoue les ventes d'une autre pharmacie du groupe.
    """

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    # La file porte des ventes et des mouvements de stock : un compte sans droit de caisse ni de
    # stock (simple lecteur catalogue, rôle personnalisé bridé) ne doit ni la lire ni y écrire.
    required_permissions = {
        "GET": [pc.SALE_VIEW, pc.STOCK_VIEW],
        "POST": [pc.SALE_CREATE, pc.STOCK_ADJUST, pc.STOCK_COUNT, pc.TRANSFER_MANAGE],
    }

    def _branch_id(self, request):
        """Branche de l'écriture : celle du périmètre, jamais une branche choisie par le client."""
        raw = request.data.get("branch_id")
        try:
            requested = int(raw) if raw not in (None, "") else None
        except (TypeError, ValueError):
            raise PermissionDenied("Identifiant de branche invalide.")
        if request.user.is_super_admin:
            if requested is not None and not Branch.objects.filter(pk=requested).exists():
                raise PermissionDenied("Branche introuvable.")
            return requested
        active = resolve_active_branch(request)
        if active is not None:
            if requested not in (None, active.id):
                raise PermissionDenied("Cette branche ne fait pas partie de votre périmètre.")
            return active.id
        allowed = get_allowed_branch_ids(request.user)
        if requested is not None:
            if requested not in allowed:
                raise PermissionDenied("Cette branche ne fait pas partie de votre périmètre.")
            return requested
        return next(iter(allowed)) if len(allowed) == 1 else None

    def get(self, request):
        branch_ids = None if request.user.is_super_admin else get_allowed_branch_ids(request.user)
        return Response({"entries": journal.listing(branch_ids)})

    def post(self, request):
        serializer = JournalEntrySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        branch_id = self._branch_id(request)
        if branch_id is None and not request.user.is_super_admin:
            return Response(
                {"detail": "Indiquez la branche de cette écriture (en-tête X-Branch-Id)."},
                status=400,
            )
        serializer.validated_data["branch_id"] = branch_id
        try:
            record = journal.write(serializer.validated_data)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        return Response(record, status=201)


class OutboxJournalItemView(APIView):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {
        "DELETE": [pc.SALE_CREATE, pc.SALE_VIEW, pc.STOCK_ADJUST, pc.STOCK_COUNT, pc.TRANSFER_MANAGE],
    }

    def delete(self, request, key):
        try:
            record = journal.read(key)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        if record is None:
            return Response({"detail": "Écriture introuvable."}, status=404)
        if not request.user.is_super_admin and record.get("branch_id") not in get_allowed_branch_ids(request.user):
            # Un identifiant deviné ne doit pas révéler l'existence d'une écriture d'une autre branche.
            return Response({"detail": "Écriture introuvable."}, status=404)
        try:
            journal.drop(key)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        return Response(status=204)


class BackupListView(APIView):
    """Sauvegardes du poste : liste, déclenchement manuel, téléchargement sur clé USB."""

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    # L'archive contient toute la base (y compris les empreintes de mots de passe et de PIN) et
    # permet de la restaurer : on exige la permission dédiée, pas le simple accès aux paramètres.
    required_permissions = {"*": pc.BACKUP_MANAGE}

    def get(self, request):
        return Response(
            {
                "backups": backup.listing(),
                "folder": str(backup.backups_dir()),
                "daily": True,
            }
        )

    def post(self, request):
        kind = str(request.data.get("kind") or "manuelle")[:32]
        try:
            return Response(backup.create(kind), status=201)
        except FileNotFoundError as exc:
            return Response({"detail": str(exc)}, status=400)


class BackupDetailView(FichierBinaireMixin, APIView):
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"GET": pc.BACKUP_MANAGE}

    def get(self, request, name):
        try:
            path = backup.archive_path(name)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=404)
        # Django 6 ne sait plus ouvrir un ``Path`` tout seul : FileResponse attend un flux
        # déjà ouvert (ou un itérable). Le flux est refermé par Django en fin de réponse.
        return FileResponse(path.open("rb"), as_attachment=True, filename=path.name, content_type="application/zip")


class BackupRestoreView(APIView):
    """Remplacement de la base du poste par une archive. Réservé au propriétaire de l'installation :
    l'action écrase les écritures postérieures à la sauvegarde, et le serveur local sert un seul commerce."""

    permission_classes = [IsAuthenticated, IsActiveUser, IsSuperAdmin]

    def post(self, request, name):
        try:
            result = backup.restore(name)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=404)
        record_audit(
            action=AuditAction.BACKUP,
            request=request,
            company=Company.objects.order_by("id").first(),
            model_name="Base de données",
            object_id="locale",
            reason=f"Restauration de {name}",
            changes={"archive": name, "témoin_avant": result["previous"]["name"]},
        )
        return Response(result)


class LocalNetworkView(APIView):
    """Partage réseau du serveur local : boucle locale par défaut, autres caisses sur demande.

    Le lanceur congelé lit ce réglage au démarrage ; l'API en cours d'exécution ne peut pas
    changer d'interface sans couper les caisses déjà branchées, d'où `restart_required`.
    """

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"*": pc.SETTINGS_MANAGE}

    def _state(self) -> dict:
        published = netshare.published()
        port = published.get("port") or 0
        lan_url = published.get("lan_url") or (netshare.lan_address(port) if port and netshare.is_enabled() else None)
        return {
            "lan": netshare.is_enabled(),
            "listening": published.get("host"),
            "port": port or None,
            "lan_url": lan_url,
            "web_url": published.get("web_url"),
            "web_available": bool(published.get("web_available")),
            "restart_required": bool(port) and published.get("host") != netshare.bind_host(),
        }

    def get(self, request):
        if getattr(settings, "EDITION", "") != "local":
            return Response({"detail": "Le partage réseau ne concerne que le poste principal."}, status=404)
        return Response(self._state())

    def post(self, request):
        if getattr(settings, "EDITION", "") != "local":
            return Response({"detail": "Le partage réseau ne concerne que le poste principal."}, status=404)
        wanted = bool(request.data.get("lan"))
        netshare.set_enabled(wanted)
        record_audit(
            action=AuditAction.SETTINGS,
            request=request,
            company=Company.objects.order_by("id").first(),
            model_name="Serveur local",
            object_id="reseau",
            reason="Partage réseau activé" if wanted else "Partage réseau désactivé",
            changes={"lan": wanted},
        )
        return Response(self._state())


class RemoteAccessView(APIView):
    """Accès au serveur local depuis un téléphone : même Wi-Fi ou réseau privé Tailscale Serve.

    Aucun port n'est ouvert sur la box : Serve termine le TLS sur le nom MagicDNS du poste et
    relaie vers la boucle locale. Seul un compte autorisé aux paramètres peut activer ou couper
    cet accès ; chaque changement est inscrit au journal d'audit.
    """

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"*": pc.SETTINGS_MANAGE}

    def _guard(self):
        if getattr(settings, "EDITION", "") != "local":
            return Response({"detail": "L'accès distant ne concerne que le poste principal."}, status=404)
        return None

    def get(self, request):
        refused = self._guard()
        if refused is not None:
            return refused
        state = remote_access.state()
        # Le nom MagicDNS a pu apparaître après le démarrage (connexion Tailscale) : on l'ajoute
        # dès qu'il est connu pour que le premier essai depuis le téléphone ne prenne pas un 400.
        if state["tailscale"].get("dns_name"):
            remote_access.allow_hostname(state["tailscale"]["dns_name"])
        return Response(state)

    def post(self, request):
        refused = self._guard()
        if refused is not None:
            return refused
        action = str(request.data.get("action") or "").strip().lower()
        if action not in {"refresh", "enable", "disable"}:
            return Response({"detail": "Action d'accès distant inconnue."}, status=400)

        company = Company.objects.order_by("id").first()
        if action == "disable":
            result = remote_access.disable()
            if not result["ok"]:
                return Response({"detail": result["message"]}, status=400)
            record_audit(
                action=AuditAction.SETTINGS,
                request=request,
                company=company,
                model_name="Accès distant",
                object_id="tailscale-serve",
                reason="Accès distant Tailscale désactivé",
                changes={"enabled": False},
            )
            return Response({**remote_access.state(), "message": result["message"]})

        state = remote_access.state()
        if action == "refresh":
            if state["tailscale"].get("dns_name"):
                remote_access.allow_hostname(state["tailscale"]["dns_name"])
            return Response(state)

        if not state["web_available"]:
            return Response(
                {"detail": "L'interface navigateur n'est pas embarquée dans cette installation."},
                status=409,
            )
        port = state["port"]
        if not port:
            return Response(
                {"detail": "Le moteur local n'est pas en cours d'exécution : ouvrez la caisse puis réessayez."},
                status=409,
            )
        tailscale = state["tailscale"]
        if not tailscale.get("installed"):
            return Response(
                {"detail": "Tailscale n'est pas installé sur ce poste. Installez-le, connectez-vous, puis réessayez."},
                status=400,
            )
        if not tailscale.get("running"):
            return Response(
                {"detail": "Tailscale n'est pas connecté sur ce poste : ouvrez Tailscale, connectez-vous, puis réessayez."},
                status=400,
            )
        hostname = tailscale.get("dns_name")
        if not hostname:
            return Response(
                {"detail": "Tailscale n'a pas publié de nom MagicDNS pour ce poste : activez MagicDNS puis réessayez."},
                status=400,
            )

        result = remote_access.enable(port)
        if not result["ok"]:
            return Response(
                {
                    "detail": result["message"],
                    "needs_admin": bool(result.get("needs_admin")),
                    "command": result.get("command"),
                },
                status=400,
            )
        remote_access.allow_hostname(hostname)
        record_audit(
            action=AuditAction.SETTINGS,
            request=request,
            company=company,
            model_name="Accès distant",
            object_id="tailscale-serve",
            reason="Accès distant Tailscale activé",
            changes={"enabled": True, "url": f"https://{hostname}", "port": port},
        )
        return Response({**remote_access.state(), "message": result["message"]})


def _account_password_matches(request) -> bool:
    """Vrai si la requête porte le mot de passe du compte connecté (réglages sensibles)."""
    password = request.data.get("password")
    return isinstance(password, str) and bool(password) and request.user.check_password(password)


@throttle_scope("sensitive")
class UpdateView(APIView):
    """Mise à jour silencieuse depuis l'application (bouton MAJ du Pilotage).

    Le gérant règle une fois l'adresse du manifeste (Paramètres → Réseau & sauvegardes, ou
    variable d'environnement ``NETPHARMA_UPDATE_MANIFEST_URL``). Au clic sur MAJ, le serveur
    vérifie le manifeste, télécharge l'installeur de la version suivante en arrière-plan et
    contrôle son SHA-256. À 100 %, l'application propose de redémarrer : un script Windows
    attend la fermeture de la caisse, installe la nouvelle version en silence (NSIS ``/S``)
    puis la rouvre. Les données de ``C:\\ProgramData\\NetPharmaPlus`` ne sont pas touchées.
    """

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"*": [pc.UPDATE_MANAGE, pc.SETTINGS_MANAGE]}

    def _company(self):
        return Company.objects.order_by("id").first()

    def get(self, request):
        return Response(updates.status())

    def post(self, request):
        action = str(request.data.get("action") or "").strip().lower()
        company = self._company()
        if action == "source":
            if not has_permission_code(request.user, pc.SETTINGS_MANAGE):
                raise PermissionDenied(
                    "Modifier la source de mise à jour demande la permission « settings.manage »."
                )
            if not _account_password_matches(request):
                return Response(
                    {"detail": "Mot de passe du compte incorrect : l'adresse du manifeste n'a pas été modifiée."},
                    status=403,
                )
            previous = updates.source()
            try:
                state = updates.configure_source(str(request.data.get("source") or ""))
            except updates.UpdateError as exc:
                return Response({"detail": str(exc)}, status=400)
            record_audit(
                action=AuditAction.APP_UPDATE,
                request=request,
                company=company,
                model_name="Mise à jour",
                object_id="source",
                reason="Source de mise à jour modifiée",
                changes={"before": previous, "after": state["source"]},
            )
            return Response(state)
        if not has_permission_code(request.user, pc.UPDATE_MANAGE):
            raise PermissionDenied("Déclencher une mise à jour demande la permission « update.manage ».")
        if action == "check":
            try:
                state = updates.check_for_update()
            except updates.UpdateError as exc:
                return Response({"detail": str(exc)}, status=400)
            available = state.get("available") or {}
            record_audit(
                action=AuditAction.APP_UPDATE,
                request=request,
                company=company,
                model_name="Mise à jour",
                object_id="check",
                reason="Vérification de mise à jour",
                changes={"current": state["current_version"], "available": available.get("version")},
            )
            return Response(state)
        if action == "download":
            try:
                state = updates.download_update()
            except updates.UpdateError as exc:
                return Response({"detail": str(exc)}, status=400)
            available = state.get("available") or {}
            record_audit(
                action=AuditAction.APP_UPDATE,
                request=request,
                company=company,
                model_name="Mise à jour",
                object_id="download",
                reason="Téléchargement de la mise à jour",
                changes={"version": available.get("version"), "sha256": available.get("sha256")},
            )
            return Response(state)
        if action == "restart":
            try:
                result = updates.prepare_restart()
            except updates.UpdateError as exc:
                return Response({"detail": str(exc)}, status=400)
            record_audit(
                action=AuditAction.APP_UPDATE,
                request=request,
                company=company,
                model_name="Mise à jour",
                object_id="restart",
                reason=f"Redémarrage pour installer la version {result['version']}",
                changes={"version": result["version"]},
            )
            return Response({**updates.status(), **result})
        return Response({"detail": "Action de mise à jour inconnue."}, status=400)


@throttle_scope("sensitive")
class EcommerceView(APIView):
    """Configuration et supervision de la synchronisation sortante e-commerce / livraison.

    Le secret partagé n'est jamais renvoyé dans l'état courant : on indique seulement s'il est
    configuré et ses 4 derniers caractères. Le gérant peut demander son affichage explicite
    (action ``reveal``) avec le mot de passe de son compte pour le copier dans la boutique ;
    chaque consultation est inscrite à l'audit sans jamais y écrire le secret.
    """

    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission]
    required_permissions = {"*": pc.SETTINGS_MANAGE}

    def _company(self):
        return Company.objects.order_by("id").first()

    def get(self, request):
        company = self._company()
        if company is None:
            return Response({"detail": "Aucune entreprise configurée sur ce poste."}, status=400)
        return Response(ecommerce.status_for(company))

    def post(self, request):
        company = self._company()
        if company is None:
            return Response({"detail": "Aucune entreprise configurée sur ce poste."}, status=400)
        action = str(request.data.get("action") or "configure").strip().lower()
        if action == "configure":
            if not _account_password_matches(request):
                return Response(
                    {"detail": "Mot de passe du compte incorrect : la synchronisation e-commerce n'a pas été modifiée."},
                    status=403,
                )
            secret = request.data.get("secret") if "secret" in request.data else None
            url = request.data.get("url") if "url" in request.data else None
            try:
                endpoint = ecommerce.configure_endpoint(
                    company,
                    enabled=bool(request.data.get("enabled")),
                    url=None if url is None else str(url),
                    secret=None if secret is None else str(secret),
                    clear_secret=bool(request.data.get("clear_secret")),
                )
            except ecommerce.EcommerceError as exc:
                return Response({"detail": str(exc)}, status=400)
            record_audit(
                action=AuditAction.SETTINGS,
                request=request,
                company=company,
                model_name="EcommerceEndpoint",
                object_id=str(endpoint.pk),
                reason="Configuration de la synchronisation e-commerce",
                changes={
                    "enabled": endpoint.enabled,
                    "url": endpoint.url,
                    "secret_configured": bool(endpoint.secret),
                },
            )
            payload = ecommerce.status_for(company)
            payload["message"] = (
                "Synchronisation e-commerce activée." if endpoint.enabled else "Synchronisation e-commerce désactivée."
            )
            return Response(payload)
        if action == "reveal":
            if not _account_password_matches(request):
                return Response(
                    {"detail": "Mot de passe du compte incorrect : le secret partagé n'a pas été affiché."},
                    status=403,
                )
            endpoint = ecommerce.get_endpoint(company)
            if endpoint is None or not endpoint.secret:
                return Response({"detail": "Aucun secret partagé enregistré."}, status=400)
            record_audit(
                action=AuditAction.SETTINGS,
                request=request,
                company=company,
                model_name="EcommerceEndpoint",
                object_id=str(endpoint.pk),
                reason="Consultation du secret partagé e-commerce",
                changes={"secret_configured": True},
            )
            payload = ecommerce.status_for(company)
            payload["secret"] = endpoint.secret
            payload["message"] = "Secret partagé affiché. Copiez-le puis verrouillez à nouveau les réglages."
            return Response(payload)
        if action == "test":
            try:
                event = ecommerce.send_test_event(company)
            except ecommerce.EcommerceError as exc:
                return Response({"detail": str(exc)}, status=400)
            result = ecommerce.deliver_pending(limit=5)
            record_audit(
                action=AuditAction.SETTINGS,
                request=request,
                company=company,
                model_name="EcommerceEndpoint",
                object_id="test",
                reason="Envoi d'un événement de test e-commerce",
                changes={"event_id": str(event.id)},
            )
            payload = ecommerce.status_for(company)
            payload["flush"] = result
            return Response(payload)
        if action == "flush":
            result = ecommerce.deliver_pending(limit=100)
            record_audit(
                action=AuditAction.SETTINGS,
                request=request,
                company=company,
                model_name="EcommerceEndpoint",
                object_id="flush",
                reason="Relance manuelle de la file e-commerce",
                changes={"attempted": result["attempted"], "delivered": result["delivered"]},
            )
            payload = ecommerce.status_for(company)
            payload["flush"] = result
            return Response(payload)
        if action == "retry":
            try:
                ecommerce.retry_event(company, request.data.get("event_id"))
            except ecommerce.EcommerceError as exc:
                return Response({"detail": str(exc)}, status=400)
            except (ValueError, TypeError, DjangoValidationError):
                return Response({"detail": "Identifiant d'événement invalide."}, status=400)
            result = ecommerce.deliver_pending(limit=5)
            payload = ecommerce.status_for(company)
            payload["flush"] = result
            return Response(payload)
        if action == "retry-failed":
            count = ecommerce.retry_failed(company)
            result = ecommerce.deliver_pending(limit=100)
            record_audit(
                action=AuditAction.SETTINGS,
                request=request,
                company=company,
                model_name="EcommerceEndpoint",
                object_id="retry-failed",
                reason="Relance des événements e-commerce en échec",
                changes={"queued": count},
            )
            payload = ecommerce.status_for(company)
            payload["flush"] = result
            payload["requeued"] = count
            return Response(payload)
        return Response({"detail": "Action e-commerce inconnue."}, status=400)


class NotificationViewSet(AuditedModelMixin, ScopedQuerysetMixin, viewsets.ModelViewSet):
    """Notifications internes : lecture par tout utilisateur, publication réservée au gérant.

    Le périmètre est double : l'entreprise de l'utilisateur et la branche active. Une
    notification sans branche est diffusée à toutes les branches ; une notification de branche
    ne fuit jamais vers une autre branche. Chaque utilisateur marque ses propres lectures.
    """

    serializer_class = NotificationSerializer
    permission_classes = [IsAuthenticated, IsActiveUser, RolePermission, ScopedDataAccess]
    required_permissions = {
        "GET": None,
        "POST": pc.NOTIFICATION_MANAGE,
        "PUT": pc.NOTIFICATION_MANAGE,
        "PATCH": pc.NOTIFICATION_MANAGE,
        "DELETE": pc.NOTIFICATION_MANAGE,
    }
    queryset = Notification.objects.select_related("branch", "author").order_by("-created_at", "-id")
    pagination_class = DefaultPagination
    audit_model_label = "Notification"
    scope_field = "company_id"

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        include_all = self.request.query_params.get("all") == "1" and has_permission_code(
            user, pc.NOTIFICATION_MANAGE
        )
        if not include_all:
            qs = qs.filter(is_active=True).filter(
                Q(expires_at__isnull=True) | Q(expires_at__gt=timezone.now())
            )
        branch = resolve_active_branch(self.request)
        if branch is not None:
            qs = qs.filter(Q(branch__isnull=True) | Q(branch=branch))
        elif not user.is_super_admin:
            qs = qs.filter(Q(branch__isnull=True) | Q(branch_id__in=get_allowed_branch_ids(user)))
        return qs.annotate(
            _is_read=Exists(
                NotificationRead.objects.filter(notification=OuterRef("pk"), user=user)
            )
        )

    def _branch_and_company(self, requested_branch, *, current=None):
        active = resolve_active_branch(self.request)
        branch = requested_branch if requested_branch is not None else (
            current.branch if current is not None else None
        )
        if branch is not None and current is not None and branch.company_id != current.company_id:
            raise BusinessRuleViolation("La branche choisie n'appartient pas à cette entreprise.")
        if branch is not None:
            if active is not None and branch.company_id != active.company_id:
                raise BusinessRuleViolation("La branche choisie n'appartient pas à l'entreprise active.")
            if not self.request.user.is_super_admin and branch.id not in get_allowed_branch_ids(
                self.request.user
            ):
                raise PermissionDenied("Cette branche ne fait pas partie de votre périmètre.")
        if current is not None:
            company = current.company
        elif active is not None:
            company = active.company
        elif branch is not None:
            company = branch.company
        else:
            raise BusinessRuleViolation("Sélectionnez une branche active pour publier une notification.")
        if branch is not None and branch.company_id != company.id:
            raise BusinessRuleViolation("La branche choisie n'appartient pas à cette entreprise.")
        return branch, company

    def perform_create(self, serializer):
        branch, company = self._branch_and_company(serializer.validated_data.get("branch"))
        with transaction.atomic():
            instance = serializer.save(company=company, branch=branch, author=self.request.user)
            record_audit(
                action=AuditAction.CREATE,
                request=self.request,
                user=self.request.user,
                company=company,
                branch=branch,
                model_name="Notification",
                object_id=instance.pk,
                reason=f"Notification « {instance.title} » publiée",
                changes={
                    "title": instance.title,
                    "level": instance.level,
                    "branch": branch.id if branch else None,
                    "expires_at": instance.expires_at,
                },
            )

    def perform_update(self, serializer):
        instance = serializer.instance
        before = {
            "title": instance.title,
            "message": instance.message,
            "level": instance.level,
            "branch": instance.branch_id,
            "expires_at": instance.expires_at,
            "is_active": instance.is_active,
        }
        branch, company = self._branch_and_company(
            serializer.validated_data.get("branch", instance.branch),
            current=instance,
        )
        with transaction.atomic():
            updated = serializer.save()
            after = {
                "title": updated.title,
                "message": updated.message,
                "level": updated.level,
                "branch": updated.branch_id,
                "expires_at": updated.expires_at,
                "is_active": updated.is_active,
            }
            diff = {key: {"before": before[key], "after": after[key]} for key in after if before[key] != after[key]}
            if diff:
                record_audit(
                    action=AuditAction.UPDATE,
                    request=self.request,
                    user=self.request.user,
                    company=company,
                    branch=branch,
                    model_name="Notification",
                    object_id=updated.pk,
                    reason=f"Notification « {updated.title} » modifiée",
                    changes=diff,
                )

    def perform_destroy(self, instance):
        instance.is_active = False
        instance.save(update_fields=["is_active", "updated_at"])
        record_audit(
            action=AuditAction.UPDATE,
            request=self.request,
            user=self.request.user,
            company=instance.company,
            branch=instance.branch,
            model_name="Notification",
            object_id=instance.pk,
            reason=f"Notification « {instance.title} » désactivée",
        )

    @action(detail=True, methods=["post"], url_path="read", required_permissions={})
    def read(self, request, pk=None):
        notification = self.get_object()
        NotificationRead.objects.get_or_create(notification=notification, user=request.user)
        notification._is_read = True
        return Response(self.get_serializer(notification).data)

    @action(detail=False, methods=["post"], url_path="read-all", required_permissions={})
    def read_all(self, request):
        ids = list(self.get_queryset().values_list("id", flat=True))
        NotificationRead.objects.bulk_create(
            [NotificationRead(notification_id=pk, user=request.user) for pk in ids],
            ignore_conflicts=True,
        )
        return Response({"marked": len(ids)})
