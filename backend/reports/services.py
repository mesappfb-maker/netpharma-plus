"""Moteur du rapport mensuel : chiffre d'affaires, coût des marchandises vendues, charges, résultat.

Tous les chiffres viennent d'agrégations SQL sur les écritures déjà posées par les services du
domaine (ventes, réceptions, mouvements de stock valorisés, dépenses). Aucun calcul de marge
n'est réinventé ici : le grand livre de stock porte déjà le coût de chaque entrée et de chaque
sortie, ce qui rend la formule « stock initial + entrées de marchandise − stock final » exactement
vérifiable. Les entrées ne se résument pas aux réceptions d'achat : le stock saisi à l'ouverture,
les gains d'inventaire et les transferts reçus remplissent l'étagère au même titre qu'une commande.
"""

import calendar
import re
import unicodedata
from datetime import date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.db.models import Count, DecimalField, ExpressionWrapper, F, Max, Sum
from django.db.models.functions import Coalesce, TruncDate
from django.utils import timezone

from cash.models import Expense
from core import currency as currency_engine
from core.exceptions import BusinessRuleViolation, InvalidPeriod
from core.models import Currency, quantize_money
from inventory.models import MovementType, Stock, StockMovement
from purchases.models import GoodsReceipt, PurchaseOrder
from sales.models import Payment, Return, Sale, SaleLine

DEUX_PLACES = DecimalField(max_digits=16, decimal_places=2)

# Natures de dépenses attendues par le gérant sur son rapport mensuel. La catégorie laissée libre
# à la saisie est rangée ici par mots-clés tant que la table « catégorie de dépense » n'existe pas.
# Un mot-clé se termine par * quand il doit être reconnu comme début de mot (electricit* → électricité).
FAMILLES_DEPENSES = [
    ("salaries", "Salaires", ["salaire*", "paie", "prime", "personnel*", "recrutement*"]),
    ("rent", "Loyer", ["loyer*", "bail*", "location*"]),
    ("utilities", "Électricité et eau", ["electricit*", "eau", "forage*", "generateur*", "courant"]),
    ("telecom", "Internet et communication", ["internet", "telephone*", "forfait*", "abonnement*", "sms", "whatsapp"]),
    ("transport", "Transport", ["transport*", "manutention*", "carburant*", "essence", "livraison*", "camion*", "taxi*", "deplacement*"]),
    ("security", "Sécurité", ["securit*", "gardien*", "vigile*", "surveillance"]),
    ("packaging", "Emballages", ["emballage*", "sachet*", "carton*", "film*", "etiquette*"]),
    ("maintenance", "Réparations et entretien", ["reparation*", "panne*", "entretien*", "maintenance", "plombier*", "electricien*"]),
    ("marketing", "Publicité", ["publicit*", "pub", "marketing", "affichage", "radio*", "flyer*"]),
    ("taxes", "Taxes et impôts", ["taxe*", "impot*", "patente*", "cnss", "redevance*", "douane*"]),
]

# Le stock est valorisé au coût porté par le grand livre : les entrées et les sorties se lisent
# directement dans le signe des mouvements, y compris ceux qui quittent le stock sans être
# des ventes (casse, consommation interne, transfert expédié).
PERTES = {MovementType.INVENTORY_LOSS, MovementType.RETURN_OUT, MovementType.INTERNAL}
ECARTS = {MovementType.INVENTORY_GAIN, MovementType.INVENTORY_LOSS, MovementType.ADJUSTMENT}
# La famille de la caisse : ce que le comptoir a sorti, annulé ou remis en rayon. Elle porte son propre
# coût, celui inscrit ligne à ligne sur les tickets, et n'entre donc pas dans les « autres entrées ».
CAISSE = {MovementType.SALE, MovementType.SALE_REVERSAL, MovementType.RETURN_IN}


def zero() -> str:
    return str(quantize_money(Decimal("0")))


def _argent(value) -> str:
    return str(quantize_money(value or 0))


def _parts(value) -> str:
    return str(Decimal(value or 0).quantize(Decimal("0.001")))


def _pourcent(numerateur, denominateur) -> str:
    denominateur = Decimal(denominateur or 0)
    if denominateur == 0:
        return zero()
    return str((Decimal(numerateur) * 100 / denominateur).quantize(Decimal("0.01")))


def _devise_reference(branch_ids):
    """Devise de consolidation du rapport : la devise de base de l'entreprise du périmètre."""
    from branches.models import Branch

    row = (
        Branch.objects.filter(id__in=branch_ids)
        .select_related("company__base_currency", "currency")
        .order_by("id")
        .first()
    )
    if row is None:
        return None
    return row.company.base_currency or row.effective_currency


class _Convertisseur:
    """Convertit chaque flux vers la devise de référence au taux du jour de l'opération.

    Le cache évite de relire la table des taux pour chaque ligne : un rapport d'un mois ne fait
    qu'une requête par couple (devise, jour). Un taux manquant n'est jamais remplacé par 1 en
    silence : le rapport s'arrête avec un message qui indique quel taux saisir.
    """

    def __init__(self, reference, fuseau):
        self.reference = reference
        self.zone = ZoneInfo(fuseau)
        self._rates: dict[tuple[int, date], Decimal] = {}
        self._codes: dict[int, str] = {}

    def jour(self, moment) -> date:
        if isinstance(moment, datetime):
            if timezone.is_aware(moment):
                return timezone.localtime(moment, self.zone).date()
            return moment.date()
        return moment

    def _code(self, currency_id) -> str:
        key = int(currency_id)
        if key not in self._codes:
            currency = Currency.objects.filter(pk=key).first()
            self._codes[key] = currency.code if currency else str(key)
        return self._codes[key]

    def taux(self, currency_id, moment) -> Decimal:
        if self.reference is None or not currency_id or int(currency_id) == int(self.reference.pk):
            return Decimal("1")
        day = self.jour(moment)
        key = (int(currency_id), day)
        if key not in self._rates:
            rate = currency_engine.rate_for(int(currency_id), self.reference.pk, day)
            if rate is None:
                code = self._code(currency_id)
                raise BusinessRuleViolation(
                    f"Aucun taux de change {code} → {self.reference.code} au {day.isoformat()} : "
                    "renseignez-le dans Paramètres → Devises pour consolider le rapport dans la "
                    f"devise de référence ({self.reference.code})."
                )
            self._rates[key] = Decimal(rate)
        return self._rates[key]

    def convertir(self, montant, currency_id, moment) -> Decimal:
        return Decimal(montant or 0) * self.taux(currency_id, moment)


def _devise_operation(currency_id, branch_currency_id, company_base_currency_id):
    return currency_id or branch_currency_id or company_base_currency_id


MOIS_FRANCAIS = (
    "janvier", "février", "mars", "avril", "mai", "juin", "juillet",
    "août", "septembre", "octobre", "novembre", "décembre",
)


def lisible(valeur) -> str:
    """Un montant au format des factures Excel : 9,615,046.98 et non 9615046.98."""
    return f"{Decimal(str(valeur)):,.2f}"


def jour_lisible(iso: str) -> str:
    jour = date.fromisoformat(iso)
    return f"{jour.day} {MOIS_FRANCAIS[jour.month - 1]} {jour.year}"


def _sans_accent(texte: str) -> str:
    return "".join(
        car for car in unicodedata.normalize("NFKD", texte.lower()) if not unicodedata.combining(car)
    )


def _mot_present(texte: str, mot: str) -> bool:
    if mot.endswith("*"):
        return re.search(rf"\b{re.escape(mot[:-1])}", texte) is not None
    return re.search(rf"\b{re.escape(mot)}\b", texte) is not None


def famille_de_depense(categorie: str, libelle: str) -> tuple[str, str]:
    """range la catégorie libre d'une dépense dans une famille du rapport mensuel."""
    aiguille = _sans_accent(f"{categorie} {libelle}")
    for code, libelle_famille, mots in FAMILLES_DEPENSES:
        if any(_mot_present(aiguille, mot) for mot in mots):
            return code, libelle_famille
    return "other", "Autres dépenses"


def _fuseau(branch_ids):
    """Le fuseau du magasin, pas celui du serveur (TIME_ZONE = UTC)."""
    from branches.models import Branch

    for candidate in Branch.objects.filter(id__in=branch_ids).values_list("timezone", "company__timezone"):
        for timezone_name in candidate:
            if not timezone_name:
                continue
            try:
                ZoneInfo(timezone_name)
            except (ValueError, ZoneInfoNotFoundError):
                continue
            return timezone_name
    return "UTC"


def bornes(debut, fin, fuseau):
    """Deux dates → les deux bornes-aware inclusives qui encadrent la période dans le fuseau du magasin."""
    zone = ZoneInfo(fuseau)
    t0 = datetime.combine(debut, datetime.min.time(), tzinfo=zone)
    t1 = datetime.combine(fin, datetime.max.time(), tzinfo=zone)
    return t0, t1


def mois_de(valeur):
    """« 2026-09 » → premier et dernier jour du mois, comme sur le carnet du gérant."""
    try:
        annee, mois = valeur.split("-")
        debut = date(int(annee), int(mois), 1)
    except (ValueError, TypeError):
        raise InvalidPeriod("Le mois doit s'écrire AAAA-MM.")
    return debut, debut.replace(day=calendar.monthrange(debut.year, debut.month)[1])


def mois_courant(branch_ids):
    """Le mois en cours tel que le voit le magasin, pas tel que l'horloge UTC du serveur l'écrit."""
    aujourdhui = datetime.now(ZoneInfo(_fuseau(branch_ids))).date()
    return mois_de(f"{aujourdhui.year:04d}-{aujourdhui.month:02d}")


def aujourdhui(branch_ids):
    """La date du jour dans le fuseau du magasin, pour le rapport journalier par défaut."""
    return datetime.now(ZoneInfo(_fuseau(branch_ids))).date()


def _controler_periode(debut, fin):
    if fin < debut:
        raise InvalidPeriod("Le dernier jour vient avant le premier.")
    if (fin - debut).days + 1 > 370:
        raise InvalidPeriod("Une période ne peut pas dépasser un an : le rapport est mensuel.")


def _requete_ventes(branch_ids, t0, t1):
    return Sale.objects.filter(
        branch_id__in=branch_ids, occurred_at__gte=t0, occurred_at__lte=t1
    ).exclude(status=Sale.Status.VOIDED)


def _ajustement_annulations(branch_ids, t0, t1):
    """Neutralise dans le CMV les mouvements de stock des tickets annulés.

    Les ventes annulées sont hors chiffre d'affaires (décision des rapports). Le grand livre a
    pourtant gardé la sortie ``SALE`` puis la remise en stock ``SALE_REVERSAL`` : sur une journée
    ou un mois, cette variation ferait apparaître un bénéfice ou une perte sans vente. On ajoute
    donc au CMV la variation signée de valeur de ces mouvements : sortie négative → on retire le
    coût du CMV ; remise en stock positive → on le rajoute. Le même jour, les deux s'annulent.
    """
    rows = list(
        StockMovement.objects.filter(
            branch_id__in=branch_ids,
            created_at__gte=t0,
            created_at__lte=t1,
            reference_type="Sale",
            movement_type__in=(MovementType.SALE, MovementType.SALE_REVERSAL),
        ).values("reference_id", "quantity", "unit_cost")
    )
    candidats = {
        int(str(row["reference_id"]).strip())
        for row in rows
        if str(row["reference_id"] or "").strip().isdigit()
    }
    if not candidats:
        return Decimal("0")
    annules = set(
        Sale.objects.filter(
            pk__in=candidats, branch_id__in=branch_ids, status=Sale.Status.VOIDED
        ).values_list("pk", flat=True)
    )
    if not annules:
        return Decimal("0")
    ajustement = Decimal("0")
    for row in rows:
        raw = str(row["reference_id"] or "").strip()
        if raw.isdigit() and int(raw) in annules:
            ajustement += Decimal(row["quantity"] or 0) * Decimal(row["unit_cost"] or 0)
    return quantize_money(ajustement)


def _section_ventes(branch_ids, t0, t1, fuseau, conv: _Convertisseur):
    zone = ZoneInfo(fuseau)
    ventes = _requete_ventes(branch_ids, t0, t1)
    sale_rows = list(
        ventes.values(
            "id",
            "occurred_at",
            "currency_id",
            "branch__currency_id",
            "branch__company__base_currency_id",
            "grand_total",
            "paid_total",
            "credit_amount",
            "discount_total",
            "tax_total",
            "cashier__full_name",
        )
    )
    meta: dict[int, tuple[int | None, datetime]] = {}
    total = Decimal("0")
    encaisse = Decimal("0")
    credit = Decimal("0")
    remises = Decimal("0")
    taxes = Decimal("0")
    par_jour: dict[date, dict] = {}
    caissiers: dict[str, dict] = {}
    for row in sale_rows:
        cid = _devise_operation(
            row["currency_id"], row["branch__currency_id"], row["branch__company__base_currency_id"]
        )
        moment = row["occurred_at"]
        meta[row["id"]] = (cid, moment)
        rate = conv.taux(cid, moment)
        grand = Decimal(row["grand_total"] or 0) * rate
        total += grand
        encaisse += Decimal(row["paid_total"] or 0) * rate
        credit += Decimal(row["credit_amount"] or 0) * rate
        remises += Decimal(row["discount_total"] or 0) * rate
        taxes += Decimal(row["tax_total"] or 0) * rate
        jour = conv.jour(moment)
        bucket = par_jour.setdefault(jour, {"total": Decimal("0"), "nombre": 0})
        bucket["total"] += grand
        bucket["nombre"] += 1
        nom = row["cashier__full_name"] or "—"
        caissier = caissiers.setdefault(nom, {"total": Decimal("0"), "nombre": 0})
        caissier["total"] += grand
        caissier["nombre"] += 1

    jours = []
    curseur = t0.date()
    while curseur <= t1.date():
        row = par_jour.get(curseur)
        jours.append(
            {
                "date": curseur.isoformat(),
                "total": _argent(row["total"] if row else 0),
                "transactions": row["nombre"] if row else 0,
            }
        )
        curseur += timedelta(days=1)

    lignes = list(
        SaleLine.objects.filter(sale_id__in=list(meta)).values(
            "sale_id",
            "variant__product__category__name",
            "sku",
            "product_name",
            "line_total",
            "quantity",
        )
    )
    rayon: dict[str, dict] = {}
    produits: dict[tuple[str, str], dict] = {}
    for row in lignes:
        cid, moment = meta[row["sale_id"]]
        rate = conv.taux(cid, moment)
        montant = Decimal(row["line_total"] or 0) * rate
        unites = Decimal(row["quantity"] or 0)
        categorie = row["variant__product__category__name"] or "Sans rayon"
        bucket = rayon.setdefault(categorie, {"total": Decimal("0"), "unites": Decimal("0")})
        bucket["total"] += montant
        bucket["unites"] += unites
        clef = (row["sku"], row["product_name"])
        produit = produits.setdefault(clef, {"sku": row["sku"], "product_name": row["product_name"], "total": Decimal("0"), "unites": Decimal("0")})
        produit["total"] += montant
        produit["unites"] += unites
    par_produit = sorted(produits.values(), key=lambda item: -item["total"])

    reglements: dict[str, dict] = {}
    for row in Payment.objects.filter(sale_id__in=list(meta)).exclude(method="credit").values("sale_id", "method", "amount"):
        cid, moment = meta[row["sale_id"]]
        montant = Decimal(row["amount"] or 0) * conv.taux(cid, moment)
        bucket = reglements.setdefault(row["method"], {"total": Decimal("0"), "nombre": 0})
        bucket["total"] += montant
        bucket["nombre"] += 1

    retours_total = Decimal("0")
    retours_nombre = 0
    for retour in Return.objects.filter(
        branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1
    ).select_related("sale__currency", "sale__branch__company__base_currency"):
        cid = _devise_operation(
            retour.sale.currency_id,
            retour.sale.branch.currency_id,
            retour.sale.branch.company.base_currency_id,
        )
        retours_total += conv.convertir(retour.refund_amount, cid, retour.created_at)
        retours_nombre += 1

    serie = [Decimal(item["total"]) for item in jours]
    actif = sum(1 for item in serie if item > 0)
    meilleur = max(serie, default=Decimal("0"))
    jour_pic = jours[serie.index(meilleur)]["date"] if serie and meilleur > 0 else None
    return {
        "total": _argent(total),
        "transactions": len(sale_rows),
        "encaisse": _argent(encaisse),
        "credit_accorde": _argent(credit),
        "remises": _argent(remises),
        "taxe": _argent(taxes),
        "moyenne_par_jour": _argent(total / actif if actif else Decimal("0")),
        "jours_actifs": actif,
        "jour_record": {"date": jour_pic, "total": _argent(meilleur)} if jour_pic else None,
        "par_jour": jours,
        "par_rayon": [
            {
                "categorie": categorie,
                "total": _argent(valeur["total"]),
                "unites": _parts(valeur["unites"]),
            }
            for categorie, valeur in sorted(rayon.items(), key=lambda item: -item[1]["total"])
        ],
        "par_caissier": [
            {
                "nom": nom,
                "total": _argent(valeur["total"]),
                "transactions": valeur["nombre"],
            }
            for nom, valeur in sorted(caissiers.items(), key=lambda item: -item[1]["total"])
        ],
        "par_reglement": [
            {"mode": mode, "total": _argent(valeur["total"]), "nombre": valeur["nombre"]}
            for mode, valeur in sorted(reglements.items(), key=lambda item: -item[1]["total"])
        ],
        "par_produit": [
            {
                "sku": row["sku"],
                "nom": row["product_name"],
                "total": _argent(row["total"]),
                "unites": _parts(row["unites"]),
            }
            for row in par_produit[:30]
        ],
        "produit_le_plus_vendu": _tete(par_produit, 0),
        "produit_le_moins_vendu": _tete(par_produit, -1) if len(par_produit) > 1 else None,
        "retours": {"montant": _argent(retours_total), "nombre": retours_nombre},
    }


def _tete(par_produit, index):
    if not par_produit:
        return None
    row = par_produit[index]
    return {
        "sku": row["sku"],
        "nom": row["product_name"],
        "unites": _parts(row["unites"]),
        "total": _argent(row["total"]),
    }


def _couts_aux_ventes(branch_ids, t0, t1, conv: _Convertisseur):
    """Ce qu'ont coûté les marchandises effectivement vendues sur la période (le CMV direct)."""
    meta = {
        row["id"]: (
            _devise_operation(
                row["currency_id"], row["branch__currency_id"], row["branch__company__base_currency_id"]
            ),
            row["occurred_at"],
        )
        for row in _requete_ventes(branch_ids, t0, t1).values(
            "id",
            "occurred_at",
            "currency_id",
            "branch__currency_id",
            "branch__company__base_currency_id",
        )
    }
    total = Decimal("0")
    for row in SaleLine.objects.filter(sale_id__in=list(meta)).values("sale_id", "quantity", "unit_cost"):
        cid, moment = meta[row["sale_id"]]
        cout = Decimal(row["quantity"] or 0) * Decimal(row["unit_cost"] or 0)
        total += cout * conv.taux(cid, moment)
    return quantize_money(total)


def _achats_valorises(branch_ids, t0, t1):
    """Valeur d'entrée des marchandises reçues, lue dans le grand livre (remise fournisseur déduite)."""
    return quantize_money(
        StockMovement.objects.filter(
            branch_id__in=branch_ids,
            created_at__gte=t0,
            created_at__lte=t1,
            movement_type=MovementType.PURCHASE_IN,
        ).aggregate(
            v=Coalesce(
                Sum(ExpressionWrapper(F("quantity") * F("unit_cost"), output_field=DEUX_PLACES)),
                Decimal("0"),
            )
        )["v"]
    )


def _autres_entrees(branch_ids, t0, t1):
    """Valeur nette de tout ce qui remplit ou vide l'étagère en dehors des achats et des ventes.

    La formule « stock du début + achats − stock de la fin » ne vaut que si tout ce qui entre au rayon
    y figure. Un commerçant qui ouvre sa boutique saisit son stock de départ sans avoir rien commandé :
    tenues hors du compte, ces entrées donnent un stock final supérieur au stock cumulé, donc un coût des
    marchandises **négatif** et une marge de 500 % que le rapport imprimerait quand même.

    Restent donc les entrées sans bon d'achat (stock initial, gain d'inventaire, transfert reçu) et les
    sorties qui ne sont pas des ventes (transfert expédié, retour fournisseur, casse, consommation
    interne, ajustement), signées comme dans le grand livre. Les trois mouvements de la famille de la
    caisse — vente, annulation de vente, retour client — en sont exclus : ils se neutralisent déjà du
    côté du coût direct des lignes de vente, et compter le retour client comme une entrée rendrait deux
    fois la même marchandise.
    """
    rows = (
        StockMovement.objects.filter(
            branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1
        )
        .exclude(movement_type__in=CAISSE)
        .values("movement_type")
        .annotate(
            valeur=Coalesce(
                Sum(ExpressionWrapper(F("quantity") * F("unit_cost"), output_field=DEUX_PLACES)),
                Decimal("0"),
            )
        )
    )
    autres = sum(
        (Decimal(row["valeur"] or 0) for row in rows if row["movement_type"] != MovementType.PURCHASE_IN),
        Decimal("0"),
    )
    return quantize_money(autres)


def _section_achats(branch_ids, t0, t1):
    receptions = (
        GoodsReceipt.objects.filter(
            order__branch_id__in=branch_ids, received_at__gte=t0, received_at__lte=t1
        )
        .exclude(order__status=PurchaseOrder.Status.CANCELLED)
        .select_related("order__supplier")
        .annotate(
            valeur=Coalesce(
                Sum(
                    ExpressionWrapper(
                        F("lines__quantity") * F("lines__order_line__unit_cost"),
                        output_field=DEUX_PLACES,
                    )
                ),
                Decimal("0"),
            )
        )
    )
    par_fournisseur = {}
    for reception in receptions:
        clef = reception.order.supplier.name
        bucket = par_fournisseur.setdefault(clef, {"total": Decimal("0"), "bons": 0})
        bucket["total"] += Decimal(reception.valeur or 0)
        bucket["bons"] += 1
    commandes = PurchaseOrder.objects.filter(
        branch_id__in=branch_ids, order_date__gte=t0.date(), order_date__lte=t1.date()
    ).exclude(status=PurchaseOrder.Status.CANCELLED)
    return {
        "marchandises": _argent(_achats_valorises(branch_ids, t0, t1)),
        "autres_entrees": _argent(_autres_entrees(branch_ids, t0, t1)),
        "receptions": receptions.count(),
        "factures": receptions.values("reference").distinct().count(),
        "commandes": commandes.count(),
        "par_fournisseur": [
            {"fournisseur": clef, "total": _argent(valeur["total"]), "receptions": valeur["bons"]}
            for clef, valeur in sorted(par_fournisseur.items(), key=lambda item: -item[1]["total"])
        ],
    }


def _valeur_stock(branch_ids, a_moment, *, strict=False):
    """Quantité et valeur du stock d'un périmètre à une date donnée, reconstituées par le grand livre.

    « balance_after » ne renseigne que le dernier mouvement de chaque (branche, variante) : la
    quantité au moment choisi s'obtient donc par somme signée des mouvements antérieurs, et le
    coût retenu est celui du tout dernier mouvement antérieur — la valeur de marchandise telle
    qu'elle était inscrite dans les livres à cette date, pas le prix de la fiche produit d'aujourd'hui.
    Avec ``strict=True``, les mouvements posés exactement à l'instant choisi restent au jour qui
    commence : c'est l'ouverture du rapport journalier.
    """
    filtre = {"created_at__lt": a_moment} if strict else {"created_at__lte": a_moment}
    presence = (
        StockMovement.objects.filter(branch_id__in=branch_ids, **filtre)
        .order_by()
        .values("variant_id", "branch_id")
        .annotate(quantite=Sum("quantity"), dernier_id=Max("id"))
    )
    ids_derniers = [row["dernier_id"] for row in presence]
    couts = {
        row["id"]: Decimal(row["unit_cost"] or 0)
        for row in StockMovement.objects.filter(id__in=ids_derniers).values("id", "unit_cost")
    }
    quantite = Decimal("0")
    valeur = Decimal("0")
    lignes = {}
    negatifs = []
    for row in presence:
        q = Decimal(row["quantite"] or 0)
        if q == 0:
            continue
        cout = couts.get(row["dernier_id"], Decimal("0"))
        # Un stock négatif (ajustement, écart) reste une dette : il doit réduire la valeur de
        # clôture ET être signalé clairement dans le rapport, jamais masqué.
        valeur += q * cout
        quantite += q
        lignes[row["variant_id"]] = lignes.get(row["variant_id"], Decimal("0")) + q
        if q < 0:
            negatifs.append(
                {
                    "branch_id": row["branch_id"],
                    "variant_id": row["variant_id"],
                    "quantite": q,
                    "valeur_cout": quantize_money(q * cout),
                }
            )
    return {
        "valeur": _argent(valeur),
        "unites": _parts(quantite),
        "references": len(lignes),
        "par_variant": lignes,
        "negatifs": negatifs,
    }


def _negatifs_payload(negatifs):
    """Liste lisible des références en stock négatif à la clôture, avec leur valeur au coût."""
    if not negatifs:
        return {"negatifs": [], "negatifs_nombre": 0, "negatifs_valeur": "0.00"}
    from branches.models import Branch
    from products.models import ProductVariant

    branches = Branch.objects.in_bulk({item["branch_id"] for item in negatifs if item["branch_id"]})
    variants = ProductVariant.objects.select_related("product").in_bulk(
        {item["variant_id"] for item in negatifs if item["variant_id"]}
    )
    rows = []
    total = Decimal("0")
    for item in negatifs:
        variant = variants.get(item["variant_id"])
        branch = branches.get(item["branch_id"])
        total += item["valeur_cout"]
        rows.append(
            {
                "variant": item["variant_id"],
                "branche_id": item["branch_id"],
                "sku": variant.sku if variant is not None else "",
                "nom": variant.product.name if variant is not None else "Référence inconnue",
                "variante": (variant.name if variant is not None else "") or "",
                "branche": branch.name if branch is not None else "",
                "quantite": _parts(item["quantite"]),
                "valeur_cout": _argent(item["valeur_cout"]),
            }
        )
    rows.sort(key=lambda row: (row["nom"].lower(), row["branche"], row["sku"]))
    return {
        "negatifs": rows[:100],
        "negatifs_nombre": len(rows),
        "negatifs_valeur": _argent(total),
    }


def _valeur_vente_stock(par_variant, conv: _Convertisseur, moment) -> Decimal:
    """Valeur du stock au prix de vente catalogue, dans la devise de référence du rapport.

    Le grand livre garde le coût d'achat ; cette valorisation ajoute la lecture commerçante
    (prix de vente = coût + marge potentielle) pour que le rapport journalier ne se lise pas
    comme une perte de trésorerie quand seul le coût est affiché.
    """
    from products.models import ProductVariant

    ids = [int(variant_id) for variant_id, qty in par_variant.items() if Decimal(qty or 0) != 0]
    if not ids:
        return Decimal("0")
    rows = ProductVariant.objects.filter(id__in=ids).values(
        "id", "price", "currency_id", "product__currency_id"
    )
    total = Decimal("0")
    for row in rows:
        quantite = Decimal(par_variant.get(row["id"], 0) or 0)
        if quantite == 0:
            continue
        cid = row["currency_id"] or row["product__currency_id"]
        total += conv.convertir(Decimal(row["price"] or 0) * quantite, cid, moment)
    return quantize_money(total)


def _section_inventaire(branch_ids, t0, t1, fuseau):
    debut = _valeur_stock(branch_ids, t0)
    fin = _valeur_stock(branch_ids, t1)
    par_nature = (
        StockMovement.objects.filter(created_at__gte=t0, created_at__lte=t1, branch_id__in=branch_ids)
        .order_by()
        .values("movement_type")
        .annotate(
            quantite=Sum("quantity"),
            valeur=Coalesce(
                Sum(ExpressionWrapper(F("quantity") * F("unit_cost"), output_field=DEUX_PLACES)),
                Decimal("0"),
            ),
        )
        .order_by("-valeur")
    )
    entree = Decimal("0")
    sortie = Decimal("0")
    natures = []
    for row in par_nature:
        valeur = Decimal(row["valeur"] or 0)
        if valeur > 0:
            entree += valeur
        else:
            sortie -= valeur
        natures.append(
            {
                "nature": MovementType(row["movement_type"]).label,
                "code": row["movement_type"],
                "quantite": _parts(row["quantite"]),
                "valeur": _argent(valeur),
            }
        )
    ecarts = sum(
        (abs(Decimal(row["valeur"] or 0)) for row in par_nature if row["movement_type"] in ECARTS),
        Decimal("0"),
    )
    pertes = sum(
        (abs(Decimal(row["valeur"] or 0)) for row in par_nature if row["movement_type"] in PERTES),
        Decimal("0"),
    )
    return {
        "stock_initial": debut["valeur"],
        "stock_final": fin["valeur"],
        "entrees": _argent(entree),
        "sorties": _argent(sortie),
        "unites_initiales": debut["unites"],
        "unites_finale": fin["unites"],
        "references_initiales": debut["references"],
        "references_finales": fin["references"],
        "ecarts_inventaire": _argent(ecarts),
        "pertes_constatees": _argent(pertes),
        "par_nature": natures,
        "stocks_actuels": _etats_de_stock(branch_ids, t1, fuseau),
        **_negatifs_payload(fin.get("negatifs") or []),
    }


def _etats_de_stock(branch_ids, t1, fuseau):
    """Ruptures, dormants et faible rotation : ce qui dort et ce qui manque à la fin de la période."""
    etats = Stock.objects.filter(branch_id__in=branch_ids).select_related(
        "variant", "variant__product", "branch"
    )
    vendu_recent = set(
        SaleLine.objects.filter(
            sale__occurred_at__gte=t1 - timedelta(days=45), sale__branch_id__in=branch_ids
        ).values_list("variant_id", flat=True)
    )
    cadence = {
        row["variant_id"]: Decimal(row["unites"] or 0) / Decimal("30")
        for row in SaleLine.objects.filter(
            sale__occurred_at__gte=t1 - timedelta(days=30), sale__branch_id__in=branch_ids
        )
        .values("variant_id")
        .annotate(unites=Sum("quantity"))
    }
    rupture, dormant, faible = [], [], []
    for etat in etats:
        infos = {
            "sku": etat.variant.sku,
            "nom": etat.variant.product.name,
            "variante": etat.variant.name,
            "branche": etat.branch.name,
            "quantite": _parts(etat.quantity),
            "disponible": _parts(etat.available),
            "valeur": _argent(etat.quantity * etat.variant.cost),
        }
        if etat.quantity <= 0:
            rupture.append(infos)
        elif etat.variant_id not in vendu_recent:
            dormant.append(infos)
        else:
            rythme = cadence.get(etat.variant_id, Decimal("0"))
            if rythme > 0 and etat.quantity / rythme > Decimal("90"):
                faible.append({**infos, "jours_de_couverture": int(etat.quantity / rythme)})
    return {
        "rupture": sorted(rupture, key=lambda item: item["nom"])[:40],
        "dormants": sorted(dormant, key=lambda item: item["nom"])[:40],
        "faible_rotation": sorted(faible, key=lambda item: -item["jours_de_couverture"])[:40],
    }


def _section_depenses(branch_ids, t0, t1, conv: _Convertisseur):
    depenses = Expense.objects.filter(branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1)
    lignes = []
    for depense in depenses.values(
        "category",
        "label",
        "amount",
        "created_at",
        "branch__currency_id",
        "branch__company__base_currency_id",
    ):
        cid = _devise_operation(None, depense["branch__currency_id"], depense["branch__company__base_currency_id"])
        lignes.append(
            {**depense, "montant_reference": conv.convertir(depense["amount"], cid, depense["created_at"])}
        )
    totaux = {}
    for depense in lignes:
        clef, libelle_famille = famille_de_depense(depense["category"], depense["label"])
        bucket = totaux.setdefault(clef, {"libelle": libelle_famille, "total": Decimal("0"), "nombre": 0})
        bucket["total"] += depense["montant_reference"]
        bucket["nombre"] += 1
    rangees = sorted(totaux.items(), key=lambda item: -item[1]["total"])
    return {
        "total": _argent(sum((d["montant_reference"] for d in lignes), Decimal("0"))),
        "nombre": len(lignes),
        "par_famille": [
            {"code": clef, "libelle": valeur["libelle"], "total": _argent(valeur["total"]), "nombre": valeur["nombre"]}
            for clef, valeur in rangees
        ],
        "detail": [
            {
                "date": timezone.localtime(depense["created_at"]).strftime("%d/%m/%Y"),
                "libelle": depense["label"],
                "famille": famille_de_depense(depense["category"], depense["label"])[1],
                "montant": _argent(depense["montant_reference"]),
            }
            for depense in sorted(lignes, key=lambda d: d["created_at"], reverse=True)[:60]
        ],
    }


def _resultat(ventes, achats, inventaire, depenses, ajustement_annulations=Decimal("0")):
    """Le compte de résultat, tel que l'établit un gérant de supermarché."""
    ventes_brutes = Decimal(ventes["total"])
    retours = Decimal((ventes.get("retours") or {}).get("montant") or 0)
    chiffre = quantize_money(ventes_brutes - retours)
    stock_initial = Decimal(inventaire["stock_initial"])
    stock_final = Decimal(inventaire["stock_final"])
    cout_direct = Decimal(ventes["cout_direct"])
    marchandises = Decimal(achats["marchandises"])
    autres = Decimal(achats["autres_entrees"])
    entrees = quantize_money(marchandises + autres)
    cmv = quantize_money(stock_initial + entrees - stock_final + Decimal(ajustement_annulations or 0))
    benefice_brut = quantize_money(chiffre - cmv)
    charges = Decimal(depenses["total"])
    benefice_net = quantize_money(benefice_brut - charges)
    return {
        "chiffre_affaires": _argent(chiffre),
        "ventes_brutes": _argent(ventes_brutes),
        "retours_deduits": _argent(retours),
        "stock_initial": _argent(stock_initial),
        "achats": _argent(marchandises),
        "autres_entrees": _argent(autres),
        "entrees_de_marchandise": _argent(entrees),
        "stock_final": _argent(stock_final),
        "cout_marchandises_vendues": _argent(cmv),
        "cout_direct_des_ventes": _argent(cout_direct),
        "ecart_cout": _argent(cmv - cout_direct),
        "benefice_brut": _argent(benefice_brut),
        "marge_brute": _pourcent(benefice_brut, chiffre),
        "taux_de_marque": _pourcent(cmv, chiffre),
        "depenses_exploitation": _argent(charges),
        "benefice_net": _argent(benefice_net),
        "marge_nette": _pourcent(benefice_net, chiffre),
        "situation": "benefice" if benefice_net > 0 else ("perte" if benefice_net < 0 else "equilibre"),
    }


def _phrases(ventes, resultat, inventaire, comparaison):
    """L'analyse automatique : des phrases que le gérant peut recopier dans son carnet."""
    notes = [
        "Chiffre d’affaires de {} sur {} jour(s) d’activité.".format(
            lisible(resultat["chiffre_affaires"]), ventes["jours_actifs"] or 1
        ),
        "Coût des marchandises vendues : {} (écart de {} avec le coût direct des lignes de vente).".format(
            lisible(resultat["cout_marchandises_vendues"]), lisible(resultat["ecart_cout"])
        ),
        "Bénéfice brut de {}, soit une marge brute de {} %.".format(
            lisible(resultat["benefice_brut"]), lisible(resultat["marge_brute"])
        ),
    ]
    if Decimal(resultat["benefice_net"]) >= 0:
        notes.append(
            "Dépenses d’exploitation de {} : le commerce a réalisé un bénéfice net de {}.".format(
                lisible(resultat["depenses_exploitation"]), lisible(resultat["benefice_net"])
            )
        )
    else:
        notes.append(
            "Dépenses d’exploitation de {} : le commerce a travaillé à perte de {}.".format(
                lisible(resultat["depenses_exploitation"]), lisible(-Decimal(resultat["benefice_net"]))
            )
        )
    for clef, libelle in (("ventes", "ventes"), ("achats", "achats"), ("depenses", "dépenses")):
        ligne = comparaison.get(clef)
        if ligne and ligne["evolution"]:
            mouvement = Decimal(ligne["evolution"])
            verbe = "augmenté" if mouvement > 0 else "baissé"
            notes.append(
                f"Les {libelle} ont {verbe} de {lisible(abs(mouvement))} % par rapport à la période précédente."
            )
    stock_ligne = comparaison.get("stock_final")
    if stock_ligne and stock_ligne["evolution"]:
        mouvement = Decimal(stock_ligne["evolution"])
        verbe = "augmenté" if mouvement > 0 else "diminué"
        notes.append(
            f"La valeur du stock a {verbe} de {lisible(abs(mouvement))} % par rapport à la période précédente."
        )
    stocks = inventaire["stocks_actuels"]
    if stocks["rupture"]:
        notes.append(f"{len(stocks['rupture'])} référence(s) sont en rupture de stock.")
    if int(inventaire.get("negatifs_nombre") or 0) > 0:
        notes.append(
            "ALERTE stock négatif : {} référence(s) pour une valeur au coût de {} — "
            "régularisez par une entrée ou un inventaire.".format(
                inventaire["negatifs_nombre"], lisible(inventaire["negatifs_valeur"])
            )
        )
    if stocks["dormants"]:
        notes.append(
            f"{len(stocks['dormants'])} référence(s) dorment : aucune vente depuis 45 jours."
        )
    if inventaire["ecarts_inventaire"] != zero():
        notes.append(
            f"Les écarts d’inventaire portent sur {lisible(inventaire['ecarts_inventaire'])} : "
            "à contrôler (casse, vol, saisie)."
        )
    if inventaire["pertes_constatees"] != zero():
        notes.append(f"Pertes constatées sur la période : {lisible(inventaire['pertes_constatees'])}.")
    if ventes["credit_accorde"] != zero():
        notes.append(f"Crédit client accordé sur la période : {lisible(ventes['credit_accorde'])}.")
    if ventes["jour_record"]:
        notes.append(
            "La meilleure journée reste le {} avec {}.".format(
                jour_lisible(ventes["jour_record"]["date"]), lisible(ventes["jour_record"]["total"])
            )
        )
    return notes


def rapport(branch_ids, debut, fin):
    """Rapport complet d'une période inclusive, calculé sur le périmètre de branches donné.

    Tous les montants sont consolidés dans la devise de référence (devise de base de l'entreprise) :
    chaque vente, ligne, règlement, retour et dépense est converti au taux du jour de l'opération
    dans le fuseau du magasin.
    """
    branch_ids = list(branch_ids)
    _controler_periode(debut, fin)
    fuseau = _fuseau(branch_ids)
    reference = _devise_reference(branch_ids)
    conv = _Convertisseur(reference, fuseau)
    t0, t1 = bornes(debut, fin, fuseau)
    ventes = _section_ventes(branch_ids, t0, t1, fuseau, conv)
    ventes["cout_direct"] = _argent(_couts_aux_ventes(branch_ids, t0, t1, conv))
    achats = _section_achats(branch_ids, t0, t1)
    inventaire = _section_inventaire(branch_ids, t0, t1, fuseau)
    depenses = _section_depenses(branch_ids, t0, t1, conv)
    compte = _resultat(
        ventes, achats, inventaire, depenses,
        ajustement_annulations=_ajustement_annulations(branch_ids, t0, t1),
    )
    analyse_produits = _produits(branch_ids, t0, t1, ventes, inventaire, conv)

    duree = (fin - debut).days + 1
    precedent_fin = debut - timedelta(days=1)
    precedent_debut = precedent_fin - timedelta(days=duree - 1)
    comparaison = _comparaison(
        branch_ids, fuseau, compte, ventes, achats, inventaire, depenses, precedent_debut, precedent_fin, conv
    )
    return {
        "perimetre": {"branches": branch_ids, "fuseau": fuseau},
        "devise_reference": (
            {"code": reference.code, "symbol": reference.symbol, "nom": reference.name}
            if reference is not None
            else None
        ),
        "periode": {"debut": debut.isoformat(), "fin": fin.isoformat(), "jours": duree},
        "genere_le": timezone.localtime().isoformat(),
        "ventes": ventes,
        "achats": achats,
        "inventaire": inventaire,
        "depenses": depenses,
        "resultat": compte,
        "produits": analyse_produits,
        "comparaison": comparaison,
        "analyse": _phrases(ventes, compte, inventaire, comparaison),
    }


def _phrases_jour(jour, ventes, resultat, stock, depenses, fin=None):
    """Le résumé de la journée (ou de la période) en phrases, dans l'écriture Excel des rapports."""
    fin = fin or jour
    if fin == jour:
        moment_lisible = f"le {jour_lisible(jour.isoformat())}"
        debut_phrase = "du début de la journée"
        fin_phrase = "en fin de journée"
    else:
        moment_lisible = f"du {jour_lisible(jour.isoformat())} au {jour_lisible(fin.isoformat())}"
        debut_phrase = "au début de la période"
        fin_phrase = "en fin de période"
    if Decimal(ventes["total"]) == 0:
        notes = [f"Aucune vente à la caisse {moment_lisible}."]
    else:
        notes = [
            "Ventes à la caisse {} : {} pour {} ticket(s).".format(
                moment_lisible, lisible(ventes["total"]), ventes["transactions"]
            ),
            "Bénéfice brut de {}, soit une marge brute de {} %.".format(
                lisible(resultat["benefice_brut"]), lisible(resultat["marge_brute"])
            ),
        ]
    notes.append(
        "Stock au prix de vente : {} {} (coût {} + marge potentielle {}), "
        "{} restant {} (coût {} + marge potentielle {}).".format(
            lisible(stock["valeur_vente_ouverture"]),
            debut_phrase,
            lisible(stock["valeur_ouverture"]),
            lisible(stock["marge_potentielle_ouverture"]),
            lisible(stock["valeur_vente_cloture"]),
            fin_phrase,
            lisible(stock["valeur_cloture"]),
            lisible(stock["marge_potentielle_cloture"]),
        )
    )
    if int(stock.get("negatifs_nombre") or 0) > 0:
        notes.append(
            "ALERTE stock négatif : {} référence(s) pour une valeur au coût de {} — "
            "régularisez par une entrée ou un inventaire.".format(
                stock["negatifs_nombre"], lisible(stock["negatifs_valeur"])
            )
        )
    if Decimal(depenses["total"]) != 0:
        notes.append(
            "Dépenses : {} ; bénéfice net de {}.".format(
                lisible(depenses["total"]), lisible(resultat["benefice_net"])
            )
        )
    if Decimal(resultat["ecart_cout"]) != 0:
        notes.append(
            "Contrôle du coût : écart de {} entre le carnet de stock et les lignes de vente.".format(
                lisible(resultat["ecart_cout"])
            )
        )
    return notes


def rapport_journalier(branch_ids, jour, fin=None):
    """Le tableau du gérant pour une journée ou une période : stock du début, ventes de la caisse,
    stock restant, bénéfice et vendeurs.

    Sans ``fin``, la période est la seule journée ``jour``. Avec ``fin``, toutes les ventes,
    entrées, retours et dépenses entre les deux dates incluses sont agrégés ; le stock
    d'ouverture est celui du début et le stock de clôture celui de la fin. Les ventes retenues
    sont celles encaissées à la caisse (``occurred_at`` dans le fuseau du magasin), hors tickets
    annulés.
    """
    fin = fin or jour
    _controler_periode(jour, fin)
    branch_ids = list(branch_ids)
    fuseau = _fuseau(branch_ids)
    reference = _devise_reference(branch_ids)
    conv = _Convertisseur(reference, fuseau)
    t0, t1 = bornes(jour, fin, fuseau)

    ouverture = _valeur_stock(branch_ids, t0, strict=True)
    cloture = _valeur_stock(branch_ids, t1)
    vente_ouverture = _valeur_vente_stock(ouverture["par_variant"], conv, t0)
    vente_cloture = _valeur_vente_stock(cloture["par_variant"], conv, t1)
    cout_ouverture = Decimal(ouverture["valeur"])
    cout_cloture = Decimal(cloture["valeur"])
    marge_ouverture = quantize_money(vente_ouverture - cout_ouverture)
    marge_cloture = quantize_money(vente_cloture - cout_cloture)
    achats = _achats_valorises(branch_ids, t0, t1)
    autres = _autres_entrees(branch_ids, t0, t1)
    entrees = quantize_money(achats + autres)
    cmv = quantize_money(
        cout_ouverture + entrees - cout_cloture
        + _ajustement_annulations(branch_ids, t0, t1)
    )

    zone = ZoneInfo(fuseau)
    ventes_qs = _requete_ventes(branch_ids, t0, t1)
    sale_rows = list(
        ventes_qs.values(
            "id",
            "number",
            "occurred_at",
            "currency_id",
            "branch__currency_id",
            "branch__company__base_currency_id",
            "grand_total",
            "paid_total",
            "credit_amount",
            "discount_total",
            "tax_total",
            "cashier__full_name",
        )
    )
    meta: dict[int, tuple[str, Decimal, datetime]] = {}
    caissiers: dict[str, dict] = {}
    tickets_par_vente: dict[int, dict] = {}
    total = Decimal("0")
    encaisse = Decimal("0")
    credit = Decimal("0")
    remises = Decimal("0")
    taxes = Decimal("0")
    for row in sale_rows:
        cid = _devise_operation(
            row["currency_id"], row["branch__currency_id"], row["branch__company__base_currency_id"]
        )
        moment = row["occurred_at"]
        rate = conv.taux(cid, moment)
        nom = row["cashier__full_name"] or "—"
        meta[row["id"]] = (nom, rate, moment)
        grand = Decimal(row["grand_total"] or 0) * rate
        total += grand
        encaisse += Decimal(row["paid_total"] or 0) * rate
        credit += Decimal(row["credit_amount"] or 0) * rate
        remises += Decimal(row["discount_total"] or 0) * rate
        taxes += Decimal(row["tax_total"] or 0) * rate
        caissier = caissiers.setdefault(nom, {"total": Decimal("0"), "cout": Decimal("0"), "tickets": 0})
        caissier["total"] += grand
        caissier["tickets"] += 1
        tickets_par_vente[row["id"]] = {
            "numero": row["number"],
            "heure": timezone.localtime(moment, zone).strftime("%H:%M"),
            "caissier": nom,
            "total": grand,
            "cout": Decimal("0"),
            "_moment": moment,
        }

    cout_direct = Decimal("0")
    produits: dict[tuple[str, str], dict] = {}
    lignes = SaleLine.objects.filter(sale_id__in=list(meta)).values(
        "sale_id", "sku", "product_name", "quantity", "unit_cost", "line_total"
    )
    for row in lignes:
        nom, rate, _ = meta[row["sale_id"]]
        cout = Decimal(row["quantity"] or 0) * Decimal(row["unit_cost"] or 0) * rate
        montant = Decimal(row["line_total"] or 0) * rate
        unites = Decimal(row["quantity"] or 0)
        cout_direct += cout
        caissiers[nom]["cout"] += cout
        tickets_par_vente[row["sale_id"]]["cout"] += cout
        clef = (row["sku"], row["product_name"])
        produit = produits.setdefault(
            clef,
            {
                "sku": row["sku"],
                "nom": row["product_name"],
                "unites": Decimal("0"),
                "total": Decimal("0"),
                "cout": Decimal("0"),
            },
        )
        produit["unites"] += unites
        produit["total"] += montant
        produit["cout"] += cout

    retours_total = Decimal("0")
    retours_nombre = 0
    for retour in Return.objects.filter(
        branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1
    ).select_related("sale__currency", "sale__branch__currency", "sale__branch__company__base_currency"):
        cid = _devise_operation(
            retour.sale.currency_id,
            retour.sale.branch.currency_id,
            retour.sale.branch.company.base_currency_id,
        )
        retours_total += conv.convertir(retour.refund_amount, cid, retour.created_at)
        retours_nombre += 1

    depenses_total = Decimal("0")
    depenses_nombre = 0
    for row in Expense.objects.filter(
        branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1
    ).values("amount", "created_at", "branch__currency_id", "branch__company__base_currency_id"):
        cid = _devise_operation(None, row["branch__currency_id"], row["branch__company__base_currency_id"])
        depenses_total += conv.convertir(row["amount"], cid, row["created_at"])
        depenses_nombre += 1
    depenses_total = quantize_money(depenses_total)

    chiffre_affaires_net = quantize_money(total - retours_total)
    benefice_brut = quantize_money(chiffre_affaires_net - cmv)
    benefice_net = quantize_money(benefice_brut - depenses_total)
    resultat = {
        "chiffre_affaires": _argent(chiffre_affaires_net),
        "ventes_brutes": _argent(total),
        "retours_deduits": _argent(retours_total),
        "stock_initial": ouverture["valeur"],
        "stock_initial_vente": _argent(vente_ouverture),
        "marge_potentielle_initiale": _argent(marge_ouverture),
        "achats": _argent(achats),
        "autres_entrees": _argent(autres),
        "entrees_de_marchandise": _argent(entrees),
        "stock_final": cloture["valeur"],
        "stock_final_vente": _argent(vente_cloture),
        "marge_potentielle_finale": _argent(marge_cloture),
        "cout_marchandises_vendues": _argent(cmv),
        "cout_direct_des_ventes": _argent(cout_direct),
        "ecart_cout": _argent(cmv - cout_direct),
        "benefice_brut": _argent(benefice_brut),
        "marge_brute": _pourcent(benefice_brut, chiffre_affaires_net),
        "taux_de_marque": _pourcent(cmv, chiffre_affaires_net),
        "depenses_exploitation": _argent(depenses_total),
        "benefice_net": _argent(benefice_net),
        "marge_nette": _pourcent(benefice_net, chiffre_affaires_net),
        "situation": "benefice" if benefice_net > 0 else ("perte" if benefice_net < 0 else "equilibre"),
    }
    stock = {
        "valeur_ouverture": ouverture["valeur"],
        "valeur_cloture": cloture["valeur"],
        "valeur_vente_ouverture": _argent(vente_ouverture),
        "valeur_vente_cloture": _argent(vente_cloture),
        "marge_potentielle_ouverture": _argent(marge_ouverture),
        "marge_potentielle_cloture": _argent(marge_cloture),
        "unites_ouverture": ouverture["unites"],
        "unites_cloture": cloture["unites"],
        "references_ouverture": ouverture["references"],
        "references_cloture": cloture["references"],
        "achats": _argent(achats),
        "autres_entrees": _argent(autres),
        "entrees": _argent(entrees),
        **_negatifs_payload(cloture.get("negatifs") or []),
    }
    par_caissier = []
    for nom, valeur in sorted(caissiers.items(), key=lambda item: -item[1]["total"]):
        benefice = valeur["total"] - valeur["cout"]
        par_caissier.append(
            {
                "nom": nom,
                "tickets": valeur["tickets"],
                "total": _argent(valeur["total"]),
                "cout": _argent(valeur["cout"]),
                "benefice": _argent(benefice),
                "marge": _pourcent(benefice, valeur["total"]),
            }
        )
    par_produit = []
    for row in sorted(produits.values(), key=lambda item: -item["total"])[:50]:
        benefice = row["total"] - row["cout"]
        par_produit.append(
            {
                "sku": row["sku"],
                "nom": row["nom"],
                "unites": _parts(row["unites"]),
                "total": _argent(row["total"]),
                "cout": _argent(row["cout"]),
                "benefice": _argent(benefice),
                "marge": _pourcent(benefice, row["total"]),
            }
        )
    tickets = []
    for row in sorted(tickets_par_vente.values(), key=lambda item: item["_moment"]):
        tickets.append(
            {
                "numero": row["numero"],
                "heure": row["heure"],
                "caissier": row["caissier"],
                "total": _argent(row["total"]),
                "cout": _argent(row["cout"]),
                "benefice": _argent(row["total"] - row["cout"]),
            }
        )
    ventes = {
        "total": _argent(total),
        "transactions": len(sale_rows),
        "encaisse": _argent(encaisse),
        "credit_accorde": _argent(credit),
        "remises": _argent(remises),
        "taxe": _argent(taxes),
        "cout_direct": _argent(cout_direct),
        "par_caissier": par_caissier,
        "par_produit": par_produit,
        "tickets": tickets,
        "retours": {"montant": _argent(retours_total), "nombre": retours_nombre},
    }
    depenses = {"total": _argent(depenses_total), "nombre": depenses_nombre}
    return {
        "perimetre": {"branches": branch_ids, "fuseau": fuseau},
        "devise_reference": (
            {"code": reference.code, "symbol": reference.symbol, "nom": reference.name}
            if reference is not None
            else None
        ),
        "periode": {"debut": jour.isoformat(), "fin": fin.isoformat(), "jours": (fin - jour).days + 1},
        "genere_le": timezone.localtime().isoformat(),
        "stock": stock,
        "ventes": ventes,
        "depenses": depenses,
        "resultat": resultat,
        "analyse": _phrases_jour(jour, ventes, resultat, stock, depenses, fin=fin),
    }


def _produits(branch_ids, t0, t1, ventes, inventaire, conv: _Convertisseur):
    """Les produits qui méritent une décision : forte marge, pertes valorisées, et les alertes de stock."""
    agrégats: dict[tuple[str, str], dict] = {}
    lignes = SaleLine.objects.filter(sale__in=_requete_ventes(branch_ids, t0, t1)).values(
        "sku",
        "product_name",
        "quantity",
        "unit_cost",
        "line_total",
        "sale__occurred_at",
        "sale__currency_id",
        "sale__branch__currency_id",
        "sale__branch__company__base_currency_id",
    )
    for row in lignes:
        cid = _devise_operation(
            row["sale__currency_id"],
            row["sale__branch__currency_id"],
            row["sale__branch__company__base_currency_id"],
        )
        rate = conv.taux(cid, row["sale__occurred_at"])
        bucket = agrégats.setdefault(
            (row["sku"], row["product_name"]),
            {"sku": row["sku"], "product_name": row["product_name"], "ventes": Decimal("0"), "cout": Decimal("0"), "unites": Decimal("0")},
        )
        bucket["ventes"] += Decimal(row["line_total"] or 0) * rate
        bucket["cout"] += Decimal(row["quantity"] or 0) * Decimal(row["unit_cost"] or 0) * rate
        bucket["unites"] += Decimal(row["quantity"] or 0)
    forte_marge = []
    for row in agrégats.values():
        total = row["ventes"]
        cout = row["cout"]
        if total <= 0 or cout <= 0:
            continue
        marge = (total - cout) * 100 / total
        if marge >= 10:
            forte_marge.append(
                {
                    "sku": row["sku"],
                    "nom": row["product_name"],
                    "unites": _parts(row["unites"]),
                    "total": _argent(total),
                    "benefice": _argent(total - cout),
                    "marge": str(marge.quantize(Decimal("0.01"))),
                }
            )
    forte_marge.sort(key=lambda item: Decimal(item["marge"]), reverse=True)
    stocks = inventaire["stocks_actuels"]
    return {
        "forte_marge": forte_marge[:20],
        "rupture": stocks["rupture"],
        "dormants": stocks["dormants"],
        "faible_rotation": stocks["faible_rotation"],
    }


def _comparaison(
    branch_ids, fuseau, compte, ventes, achats, inventaire, depenses, precedent_debut, precedent_fin, conv: _Convertisseur
):
    """Mêmes agrégats sur la période d'avant, pour que le gérant voie le sens de l'histoire."""
    p0, p1 = bornes(precedent_debut, precedent_fin, fuseau)
    ventes_p_total = Decimal("0")
    ventes_p_count = 0
    for row in _requete_ventes(branch_ids, p0, p1).values(
        "occurred_at",
        "currency_id",
        "branch__currency_id",
        "branch__company__base_currency_id",
        "grand_total",
    ):
        cid = _devise_operation(
            row["currency_id"], row["branch__currency_id"], row["branch__company__base_currency_id"]
        )
        ventes_p_total += Decimal(row["grand_total"] or 0) * conv.taux(cid, row["occurred_at"])
        ventes_p_count += 1
    retours_p = Decimal("0")
    for retour in Return.objects.filter(
        branch_id__in=branch_ids, created_at__gte=p0, created_at__lte=p1
    ).select_related("sale__currency", "sale__branch__currency", "sale__branch__company__base_currency"):
        cid = _devise_operation(
            retour.sale.currency_id,
            retour.sale.branch.currency_id,
            retour.sale.branch.company.base_currency_id,
        )
        retours_p += conv.convertir(retour.refund_amount, cid, retour.created_at)
    ventes_p_net = quantize_money(ventes_p_total - retours_p)
    achats_p = _achats_valorises(branch_ids, p0, p1)
    depenses_p = Decimal("0")
    for row in Expense.objects.filter(
        branch_id__in=branch_ids, created_at__gte=p0, created_at__lte=p1
    ).values("amount", "created_at", "branch__currency_id", "branch__company__base_currency_id"):
        cid = _devise_operation(None, row["branch__currency_id"], row["branch__company__base_currency_id"])
        depenses_p += conv.convertir(row["amount"], cid, row["created_at"])
    depenses_p = quantize_money(depenses_p)
    stock_debut_p = _valeur_stock(branch_ids, p0)["valeur"]
    stock_fin_p = _valeur_stock(branch_ids, p1)["valeur"]
    cmv_p = quantize_money(
        Decimal(stock_debut_p) + achats_p + _autres_entrees(branch_ids, p0, p1) - Decimal(stock_fin_p)
        + _ajustement_annulations(branch_ids, p0, p1)
    )
    benefice_brut_p = quantize_money(ventes_p_net - cmv_p)
    benefice_net_p = quantize_money(benefice_brut_p - depenses_p)

    def comparer(actuel, precedent):
        actuel = Decimal(actuel)
        precedent = Decimal(precedent)
        return {
            "actuel": _argent(actuel),
            "precedent": _argent(precedent),
            "evolution": _pourcent(actuel - precedent, precedent) if Decimal(precedent) != 0 else None,
        }

    tickets = Decimal(ventes["transactions"])
    tickets_precedents = Decimal(ventes_p_count)
    comparaison_tickets = {
        "actuel": int(tickets),
        "precedent": int(tickets_precedents),
        "evolution": _pourcent(tickets - tickets_precedents, tickets_precedents) if tickets_precedents else None,
    }

    return {
        "periode_precedente": {"debut": precedent_debut.isoformat(), "fin": precedent_fin.isoformat()},
        "ventes": comparer(compte["chiffre_affaires"], ventes_p_net),
        "transactions": comparaison_tickets,
        "achats": comparer(achats["marchandises"], achats_p),
        "depenses": comparer(depenses["total"], depenses_p),
        "benefice_brut": comparer(compte["benefice_brut"], benefice_brut_p),
        "benefice_net": comparer(compte["benefice_net"], benefice_net_p),
        "stock_final": comparer(inventaire["stock_final"], stock_fin_p),
    }
