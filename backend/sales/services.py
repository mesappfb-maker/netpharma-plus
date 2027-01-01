"""Moteur de vente : le seul chemin autorisé pour créer, annuler ou retourner une vente.

Les prix, remises, TVA et totaux sont toujours recalculés côté serveur : le
frontend envoie des identifiants de variantes et des quantités, jamais des montants.
"""

import uuid
from datetime import timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from audit.models import AuditAction
from audit.services import record_audit
from branches.models import Branch
from cash import services as cash_services
from cash.models import CashSession
from core import currency as currency_service
from core import permission_codes as pc
from core.exceptions import BusinessRuleViolation
from core.models import SystemSetting, quantize_money
from core.permissions import has_permission_code
from core.sequences import next_formatted
from inventory.models import Lot, MovementType
from inventory.services import apply_movement
from products.models import Product, ProductVariant
from sales.models import (
    DiscountApproval,
    Payment,
    PaymentMethod,
    PendingBasket,
    Proforma,
    Promotion,
    Return,
    ReturnLine,
    Sale,
    SaleLine,
    SaleLineLot,
)

LOYALTY_EARN_PER = Decimal("500")
LOYALTY_POINT_VALUE = Decimal("10")

# Clé du paramètre « remise maximale acceptée sans accord du gérant », en pourcentage.
DISCOUNT_CEILING_KEY = "sale.discount.max_percent_without_approval"
DEFAULT_DISCOUNT_CEILING = Decimal("10")
# Un accord n'est pas une permission permanente : il meurt avec le ticket pour lequel il a été demandé.
DISCOUNT_APPROVAL_TTL = timedelta(minutes=10)

# Une vente hors-ligne peut être rejouée après une coupure prolongée (la grâce desktop est de
# 30 jours) ; au-delà, l'horloge du terminal n'est plus croyable et il faut passer par le gérant.
MAX_OFFLINE_BACKDATE = timedelta(days=45)


def _scoped_sale_replay(idempotency_key, branch):
    """Rejoue une vente uniquement dans sa branche d'origine ; une clé étrangère est un conflit.

    La contrainte d'unicité est globale : sans ce contrôle, une entreprise pourrait envoyer la
    clé d'une vente d'une autre entreprise et recevoir le ticket complet de celle-ci.
    """
    existing = Sale.objects.filter(idempotency_key=idempotency_key).first()
    if existing is None:
        return None
    if existing.company_id != branch.company_id or existing.branch_id != branch.pk:
        raise BusinessRuleViolation(
            "Cette clé d'idempotence a déjà été utilisée pour une autre vente ou une autre branche."
        )
    return existing


def _scoped_return_replay(idempotency_key, sale):
    """Même règle pour un retour : le rejeu doit viser exactement la même vente."""
    existing = Return.objects.filter(idempotency_key=idempotency_key).first()
    if existing is None:
        return None
    if (
        existing.company_id != sale.company_id
        or existing.branch_id != sale.branch_id
        or existing.sale_id != sale.pk
    ):
        raise BusinessRuleViolation(
            "Cette clé d'idempotence a déjà été utilisée pour un autre retour ou une autre vente."
        )
    return existing


def refresh_customer_stats(customer_id):
    """Recalcule le total dépensé et la date du dernier achat à partir des ventes réelles.

    Les champs ``Customer.total_spent`` et ``last_purchase_at`` sont dénormalisés pour être
    triables et exportables sans agrégat : ils doivent suivre chaque vente et chaque annulation.
    """
    if not customer_id:
        return
    from django.db.models import Max, Sum

    from customers.models import Customer

    totals = (
        Sale.objects.filter(customer_id=customer_id)
        .exclude(status=Sale.Status.VOIDED)
        .aggregate(total=Sum("grand_total"), last=Max("occurred_at"))
    )
    Customer.objects.filter(pk=customer_id).update(
        total_spent=quantize_money(totals["total"] or Decimal("0")),
        last_purchase_at=totals["last"],
    )


def _occurrence(occurred_at):
    """Moment réel de la vente, contrôlé côté serveur.

    L'horloge d'un poste de caisse n'est pas une source de vérité : une avance est écrasée à
    « maintenant » pour ne pas créer de vente du futur, et une date trop ancienne est refusée
    plutôt que d'aller falsifier un rapport déjà clôturé.
    """
    if occurred_at is None:
        return timezone.now()
    moment = timezone.make_aware(occurred_at) if timezone.is_naive(occurred_at) else occurred_at
    now = timezone.now()
    if moment > now:
        return now
    if now - moment > MAX_OFFLINE_BACKDATE:
        raise BusinessRuleViolation(
            "Cette vente est datée de plus de 45 jours : le gérant doit l'enregistrer "
            "manuellement plutôt que la caisse."
        )
    return moment



def next_return_number(branch, day=None):
    """Numéro court d'un avoir : initiales de la pharmacie + A + jour/mois + séquence (FAA1912001)."""
    day = day or timezone.localdate()
    stem = f"{branch.company.resolved_invoice_initials()}A{day:%d%m}"
    return next_formatted(
        f"return-number:{branch.company_id}:{stem}",
        stem,
        3,
        lambda: Return.objects.filter(
            company_id=branch.company_id, number__startswith=stem
        ).values_list("number", flat=True),
    )


def next_proforma_number(branch, day=None):
    """Numéro court de proforma : initiales de la pharmacie + P + jour/mois + séquence (FAP1912001)."""
    day = day or timezone.localdate()
    stem = f"{branch.company.resolved_invoice_initials()}P{day:%d%m}"
    return next_formatted(
        f"proforma-number:{branch.company_id}:{stem}",
        stem,
        3,
        lambda: Proforma.objects.filter(
            company_id=branch.company_id, number__startswith=stem
        ).values_list("number", flat=True),
    )


def next_pending_number(branch):
    """Numéro court d'une facture mise en attente : AT-0001, AT-0002… par branche."""
    stem = "AT-"
    return next_formatted(
        f"pending-number:{branch.id}",
        stem,
        4,
        lambda: PendingBasket.objects.filter(branch=branch, number__startswith=stem).values_list(
            "number", flat=True
        ),
    )


def build_proforma_lines(branch, lines):
    """Instantané des lignes d'un proforma : noms, SKU, prix et totaux figés à la création."""
    from decimal import InvalidOperation

    if not isinstance(lines, list) or not lines:
        raise BusinessRuleViolation("Le proforma doit contenir au moins une ligne.")
    parsed = []
    for row in lines:
        if not isinstance(row, dict):
            raise BusinessRuleViolation("Chaque ligne du proforma doit être un objet.")
        try:
            variant_id = int(row["variant"])
            quantity = Decimal(str(row["quantity"]))
        except (KeyError, TypeError, ValueError, InvalidOperation):
            raise BusinessRuleViolation("Chaque ligne du proforma exige une variante et une quantité.")
        if not quantity.is_finite() or quantity <= 0:
            raise BusinessRuleViolation("La quantité d'une ligne du proforma doit être strictement positive.")
        if quantity > Decimal("99999999999.999"):
            raise BusinessRuleViolation("La quantité d'une ligne du proforma est trop grande.")
        parsed.append((variant_id, quantity))
    variant_ids = [variant_id for variant_id, _ in parsed]
    variants = {
        variant.id: variant
        for variant in ProductVariant.objects.filter(id__in=variant_ids, company_id=branch.company_id).select_related("product")
    }
    snapshot = []
    total = Decimal("0")
    for variant_id, quantity in parsed:
        variant = variants.get(variant_id)
        if variant is None:
            raise BusinessRuleViolation("Un produit du panier est introuvable dans votre entreprise.")
        price = quantize_money(variant.price)
        line_total = quantize_money(price * quantity)
        name = variant.product.name
        if variant.name and variant.name != variant.product.name:
            name = f"{name} · {variant.name}"
        snapshot.append(
            {
                "variant": variant.id,
                "name": name,
                "sku": variant.sku,
                "quantity": str(quantity),
                "unit_price": str(price),
                "total": str(line_total),
            }
        )
        total += line_total
    return snapshot, quantize_money(total)


@transaction.atomic
def convert_proforma(proforma, sale, user, request=None):
    proforma = Proforma.objects.select_for_update().get(pk=proforma.pk)
    if proforma.status != Proforma.Status.OPEN:
        raise BusinessRuleViolation(f"Le proforma {proforma.number} n'est plus disponible.")
    proforma.status = Proforma.Status.CONVERTED
    proforma.sale = sale
    proforma.converted_at = timezone.now()
    proforma.save(update_fields=["status", "sale", "converted_at", "updated_at"])
    record_audit(
        action=AuditAction.UPDATE,
        request=request,
        user=user,
        company=proforma.company,
        branch=proforma.branch,
        model_name="Proforma",
        object_id=proforma.pk,
        reason=f"Proforma {proforma.number} converti en {sale.number}",
    )
    return proforma


@transaction.atomic
def cancel_proforma(proforma, user, request=None):
    proforma = Proforma.objects.select_for_update().get(pk=proforma.pk)
    if proforma.status == Proforma.Status.CONVERTED:
        raise BusinessRuleViolation("Un proforma déjà converti en facture ne peut pas être annulé.")
    if proforma.status == Proforma.Status.CANCELLED:
        return proforma
    proforma.status = Proforma.Status.CANCELLED
    proforma.save(update_fields=["status", "updated_at"])
    record_audit(
        action=AuditAction.DELETE,
        request=request,
        user=user,
        company=proforma.company,
        branch=proforma.branch,
        model_name="Proforma",
        object_id=proforma.pk,
        reason=f"Proforma {proforma.number} annulé",
    )
    return proforma


def _next_sale_number(branch, day=None):
    """Numéro de facture court : initiales de la pharmacie + jour/mois + séquence du jour (FA1512001).

    La série repart à 001 chaque jour ; le compteur est partagé par toute l'entreprise pour que
    deux branches ne posent jamais le même numéro de facture.
    """
    day = day or timezone.localdate()
    stem = f"{branch.company.resolved_invoice_initials()}{day:%d%m}"
    return next_formatted(
        f"sale-number:{branch.company_id}:{stem}",
        stem,
        3,
        lambda: Sale.objects.filter(
            company_id=branch.company_id, number__startswith=stem
        ).values_list("number", flat=True),
    )


def _fiscal_rules(company):
    profile = getattr(company, "fiscal_profile", None)
    includes_tax = profile.tax_included_in_price if profile else True
    return profile, includes_tax


def _tax_split(base, rate, includes_tax):
    """Return (montant hors taxe, taxe) for a line total."""
    base = quantize_money(base)
    rate = Decimal(rate or 0)
    if rate <= 0:
        return base, Decimal("0.00")
    if includes_tax:
        without = quantize_money(base / (Decimal("1") + rate / Decimal("100")))
        return without, quantize_money(base - without)
    tax = quantize_money(base * rate / Decimal("100"))
    return base, tax


def _line_total(variant, quantity, discount):
    gross = quantize_money(Decimal(variant.price) * Decimal(quantity))
    discount = quantize_money(discount or 0)
    if discount < 0:
        raise BusinessRuleViolation("Une remise ne peut pas être négative.")
    if discount > gross:
        raise BusinessRuleViolation(
            f"La remise demandée ({discount}) dépasse le montant de la ligne ({gross})."
        )
    return gross, gross - discount


def _percent(part, whole):
    if not whole or Decimal(whole) <= 0:
        return Decimal("0.00")
    return quantize_money(Decimal(part) * 100 / Decimal(whole), places=2)


def active_promotions(company, moment=None):
    """Promotions actives à l'instant du ticket pour l'entreprise."""
    moment = moment or timezone.now()
    return list(
        Promotion.objects.filter(company=company, is_active=True)
        .filter(Q(starts_at__isnull=True) | Q(starts_at__lte=moment))
        .filter(Q(ends_at__isnull=True) | Q(ends_at__gt=moment))
        .order_by("id")
    )


def _promotion_matches(promotion, row):
    variant = row["variant"]
    if promotion.scope == Promotion.Scope.ALL:
        return True
    if promotion.scope == Promotion.Scope.CATEGORY:
        return promotion.category_id is not None and variant.product.category_id == promotion.category_id
    if promotion.scope == Promotion.Scope.PRODUCT:
        return promotion.product_id is not None and variant.product_id == promotion.product_id
    if promotion.scope == Promotion.Scope.VARIANT:
        return promotion.variant_id is not None and variant.id == promotion.variant_id
    return False


def _promotion_vector(promotion, rows, subtotal):
    """Remise brute par variante avant plafonnement par la remise manuelle."""
    discounts = {}
    if promotion.kind == Promotion.Kind.PERCENT:
        for row in rows:
            if not _promotion_matches(promotion, row):
                continue
            discounts[row["variant"].id] = quantize_money(
                row["gross"] * promotion.value / Decimal("100")
            )
        return discounts
    if promotion.scope == Promotion.Scope.ALL:
        if subtotal <= 0:
            return discounts
        amount = min(quantize_money(promotion.value), subtotal)
        allocated = Decimal("0")
        eligible = [row for row in rows if row["gross"] > 0]
        for index, row in enumerate(eligible):
            remaining = max(Decimal("0"), amount - allocated)
            if index == len(eligible) - 1:
                share = quantize_money(remaining)
            else:
                share = quantize_money(amount * row["gross"] / subtotal)
            share = min(max(share, Decimal("0")), row["gross"], remaining)
            if share > 0:
                allocated += share
                discounts[row["variant"].id] = share
        return discounts
    for row in rows:
        if not _promotion_matches(promotion, row):
            continue
        amount = quantize_money(promotion.value * Decimal(row["quantity"]))
        discounts[row["variant"].id] = min(amount, row["gross"])
    return discounts


def best_promotion(company, rows, subtotal, moment=None):
    """Retient la promotion la plus avantageuse pour le panier et renvoie (promotion, remises).

    Les remises par ligne sont plafonnées à ce qui reste après la remise manuelle du caissier :
    la promotion ne rend jamais une ligne négative et ne touche pas au plafond d'approbation,
    qui ne concerne que la remise tapée en caisse.
    """
    best = None
    best_total = Decimal("0")
    for promotion in active_promotions(company, moment):
        if promotion.min_purchase and subtotal < quantize_money(promotion.min_purchase):
            continue
        raw = _promotion_vector(promotion, rows, subtotal)
        if not raw:
            continue
        capped = {}
        total = Decimal("0")
        for row in rows:
            raw_discount = raw.get(row["variant"].id, Decimal("0"))
            if raw_discount <= 0:
                continue
            available = max(Decimal("0"), row["gross"] - row["manual_discount"])
            discount = min(quantize_money(raw_discount), available)
            if discount > 0:
                capped[row["variant"].id] = discount
                total += discount
        if total > best_total:
            best = (promotion, capped)
            best_total = total
    return best


def discount_ceiling(branch):
    """Remise maximale, en pourcentage, qu'un caissier peut poser sans accord du gérant."""
    row = SystemSetting.resolve(DISCOUNT_CEILING_KEY, branch=branch, company=branch.company_id)
    value = DEFAULT_DISCOUNT_CEILING
    if row is not None:
        try:
            value = Decimal(str(row.value))
        except Exception:
            value = DEFAULT_DISCOUNT_CEILING
    return min(max(quantize_money(value, places=2), Decimal("0.00")), Decimal("100.00"))


def _find_approver(branch, pin):
    """Compte gérant correspondant au PIN tapé en caisse, ou None.

    Le caissier n'a pas la liste des comptes : il tape le code, le serveur retrouve qui
    l'a saisi parmi les comptes actifs de la branche ayant le droit d'approuver une remise.
    Un code erroné ne doit verrouiller aucun compte (sinon un caissier bloquerait tous les
    gérants en tapant cinq fois à côté) : le débit est borné par le throttle de la vue.
    """
    if not (pin or "").isdigit():
        return None
    from django.contrib.auth import get_user_model
    from django.contrib.auth.hashers import check_password

    now = timezone.now()
    candidates = (
        get_user_model()
        .objects.filter(is_active=True)
        .exclude(pin_hash="")
        .filter(Q(branches=branch) | Q(is_super_admin=True))
        .distinct()
    )
    for user in candidates:
        if not has_permission_code(user, pc.DISCOUNT_APPROVE):
            continue
        if user.pin_locked_until and user.pin_locked_until > now:
            continue
        if check_password(pin, user.pin_hash):
            # Un PIN correct remet le compteur d'échecs du compte à zéro comme une connexion PIN.
            if user.failed_pin_attempts or user.pin_lockouts or user.pin_locked_until:
                user.failed_pin_attempts = 0
                user.pin_lockouts = 0
                user.pin_locked_until = None
                user.save(update_fields=["failed_pin_attempts", "pin_lockouts", "pin_locked_until"])
            return user
    return None


@transaction.atomic
def request_discount_approval(*, branch, cashier, pin, percent, amount, request=None):
    """Accorde un ticket d'approbation après vérification du PIN du gérant côté serveur.

    Le poste de caisse ne peut pas se contenter de déclarer « le gérant a dit oui » :
    c'est le serveur qui vérifie le code, la permission et la portée du compte approuvé.
    """
    approver = _find_approver(branch, pin)
    if approver is None:
        record_audit(
            action=AuditAction.DISCOUNT,
            request=request,
            user=cashier,
            company=branch.company,
            branch=branch,
            model_name="DiscountApproval",
            reason="Accord de remise refusé : code du gérant invalide",
            changes={"percent": str(percent), "amount": str(amount)},
        )
        raise BusinessRuleViolation(
            "Code du gérant incorrect, verrouillé ou sans droit d'approuver une remise."
        )

    approval = DiscountApproval.objects.create(
        company=branch.company,
        branch=branch,
        cashier=cashier,
        approver=approver,
        percent=quantize_money(percent, places=2),
        amount=quantize_money(amount or 0),
        expires_at=timezone.now() + DISCOUNT_APPROVAL_TTL,
    )
    record_audit(
        action=AuditAction.DISCOUNT,
        request=request,
        user=approver,
        company=branch.company,
        branch=branch,
        model_name="DiscountApproval",
        object_id=approval.pk,
        reason=f"Accord de remise donné par {approver} à {cashier}",
        changes={
            "percent": str(approval.percent),
            "amount": str(approval.amount),
            "cashier": str(getattr(cashier, "email", "")),
            "expires_at": approval.expires_at.isoformat(),
        },
    )
    return approval


def _take_approval(approval_id, *, branch, cashier, percent, amount, offline, ceiling):
    """Verrouille et contrôle l'accord demandé ; renvoie None si la remise reste sous le seuil."""
    if percent <= ceiling:
        return None
    if offline:
        raise BusinessRuleViolation(
            f"Hors connexion, une remise de {percent}% dépasse le seuil de {ceiling}% sans accord du gérant : "
            "l'approbation exige le réseau. Reprenez ce panier sans remise ou attendez la connexion."
        )
    if not approval_id:
        raise BusinessRuleViolation(
            f"Remise de {percent}% au-delà du seuil autorisé ({ceiling}%) : le code du gérant est requis "
            "(permission « sale.discount.approve »)."
        )
    approval = DiscountApproval.objects.select_for_update().filter(pk=approval_id).first()
    if approval is None:
        raise BusinessRuleViolation("Accord de remise introuvable : faites valider la remise par le gérant.")
    if approval.branch_id != branch.pk:
        raise BusinessRuleViolation("Cet accord de remise ne vaut pas pour la branche en cours.")
    if approval.cashier_id != cashier.pk:
        raise BusinessRuleViolation("Cet accord de remise a été demandé par un autre caissier.")
    if approval.used_at is not None:
        raise BusinessRuleViolation("Cet accord de remise a déjà été utilisé.")
    if approval.expires_at <= timezone.now():
        raise BusinessRuleViolation(
            "Cet accord de remise a expiré : le gérant doit redonner son code pour ce panier."
        )
    if percent > approval.percent:
        raise BusinessRuleViolation(
            f"L'accord du gérant couvre {approval.percent}% alors que la remise demandée est de {percent}%."
        )
    if amount > approval.amount:
        raise BusinessRuleViolation(
            f"L'accord du gérant couvre {approval.amount} de remise alors que la remise demandée est de {amount}."
        )
    return approval


@transaction.atomic
def create_sale(
    *,
    branch,
    cashier,
    lines,
    payments,
    customer=None,
    register=None,
    session=None,
    notes="",
    idempotency_key=None,
    client_reference="",
    points_redeemed=0,
    occurred_at=None,
    source=Sale.Source.ONLINE,
    discount_approval=None,
    verification_token=None,
    request=None,
):
    """Books a complete checkout: totals, stock, till, credit and loyalty.

    `lines` is [{'variant': id, 'quantity': Decimal, 'discount_total': Decimal}].
    `payments` is [{'method': str, 'amount': Decimal, ...}]; the sum must cover
    the grand total exactly, the remaining being allowed on the customer credit.
    `source` is `offline` for a basket taken while the network was down and replayed later:
    the real `occurred_at` is kept, and only cash is accepted.
    """
    if idempotency_key:
        existing = _scoped_sale_replay(idempotency_key, branch)
        if existing is not None:
            return existing, False

    if not lines:
        raise BusinessRuleViolation("Un panier vide ne peut pas être encaissé.")
    if not payments:
        raise BusinessRuleViolation("Au moins un mode de paiement est requis.")

    # Deux rejeux simultanés pouvaient dépasser le premier SELECT avant que le premier n'ait
    # créé sa vente. Le verrou de branche sérialise les encaissements et permet de revérifier
    # la clé après l'attente ; la numérotation réutilise le même verrou plus loin.
    Branch.objects.select_for_update().get(pk=branch.pk)
    if idempotency_key:
        existing = _scoped_sale_replay(idempotency_key, branch)
        if existing is not None:
            return existing, False

    moment = _occurrence(occurred_at)
    if source == Sale.Source.OFFLINE:
        refused = sorted(
            {
                PaymentMethod(raw["method"] if isinstance(raw, dict) else raw.method).label
                for raw in payments
                if (raw["method"] if isinstance(raw, dict) else raw.method) != PaymentMethod.CASH
            }
        )
        if refused:
            raise BusinessRuleViolation(
                "Hors connexion, la caisse n'accepte que les espèces : "
                + ", ".join(refused)
                + " ne peut pas être encaissé sans confirmation du paiement. Attendez le réseau ou "
                "reprenez ce panier en espèces."
            )

    profile, includes_tax = _fiscal_rules(branch.company)
    tax_enabled = branch.company.tax_enabled
    wanted = {line["variant"] for line in lines}
    variants = {v.id: v for v in _load_variants(branch.company, lines)}
    if set(variants) != wanted:
        raise BusinessRuleViolation("Une variante du panier est introuvable ou inactive dans votre entreprise.")

    if any(quantize_money(line.get("discount_total") or 0) > 0 for line in lines) and not has_permission_code(
        cashier, pc.DISCOUNT_APPLY
    ):
        raise BusinessRuleViolation(f"Appliquer une remise demande la permission « {pc.DISCOUNT_APPLY} ».")

    rows = []
    subtotal = Decimal("0")
    for position, line in enumerate(lines):
        variant = variants[line["variant"]]
        product = variant.product
        tax_rate = Decimal(product.tax.rate) if product.tax_id and tax_enabled else Decimal("0")
        quantity = Decimal(line["quantity"])
        if quantity <= 0:
            raise BusinessRuleViolation(f"Quantité invalide pour {variant.sku}.")
        gross, net_after_manual = _line_total(variant, quantity, line.get("discount_total") or 0)
        rows.append(
            {
                "variant": variant,
                "product": product,
                "quantity": quantity,
                "gross": gross,
                "manual_discount": quantize_money(gross - net_after_manual),
                "tax_rate": tax_rate,
                "position": position,
            }
        )
        subtotal += gross

    promotion_result = best_promotion(branch.company, rows, subtotal, moment)
    applied_promotion, promotion_discounts = promotion_result if promotion_result else (None, {})

    totals = Decimal("0")
    discount_total = Decimal("0")
    manual_discount_total = Decimal("0")
    promotion_discount_total = Decimal("0")
    tax_total = Decimal("0")
    without_tax = Decimal("0")
    worst_line_percent = Decimal("0.00")
    computed = []
    for row in rows:
        variant = row["variant"]
        promotion_amount = quantize_money(promotion_discounts.get(variant.id, Decimal("0")))
        discount = quantize_money(row["manual_discount"] + promotion_amount)
        net_before_tax = quantize_money(row["gross"] - discount)
        base, tax = _tax_split(net_before_tax, row["tax_rate"], includes_tax)
        line_total = quantize_money(base + tax)
        computed.append(
            {
                "variant": variant,
                "quantity": row["quantity"],
                "gross": row["gross"],
                "manual_discount": row["manual_discount"],
                "promotion": applied_promotion if promotion_amount > 0 else None,
                "promotion_discount": promotion_amount,
                "discount": discount,
                "net": base,
                "tax": tax,
                "tax_rate": row["tax_rate"],
                "line_total": line_total,
                "position": row["position"],
            }
        )
        discount_total += discount
        manual_discount_total += row["manual_discount"]
        promotion_discount_total += promotion_amount
        worst_line_percent = max(worst_line_percent, _percent(row["manual_discount"], row["gross"]))
        tax_total += tax
        without_tax += base
        totals += line_total

    applied_percent = max(worst_line_percent, _percent(manual_discount_total, subtotal))
    ceiling = discount_ceiling(branch)
    approval = _take_approval(
        discount_approval,
        branch=branch,
        cashier=cashier,
        percent=applied_percent,
        amount=quantize_money(manual_discount_total),
        offline=source == Sale.Source.OFFLINE,
        ceiling=ceiling,
    )

    loyalty_discount = Decimal("0.00")
    if points_redeemed:
        points_redeemed = int(points_redeemed)
        if points_redeemed <= 0:
            raise BusinessRuleViolation("Le nombre de points à utiliser doit être positif.")
        if customer is None:
            raise BusinessRuleViolation("Utiliser des points de fidélité exige un client identifié.")
        loyalty_discount = quantize_money(Decimal(points_redeemed) * LOYALTY_POINT_VALUE)
        if loyalty_discount >= totals:
            raise BusinessRuleViolation("La remise fidélité ne peut pas absorber la totalité du panier.")
        _redeem_points(customer, points_redeemed, branch=branch, created_by=cashier,
                       reason=f"Utilisation en caisse sur {branch.code}")

    grand_total = quantize_money(totals - loyalty_discount)
    if profile:
        grand_total = profile.round_total(grand_total)

    token = (verification_token or "").strip()[:64]
    if not token or Sale.objects.filter(verification_token=token).exists():
        token = uuid.uuid4().hex

    sale = Sale.objects.create(
        company=branch.company,
        branch=branch,
        number=_next_sale_number(branch, day=timezone.localtime(moment).date()),
        register=register,
        session=session,
        customer=customer,
        cashier=cashier,
        currency=variant_currency(variants, branch),
        verification_token=token,
        subtotal=quantize_money(subtotal),
        discount_total=quantize_money(discount_total),
        promotion_discount=quantize_money(promotion_discount_total),
        loyalty_discount=quantize_money(loyalty_discount),
        tax_total=quantize_money(tax_total),
        total_without_tax=quantize_money(without_tax),
        grand_total=grand_total,
        points_redeemed=int(points_redeemed or 0),
        occurred_at=moment,
        source=source,
        notes=(notes or "").strip()[:255],
        client_reference=(client_reference or "").strip()[:64],
        idempotency_key=idempotency_key,
    )

    if approval is not None:
        approval.sale = sale
        approval.used_at = timezone.now()
        approval.save(update_fields=["sale", "used_at", "updated_at"])

    for row in computed:
        variant = row["variant"]
        sale_line = SaleLine.objects.create(
            sale=sale,
            variant=variant,
            product_name=variant.product.name,
            variant_name=variant.name,
            sku=variant.sku,
            barcode=variant.barcode,
            quantity=row["quantity"],
            unit_price=quantize_money(variant.price),
            unit_cost=quantize_money(variant.cost),
            discount_total=row["discount"],
            promotion=row["promotion"],
            promotion_discount=row["promotion_discount"],
            tax_rate=row["tax_rate"],
            tax_amount=row["tax"],
            net_amount=row["net"],
            line_total=row["line_total"],
            position=row["position"],
        )
        _leave_stock(
            sale, sale_line, variant, row["quantity"], row["position"], cashier, allow_negative_for(variant, cashier)
        )

    _settle(sale, payments, cashier=cashier, session=session, request=request)

    if customer is not None:
        sale.points_earned = _accrue_points(sale, customer, branch=branch, created_by=cashier)
        sale.save(update_fields=["points_earned", "updated_at"])
        refresh_customer_stats(customer.pk)

    record_audit(
        action=AuditAction.SALE,
        request=request,
        user=cashier,
        company=sale.company,
        branch=branch,
        model_name="Sale",
        object_id=sale.pk,
        reason=notes or f"Vente {sale.number}",
        changes={
            "number": sale.number,
            "grand_total": str(sale.grand_total),
            "lines": len(computed),
            "payments": [
                {"method": payment.method, "amount": str(payment.amount)} for payment in sale.payments.all()
            ],
        },
    )
    if discount_total > 0:
        record_audit(
            action=AuditAction.DISCOUNT,
            request=request,
            user=cashier,
            company=sale.company,
            branch=branch,
            model_name="Sale",
            object_id=sale.pk,
            reason=f"Remise {applied_percent}% sur {sale.number}"
            + (f" — accordée par {approval.approver}" if approval else "")
            + (f" — promotion « {applied_promotion.name} »" if promotion_discount_total > 0 else ""),
            changes={
                "sale": sale.number,
                "subtotal": str(sale.subtotal),
                "discount_total": str(sale.discount_total),
                "manual_discount_total": str(quantize_money(manual_discount_total)),
                "promotion_discount": str(quantize_money(promotion_discount_total)),
                "promotion": (
                    {"id": applied_promotion.pk, "name": applied_promotion.name}
                    if applied_promotion is not None and promotion_discount_total > 0
                    else None
                ),
                "percent": str(applied_percent),
                "ceiling": str(ceiling),
                "needs_approval": applied_percent > ceiling,
                "approval": str(approval.pk) if approval else None,
                "approver": str(approval.approver) if approval else "",
                "lines": [
                    {
                        "sku": row["variant"].sku,
                        "gross": str(row["gross"]),
                        "manual_discount": str(row["manual_discount"]),
                        "discount": str(row["discount"]),
                        "promotion_discount": str(row["promotion_discount"]),
                        "percent": str(_percent(row["manual_discount"], row["gross"])),
                    }
                    for row in computed
                    if row["discount"] > 0
                ],
            },
        )
    from core import ecommerce

    ecommerce.notify_sale_created(sale)
    return sale, True


def _load_variants(company, lines):
    return ProductVariant.objects.select_related("product", "product__tax", "product__category").filter(
        id__in=[line["variant"] for line in lines],
        company=company,
        status=ProductVariant.Status.ACTIVE,
    )


def variant_currency(variants, branch):
    for variant in variants.values():
        if variant.currency_id:
            return variant.currency
    return branch.currency or branch.company.base_currency


def allow_negative_for(variant, user):
    """Une vente ne doit jamais faire passer un stock suivi sous zéro.

    Seuls les services et produits sans suivi de stock échappent au contrôle ; ni la permission
    ``stock.allow_negative`` ni l'option de catégorie ne permettent de vendre une quantité
    supérieure au stock réellement disponible.
    """
    if variant.product_id is None:
        return False
    if variant.product.type == Product.Type.SERVICE or not variant.product.track_stock:
        return True
    return False


def _available_lots(branch, variant):
    """Lots encore garnis, du plus proche à péremption au plus lointain (FEFO)."""
    return list(
        Lot.objects.select_for_update()
        .filter(branch=branch, variant=variant, quantity__gt=Decimal("0"))
        .order_by(F("expiry_date").asc(nulls_last=True), "id")
    )


def _leave_stock(sale, sale_line, variant, quantity, position, user, allow_negative):
    if variant.product.type == Product.Type.SERVICE or not variant.product.track_stock:
        return
    quantity = Decimal(quantity)
    remaining = quantity
    for lot in _available_lots(sale.branch, variant):
        if remaining <= 0:
            break
        take = min(lot.quantity, remaining)
        if take <= 0:
            continue
        apply_movement(
            branch=sale.branch,
            variant=variant,
            lot=lot,
            quantity=-take,
            movement_type=MovementType.SALE,
            reason=f"Vente {sale.number}",
            reference_type="Sale",
            reference_id=sale.pk,
            created_by=user,
            unit_cost=variant.cost,
            allow_negative=allow_negative,
            idempotency_key=f"{_stock_key(sale, position)}-l{lot.pk}",
        )
        SaleLineLot.objects.create(
            sale_line=sale_line,
            lot=lot,
            code=lot.code,
            expiry_date=lot.expiry_date,
            quantity=take,
            unit_cost=lot.unit_cost,
        )
        remaining -= take
    if remaining > 0:
        # Le stock saisi sans lot (stock initial, entrée sans péremption) reste vendable : la
        # part non couverte par des lots garde le mouvement historique, sans lot.
        apply_movement(
            branch=sale.branch,
            variant=variant,
            quantity=-remaining,
            movement_type=MovementType.SALE,
            reason=f"Vente {sale.number}",
            reference_type="Sale",
            reference_id=sale.pk,
            created_by=user,
            unit_cost=variant.cost,
            allow_negative=allow_negative,
            idempotency_key=_stock_key(sale, position),
        )


def _take_return_lots(sale_line, quantity):
    """Répartit une quantité rendue sur les lots d'origine ; renvoie aussi le reliquat sans lot."""
    remaining = Decimal(quantity)
    taken = []
    for lot_line in sale_line.lot_lines.select_for_update().order_by("id"):
        if remaining <= 0:
            break
        available = lot_line.remaining_quantity
        if available <= 0:
            continue
        take = min(available, remaining)
        lot_line.returned_quantity = lot_line.returned_quantity + take
        lot_line.save(update_fields=["returned_quantity"])
        taken.append((lot_line, take))
        remaining -= take
    return taken, remaining


def _stock_key(sale, position):
    # La clé du client peut faire 64 caractères : la suffixer puis tronquer ferait collisionner
    # toutes les lignes de la vente. On s'appuie sur la clé primaire, courte et unique.
    return f"sale-{sale.pk}-stock-{position}"


def _settle(sale, payments, *, cashier, session, request):
    from sales.receipts import shop_tz

    sale_currency = sale.currency or sale.branch.effective_currency or sale.company.base_currency
    # Le taux du jour est celui du magasin, pas celui du serveur (UTC).
    sale_day = timezone.localtime(sale.occurred_at, shop_tz(sale)).date()
    allocated = Decimal("0")
    cash_sum = Decimal("0")
    change_sum = Decimal("0")
    credit_sum = Decimal("0")
    rows = []
    remaining = Decimal(sale.grand_total)
    for index, raw in enumerate(payments):
        def field(name, default=None):
            if isinstance(raw, dict):
                return raw.get(name, default)
            return getattr(raw, name, default)

        method = field("method")
        amount_original = quantize_money(field("amount"))
        if amount_original <= 0:
            raise BusinessRuleViolation("Le montant d'un paiement doit être positif.")
        raw_currency = (field("currency") or "").strip() if isinstance(field("currency"), str) else field("currency")
        pay_currency = currency_service.find_currency(raw_currency) if raw_currency else sale_currency
        if pay_currency is None:
            raise BusinessRuleViolation("Devise de paiement inconnue.")
        rate = currency_service.rate_for_sale(sale_currency, pay_currency, on_date=sale_day)
        if rate is None:
            raise BusinessRuleViolation(
                f"Aucun taux du jour entre {pay_currency.code} et {sale_currency.code}. "
                "Le gérant doit le saisir dans Paramètres → Devises avant d'encaisser dans cette devise."
            )
        amount_base = quantize_money(amount_original * rate)
        if amount_base <= 0:
            raise BusinessRuleViolation("Le montant converti d'un paiement doit être positif.")
        if method == PaymentMethod.MOBILE_MONEY:
            reference = (field("reference") or "").strip()
            if not reference:
                raise BusinessRuleViolation("Un paiement Mobile Money exige la référence de la transaction.")
        if method == PaymentMethod.CREDIT:
            if sale.customer is None:
                raise BusinessRuleViolation("Le crédit client exige d'identifier le client.")
        change_currency = sale_currency
        change_rate = Decimal("1")
        change_original = Decimal("0.00")
        if method == PaymentMethod.CASH:
            tendered_raw = field("tendered")
            tendered_original = quantize_money(amount_original if tendered_raw is None else tendered_raw)
            if tendered_original < amount_original:
                raise BusinessRuleViolation(
                    f"Montant reçu ({tendered_original}) inférieur au paiement dû ({amount_original}) en {pay_currency.code}."
                )
            tendered_base = quantize_money(tendered_original * rate)
            if amount_base > remaining:
                # En devise étrangère, un billet (ou l'équivalent arrondi au centime) peut
                # dépasser légèrement le reste dû : l'excédent est rendu en monnaie au lieu
                # de refuser l'encaissement. En devise du ticket, on garde la règle stricte :
                # « amount » est la part imputée et ne peut pas dépasser le total.
                if pay_currency.pk == sale_currency.pk:
                    raise BusinessRuleViolation(
                        f"Les paiements ({quantize_money(allocated + amount_base)}) dépassent le total de "
                        f"{sale.number} ({sale.grand_total})."
                    )
                applied_base = remaining
            else:
                applied_base = amount_base
            change_base = quantize_money(tendered_base - applied_base)
            if change_base < 0:
                raise BusinessRuleViolation(
                    f"Montant reçu ({tendered_original} {pay_currency.code}) insuffisant pour couvrir le reste dû."
                )
            raw_change_currency = field("change_currency")
            if raw_change_currency:
                change_currency = currency_service.find_currency(raw_change_currency)
                if change_currency is None:
                    raise BusinessRuleViolation("Devise de monnaie rendue inconnue.")
            change_rate = currency_service.rate_for_sale(sale_currency, change_currency, on_date=sale_day)
            if change_rate is None or change_rate <= 0:
                raise BusinessRuleViolation(
                    f"Aucun taux du jour pour rendre la monnaie en {change_currency.code}."
                )
            if change_base > 0:
                change_original = quantize_money(change_base / change_rate)
            cash_sum += applied_base
            change_sum += change_base
            applied = applied_base
        else:
            if amount_base > remaining:
                raise BusinessRuleViolation(
                    f"Les paiements ({quantize_money(allocated + amount_base)}) dépassent le total de "
                    f"{sale.number} ({sale.grand_total})."
                )
            applied = amount_base
            tendered_original = amount_original
            tendered_base = applied
            change_base = Decimal("0.00")
            if method == PaymentMethod.CREDIT:
                credit_sum += applied
        allocated += applied
        remaining = quantize_money(remaining - applied)
        rows.append(
            {
                "index": index,
                "method": method,
                "amount": applied,
                "amount_original": amount_original,
                "tendered": tendered_base,
                "tendered_original": tendered_original,
                "change": change_base,
                "change_original": change_original,
                "currency": pay_currency,
                "exchange_rate": rate,
                "change_currency": change_currency,
                "change_rate": change_rate,
                "raw": raw,
            }
        )

    if allocated > sale.grand_total + Decimal("0.01"):
        raise BusinessRuleViolation(
            f"Les paiements ({allocated}) dépassent le total de {sale.number} ({sale.grand_total})."
        )
    if remaining > Decimal("0.01"):
        symbol = f" {sale.company.base_currency.symbol}" if sale.company.base_currency_id else ""
        raise BusinessRuleViolation(
            f"Solde impayé sur {sale.number} : {quantize_money(remaining)}{symbol}."
        )

    for row in rows:
        raw = row["raw"]
        is_dict = isinstance(raw, dict)
        payment = Payment.objects.create(
            company=sale.company,
            branch=sale.branch,
            sale=sale,
            method=row["method"],
            operator=(raw.get("operator") if is_dict else raw.operator) or "",
            amount=row["amount"],
            tendered=row["tendered"],
            change=row["change"],
            reference=(raw.get("reference") if is_dict else raw.reference) or "",
            card_last4=(raw.get("card_last4") if is_dict else raw.card_last4) or "",
            currency=row["currency"],
            exchange_rate=row["exchange_rate"],
            amount_original=row["amount_original"],
            tendered_original=row["tendered_original"],
            change_currency=row["change_currency"],
            change_rate=row["change_rate"],
            change_original=row["change_original"],
            created_by=cashier,
            idempotency_key=f"sale-{sale.pk}-pay-{row['index']}",
        )
        if row["method"] == PaymentMethod.CASH:
            _book_cash(sale, payment, cashier=cashier, session=session)

    sale.paid_total = quantize_money(allocated - credit_sum)
    sale.cash_total = quantize_money(cash_sum)
    sale.change_total = quantize_money(change_sum)
    sale.credit_amount = quantize_money(credit_sum)
    sale.save(update_fields=["paid_total", "cash_total", "change_total", "credit_amount", "updated_at"])

    if credit_sum > 0:
        from customers import services as customer_services

        customer_services.record_debt(
            sale.customer,
            credit_sum,
            branch=sale.branch,
            reason=f"Crédit accordé sur {sale.number}",
            reference_type="Sale",
            reference_id=sale.pk,
            created_by=cashier,
            idempotency_key=f"sale-{sale.pk}-credit",
        )


def _till_for(sale, *, offline):
    """La séance de caisse à débiter — celle qui couvrait le moment réel du ticket.

    Une vente hors-ligne synchronisée après la clôture revient sur la caisse de son propre jour :
    l'argent est physiquement dans le tiroir qui a été compté, l'écart doit donc apparaître sur
    cette séance, pas sur celle du lendemain.
    """
    sessions = sale.branch.cash_sessions
    if offline:
        covering = (
            sessions.filter(opened_at__lte=sale.occurred_at)
            .filter(Q(status=CashSession.Status.OPEN) | Q(closed_at__gte=sale.occurred_at))
            .order_by("-opened_at")
            .first()
        )
        if covering is not None:
            return covering
    if sale.register is not None:
        return sale.register.open_session
    return sessions.filter(status=CashSession.Status.OPEN).first()


def _book_cash(sale, payment, *, cashier, session):
    """Cash goes through the till: the sale cannot be booked without an open session."""
    offline = sale.source == Sale.Source.OFFLINE
    if session is None:
        session = _till_for(sale, offline=offline)
    if session is None:
        raise BusinessRuleViolation(
            "Aucune caisse ouverte sur cette branche : impossible d'encaisser des espèces."
            + (
                " Cette vente hors-ligne ne trouve aucune séance de caisse au jour du ticket ; "
                "le gérant doit ouvrir la caisse de ce jour avant la synchronisation."
                if offline
                else ""
            )
        )
    if sale.session_id is None:
        sale.session = session
        sale.save(update_fields=["session", "updated_at"])
    key = payment.idempotency_key
    cash_services.record_sale_cash(
        session,
        cashier,
        payment.tendered,
        payment.change,
        sale.pk,
        idempotency_key=key,
        allow_closed=offline,
    )


def _accrue_points(sale, customer, *, branch, created_by):
    earned = int(sale.grand_total // LOYALTY_EARN_PER)
    if earned <= 0:
        return 0
    from customers import services as customer_services

    customer_services.add_points(
        customer,
        earned,
        reason=f"Achat {sale.number}",
        branch=branch,
        created_by=created_by,
        kind="purchase",
    )
    return earned


def _redeem_points(customer, points, *, branch, created_by, reason):
    from customers import services as customer_services

    customer_services.redeem_points(customer, points, reason=reason, branch=branch, created_by=created_by)


@transaction.atomic
def void_sale(sale, user, reason, *, request=None):
    """Annule une vente : le stock revient, la caisse est remboursée, rien n'est supprimé.

    Tout se joue dans une seule transaction : une caisse insuffisante ou un crédit déjà soldé
    annule l'opération entière (stock, fidélité, caisse) sans laisser d'écriture partielle.
    """
    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    if sale.status == Sale.Status.VOIDED:
        raise BusinessRuleViolation(f"{sale.number} est déjà annulée.")
    if sale.returns.exists():
        raise BusinessRuleViolation("Une vente comportant un retour ne peut pas être annulée.")
    void_reason = (reason or "").strip()[:255]
    if not void_reason:
        raise BusinessRuleViolation("L'annulation d'une vente exige un motif.")
    if not has_permission_code(user, pc.SALE_VOID):
        raise BusinessRuleViolation("Annuler une vente demande la permission « sale.void ».")

    before_status = sale.status

    # 1) Stock : chaque ligne suivie en stock revient par un mouvement SALE_REVERSAL idempotent.
    stock_rows = []
    for line in sale.lines.select_related("variant", "variant__product"):
        if line.variant is None:
            continue
        if line.variant.product.type == Product.Type.SERVICE or not line.variant.product.track_stock:
            continue
        restored = Decimal("0")
        for lot_line in line.lot_lines.select_related("lot").order_by("id"):
            qty = lot_line.remaining_quantity
            if qty <= 0:
                continue
            movement = apply_movement(
                branch=sale.branch,
                variant=line.variant,
                lot=lot_line.lot,
                quantity=qty,
                movement_type=MovementType.SALE_REVERSAL,
                reason=f"Annulation {sale.number}",
                reference_type="Sale",
                reference_id=sale.pk,
                created_by=user,
                unit_cost=line.unit_cost,
                allow_negative=True,
                idempotency_key=f"sale-{sale.pk}-void-{line.position}-l{lot_line.pk}",
            )
            restored += qty
            after = quantize_money(movement.balance_after, places=3) if movement.balance_after is not None else None
            stock_rows.append(
                {
                    "sku": line.sku,
                    "lot": lot_line.code,
                    "quantity": str(qty),
                    "movement_id": movement.pk,
                    "stock": {
                        "before": str(quantize_money(Decimal(movement.balance_after) - qty, places=3)),
                        "after": str(after),
                    },
                }
            )
        remainder = Decimal(line.quantity) - restored
        if remainder <= 0:
            continue
        movement = apply_movement(
            branch=sale.branch,
            variant=line.variant,
            quantity=remainder,
            movement_type=MovementType.SALE_REVERSAL,
            reason=f"Annulation {sale.number}",
            reference_type="Sale",
            reference_id=sale.pk,
            created_by=user,
            unit_cost=line.unit_cost,
            allow_negative=True,
            idempotency_key=f"sale-{sale.pk}-void-{line.position}",
        )
        after = quantize_money(movement.balance_after, places=3) if movement.balance_after is not None else None
        stock_rows.append(
            {
                "sku": line.sku,
                "quantity": str(remainder),
                "movement_id": movement.pk,
                "stock": {
                    "before": str(quantize_money(Decimal(movement.balance_after) - remainder, places=3)),
                    "after": str(after),
                },
            }
        )

    # 2) Espèces : on rembourse depuis la séance d'origine si elle est encore ouverte, sinon depuis
    # la caisse ouverte du jour (une vente hors-ligne peut rectifier sa séance clôturée, comme lors
    # de sa synchronisation).
    cash_refund = Decimal("0.00")
    cash_session_id = None
    cash_amended = False
    till_expected = None
    if sale.cash_total > 0:
        session = sale.session
        allow_closed = False
        if session is not None and session.is_open:
            pass
        elif sale.source == Sale.Source.OFFLINE and session is not None:
            allow_closed = True
        else:
            candidates = []
            if sale.register_id:
                candidates.append(sale.register.open_session)
            candidates.append(
                sale.branch.cash_sessions.filter(status=CashSession.Status.OPEN).order_by("-opened_at").first()
            )
            session = next((row for row in candidates if row is not None and row.is_open), None)
        if session is None:
            raise BusinessRuleViolation(
                f"Remboursement des espèces impossible pour {sale.number} : aucune caisse ouverte sur "
                f"{sale.branch.name}. Ouvrez une caisse puis relancez l'annulation."
            )
        session.refresh_from_db()
        before_expected = session.expected_fund
        cash_services.record_exit(
            session,
            user,
            sale.cash_total,
            f"Annulation vente {sale.number}",
            reference_type="Sale",
            reference_id=sale.pk,
            idempotency_key=f"sale-{sale.pk}-void-cash",
            allow_closed=allow_closed,
        )
        session.refresh_from_db()
        cash_refund = quantize_money(sale.cash_total)
        cash_session_id = session.pk
        cash_amended = not session.is_open
        till_expected = {
            "session": session.pk,
            "before": str(before_expected),
            "after": str(session.expected_fund),
        }

    # 3) Crédit client : la dette impayée est annulée sans mouvement de caisse (aucun argent n'est
    # entré au comptant) ; si une partie a déjà été remboursée, refus atomique (utiliser un retour).
    credit_reversed = Decimal("0.00")
    if sale.credit_amount > 0 and sale.customer_id:
        from customers import services as customer_services

        customer_services.cancel_debt(
            sale.customer,
            sale.credit_amount,
            branch=sale.branch,
            reason=f"Annulation vente {sale.number}",
            created_by=user,
            idempotency_key=f"sale-{sale.pk}-void-credit",
            reference_type="Sale",
            reference_id=str(sale.pk),
        )
        credit_reversed = quantize_money(sale.credit_amount)

    # 4) Fidélité : rendre les points utilisés à l'achat, puis reprendre les points gagnés.
    # Si le client a déjà dépensé les points gagnés, on récupère ce qui reste et l'écart est tracé.
    loyalty = {"points_restored": 0, "points_reversed": 0, "points_not_recovered": 0}
    if sale.customer_id:
        from customers import services as customer_services
        from customers.models import Customer

        customer = Customer.objects.select_for_update().get(pk=sale.customer_id)
        if sale.points_redeemed > 0:
            customer_services.add_points(
                customer,
                sale.points_redeemed,
                reason=f"Annulation vente {sale.number} : points utilisés restitués",
                branch=sale.branch,
                created_by=user,
            )
            loyalty["points_restored"] = int(sale.points_redeemed)
            customer.refresh_from_db()
        if sale.points_earned > 0:
            available = max(int(customer.loyalty_points), 0)
            clawback = min(int(sale.points_earned), available)
            if clawback > 0:
                customer_services.redeem_points(
                    customer,
                    clawback,
                    reason=f"Annulation vente {sale.number} : points gagnés repris",
                    branch=sale.branch,
                    created_by=user,
                )
            loyalty["points_reversed"] = clawback
            loyalty["points_not_recovered"] = int(sale.points_earned) - clawback

    sale.status = Sale.Status.VOIDED
    sale.voided_by = user
    sale.voided_at = timezone.now()
    sale.void_reason = void_reason
    sale.save(update_fields=["status", "voided_by", "voided_at", "void_reason", "updated_at"])
    refresh_customer_stats(sale.customer_id)

    record_audit(
        action=AuditAction.SALE_VOID,
        request=request,
        user=user,
        company=sale.company,
        branch=sale.branch,
        model_name="Sale",
        object_id=sale.pk,
        reason=sale.void_reason,
        changes={
            "number": sale.number,
            "status": {"before": before_status, "after": sale.status},
            "grand_total": str(sale.grand_total),
            "void_reason": {"before": "", "after": sale.void_reason},
            "stock": stock_rows,
            "cash_refund": {
                "amount": str(cash_refund),
                "session": cash_session_id,
                "closed_session_amended": cash_amended,
            },
            "till_expected": till_expected,
            "credit_reversed": str(credit_reversed),
            "loyalty": loyalty,
        },
    )
    from core import ecommerce

    ecommerce.notify_sale_voided(sale, void_reason)
    return sale


@transaction.atomic
def create_return(
    sale,
    *,
    lines,
    reason,
    user,
    restock=True,
    refund=False,
    refund_method=None,
    session=None,
    idempotency_key=None,
    request=None,
):
    """Books a customer return, restocks the goods and refunds when asked."""
    if idempotency_key:
        existing = _scoped_return_replay(idempotency_key, sale)
        if existing is not None:
            return existing, False

    sale = Sale.objects.select_for_update().get(pk=sale.pk)
    # Revérification après le verrou : deux retours simultanés de la même vente ne doivent pas
    # produire deux avoirs ni une erreur d'unicité côté base.
    if idempotency_key:
        existing = _scoped_return_replay(idempotency_key, sale)
        if existing is not None:
            return existing, False
    if sale.status == Sale.Status.VOIDED:
        raise BusinessRuleViolation("Une vente annulée ne peut pas être retournée.")
    if not (reason or "").strip():
        raise BusinessRuleViolation("Un retour client exige un motif.")
    if not lines:
        raise BusinessRuleViolation("Sélectionnez au moins une ligne à retourner.")

    by_id = {line.id: line for line in sale.lines.all()}
    amount_total = Decimal("0")
    prepared = []
    for raw in lines:
        sale_line = by_id.get(int(raw["sale_line"]))
        if sale_line is None:
            raise BusinessRuleViolation("Cette ligne n'appartient pas à la vente.")
        quantity = Decimal(raw["quantity"])
        if quantity <= 0:
            raise BusinessRuleViolation("La quantité retournée doit être positive.")
        if quantity > sale_line.returnable_quantity:
            raise BusinessRuleViolation(
                f"Retour impossible sur {sale_line.sku} : {sale_line.returnable_quantity} "
                f"unité(s) retournable(s) sur {quantity} demandée(s)."
            )
        amount = quantize_money(sale_line.line_total * quantity / sale_line.quantity)
        amount_total += amount
        prepared.append((sale_line, quantity, amount))

    if refund and not refund_method:
        refund_method = (
            PaymentMethod.CREDIT
            if sale.credit_amount > 0 and sale.customer_id
            else PaymentMethod.CASH
        )
    refund_method = refund_method or PaymentMethod.CASH
    if refund and refund_method == PaymentMethod.CREDIT and not sale.customer_id:
        raise BusinessRuleViolation("Un remboursement sur crédit client exige un client identifié sur la vente.")

    return_order = Return.objects.create(
        company=sale.company,
        branch=sale.branch,
        sale=sale,
        number=next_return_number(sale.branch),
        reason=reason.strip()[:255],
        restock=restock,
        refund_amount=quantize_money(amount_total) if refund else Decimal("0.00"),
        refund_method=refund_method if refund else PaymentMethod.CASH,
        created_by=user,
        idempotency_key=idempotency_key,
    )

    for sale_line, quantity, amount in prepared:
        ReturnLine.objects.create(return_order=return_order, sale_line=sale_line, quantity=quantity, amount=amount)
        sale_line.returned_quantity = sale_line.returned_quantity + quantity
        sale_line.save(update_fields=["returned_quantity"])
        tracked = (
            sale_line.variant is not None
            and sale_line.variant.product.type != Product.Type.SERVICE
            and sale_line.variant.product.track_stock
        )
        if tracked:
            taken, remainder = _take_return_lots(sale_line, quantity)
            if restock:
                for lot_line, qty in taken:
                    apply_movement(
                        branch=sale.branch,
                        variant=sale_line.variant,
                        lot=lot_line.lot,
                        quantity=qty,
                        movement_type=MovementType.RETURN_IN,
                        reason=f"Retour {return_order.number}",
                        reference_type="Return",
                        reference_id=return_order.pk,
                        created_by=user,
                        unit_cost=sale_line.unit_cost,
                        allow_negative=True,
                        idempotency_key=f"{return_order.number}-stock-{sale_line.pk}-l{lot_line.pk}"[:64],
                    )
                if remainder > 0:
                    suffix = "-nl" if taken else ""
                    apply_movement(
                        branch=sale.branch,
                        variant=sale_line.variant,
                        quantity=remainder,
                        movement_type=MovementType.RETURN_IN,
                        reason=f"Retour {return_order.number}",
                        reference_type="Return",
                        reference_id=return_order.pk,
                        created_by=user,
                        unit_cost=sale_line.unit_cost,
                        allow_negative=True,
                        idempotency_key=f"{return_order.number}-stock-{sale_line.pk}{suffix}"[:64],
                    )

    if return_order.refund_amount > 0 and return_order.refund_method == PaymentMethod.CREDIT:
        from customers import services as customer_services

        customer_services.cancel_debt(
            sale.customer,
            return_order.refund_amount,
            branch=sale.branch,
            reason=f"Retour avoir {return_order.number}",
            created_by=user,
            idempotency_key=f"{return_order.number}-refund-credit"[:64],
            reference_type="Return",
            reference_id=str(return_order.pk),
        )

    if return_order.refund_amount > 0 and return_order.refund_method == PaymentMethod.CASH:
        if sale.credit_amount > 0 and sale.customer_id:
            prior_cash_refunds = sum(
                sale.returns.filter(
                    refund_method=PaymentMethod.CASH, refund_amount__gt=0
                ).exclude(pk=return_order.pk).values_list("refund_amount", flat=True),
                Decimal("0"),
            )
            sale.customer.refresh_from_db(fields=["credit_balance"])
            if (
                prior_cash_refunds + return_order.refund_amount > sale.cash_total
                and sale.customer.credit_balance > 0
            ):
                raise BusinessRuleViolation(
                    "Une partie de ce ticket est encore due par le client : choisissez « Crédit client » "
                    "pour réduire sa dette au lieu de sortir des espèces non encaissées."
                )
        till = session or (
            sale.session if sale.session is not None and sale.session.is_open else None
        ) or (sale.register.open_session if sale.register else None) \
            or sale.branch.cash_sessions.filter(status="open").first()
        if till is None or not till.is_open:
            raise BusinessRuleViolation("Remboursement en espèces impossible : aucune caisse ouverte.")
        if till.branch_id != sale.branch_id:
            raise BusinessRuleViolation("La caisse de remboursement doit appartenir à la branche de la vente.")
        return_order.session = till
        return_order.save(update_fields=["session", "updated_at"])
        cash_services.record_exit(
            till,
            user,
            return_order.refund_amount,
            f"Remboursement avoir {return_order.number}",
            reference_type="Return",
            reference_id=return_order.pk,
            idempotency_key=f"{return_order.number}-refund"[:64],
        )

    fully_returned = all(line.returnable_quantity <= 0 for line in sale.lines.all())
    sale.status = Sale.Status.RETURNED if fully_returned else Sale.Status.PARTIALLY_RETURNED
    sale.save(update_fields=["status", "updated_at"])
    refresh_customer_stats(sale.customer_id)

    record_audit(
        action=AuditAction.RETURN,
        request=request,
        user=user,
        company=sale.company,
        branch=sale.branch,
        model_name="Return",
        object_id=return_order.pk,
        reason=return_order.reason,
        changes={
            "sale": sale.number,
            "amount": str(amount_total),
            "refunded": str(return_order.refund_amount),
            "restock": restock,
        },
    )
    from core import ecommerce

    ecommerce.notify_sale_returned(sale, return_order)
    return return_order, True


@transaction.atomic
def convert_basket(basket, sale, user, request=None):
    """Marks a parked cart as sold once the checkout succeeded."""
    basket = PendingBasket.objects.select_for_update().get(pk=basket.pk)
    if basket.status != PendingBasket.Status.OPEN:
        raise BusinessRuleViolation(f"Le panier {basket.label} n'est plus en attente.")
    basket.status = PendingBasket.Status.CONVERTED
    basket.sale = sale
    basket.held_by = user
    basket.save(update_fields=["status", "sale", "held_by", "updated_at"])
    record_audit(
        action=AuditAction.UPDATE,
        request=request,
        user=user,
        company=basket.company,
        branch=basket.branch,
        model_name="PendingBasket",
        object_id=basket.pk,
        reason=f"Panier {basket.label} converti en {sale.number}",
    )
    return basket


@transaction.atomic
def discard_basket(basket, user, request=None):
    basket = PendingBasket.objects.select_for_update().get(pk=basket.pk)
    if basket.status == PendingBasket.Status.CONVERTED:
        raise BusinessRuleViolation("Un panier déjà converti en vente ne peut pas être abandonné.")
    if basket.status == PendingBasket.Status.DISCARDED:
        return basket
    basket.status = PendingBasket.Status.DISCARDED
    basket.save(update_fields=["status", "updated_at"])
    record_audit(
        action=AuditAction.DELETE,
        request=request,
        user=user,
        company=basket.company,
        branch=basket.branch,
        model_name="PendingBasket",
        object_id=basket.pk,
        reason=f"Panier {basket.label} abandonné",
    )
    return basket
