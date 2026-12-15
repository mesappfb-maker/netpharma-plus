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
from core.exceptions import InvalidPeriod
from core.models import quantize_money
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
    ("transport", "Transport", ["transport*", "carburant*", "essence", "livraison*", "camion*", "taxi*", "deplacement*"]),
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


MOIS_FRANCAIS = (
    "janvier", "février", "mars", "avril", "mai", "juin", "juillet",
    "août", "septembre", "octobre", "novembre", "décembre",
)


def lisible(valeur) -> str:
    """Un montant que le gérant peut lire à voix haute : 9 615 046,98 et non 9615046.98."""
    return f"{Decimal(str(valeur)):,.2f}".replace(",", " ").replace(".", ",")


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


def _controler_periode(debut, fin):
    if fin < debut:
        raise InvalidPeriod("Le dernier jour vient avant le premier.")
    if (fin - debut).days + 1 > 370:
        raise InvalidPeriod("Une période ne peut pas dépasser un an : le rapport est mensuel.")


def _requete_ventes(branch_ids, t0, t1):
    return Sale.objects.filter(
        branch_id__in=branch_ids, occurred_at__gte=t0, occurred_at__lte=t1
    ).exclude(status=Sale.Status.VOIDED)


def _section_ventes(branch_ids, t0, t1, fuseau):
    zone = ZoneInfo(fuseau)
    ventes = _requete_ventes(branch_ids, t0, t1)
    agrégats = ventes.aggregate(
        total=Coalesce(Sum("grand_total"), Decimal("0")),
        transactions=Count("id"),
        encaisse=Coalesce(Sum("paid_total"), Decimal("0")),
        credit=Coalesce(Sum("credit_amount"), Decimal("0")),
        remises=Coalesce(Sum("discount_total"), Decimal("0")),
        taxes=Coalesce(Sum("tax_total"), Decimal("0")),
    )
    par_jour = {
        row["jour"]: row
        for row in ventes.annotate(jour=TruncDate("occurred_at", tzinfo=zone))
        .values("jour")
        .annotate(total=Sum("grand_total"), nombre=Count("id"))
        .order_by("jour")
    }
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

    lignes = SaleLine.objects.filter(sale__in=ventes)
    rayon = (
        lignes.values("variant__product__category__name")
        .annotate(total=Sum("line_total"), unites=Sum("quantity"))
        .order_by("-total")
    )
    caissiers = (
        ventes.values("cashier__full_name")
        .annotate(total=Sum("grand_total"), nombre=Count("id"))
        .order_by("-total")
    )
    reglements = (
        Payment.objects.filter(sale__in=ventes)
        .values("method")
        .annotate(total=Sum("amount"), nombre=Count("id"))
        .order_by("-total")
    )
    par_produit = list(
        lignes.values("sku", "product_name")
        .annotate(total=Sum("line_total"), unites=Sum("quantity"))
        .order_by("-total")
    )
    retours = Return.objects.filter(
        branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1
    ).aggregate(montant=Coalesce(Sum("refund_amount"), Decimal("0")), nombre=Count("id"))

    serie = [Decimal(item["total"]) for item in jours]
    actif = sum(1 for item in serie if item > 0)
    meilleur = max(serie, default=Decimal("0"))
    jour_pic = jours[serie.index(meilleur)]["date"] if serie and meilleur > 0 else None
    total = Decimal(agrégats["total"])
    return {
        "total": _argent(total),
        "transactions": agrégats["transactions"],
        "encaisse": _argent(agrégats["encaisse"]),
        "credit_accorde": _argent(agrégats["credit"]),
        "remises": _argent(agrégats["remises"]),
        "taxe": _argent(agrégats["taxes"]),
        "moyenne_par_jour": _argent(total / actif if actif else Decimal("0")),
        "jours_actifs": actif,
        "jour_record": {"date": jour_pic, "total": _argent(meilleur)} if jour_pic else None,
        "par_jour": jours,
        "par_rayon": [
            {
                "categorie": row["variant__product__category__name"] or "Sans rayon",
                "total": _argent(row["total"]),
                "unites": _parts(row["unites"]),
            }
            for row in rayon
        ],
        "par_caissier": [
            {
                "nom": row["cashier__full_name"] or "—",
                "total": _argent(row["total"]),
                "transactions": row["nombre"],
            }
            for row in caissiers
        ],
        "par_reglement": [
            {"mode": row["method"], "total": _argent(row["total"]), "nombre": row["nombre"]}
            for row in reglements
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
        "retours": {"montant": _argent(retours["montant"]), "nombre": retours["nombre"]},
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


def _couts_aux_ventes(branch_ids, t0, t1):
    """Ce qu'ont coûté les marchandises effectivement vendues sur la période (le CMV direct)."""
    return quantize_money(
        SaleLine.objects.filter(sale__in=_requete_ventes(branch_ids, t0, t1)).aggregate(
            cout=Coalesce(
                Sum(ExpressionWrapper(F("quantity") * F("unit_cost"), output_field=DEUX_PLACES)),
                Decimal("0"),
            )
        )["cout"]
    )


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


def _valeur_stock(branch_ids, a_moment):
    """Quantité et valeur du stock d'un périmètre à une date donnée, reconstituées par le grand livre.

    « balance_after » ne renseigne que le dernier mouvement de chaque (branche, variante) : la
    quantité au moment choisi s'obtient donc par somme signée des mouvements antérieurs, et le
    coût retenu est celui du tout dernier mouvement antérieur — la valeur de marchandise telle
    qu'elle était inscrite dans les livres à cette date, pas le prix de la fiche produit d'aujourd'hui.
    """
    presence = (
        StockMovement.objects.filter(created_at__lte=a_moment, branch_id__in=branch_ids)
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
    for row in presence:
        q = Decimal(row["quantite"] or 0)
        if q <= 0:
            continue
        valeur += q * couts.get(row["dernier_id"], Decimal("0"))
        quantite += q
        lignes[row["variant_id"]] = lignes.get(row["variant_id"], Decimal("0")) + q
    return {
        "valeur": _argent(valeur),
        "unites": _parts(quantite),
        "references": len(lignes),
        "par_variant": lignes,
    }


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


def _section_depenses(branch_ids, t0, t1):
    depenses = Expense.objects.filter(branch_id__in=branch_ids, created_at__gte=t0, created_at__lte=t1)
    lignes = list(depenses.values("category", "label", "amount", "created_at"))
    totaux = {}
    for depense in lignes:
        clef, libelle_famille = famille_de_depense(depense["category"], depense["label"])
        bucket = totaux.setdefault(clef, {"libelle": libelle_famille, "total": Decimal("0"), "nombre": 0})
        bucket["total"] += Decimal(depense["amount"])
        bucket["nombre"] += 1
    rangees = sorted(totaux.items(), key=lambda item: -item[1]["total"])
    return {
        "total": _argent(sum((Decimal(d["amount"]) for d in lignes), Decimal("0"))),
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
                "montant": _argent(depense["amount"]),
            }
            for depense in sorted(lignes, key=lambda d: d["created_at"], reverse=True)[:60]
        ],
    }


def _resultat(ventes, achats, inventaire, depenses):
    """Le compte de résultat, tel que l'établit un gérant de supermarché."""
    chiffre = Decimal(ventes["total"])
    stock_initial = Decimal(inventaire["stock_initial"])
    stock_final = Decimal(inventaire["stock_final"])
    cout_direct = Decimal(ventes["cout_direct"])
    marchandises = Decimal(achats["marchandises"])
    autres = Decimal(achats["autres_entrees"])
    entrees = quantize_money(marchandises + autres)
    cmv = quantize_money(stock_initial + entrees - stock_final)
    benefice_brut = quantize_money(chiffre - cmv)
    charges = Decimal(depenses["total"])
    benefice_net = quantize_money(benefice_brut - charges)
    return {
        "chiffre_affaires": _argent(chiffre),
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
            lisible(ventes["total"]), ventes["jours_actifs"] or 1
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
    """Rapport complet d'une période inclusive, calculé sur le périmètre de branches donné."""
    branch_ids = list(branch_ids)
    _controler_periode(debut, fin)
    fuseau = _fuseau(branch_ids)
    t0, t1 = bornes(debut, fin, fuseau)
    ventes = _section_ventes(branch_ids, t0, t1, fuseau)
    ventes["cout_direct"] = _argent(_couts_aux_ventes(branch_ids, t0, t1))
    achats = _section_achats(branch_ids, t0, t1)
    inventaire = _section_inventaire(branch_ids, t0, t1, fuseau)
    depenses = _section_depenses(branch_ids, t0, t1)
    compte = _resultat(ventes, achats, inventaire, depenses)
    analyse_produits = _produits(branch_ids, t0, t1, ventes, inventaire)

    duree = (fin - debut).days + 1
    precedent_fin = debut - timedelta(days=1)
    precedent_debut = precedent_fin - timedelta(days=duree - 1)
    comparaison = _comparaison(
        branch_ids, fuseau, compte, ventes, achats, inventaire, depenses, precedent_debut, precedent_fin
    )
    return {
        "perimetre": {"branches": branch_ids, "fuseau": fuseau},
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


def _produits(branch_ids, t0, t1, ventes, inventaire):
    """Les produits qui méritent une décision : forte marge, pertes valorisées, et les alertes de stock."""
    lignes = (
        SaleLine.objects.filter(sale__in=_requete_ventes(branch_ids, t0, t1))
        .values("sku", "product_name")
        .annotate(
            ventes=Sum("line_total"),
            unites=Sum("quantity"),
            cout=Coalesce(
                Sum(ExpressionWrapper(F("quantity") * F("unit_cost"), output_field=DEUX_PLACES)),
                Decimal("0"),
            ),
        )
    )
    forte_marge = []
    for row in lignes:
        total = Decimal(row["ventes"] or 0)
        cout = Decimal(row["cout"] or 0)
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


def _comparaison(branch_ids, fuseau, compte, ventes, achats, inventaire, depenses, precedent_debut, precedent_fin):
    """Mêmes agrégats sur la période d'avant, pour que le gérant voie le sens de l'histoire."""
    p0, p1 = bornes(precedent_debut, precedent_fin, fuseau)
    ventes_p = _requete_ventes(branch_ids, p0, p1).aggregate(v=Coalesce(Sum("grand_total"), Decimal("0")), n=Count("id"))
    achats_p = _achats_valorises(branch_ids, p0, p1)
    depenses_p = quantize_money(
        Expense.objects.filter(branch_id__in=branch_ids, created_at__gte=p0, created_at__lte=p1).aggregate(
            v=Coalesce(Sum("amount"), Decimal("0"))
        )["v"]
    )
    stock_debut_p = _valeur_stock(branch_ids, p0)["valeur"]
    stock_fin_p = _valeur_stock(branch_ids, p1)["valeur"]
    cmv_p = quantize_money(
        Decimal(stock_debut_p) + achats_p + _autres_entrees(branch_ids, p0, p1) - Decimal(stock_fin_p)
    )
    benefice_brut_p = quantize_money(ventes_p["v"] - cmv_p)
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
    tickets_precedents = Decimal(ventes_p["n"])
    comparaison_tickets = {
        "actuel": int(tickets),
        "precedent": int(tickets_precedents),
        "evolution": _pourcent(tickets - tickets_precedents, tickets_precedents) if tickets_precedents else None,
    }

    return {
        "periode_precedente": {"debut": precedent_debut.isoformat(), "fin": precedent_fin.isoformat()},
        "ventes": comparer(ventes["total"], ventes_p["v"]),
        "transactions": comparaison_tickets,
        "achats": comparer(achats["marchandises"], achats_p),
        "depenses": comparer(depenses["total"], depenses_p),
        "benefice_brut": comparer(compte["benefice_brut"], benefice_brut_p),
        "benefice_net": comparer(compte["benefice_net"], benefice_net_p),
        "stock_final": comparer(inventaire["stock_final"], stock_fin_p),
    }
