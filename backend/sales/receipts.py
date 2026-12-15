"""Ticket de caisse : texte brut pour l'aperçu écran, flux ESC/POS pour l'imprimante."""

from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.utils import timezone

ESC = "\x1b"
GS = "\x1d"

INIT = ESC + "@"
BOLD_ON = ESC + "E" + chr(1)
BOLD_OFF = ESC + "E" + chr(0)
CENTER_ON = ESC + "a" + chr(1)
LEFT_ON = ESC + "a" + chr(0)
FEED_TWO = ESC + "d" + chr(2)
CUT = GS + "V" + chr(66) + chr(2)


def shop_timezone(sale):
    """Le fuseau du magasin, pas celui du serveur — ou None si aucun n'est chargeable.

    `TIME_ZONE = "UTC"` dans les réglages : l'imprimer en heure UTC donnerait sur le papier
    une heure décalée de celle que le client regarde à sa montre. La succursale porte son
    propre fuseau (l'entreprise en secours), et c'est lui qui s'écrit sur le ticket comme dans
    le payload que le navigateur imprime.
    """
    for candidate in (sale.branch.timezone, sale.company.timezone):
        if candidate:
            try:
                ZoneInfo(candidate)
            except (ValueError, ZoneInfoNotFoundError):
                continue
            return candidate
    return None


def shop_tz(sale):
    resolved = shop_timezone(sale)
    return ZoneInfo(resolved) if resolved else timezone.get_current_timezone()


def _money(value):
    return f"{Decimal(value or 0):,.2f}".replace(",", " ").replace(".", ",")


def _row(left, right, width):
    right = str(right)
    left = left[: max(0, width - len(right) - 1)]
    return left + " " * (width - len(left) - len(right)) + right


def _wrapped(text, width):
    words = str(text).split()
    lines, current = [], ""
    for word in words:
        if len(current) + len(word) + 1 > width:
            lines.append(current)
            current = word
        else:
            current = f"{current} {word}".strip()
    if current:
        lines.append(current)
    return lines or [""]


def line_label(line):
    """Sur le papier, le client lit le nom du produit, pas l'étiquette technique de variante
    (« Standard »). La variante ne s'ajoute que si elle dit vraiment quelque chose (taille,
    parfum, conditionnement)."""
    name = (line.product_name or "").strip()
    variant = (line.variant_name or "").strip()
    if variant and variant.casefold() not in {"standard", "default", name.casefold()}:
        return f"{name} — {variant}" if name else variant
    return name or variant or "Article"


def build_ticket(sale, width=32, escpos=False):
    """Thermal receipt of a sale; `escpos=True` embeds the printer control bytes."""

    def style(text, bold=False, center=False):
        if not escpos:
            return text
        prefix = (CENTER_ON if center else LEFT_ON) + (BOLD_ON if bold else BOLD_OFF)
        return prefix + text

    lines = [style(sale.company.name.upper(), bold=True, center=True)]
    lines.append(style(sale.branch.name, center=True))
    if sale.branch.phone:
        lines.append(style(f"Tél. {sale.branch.phone}", center=True))
    lines.append(style("-" * width))
    lines.append(_row(f"N° {sale.number}", "", width))
    lines.append(_row("", f"{timezone.localtime(sale.occurred_at, shop_tz(sale)):%d/%m/%Y %H:%M}", width))
    lines.append(_row(f"Caisse {sale.register.code if sale.register else '—'}",
                      sale.cashier.full_name if sale.cashier else "", width))
    if sale.customer:
        lines.append(_row("Client", sale.customer.name, width))
    lines.append(style("-" * width))

    for line in sale.lines.all():
        label = line_label(line)
        qty = f"{line.quantity.normalize():f}" if line.quantity != line.quantity.to_integral_value() else f"{int(line.quantity)}"
        for index, part in enumerate(_wrapped(f"{qty} x {label} [{line.sku}]", width)):
            lines.append(part if index else _row(part, _money(line.line_total), width))
        if line.discount_total:
            lines.append(_row("   remise", f"-{_money(line.discount_total)}", width))

    lines.append(style("-" * width))
    lines.append(_row("Sous-total", _money(sale.subtotal), width))
    if sale.discount_total:
        lines.append(_row("Remises", f"-{_money(sale.discount_total)}", width))
        approval = sale.approvals.order_by("-created_at").first()
        if approval:
            for part in _wrapped(f"remise approuvée par {approval.approver.full_name} ({approval.percent} %)", width):
                lines.append(part)
    if sale.loyalty_discount:
        lines.append(_row(f"Fidélité ({sale.points_redeemed} pts)", f"-{_money(sale.loyalty_discount)}", width))
    if sale.company.tax_enabled:
        lines.append(_row("Hors taxe", _money(sale.total_without_tax), width))
        lines.append(_row("TVA", _money(sale.tax_total), width))
    lines.append(style(_row("TOTAL", _money(sale.grand_total), width), bold=True))
    for payment in sale.payments.all():
        lines.append(_row(payment.get_method_display(), _money(payment.amount), width))
        if payment.reference:
            lines.append(_row("   réf", payment.reference, width))
    if sale.change_total:
        lines.append(_row("Monnaie rendue", _money(sale.change_total), width))
    if sale.credit_amount:
        lines.append(_row("Dû par le client", _money(sale.credit_amount), width))
    lines.append(style("-" * width))
    if sale.points_earned:
        lines.append(style(f"+{sale.points_earned} points fidél", center=True))
    if sale.status != sale.Status.COMPLETED:
        lines.append(style(f"** {sale.get_status_display().upper()} **", bold=True, center=True))
    lines.append(style("Merci de votre visite", center=True))
    body = "\n".join(lines)
    if not escpos:
        return body
    return INIT + body + "\n\n" + FEED_TWO + CUT


def ticket_payload(sale):
    """Structured ticket for the browser print driver and the offline queue."""
    company = sale.company
    branch = sale.branch
    approval = sale.approvals.order_by("-created_at").first()
    return {
        "number": sale.number,
        "date": sale.occurred_at.isoformat(),
        "timezone": shop_timezone(sale),
        "company": sale.company.name,
        "company_legal_name": company.legal_name,
        "company_address": company.address,
        "company_city": company.city,
        "company_phone": company.phone,
        "company_email": company.email,
        "company_tax_id": company.tax_id,
        "company_logo": company.logo,
        "branch": sale.branch.name,
        "branch_code": branch.code,
        "branch_address": branch.address,
        "branch_city": branch.city,
        "branch_phone": branch.phone,
        "receipt_footer": branch.receipt_footer,
        "cashier": sale.cashier.full_name if sale.cashier else "",
        "customer": sale.customer.name if sale.customer else "",
        "currency": sale.currency.code if sale.currency_id else "",
        "currency_symbol": sale.currency.symbol if sale.currency_id else "",
        "tax_enabled": bool(company.tax_enabled),
        "lines": [
            {
                "name": line_label(line),
                "sku": line.sku,
                "quantity": str(line.quantity),
                "unit_price": str(line.unit_price),
                "discount": str(line.discount_total),
                "tax_rate": str(line.tax_rate),
                "tax": str(line.tax_amount),
                "total": str(line.line_total),
            }
            for line in sale.lines.all()
        ],
        "subtotal": str(sale.subtotal),
        "discount_total": str(sale.discount_total),
        "discount_approval": (
            None
            if approval is None
            else {
                "percent": str(approval.percent),
                "amount": str(approval.amount),
                "approver": approval.approver.full_name,
                "approved_at": approval.used_at.isoformat() if approval.used_at else None,
            }
        ),
        "loyalty_discount": str(sale.loyalty_discount),
        "total_without_tax": str(sale.total_without_tax),
        "tax_total": str(sale.tax_total),
        "grand_total": str(sale.grand_total),
        "paid_total": str(sale.paid_total),
        "change_total": str(sale.change_total),
        "credit_amount": str(sale.credit_amount),
        "payments": [
            {"method": payment.method, "amount": str(payment.amount), "reference": payment.reference}
            for payment in sale.payments.all()
        ],
        "points_earned": sale.points_earned,
        "points_redeemed": sale.points_redeemed,
        "status": sale.status,
    }
