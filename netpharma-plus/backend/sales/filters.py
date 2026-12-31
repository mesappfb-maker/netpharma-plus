"""Filtres des ventes, retours, paiements et paniers en attente."""

import django_filters as filters

from sales.models import Payment, PendingBasket, Proforma, Return, Sale


class SaleFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    customer = filters.NumberFilter(field_name="customer_id")
    cashier = filters.NumberFilter(field_name="cashier_id")
    register = filters.NumberFilter(field_name="register_id")
    session = filters.NumberFilter(field_name="session_id")
    payment_method = filters.CharFilter(field_name="payments__method", distinct=True)
    date_from = filters.DateFilter(field_name="occurred_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="occurred_at", lookup_expr="date__lte")
    source = filters.CharFilter(field_name="source")
    min_total = filters.NumberFilter(field_name="grand_total", lookup_expr="gte")
    max_total = filters.NumberFilter(field_name="grand_total", lookup_expr="lte")

    class Meta:
        model = Sale
        fields = ["branch", "customer", "cashier", "register", "session", "status", "payment_method"]


class ReturnFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    sale = filters.NumberFilter(field_name="sale_id")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="date__lte")

    class Meta:
        model = Return
        fields = ["branch", "sale", "status", "refund_method"]


class PendingBasketFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    register = filters.NumberFilter(field_name="register_id")
    customer = filters.NumberFilter(field_name="customer_id")

    class Meta:
        model = PendingBasket
        fields = ["branch", "register", "status", "customer"]


class ProformaFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    register = filters.NumberFilter(field_name="register_id")
    customer = filters.NumberFilter(field_name="customer_id")

    class Meta:
        model = Proforma
        fields = ["branch", "register", "status", "customer"]


class PaymentFilter(filters.FilterSet):
    branch = filters.NumberFilter(field_name="branch_id")
    sale = filters.NumberFilter(field_name="sale_id")
    date_from = filters.DateFilter(field_name="created_at", lookup_expr="date__gte")
    date_to = filters.DateFilter(field_name="created_at", lookup_expr="date__lte")

    class Meta:
        model = Payment
        fields = ["branch", "sale", "method"]
