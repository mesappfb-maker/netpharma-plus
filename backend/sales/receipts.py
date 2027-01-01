"""Ticket de caisse : texte brut pour l'aperçu écran, flux ESC/POS pour l'imprimante."""

from decimal import Decimal
import re
from urllib.parse import urlencode, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.utils import timezone

from products.presentations import shorten_presentation_text

# Numéro d'assistance éditeur, intégré au QR (page de vérification) plutôt qu'imprimé en gros.
SUPPORT_PHONE = "+243 999 071 754"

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
    """Même écriture que l'écran et les factures Excel : 1,200.00."""
    return f"{Decimal(value or 0):,.2f}"


def _quantity(value):
    """Quantité façon Excel : virgule de milliers, point décimal, zéro inutile retiré."""
    text = f"{Decimal(value or 0):,.3f}".rstrip("0").rstrip(".")
    return text or "0"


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
    name = shorten_presentation_text((line.product_name or "").strip())
    variant = shorten_presentation_text((line.variant_name or "").strip())
    if variant and variant.casefold() not in {"standard", "default", name.casefold()}:
        return f"{name} — {variant}" if name else variant
    return name or variant or "Article"


_DEFAULT_VARIANT_SUFFIX = re.compile(r"\s*·\s*(?:standard|default)\s*$", re.IGNORECASE)


def proforma_label(name):
    """Ligne de facture proforma : ni variante technique « Standard », ni forme galénique longue."""
    text = _DEFAULT_VARIANT_SUFFIX.sub("", str(name or "").strip())
    return shorten_presentation_text(text)


def _expiry_label(value):
    return value.strftime("%m/%Y") if value else ""


def _lot_lines(line):
    return list(line.lot_lines.all())


def verify_path(sale):
    token = (sale.verification_token or "").strip()
    return f"/verif/{token}/" if token else ""


def company_website(sale):
    return (getattr(sale.company, "website", "") or "").strip()


def _est_adresse_locale(origin):
    """Vrai pour 127.0.0.1 / localhost : jamais ouvrable depuis le téléphone qui scanne."""
    try:
        host = (urlsplit(origin).hostname or "").strip().lower()
    except ValueError:
        return True
    return host in {"127.0.0.1", "localhost", "::1", "0.0.0.0", ""}


def _adresse_publique(request):
    """Origine que le téléphone peut réellement ouvrir, au lieu de la boucle locale du poste.

    Le ticket est demandé par la caisse sur 127.0.0.1 : cette adresse ne veut rien dire sur un
    téléphone. On prend donc l'adresse publiée du partage réseau (Wi-Fi de la boutique) quand le
    serveur est partagé, sinon l'adresse HTTPS Tailscale Serve, sinon l'origine de la requête.
    """
    origin = request.build_absolute_uri("/").rstrip("/") if request is not None else ""
    if origin and not _est_adresse_locale(origin):
        return origin
    try:
        from core import netshare

        if netshare.is_enabled():
            published = netshare.published()
            candidate = (published.get("web_url") or published.get("lan_url") or "").strip()
            if not candidate:
                port = int(published.get("port") or 0)
                if port:
                    candidate = netshare.lan_address(port) or ""
            if candidate and not _est_adresse_locale(candidate):
                return candidate.rstrip("/")
            # Partage actif mais serveur pas encore republié : déduire l'adresse LAN du port.
            port = int((published.get("port") or 0) or 0)
            if port:
                lan = netshare.lan_address(port)
                if lan and not _est_adresse_locale(lan):
                    return lan.rstrip("/")
    except Exception:
        pass
    try:
        from core import remote_access

        state = remote_access.state()
        remote = str(state.get("remote_url") or "").strip()
        if state.get("remote_ready") and remote and not _est_adresse_locale(remote):
            return remote.rstrip("/")
    except Exception:
        pass
    return origin


def verify_url(sale, request=None):
    """Adresse publique du QR de vérification (page SPA en ancre + jeton du ticket).

    Le site internet configuré sur la fiche entreprise et les contacts (pharmacie + assistance)
    voyagent dans les paramètres du QR : le téléphone qui scanne confirme l'authenticité et peut
    ouvrir directement le site de la pharmacie ou appeler l'assistance.
    """
    token = (sale.verification_token or "").strip()
    if not token:
        return ""
    path = verify_path(sale)
    params = []
    website = company_website(sale)
    if website:
        params.append(("site", website))
    phone = (sale.branch.phone or sale.company.phone or "").strip()
    if phone:
        params.append(("tel", phone))
    params.append(("assist", SUPPORT_PHONE))
    query = urlencode(params)
    website = company_website(sale)
    if website:
        # Le site internet réglé sur la fiche entreprise sert de base publique au QR : le client
        # scanne depuis n'importe quel téléphone, sans être sur le Wi-Fi ni Tailscale du poste.
        origin = website.rstrip("/")
    elif request is None:
        return f"{path}?{query}" if query else path
    else:
        origin = _adresse_publique(request)
    return f"{origin}/#{path}" + (f"?{query}" if query else "")


def _qr_data_uri(url):
    if not url:
        return None
    try:
        from core.remote_access import qr_data_uri

        return qr_data_uri(url)
    except Exception:
        return None


def build_ticket(sale, width=32, escpos=False, request=None):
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
        qty = _quantity(line.quantity)
        for index, part in enumerate(_wrapped(f"{qty} x {label} [{line.sku}]", width)):
            lines.append(part if index else _row(part, _money(line.line_total), width))
        if line.discount_total:
            lines.append(_row("   remise", f"-{_money(line.discount_total)}", width))
        lot_lines = _lot_lines(line)
        for lot_line in lot_lines:
            parts = []
            if len(lot_lines) > 1:
                qty_lot = _quantity(lot_line.quantity)
                parts.append(f"{qty_lot} ×")
            if lot_line.code:
                parts.append(f"Lot {lot_line.code}")
            expiry = _expiry_label(lot_line.expiry_date)
            if expiry:
                parts.append(f"Péremption {expiry}")
            if parts:
                lines.extend(_wrapped("   " + " · ".join(parts), width))

    lines.append(style("-" * width))
    lines.append(_row("Sous-total", _money(sale.subtotal), width))
    if sale.discount_total:
        lines.append(_row("Remises", f"-{_money(sale.discount_total)}", width))
        approval = sale.approvals.order_by("-created_at").first()
        if approval:
            for part in _wrapped(f"remise approuvée par {approval.approver.full_name} ({_quantity(approval.percent)} %)", width):
                lines.append(part)
    if sale.loyalty_discount:
        lines.append(_row(f"Fidélité ({sale.points_redeemed} pts)", f"-{_money(sale.loyalty_discount)}", width))
    if sale.company.tax_enabled:
        lines.append(_row("Hors taxe", _money(sale.total_without_tax), width))
        lines.append(_row("TVA", _money(sale.tax_total), width))
    lines.append(style(_row("TOTAL", _money(sale.grand_total), width), bold=True))
    for payment in sale.payments.all():
        if payment.method == "credit":
            continue
        label = payment.get_method_display()
        if payment.currency_id and sale.currency_id and payment.currency_id != sale.currency_id:
            label = f"{label} ({_money(payment.amount_original)} {payment.currency.code})"
        lines.append(_row(label, _money(payment.amount), width))
        if payment.reference:
            lines.append(_row("   réf", payment.reference, width))
    if sale.change_total:
        foreign_change = next(
            (
                payment
                for payment in sale.payments.all()
                if payment.change > 0
                and payment.change_currency_id
                and sale.currency_id
                and payment.change_currency_id != sale.currency_id
            ),
            None,
        )
        if foreign_change is not None:
            lines.append(
                _row(
                    f"Monnaie ({foreign_change.change_currency.code})",
                    _money(foreign_change.change_original),
                    width,
                )
            )
            lines.append(_row("Monnaie rendue", _money(sale.change_total), width))
        else:
            lines.append(_row("Monnaie rendue", _money(sale.change_total), width))
    if sale.credit_amount:
        lines.append(_row("Total payé", _money(sale.paid_total), width))
        lines.append(_row("Dû par le client", _money(sale.credit_amount), width))
    lines.append(style("-" * width))
    if sale.points_earned:
        lines.append(style(f"+{sale.points_earned} points fidél", center=True))
    if sale.status != sale.Status.COMPLETED:
        lines.append(style(f"** {sale.get_status_display().upper()} **", bold=True, center=True))
    lines.append(style("Merci de votre visite", center=True))
    website = company_website(sale)
    if website:
        lines.extend(_wrapped(f"Site : {website}", width))
    target = verify_url(sale, request=request)
    if target:
        lines.extend(_wrapped(f"Vérifier : {target}", width))
    body = "\n".join(lines)
    if not escpos:
        return body
    return INIT + body + "\n\n" + FEED_TWO + CUT


def ticket_payload(sale, request=None):
    """Structured ticket for the browser print driver and the offline queue."""
    company = sale.company
    branch = sale.branch
    approval = sale.approvals.order_by("-created_at").first()
    target = verify_url(sale, request=request)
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
        "company_website": company_website(sale),
        "support_phone": SUPPORT_PHONE,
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
                "lots": [
                    {
                        "code": lot_line.code,
                        "expiry_date": lot_line.expiry_date.isoformat() if lot_line.expiry_date else None,
                        "quantity": str(lot_line.quantity),
                    }
                    for lot_line in line.lot_lines.all()
                ],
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
            {
                "method": payment.method,
                "amount": str(payment.amount),
                "reference": payment.reference,
                "currency": payment.currency.code if payment.currency_id else "",
                "exchange_rate": str(payment.exchange_rate),
                "amount_original": str(payment.amount_original),
                "tendered_original": str(payment.tendered_original),
                "change_currency": payment.change_currency.code if payment.change_currency_id else "",
                "change_rate": str(payment.change_rate),
                "change_original": str(payment.change_original),
            }
            for payment in sale.payments.all()
        ],
        "points_earned": sale.points_earned,
        "points_redeemed": sale.points_redeemed,
        "status": sale.status,
        "verification_token": sale.verification_token or "",
        "verify_path": verify_path(sale),
        "verify_url": target,
        "verify_qr": _qr_data_uri(target),
    }


def _document_header(doc, title, width, style):
    """En-tête commun aux documents remis au client : société, magasin, titre, numéro et date."""
    lines = [style(doc.company.name.upper(), bold=True, center=True)]
    lines.append(style(doc.branch.name, center=True))
    if doc.branch.address:
        lines.append(style(doc.branch.address, center=True))
    if doc.branch.phone:
        lines.append(style(f"Tél. {doc.branch.phone}", center=True))
    lines.append(style("-" * width))
    lines.append(style(title, bold=True, center=True))
    return lines


def build_delivery_note(sale, width=32, escpos=False, request=None):
    """Bon de livraison : quantités et lots à contrôler à la remise de la marchandise."""

    def style(text, bold=False, center=False):
        if not escpos:
            return text
        prefix = (CENTER_ON if center else LEFT_ON) + (BOLD_ON if bold else BOLD_OFF)
        return prefix + text

    lines = _document_header(sale, "BON DE LIVRAISON", width, style)
    lines.append(_row(f"N° {sale.number}", "", width))
    lines.append(_row("", f"{timezone.localtime(sale.occurred_at, shop_tz(sale)):%d/%m/%Y %H:%M}", width))
    lines.append(_row("Client", sale.customer.name if sale.customer else "Passage", width))
    lines.append(_row("Vendeur", sale.cashier.full_name if sale.cashier else "", width))
    lines.append(style("-" * width))

    total_quantity = Decimal("0")
    line_count = 0
    for line in sale.lines.all():
        line_count += 1
        total_quantity += line.quantity
        label = line_label(line)
        for index, part in enumerate(_wrapped(f"{_quantity(line.quantity)} x {label}", width)):
            lines.append(part if index else _row(part, line.sku, width))
        lot_lines = _lot_lines(line)
        for lot_line in lot_lines:
            parts = []
            if len(lot_lines) > 1:
                parts.append(f"{_quantity(lot_line.quantity)} ×")
            if lot_line.code:
                parts.append(f"Lot {lot_line.code}")
            expiry = _expiry_label(lot_line.expiry_date)
            if expiry:
                parts.append(f"Péremption {expiry}")
            if parts:
                lines.extend(_wrapped("   " + " · ".join(parts), width))
    lines.append(style("-" * width))
    lines.append(_row("Lignes", str(line_count), width))
    lines.append(_row("Unités à livrer", _quantity(total_quantity), width))
    lines.append(style("-" * width))
    lines.append("Livré par : ____________________")
    lines.append("Reçu par : ____________________")
    lines.append("Date de réception : ____________")
    lines.append(style("Marchandise à vérifier à la livraison", center=True))
    body = "\n".join(lines)
    if not escpos:
        return body
    return INIT + body + "\n\n" + FEED_TWO + CUT


def build_return_ticket(return_order, width=32, escpos=False, request=None):
    """Reçu de remboursement / avoir remis au client quand la marchandise revient."""

    sale = return_order.sale

    def style(text, bold=False, center=False):
        if not escpos:
            return text
        prefix = (CENTER_ON if center else LEFT_ON) + (BOLD_ON if bold else BOLD_OFF)
        return prefix + text

    lines = _document_header(return_order, "REÇU DE REMBOURSEMENT / AVOIR", width, style)
    lines.append(_row(f"Avoir N° {return_order.number}", "", width))
    lines.append(_row("", f"{timezone.localtime(return_order.created_at, shop_tz(sale)):%d/%m/%Y %H:%M}", width))
    lines.append(_row("Vente d'origine", sale.number, width))
    lines.append(_row("Client", sale.customer.name if sale.customer else "Passage", width))
    lines.append(_row("Motif", "", width))
    for part in _wrapped(return_order.reason or "", width):
        lines.append(part)
    lines.append(style("-" * width))

    total = Decimal("0")
    for line in return_order.lines.all():
        sale_line = line.sale_line
        total += line.amount
        label = line_label(sale_line)
        for index, part in enumerate(_wrapped(f"{_quantity(line.quantity)} x {label}", width)):
            lines.append(part if index else _row(part, _money(line.amount), width))
        lines.extend(_wrapped(f"   [{sale_line.sku}]", width))
    lines.append(style("-" * width))
    lines.append(style(_row("TOTAL AVOIR", _money(total), width), bold=True))
    if return_order.refund_amount > 0:
        lines.append(_row("Remboursé", _money(return_order.refund_amount), width))
        lines.append(_row("Mode", return_order.get_refund_method_display(), width))
    else:
        lines.append("Aucun remboursement versé")
    lines.append("Stock : " + ("marchandise réintégrée" if return_order.restock else "non réintégrée"))
    lines.append(style("-" * width))
    lines.append(style("Merci de votre visite", center=True))
    body = "\n".join(lines)
    if not escpos:
        return body
    return INIT + body + "\n\n" + FEED_TWO + CUT


def return_ticket_payload(return_order, request=None):
    """Version structurée du reçu d'avoir pour l'impression navigateur."""
    sale = return_order.sale
    company = return_order.company
    branch = return_order.branch
    total = sum((line.amount for line in return_order.lines.all()), Decimal("0"))
    return {
        "number": return_order.number,
        "date": return_order.created_at.isoformat(),
        "timezone": shop_timezone(sale),
        "company": company.name,
        "company_legal_name": company.legal_name,
        "company_address": company.address,
        "company_city": company.city,
        "company_phone": company.phone,
        "company_email": company.email,
        "company_tax_id": company.tax_id,
        "branch": branch.name,
        "branch_code": branch.code,
        "branch_address": branch.address,
        "branch_city": branch.city,
        "branch_phone": branch.phone,
        "receipt_footer": branch.receipt_footer,
        "sale_number": sale.number,
        "customer": sale.customer.name if sale.customer else "",
        "reason": return_order.reason,
        "restock": return_order.restock,
        "currency": sale.currency.code if sale.currency_id else "",
        "currency_symbol": sale.currency.symbol if sale.currency_id else "",
        "lines": [
            {
                "name": line_label(line.sale_line),
                "sku": line.sale_line.sku,
                "quantity": str(line.quantity),
                "amount": str(line.amount),
            }
            for line in return_order.lines.all()
        ],
        "total": str(total),
        "refund_amount": str(return_order.refund_amount),
        "refund_method": return_order.refund_method,
        "refund_method_label": return_order.get_refund_method_display(),
    }
