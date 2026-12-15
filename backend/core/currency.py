"""Taux de change centralisés : une seule source pour la caisse et les rapports.

Le taux du jour est saisi par le gérant dans Paramètres → Devises. La caisse ne fournit
jamais son propre taux : le serveur relit toujours le dernier taux actif à la date de la vente.
"""

from decimal import Decimal

from django.utils import timezone

from core.models import Currency, ExchangeRate, quantize_money


def find_currency(value):
    """Accepte un code (« USD »), un identifiant numérique ou un objet Currency."""
    if value in (None, ""):
        return None
    if isinstance(value, Currency):
        return value
    if isinstance(value, int) or (isinstance(value, str) and value.strip().isdigit()):
        return Currency.objects.filter(pk=int(value)).first()
    code = str(value).strip().upper()
    if not code:
        return None
    return Currency.objects.filter(code=code).first()


def rate_for(from_currency, to_currency, on_date=None):
    """Combien d'unités de `to_currency` vaut 1 unité de `from_currency`."""
    source = find_currency(from_currency)
    target = find_currency(to_currency)
    if source is None or target is None:
        return None
    if source.pk == target.pk:
        return Decimal("1")
    day = on_date or timezone.localdate()
    row = (
        ExchangeRate.objects.filter(
            from_currency=source,
            to_currency=target,
            is_active=True,
            effective_at__lte=day,
        )
        .order_by("-effective_at", "-created_at")
        .first()
    )
    if row is not None:
        return Decimal(row.rate)
    reverse = (
        ExchangeRate.objects.filter(
            from_currency=target,
            to_currency=source,
            is_active=True,
            effective_at__lte=day,
        )
        .order_by("-effective_at", "-created_at")
        .first()
    )
    if reverse is not None and reverse.rate:
        return Decimal("1") / Decimal(reverse.rate)
    return None


def convert(amount, from_currency, to_currency, on_date=None):
    source = find_currency(from_currency)
    target = find_currency(to_currency)
    if source is None or target is None:
        return None
    rate = rate_for(source, target, on_date)
    if rate is None:
        return None
    return quantize_money(Decimal(amount) * rate)


def rate_payload(source, target, on_date=None):
    source = find_currency(source)
    target = find_currency(target)
    if source is None or target is None:
        return None
    day = on_date or timezone.localdate()
    rate = rate_for(source, target, day)
    row = (
        ExchangeRate.objects.filter(
            from_currency=source, to_currency=target, is_active=True, effective_at__lte=day
        )
        .order_by("-effective_at", "-created_at")
        .first()
    )
    effective_at = row.effective_at.isoformat() if row else (day.isoformat() if rate is not None else None)
    return {
        "from": source.code,
        "from_symbol": source.symbol,
        "to": target.code,
        "to_symbol": target.symbol,
        "rate": str(rate) if rate is not None else None,
        "effective_at": effective_at,
        "available": rate is not None,
    }


def rate_for_sale(sale_currency, payment_currency, on_date=None):
    """Taux de conversion vers la devise de la vente ; 1 si la devise est identique."""
    if payment_currency is None:
        return Decimal("1")
    if sale_currency is None or payment_currency.pk == sale_currency.pk:
        return Decimal("1")
    rate = rate_for(payment_currency, sale_currency, on_date)
    if rate is None:
        # Un taux saisi dans l'autre sens (CDF → USD) reste exploitable.
        inverse = rate_for(sale_currency, payment_currency, on_date)
        if inverse is not None and inverse > 0:
            rate = Decimal("1") / inverse
    if rate is None or rate <= 0:
        return None
    return rate
