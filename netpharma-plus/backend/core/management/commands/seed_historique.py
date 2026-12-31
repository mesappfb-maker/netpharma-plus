"""Catalogue élargi et huit semaines d'historique dans le jeu de démonstration.

``seed_demo`` pose une journée type ; cette commande construit ce que le gérant réclame quand il
veut juger l'outil : un catalogue d'une centaine d'articles, puis jour après jour la caisse ouverte
par le caissier, les ventes encaissées (espèces, mobile, carte, crédit, panier mixte), les remises
accordées par le gérant, les retours, les annulations, les écarts de clôture, les dépenses, les
réceptions avec lot et date de péremption, les transferts entre succursales, les inventaires
contradictoires et l'archive mensuelle du stock.

Tout passe par les services métier — jamais un champ édité à la main. L'horloge de Django est
gelée puis déplacée au fil de la journée simulée, pour que chaque écriture (mouvement de stock,
paiement, écriture de caisse, bon de commande) porte la date et l'heure réelles de l'événement :
l'historique d'un produit devient lisible de bout en bout.

La commande est additive et idempotente (clés ``hist-``) : relancer avec les mêmes bornes ne
duplique aucune écriture. Elle ne touche que la société de démonstration.

    manage.py seed_historique                       # de septembre à aujourd'hui
    manage.py seed_historique --from 2026-09-01 --to 2026-10-23
    manage.py seed_historique --catalogue-only      # le catalogue seul, sans historique
"""

import random
from datetime import datetime, time, timedelta
from decimal import ROUND_CEILING, Decimal

from django.apps import apps
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.db.models import DateTimeField, F
from django.utils import timezone

from accounts.models import User
from audit.services import record_audit
from branches.models import Branch
from cash import services as cash_services
from cash.models import CashRegister, CashSession, Expense
from companies.models import Company
from core.exceptions import BusinessRuleViolation, OutOfStock
from core.models import TaxTemplate, quantize_money
from customers import services as customer_services
from customers.models import Customer
from inventory.models import MovementType, StockSnapshot
from inventory.services import (
    adjust_stock,
    available_quantity,
    build_snapshot_lines,
    get_stock,
    initial_stock,
    set_stock,
)
from products.models import Category, Product, ProductVariant
from products.services import ensure_default_variant, make_ean13
from purchases import services as purchase_services
from purchases.models import GoodsReceipt, PurchaseOrder, PurchaseOrderLine, Supplier
from sales import services as sale_services
from transfers import services as transfer_services
from transfers.models import StockTransfer, StockTransferLine

# Fenêtre par défaut : environ huit semaines, de septembre à aujourd'hui. Le simulateur déplace
# l'horloge plutôt que de rejouer une vente hors-ligne, la règle des 45 jours (MAX_OFFLINE_BACKDATE),
# qui protège contre une horloge de terminal truquée, ne s'applique donc pas ici.
PLAGE_DEFAUT = timedelta(days=52)
COMPAGNIE_CIBLE = "Groupe Soleil Commerce"
CODES_BRANCHES = {"B": "BLV01", "C": "COC02", "P": "PHA03"}

CAISSIERS = {
    "BLV01": "koffi.n@soleil.ci",
    "COC02": "aicha.cocody@soleil.ci",
    "PHA03": "fatou.pharma@soleil.ci",
}
GERANT = "marc.manager@soleil.ci"
PIN_GERANT = "909090"

NOUVEAUX_RAIONS = [
    ("bouche", "Boucherie & poissonnerie", "#DC2626"),
    ("boulangerie", "Boulangerie", "#F59E0B"),
    ("menage", "Produits ménagers", "#0EA5E9"),
    ("pharmacie", "Pharmacie", "#7C3AED"),
    ("parapharmacie", "Parapharmacie", "#0891B2"),
    ("quincaillerie", "Quincaillerie", "#78716C"),
    ("electronique", "Électronique", "#059669"),
    ("scolaire", "Fournitures scolaires", "#2563EB"),
    ("mode", "Mode & accessoires", "#DB2777"),
    ("services", "Services", "#F97316"),
]

# (nom, sku, rayon, prix, coût, seuil d'alerte, type, unité, branches, extra)
#   type : simple | weighted | batch | service | combo — branches : B=BLV01 C=COC02 P=PHA03
#   extra : lots, perime, marque, stock, des_puis (YYYY-MM-DD), sans_stock,
#           variantes : [(suffixe de SKU, libellé, attributs)]
NOUVEAUX_PRODUITS = [
    ("Lait concentré sucré 397 g", "EPI-0150", "epicerie", 1300, 980, 24, "simple", "unit", "BC", {"marque": "Bonnet"}),
    ("Spaghetti 500 g", "EPI-0161", "epicerie", 900, 620, 30, "simple", "pc", "BC", {"marque": "Ivoire"}),
    ("Farine de blé 1 kg", "EPI-0172", "epicerie", 1150, 820, 20, "simple", "sac", "BC", {"marque": "Grands Moulins"}),
    ("Cubes assaisonnement (boîte de 12)", "EPI-0183", "epicerie", 700, 480, 40, "simple", "pack", "BC", {"marque": "Maggi"}),
    ("Thé vert 250 g", "EPI-0194", "epicerie", 2400, 1750, 15, "batch", "pack", "BC", {"marque": "Attaya", "perime": True}),
    ("Biscuits secs 200 g", "EPI-0205", "epicerie", 850, 570, 36, "batch", "pack", "BC", {"perime": True}),
    ("Concentré de tomates 400 g", "EPI-0216", "epicerie", 1000, 700, 24, "batch", "unit", "BC", {"perime": True}),
    ("Semoule de couscous 1 kg", "EPI-0227", "epicerie", 1600, 1150, 18, "simple", "sac", "BC", {}),
    ("Confiture d’ananas 370 g", "EPI-0238", "epicerie", 2800, 2100, 10, "batch", "unit", "B", {"perime": True, "lots": True}),
    ("Soda cola 33 cl (pack de 6)", "BOI-0033", "boisson", 3000, 2250, 20, "batch", "pack", "BC", {"perime": True, "lots": True}),
    ("Bière blonde 65 cl", "BOI-0044", "boisson", 1200, 850, 48, "batch", "unit", "B", {"perime": True, "lots": True}),
    ("Eau gazeuse 1 L", "BOI-0055", "boisson", 900, 620, 24, "batch", "l", "B", {"perime": True}),
    ("Jus de bissap 1 L", "BOI-0066", "boisson", 2200, 1500, 12, "batch", "l", "B", {"perime": True}),
    ("Oignons rouges (kg)", "FRA-0210", "frais", 900, 620, 20, "weighted", "kg", "B", {}),
    ("Bananes plantain (kg)", "FRA-0221", "frais", 700, 450, 25, "weighted", "kg", "B", {}),
    ("Oranges à jus (kg)", "FRA-0232", "frais", 800, 520, 20, "weighted", "kg", "B", {}),
    ("Avocat (pièce)", "FRA-0243", "frais", 500, 300, 30, "simple", "pc", "B", {}),
    ("Yaourt brassé sucré", "FRA-0254", "frais", 600, 420, 24, "batch", "unit", "B", {"perime": True, "lots": True}),
    ("Poulet entier (kg)", "BOU-1301", "bouche", 3200, 2400, 15, "weighted", "kg", "B", {"perime": True}),
    ("Capitaine frais (kg)", "BOU-1312", "bouche", 4500, 3400, 10, "weighted", "kg", "B", {"perime": True}),
    ("Bœuf haché 500 g", "BOU-1323", "bouche", 3500, 2600, 12, "batch", "pack", "B", {"perime": True, "lots": True}),
    ("Œufs de ferme (plateau de 30)", "BOU-1334", "bouche", 4200, 3300, 10, "batch", "plateau", "B", {"perime": True}),
    ("Chinchard séché (kg)", "BOU-1345", "bouche", 3800, 2700, 8, "weighted", "kg", "B", {}),
    ("Pain baguette", "BQN-1401", "boulangerie", 200, 90, 60, "simple", "unit", "B", {"stock": 220}),
    ("Pain de mie tranché", "BQN-1412", "boulangerie", 1500, 1050, 10, "batch", "pack", "B", {"perime": True}),
    ("Beurre laitier 250 g", "BQN-1423", "boulangerie", 1800, 1250, 12, "batch", "unit", "B", {"perime": True, "lots": True}),
    ("Dentifrice menthe 100 ml", "HYG-0333", "hygiene", 1500, 1050, 20, "batch", "unit", "BCP", {"perime": True}),
    ("Gel hydroalcoolique 250 ml", "HYG-0344", "hygiene", 1800, 1200, 15, "batch", "unit", "BP", {"perime": True}),
    ("Couches bébé taille 4 (pack de 20)", "HYG-0355", "hygiene", 6500, 5100, 8, "simple", "pack", "BC", {}),
    ("Lingettes bébé 72 unités", "HYG-0366", "hygiene", 2200, 1500, 12, "simple", "pack", "BC", {}),
    ("Serviettes hygiéniques (paquet de 16)", "HYG-0377", "hygiene", 1800, 1250, 20, "simple", "pack", "BCP", {}),
    ("Papier hygiénique (8 rouleaux)", "HYG-0388", "hygiene", 3200, 2300, 15, "simple", "pack", "BC", {}),
    ("Détergent liquide 2 L", "MEN-1501", "menage", 4500, 3400, 12, "simple", "bidon", "BC", {"marque": "NetPlus"}),
    ("Javel 1 L", "MEN-1512", "menage", 900, 600, 30, "batch", "bidon", "BCP", {"perime": True}),
    ("Sac poubelle 50 L (rouleau de 20)", "MEN-1523", "menage", 1500, 950, 15, "simple", "pack", "BC", {}),
    ("Liquide vaisselle 500 ml", "MEN-1534", "menage", 1200, 800, 20, "simple", "unit", "BC", {}),
    ("Amoxicilline 500 mg (boîte de 12)", "PHA-0512", "pharmacie", 3500, 2500, 20, "batch", "pack", "P", {"perime": True, "lots": True}),
    ("Sirop paracétamol enfant 100 ml", "PHA-0523", "pharmacie", 2400, 1650, 15, "batch", "unit", "P", {"perime": True, "lots": True}),
    ("Vitamine C 1000 mg (30 comprimés)", "PHA-0534", "pharmacie", 4800, 3400, 10, "batch", "pack", "P", {"perime": True}),
    ("Sirop expectorant 150 ml", "PHA-0545", "pharmacie", 2900, 2050, 12, "batch", "unit", "P", {"perime": True, "lots": True}),
    ("Pansements stériles (boîte de 40)", "PHA-0556", "pharmacie", 1700, 1100, 25, "simple", "pack", "P", {}),
    ("Crème solaire IP50 200 ml", "PPA-1601", "parapharmacie", 7500, 5400, 8, "batch", "unit", "P", {"perime": True}),
    ("Tensiomètre digital", "PPA-1612", "parapharmacie", 22000, 17000, 3, "simple", "pc", "P", {"stock": 8}),
    ("Vitamine D en gouttes", "PPA-1623", "parapharmacie", 3600, 2500, 10, "batch", "unit", "P", {"perime": True, "lots": True}),
    ("Chemise wax homme", "TEX-0423", "textile", 12000, 7800, 12, "simple", "pc", "C", {
        "variantes": [("M", "Taille M", {"taille": "M"}), ("L", "Taille L", {"taille": "L"}),
                      ("XL", "Taille XL", {"taille": "XL"})]}),
    ("Pagne wax 6 yards", "TEX-0434", "textile", 25000, 18000, 6, "simple", "pack", "C", {}),
    ("Chaussettes (lot de 3)", "TEX-0445", "textile", 2500, 1500, 24, "simple", "pack", "CB", {}),
    ("Sandales cuir femme", "CHA-1701", "mode", 9500, 6300, 10, "simple", "pc", "C", {
        "variantes": [("39", "Pointure 39", {"pointure": "39"}), ("40", "Pointure 40", {"pointure": "40"}),
                      ("41", "Pointure 41", {"pointure": "41"}), ("42", "Pointure 42", {"pointure": "42"})]}),
    ("Sac à main synthétique", "ACC-1712", "mode", 14000, 9000, 6, "simple", "pc", "C", {"stock": 14}),
    ("Ceinture cuir", "ACC-1723", "mode", 5500, 3400, 10, "simple", "pc", "C", {}),
    ("Lunettes de soleil", "ACC-1734", "mode", 7000, 4500, 8, "simple", "pc", "C", {}),
    ("Ampoule LED 12 W", "QUI-0612", "quincaillerie", 1800, 1200, 20, "simple", "pc", "B", {}),
    ("Câble électrique 2,5 mm² (50 m)", "QUI-0623", "quincaillerie", 32000, 25000, 4, "simple", "unit", "B", {"stock": 10}),
    ("Cadenas 50 mm", "QUI-0634", "quincaillerie", 4500, 3000, 8, "simple", "pc", "B", {}),
    ("Pile alcaline AA (pack de 4)", "ELE-1101", "electronique", 2000, 1300, 24, "batch", "pack", "BC", {"perime": True}),
    ("Batterie externe 20 000 mAh", "ELE-1112", "electronique", 25000, 18000, 5, "simple", "pc", "CB", {"stock": 12}),
    ("Écouteurs Bluetooth", "ELE-1123", "electronique", 12000, 8200, 8, "simple", "pc", "C", {}),
    ("Chargeur universel", "ELE-1134", "electronique", 6000, 4000, 10, "simple", "pc", "BC", {}),
    # Le rayon scolaire ouvre en cours d'historique : le stock initial est écrit le jour dit.
    ("Cahier 200 pages", "SCO-2001", "scolaire", 700, 450, 60, "simple", "unit", "B", {"des_puis": "2026-10-05", "stock": 240}),
    ("Stylo bille bleu (boîte de 10)", "SCO-2012", "scolaire", 1500, 950, 30, "simple", "pack", "B", {"des_puis": "2026-10-05", "stock": 90}),
    ("Ardoise et craie", "SCO-2023", "scolaire", 1200, 700, 25, "simple", "unit", "B", {"des_puis": "2026-10-05", "stock": 70}),
    ("Crayons de couleur (12)", "SCO-2034", "scolaire", 1800, 1150, 20, "simple", "pack", "B", {"des_puis": "2026-10-05", "stock": 60}),
    ("Coupe de cheveux homme", "SRV-1801", "services", 2500, 400, 0, "service", "pc", "CB", {"sans_stock": True}),
    ("Recharge mobile", "SRV-1812", "services", 1000, 950, 0, "service", "unit", "BCP", {"sans_stock": True}),
    ("Livraison à domicile", "SRV-1823", "services", 3000, 1200, 0, "service", "unit", "BC", {"sans_stock": True}),
    ("Pressing : nettoyage d’une veste", "SRV-1834", "services", 4000, 1500, 0, "service", "pc", "C", {"sans_stock": True}),
    ("Panier de rentrée (cahier + stylos + ardoise)", "COM-1901", "scolaire", 3400, 2100, 6, "combo", "pack", "B",
     {"des_puis": "2026-10-10", "sans_stock": True}),
]

NOUVEAUX_CLIENTS = [
    ("Bintou Cissé", "individual", "+225 07 01 00 01 11", "Abidjan", 30000, "Règle en fin de mois."),
    ("Konan Didier", "individual", "+225 05 01 00 01 12", "Abidjan", 15000, ""),
    ("Adjoua Violaine", "individual", "+225 01 01 00 01 13", "Bouaké", 0, "Achète au détail."),
    ("Mamadou Touré", "individual", "+225 07 01 00 01 14", "Bouaké", 40000, "Client du marché central."),
    ("Boulangerie Sainte-Marie", "company", "+225 27 20 30 01 15", "Abidjan", 120000, "Fournitures hebdomadaires."),
    ("Résidence Les Cocotiers", "company", "+225 27 20 30 01 16", "Abidjan", 200000, "Consommables de l’hôtel."),
    ("École Les Papillons", "company", "+225 27 20 30 01 17", "Bouaké", 150000, "Rentrée des classes."),
    ("Garage Bleu Kaya", "company", "+225 07 20 30 01 18", "Abidjan", 90000, "Quincaillerie et pièces."),
]

NOUVEAUX_FOURNISSEURS = [
    ("FOU-FRAIS", "Ferme du Lac Tano", "M. Yao", "+225 07 40 50 60 70", "commandes@lactano.ci", "Livraison mardi et vendredi"),
    ("FOU-QUIN", "Grossiste Quincaillerie Yopougon", "M. Bamba", "+225 05 60 11 22 33", "devis@gqy.ci", "Comptant à l’enlèvement"),
    ("FOU-SOIN", "Distributeur Pharma Plus", "Mme Ouattara", "+225 27 21 80 90 10", "dlg@pharmaplus.ci", "45 jours"),
    ("FOU-SER", "Atelier Express Services", "M. Zoro", "+225 01 44 55 66 77", "atelier@express.ci", "Prestation à la semaine"),
]

FOURNISSEUR_PAR_RAYON = {
    "boisson": "FOU-BOISS",
    "epicerie": "FOU-CACAO",
    "frais": "FOU-FRAIS",
    "bouche": "FOU-FRAIS",
    "boulangerie": "FOU-FRAIS",
    "hygiene": "FOU-SOIN",
    "pharmacie": "FOU-PHARM",
    "parapharmacie": "FOU-PHARM",
    "menage": "FOU-CACAO",
    "textile": "FOU-TEXT",
    "mode": "FOU-TEXT",
    "quincaillerie": "FOU-QUIN",
    "electronique": "FOU-QUIN",
    "scolaire": "FOU-CACAO",
    "services": "FOU-SER",
}

# Profil de boutique : jours d'ouverture, volume de tickets, pondération des rayons.
RYTHMES = {
    "supermarket": {
        "jours": (0, 1, 2, 3, 4, 5, 6),
        "ventes": (6, 11),
        "rayons": [
            ("boisson", 20), ("epicerie", 22), ("frais", 12), ("bouche", 11), ("boulangerie", 7),
            ("hygiene", 6), ("menage", 5), ("quincaillerie", 4), ("electronique", 4),
            ("scolaire", 4), ("textile", 2), ("services", 3),
        ],
    },
    "fashion": {
        "jours": (1, 2, 3, 4, 5, 6),
        "ventes": (4, 9),
        "rayons": [
            ("textile", 30), ("mode", 28), ("services", 10), ("hygiene", 8),
            ("boisson", 6), ("electronique", 8), ("epicerie", 6),
        ],
    },
    "pharmacy": {
        "jours": (0, 1, 2, 3, 4, 5, 6),
        "ventes": (4, 9),
        "rayons": [
            ("pharmacie", 38), ("hygiene", 20), ("parapharmacie", 16),
            ("services", 8), ("epicerie", 10), ("menage", 8),
        ],
    },
}

DEPENSES = [
    ("Loyer du point de vente", "loyer", 45000, 90000, "bank"),
    ("Facture d’eau (SODECI)", "fluide", 6000, 14000, "cash"),
    ("Facture d’électricité (CIE)", "fluide", 9000, 24000, "mobile_money"),
    ("Transport des marchandises", "transport", 4000, 15000, "cash"),
    ("Cartouches de tickets", "fournitures", 3000, 7000, "cash"),
    ("Prime d’assiduité", "salaires", 8000, 18000, "cash"),
    ("Entretien de la climatisation", "maintenance", 7000, 18000, "mobile_money"),
    ("Taxe communale de marché", "taxes", 5000, 12000, "bank"),
]

MOTIFS_ECART = [
    "Billet de 1 000 non retrouvé au comptage, vérification en cours.",
    "Arrondi des monnaies sur les rendus de marchandise.",
    "Pièce de 500 échangée hors caisse par un client.",
    "Erreur de comptage corrigée avec le gérant.",
]
MOTIFS_CASSE = ["Abîmé à la manipulation", "Date de péremption dépassée", "Casse au rayonnage", "Vol constaté au comptage"]
MOTIFS_RETOUR = ["Client trompé de taille", "Emballage percé au déballage", "Double achat par inadvertance", "Produit non conforme"]
NOTES_VENTE = ["", "", "", "Client régulier.", "Panier de la semaine.", "Règlement en deux fois.", "Livraison prévue l’après-midi."]

# Tables de ``seed_demo`` dont les horodatages doivent glisser avec la journée de référence.
MODELES_BASE_DEMO = (
    "sales.Sale", "sales.Payment", "sales.Return", "sales.ReturnLine", "sales.PendingBasket",
    "sales.DiscountApproval", "inventory.StockMovement", "inventory.Lot",
    "cash.CashSession", "cash.CashMovement", "cash.Expense",
    "customers.CreditMovement", "customers.LoyaltyEntry",
    "purchases.PurchaseOrder", "purchases.GoodsReceipt", "purchases.GoodsReceiptLine",
    "transfers.StockTransfer", "audit.AuditLog",
)


class Horloge:
    """Déplace l'horloge de Django pour que chaque écriture porte la date du jour simulé.

    Les services comme ``auto_now_add`` passent tous par ``timezone.now()`` : un seul point à
    figer suffit à dater l'intégralité du journal, au lieu de reprendre les champs après coup.
    """

    def __init__(self):
        self.moment = timezone.now()
        self._installation = None

    def __enter__(self):
        self._installation = timezone.now
        timezone.now = lambda: self.moment
        return self

    def __exit__(self, *exc):
        timezone.now = self._installation
        self._installation = None
        return False

    def poser(self, jour, heure, minute=0):
        naive = datetime.combine(jour, time(min(heure, 23), min(minute, 59)))
        self.moment = timezone.make_aware(naive, timezone.get_current_timezone())
        return self.moment

    @property
    def jour(self):
        return timezone.localtime(self.moment).date()


class Command(BaseCommand):
    help = "Élargit le catalogue de démonstration et écrit l'historique complet de la période."

    def add_arguments(self, parser):
        parser.add_argument("--company", default=COMPAGNIE_CIBLE, help="Société de démonstration à enrichir.")
        parser.add_argument("--from", dest="depuis", help="Premier jour simulé (YYYY-MM-DD). Défaut : il y a huit semaines.")
        parser.add_argument("--to", dest="jusqua", help="Dernier jour simulé (YYYY-MM-DD). Défaut : aujourd’hui.")
        parser.add_argument(
            "--catalogue-only", action="store_true", help="Ajouter uniquement les nouveaux articles, sans historique."
        )
        parser.add_argument(
            "--forcer", action="store_true",
            help="Réécrire une période déjà simulée (dépenses et ajustements seront alors doublés).",
        )

    def handle(self, *args, **options):
        self.now = timezone.now()
        self.company = Company.objects.filter(name=options["company"]).first()
        if self.company is None:
            raise CommandError(f"Société « {options['company']} » introuvable. Lancez d’abord « manage.py seed_demo ».")
        self.jusqua = self._date(options["jusqua"]) or self.now.astimezone(timezone.get_current_timezone()).date()
        self.depuis = self._date(options["depuis"]) or (self.jusqua - PLAGE_DEFAUT)
        if self.depuis > self.jusqua:
            raise CommandError("« --from » doit précéder « --to ».")
        if not options["forcer"] and not options["catalogue_only"]:
            deja = self.company.sales.filter(
                idempotency_key__startswith="hist-", occurred_at__date__gte=self.depuis
            ).exists()
            if deja:
                raise CommandError(
                    f"L’historique à partir du {self.depuis:%d/%m/%Y} est déjà écrit. "
                    "Prolongez avec « --from » après la dernière journée simulée, ou relancez avec « --forcer »."
                )
        if not options["catalogue_only"]:
            # Avant toute écriture : seule la base posée par « seed_demo » est encore en place.
            self._caler_base_demo()

        self.rng = random.Random(f"hist-{self.company.pk}-{self.depuis}-{self.jusqua}")
        self.compteur_po = 0
        self.stats = dict(ventes=0, remises=0, retours=0, annulations=0, achats=0,
                          transferts=0, depenses=0, ecarts=0, seances=0, inventaires=0)

        self._prepare()
        self._catalogue()
        self._clients()
        self._fournisseurs()
        self._fidelite()
        if options["catalogue_only"]:
            total = Product.objects.filter(company=self.company).count()
            self.stdout.write(self.style.SUCCESS(f"Catalogue de la démonstration porté à {total} articles."))
            return

        with Horloge() as horloge:
            self.horloge = horloge
            self._reprendre_seances()
            for jour in self._jours():
                for poste in self.postes:
                    try:
                        with transaction.atomic():
                            self._jour(poste, jour, dernier=(jour == self.jusqua))
                    except (BusinessRuleViolation, OutOfStock) as error:
                        self.stdout.write(self.style.WARNING(f"  {poste['branch'].code} {jour:%d/%m} : journée ignorée ({error})"))
                self.stdout.write(f"  {jour:%d/%m/%Y} écrit — {self.stats['ventes']} ventes au cumul")
            self._archives()
        self._rapport()

    # ------------------------------------------------------------------ préparation

    def _date(self, value):
        if not value:
            return None
        try:
            return datetime.strptime(value, "%Y-%m-%d").date()
        except ValueError as error:
            raise CommandError(f"Date invalide « {value} » : format attendu YYYY-MM-DD.") from error

    def _jours(self):
        jour = self.depuis
        while jour <= self.jusqua:
            yield jour
            jour += timedelta(days=1)

    def _prepare(self):
        self.tax = TaxTemplate.objects.filter(company=self.company, code="TVA0").first()
        self.currency = self.company.base_currency
        self.admin = User.objects.filter(email="admin@soleil.ci").first()
        self.supervisor = User.objects.filter(email=GERANT).first() or self.admin
        if self.admin is None:
            raise CommandError("Aucun compte administrateur : lancez « manage.py seed_demo » avant.")
        self.postes = []
        for branch in Branch.objects.filter(company=self.company, is_active=True).order_by("code"):
            register = CashRegister.objects.filter(branch=branch).first()
            if register is None:
                continue
            cashier = User.objects.filter(email=CAISSIERS.get(branch.code, "__")).first() or self.admin
            self.postes.append({
                "code": branch.code,
                "branch": branch,
                "register": register,
                "cashier": cashier,
                "rythme": RYTHMES.get(branch.business_type, RYTHMES["supermarket"]),
            })
        if not self.postes:
            raise CommandError("Aucune branche active équipée d’une caisse : rien à enrichir.")

    # ------------------------------------------------------------------ catalogue

    def _catalogue(self):
        rayons = {c.code.lower(): c for c in Category.objects.filter(company=self.company) if c.code}
        for code, name, color in NOUVEAUX_RAIONS:
            category, _ = Category.objects.get_or_create(
                company=self.company, name=name, parent=None, defaults={"code": code.upper(), "color": color}
            )
            rayons[code] = category
        self.rayons = rayons

        self.assortiment = {poste["code"]: [] for poste in self.postes}
        self.articles_ajoutes = set()

        for index, (name, sku, rayon, price, cost, minimum, type_, unit, codes, extra) in enumerate(NOUVEAUX_PRODUITS):
            category = rayons.get(rayon) or rayons["epicerie"]
            product, created = Product.objects.get_or_create(
                company=self.company,
                name=name,
                defaults={
                    "category": category,
                    "type": type_,
                    "base_unit": unit,
                    "tax": self.tax,
                    "track_stock": type_ != "service" and not extra.get("sans_stock", False),
                    "is_weighted": type_ == "weighted",
                    "has_lots": bool(extra.get("lots", False)),
                    "has_expiry": bool(extra.get("perime", False)),
                    "brand": extra.get("marque", ""),
                    "min_stock": Decimal(minimum),
                    "cost_price": Decimal(cost),
                    "sale_price": Decimal(price),
                    "currency": self.currency,
                    "created_by": self.admin,
                    "tags": [sku],
                },
            )
            if created:
                self.articles_ajoutes.add(product.pk)
            if created and not product.description:
                product.description = f"Référence {sku} du catalogue de démonstration."
                product.save(update_fields=["description", "updated_at"])

            stock = Decimal(extra.get("stock", max(minimum * 2 + 8, 12)))
            des_puis = self._date(extra.get("des_puis", ""))
            variantes = []
            for k, (suffix, label, attributes) in enumerate(extra.get("variantes", [])):
                variante, _ = ProductVariant.objects.get_or_create(
                    product=product,
                    sku=f"{sku}-{suffix}",
                    defaults={
                        "company": self.company,
                        "name": label,
                        "barcode": make_ean13(f"6182{index:03d}{k:02d}000"),
                        "attributes": attributes,
                        "price": Decimal(price),
                        "cost": Decimal(cost),
                        "currency": self.currency,
                        "min_stock": Decimal(minimum),
                        "is_default": k == 0,
                    },
                )
                variantes.append(variante)
            if not variantes:
                variante, _ = ProductVariant.objects.get_or_create(
                    product=product,
                    sku=sku,
                    defaults={
                        "company": self.company,
                        "name": "Standard",
                        "barcode": make_ean13(f"6182{index:03d}00000"),
                        "attributes": {},
                        "price": Decimal(price),
                        "cost": Decimal(cost),
                        "currency": self.currency,
                        "min_stock": Decimal(minimum),
                        "is_default": True,
                    },
                )
                variantes = [variante]
            ensure_default_variant(product)

            for letter in codes:
                for variante in variantes:
                    self.assortiment.setdefault(CODES_BRANCHES[letter], []).append({
                        "variante": variante,
                        "rayon": rayon,
                        "des_puis": des_puis,
                        "stock": stock,
                        "prix": Decimal(price),
                        "perime": bool(extra.get("perime", False)),
                        "lots": bool(extra.get("lots", False)),
                        "type": type_,
                    })

        self._rappeler_base()
        self._aligner_dates_creation()

    def _rappeler_base(self):
        """Ramenne les douze articles de ``seed_demo`` dans la simulation : ils doivent avoir un passé."""
        from core.management.commands.seed_demo import PRODUCTS as BASE, STOCK_PLAN

        codes = tuple(CODES_BRANCHES[letter] for letter in "BCP")
        for name, sku, rayon, _price, _cost, _minimum in BASE:
            product = Product.objects.filter(company=self.company, name=name).first()
            if product is None:
                continue
            for branch_index in STOCK_PLAN[sku]:
                code = codes[branch_index - 1]
                if code not in self.assortiment:
                    continue
                for variante in product.variants.all():
                    self.assortiment[code].append({
                        "variante": variante,
                        "rayon": rayon,
                        "des_puis": None,
                        "stock": Decimal("0"),
                        "prix": Decimal(variante.price),
                        "perime": rayon == "frais",
                        "lots": False,
                        "type": product.type,
                    })

    def _aligner_dates_creation(self):
        """Un article créé « aujourd’hui » mais vendu depuis septembre doit afficher la bonne date."""
        moment = timezone.make_aware(
            datetime.combine(self.depuis - timedelta(days=2), time(9, 0)), timezone.get_current_timezone()
        )
        if self.articles_ajoutes:
            Product.objects.filter(pk__in=self.articles_ajoutes).update(created_at=moment, updated_at=moment)
            ProductVariant.objects.filter(product_id__in=self.articles_ajoutes).update(
                created_at=moment, updated_at=moment
            )

    # ------------------------------------------------------------------ clients, fournisseurs, fidélité

    def _clients(self):
        self.clients = list(Customer.objects.filter(company=self.company))
        for name, ctype, phone, city, limit, notes in NOUVEAUX_CLIENTS:
            customer, created = Customer.objects.get_or_create(
                company=self.company,
                name=name,
                defaults={
                    "customer_type": ctype,
                    "phone": phone,
                    "city": city,
                    "address": f"Quartier {city}",
                    "credit_limit": Decimal(limit),
                    "notes": notes,
                    "currency": self.currency,
                    "created_by": self.admin,
                },
            )
            if created:
                self.clients.append(customer)

    def _fournisseurs(self):
        self.fournisseurs = {s.code: s for s in Supplier.objects.filter(company=self.company)}
        for code, name, contact, phone, email, terms in NOUVEAUX_FOURNISSEURS:
            supplier, _ = Supplier.objects.get_or_create(
                company=self.company, code=code,
                defaults={"name": name, "contact": contact, "phone": phone, "email": email,
                          "payment_terms": terms, "address": "Zone industrielle, Abidjan"},
            )
            self.fournisseurs[code] = supplier

    def _fidelite(self):
        """Soldes de fidélité de départ : sans points en poche, les tickets « fidélité utilisée » manquent."""
        for customer in self.clients:
            if self.rng.random() < 0.65:
                self._tenter(
                    customer_services.add_points, customer,
                    Decimal(self.rng.choice([100, 150, 250, 400])),
                    reason="Points de bienvenue du programme de fidélité",
                    branch=self.postes[0]["branch"], created_by=self.admin,
                )

    # ------------------------------------------------------------------ base de démonstration

    def _caler_base_demo(self):
        """Remonte les écritures posées par ``seed_demo`` à la veille de la simulation.

        ``seed_demo`` date ses tickets à l’heure réelle de la saisie : sans ce décalage, sa
        journée de référence resterait « aujourd’hui, à l’heure du script » en tête de
        l’historique des mouvements et fausserait les chiffres du jour. Le décalage est
        uniforme, l’ordre des écritures et leur heure de la journée sont conservés.

        Appelée avant la moindre écriture de la simulation : les lignes « hist- » sont tout de
        même exclues pour ne pas décaler une période déjà simulée lors d’un « --forcer ».
        """
        veille = self.depuis - timedelta(days=1)
        decalage = timezone.localtime(self.now).date() - veille
        if decalage.days <= 0:
            return
        for name in MODELES_BASE_DEMO:
            model = apps.get_model(name)
            champs = {field.name for field in model._meta.fields}
            colonnes = {
                field.name: F(field.name) - decalage
                for field in model._meta.fields
                if isinstance(field, DateTimeField)
            }
            if "created_at" not in champs:
                continue
            cible = model.objects.all()
            if "company" in champs:
                cible = cible.filter(company=self.company)
            if "idempotency_key" in champs:
                cible = cible.exclude(idempotency_key__startswith="hist-")
            cible.update(**colonnes)
        self.stdout.write(
            f"  Journée de référence de la démo remontée au {veille:%d/%m/%Y} ({decalage.days} jours)."
        )

    def _reprendre_seances(self):
        """Clôture les séances ouvertes par ``seed_demo`` et les replace la veille de la simulation."""
        veille = self.depuis - timedelta(days=1)
        for session in CashSession.objects.filter(company=self.company, status=CashSession.Status.OPEN):
            self._tenter(
                cash_services.close_session, session, self.admin, session.expected_fund,
                "Séance de démo clôturée avant l’écriture de l’historique.",
            )
            CashSession.objects.filter(pk=session.pk).update(
                opened_at=timezone.make_aware(datetime.combine(veille, time(7, 50)), timezone.get_current_timezone()),
                closed_at=timezone.make_aware(datetime.combine(veille, time(20, 30)), timezone.get_current_timezone()),
            )

    # ------------------------------------------------------------------ une journée

    def _jour(self, poste, jour, dernier):
        branch = poste["branch"]
        rythme = poste["rythme"]
        if jour.weekday() not in rythme["jours"]:
            return
        self.horloge.poser(jour, 7, 15)
        self._mise_en_place(poste, jour)
        self._arrivages(poste, jour)

        self.horloge.poser(jour, 7, 50)
        session = cash_services.open_session(poste["register"], poste["cashier"], poste["register"].opening_float)
        self.stats["seances"] += 1

        if jour.day == 1:
            self._inventaire(poste, jour)
        if self.rng.random() < 0.18:
            self._tenter(self._entree_sortie, poste, session)
        if jour.weekday() == 0:
            self._tenter(self._remboursements, poste, jour)
        if jour.weekday() == 2:
            self._tenter(self._transfert, poste, jour)

        tickets = self.rng.randint(*rythme["ventes"])
        if jour.weekday() == 5:
            tickets += 3
        # Le dernier jour ne peut pas se dérouler dans le futur : on s'arrête à l'heure réelle.
        limite = 19 * 60
        if dernier and jour == self.now.astimezone(timezone.get_current_timezone()).date():
            limite = max(9 * 60, self.now.astimezone(timezone.get_current_timezone()).hour * 60 - 30)
        journees = []
        for index in range(tickets):
            minute = 8 * 60 + int(index * ((limite - 8 * 60) / max(tickets, 1))) + self.rng.randint(-10, 10)
            self.horloge.poser(jour, minute // 60, minute % 60)
            sale = self._tenter(self._vente, poste, session, index)
            if sale is not None:
                journees.append(sale)

        self.horloge.poser(jour, min(int(limite // 60), 19), 40)
        self._tenter(self._retours_et_annulations, poste, session, journees)
        if self.rng.random() < 0.16:
            self._tenter(self._depense, poste, session, jour)
        if self.rng.random() < 0.10:
            self._tenter(self._casse, poste)
        if not dernier:
            self._cloturer(poste, session)

    def _mise_en_place(self, poste, jour):
        for item in self.assortiment[poste["code"]]:
            if item["des_puis"] != jour or not item["variante"].product.track_stock:
                continue
            if get_stock(poste["branch"], item["variante"]).quantity > 0:
                continue
            self._tenter(
                initial_stock, poste["branch"], item["variante"], item["stock"],
                created_by=self.admin, reason="Ouverture du nouveau rayon — mise en place du stock",
            )

    def _inventaire(self, poste, jour):
        """Comptage mensuel : quelques écarts entre le théorique et le physique compté."""
        pool = [i for i in self._rayons_disponibles(poste)["toutes"] if i["variante"].product.track_stock]
        if not pool:
            return
        for item in self.rng.sample(pool, k=min(len(pool), 4)):
            disponible = available_quantity(poste["branch"], item["variante"])
            ecart = Decimal(self.rng.choice(["-3", "-1", "0", "1", "2"]))
            self._tenter(
                set_stock, poste["branch"], item["variante"], max(disponible + ecart, Decimal("0")),
                f"Comptage physique du {jour:%d/%m/%Y}", created_by=self.admin,
            )
            self.stats["inventaires"] += 1

    # ------------------------------------------------------------------ ventes

    def _vente(self, poste, session, index):
        pool = self._rayons_disponibles(poste)
        if not pool["toutes"]:
            return None
        lignes = {}
        for _ in range(self.rng.choice([1, 1, 2, 2, 2, 3, 3, 4])):
            rayon = self.rng.choices([r for r, _ in pool["pondere"]], weights=[p for _, p in pool["pondere"]])[0]
            item = self.rng.choice(pool["par_rayon"].get(rayon) or pool["toutes"])
            quantite = self._quantite(item)
            if quantite <= 0:
                continue
            clef = item["variante"].id
            lignes[clef] = (item, lignes.get(clef, (None, Decimal("0")))[1] + quantite)
        if not lignes:
            return None

        if not self._approvisionner(poste, lignes):
            return None

        # Une réception peut redéfinir le prix de vente : le panier doit être chiffré au tarif
        # que la caisse va relire, sinon les paiements ne couvriraient plus le total.
        tarifs = dict(ProductVariant.objects.filter(pk__in=list(lignes)).values_list("id", "price"))
        for clef, (item, _quantite) in lignes.items():
            item["prix"] = tarifs.get(clef, item["prix"])

        taux = self.rng.choices([0, 0, 0, 0, 0, 5, 8, 10, 15, 20, 25], weights=[42, 8, 8, 8, 8, 6, 5, 4, 6, 5, 4])[0]
        cible = None
        if taux:
            cible = max(lignes, key=lambda k: lignes[k][0]["prix"] * lignes[k][1])

        payload = []
        sous_total = Decimal("0")
        remise = Decimal("0")
        for clef, (item, quantite) in lignes.items():
            brut = quantize_money(item["prix"] * quantite)
            ristourne = quantize_money(brut * Decimal(taux) / Decimal("100")) if clef == cible else Decimal("0")
            remise += ristourne
            sous_total += brut
            payload.append({"variant": item["variante"].id, "quantity": quantite, "discount_total": ristourne})

        client = self._client(poste)
        points = 0
        if client is not None and self.rng.random() < 0.16:
            solde = Customer.objects.get(pk=client.pk).loyalty_points
            points = min(solde, self.rng.choice([100, 150, 200]))
            if Decimal(points) * sale_services.LOYALTY_POINT_VALUE >= (sous_total - remise):
                points = 0
        total = quantize_money(sous_total - remise - Decimal(points) * sale_services.LOYALTY_POINT_VALUE)
        if total <= 0:
            return None

        approbation = None
        if remise and self.supervisor is not None:
            plafond = sale_services.discount_ceiling(poste["branch"])
            # La caisse compare le seuil au pourcentage de la ligne la plus remise, pas seulement
            # à celui du panier : une ristourne de 20 % sur un article noyé dans un gros panier
            # exige malgré tout le code du gérant.
            pourcentage = max(Decimal(taux), quantize_money(remise * 100 / sous_total, places=2))
            if pourcentage > plafond:
                approbation = sale_services.request_discount_approval(
                    branch=poste["branch"], cashier=poste["cashier"], pin=PIN_GERANT,
                    percent=pourcentage + Decimal("5"), amount=remise + Decimal("1000"),
                )
                self.stats["remises"] += 1

        cle = f"hist-{poste['code']}-{self.horloge.jour:%Y%m%d}-{index}"[:64]
        sale, created = sale_services.create_sale(
            branch=poste["branch"],
            cashier=poste["cashier"],
            lines=payload,
            payments=self._regler(total, client),
            customer=client,
            register=poste["register"],
            session=session,
            notes=self.rng.choice(NOTES_VENTE),
            idempotency_key=cle,
            points_redeemed=points,
            discount_approval=None if approbation is None else approbation.pk,
        )
        if created:
            self.stats["ventes"] += 1
            return sale
        return None

    def _rayons_disponibles(self, poste):
        jour = self.horloge.jour
        par_rayon = {}
        for item in self.assortiment[poste["code"]]:
            if item["des_puis"] and item["des_puis"] > jour:
                continue
            par_rayon.setdefault(item["rayon"], []).append(item)
        toutes = [i for items in par_rayon.values() for i in items]
        pondere = [(rayon, poids) for rayon, poids in poste["rythme"]["rayons"] if par_rayon.get(rayon)]
        return {"par_rayon": par_rayon, "toutes": toutes, "pondere": pondere or [(r, 1) for r in par_rayon]}

    def _quantite(self, item):
        if item["type"] == "weighted":
            return Decimal(f"{self.rng.uniform(0.35, 2.4):.3f}")
        if item["type"] in ("service", "combo") or item["prix"] >= 15000:
            return Decimal(self.rng.choice([1, 1, 2]))
        return Decimal(self.rng.choice([1, 1, 2, 2, 3, 4, 6]))

    def _client(self, poste):
        if self.rng.random() > 0.38 or not self.clients:
            return None
        return self.rng.choice(self.clients)

    def _regler(self, total, client):
        choix = self.rng.choices(
            ["cash", "mobile", "carte", "mixte", "credit", "cheque"], weights=[50, 16, 8, 12, 10, 4]
        )[0]
        operateur = self.rng.choice(["orange", "mtn", "wave", "moov"])
        # La ligne est relue : le plafond disponible a pu être consommé par les tickets précédents.
        disponible = Customer.objects.get(pk=client.pk).remaining_credit if client else Decimal("0")
        if choix == "cash":
            return self._repartir([{"m": "cash"}], total)
        if choix == "mobile":
            return self._repartir([{"m": "mobile_money", "op": operateur}], total)
        if choix == "carte":
            return self._repartir([{"m": "card"}], total)
        if choix == "cheque":
            return self._repartir([{"m": "bank"}], total)
        if choix == "mixte":
            moitie = self._palier(total / 2)
            if moitie <= 0 or moitie >= total:
                return self._repartir([{"m": "mobile_money", "op": operateur}], total)
            return self._repartir([{"m": "cash", "amt": int(moitie)}, {"m": "mobile_money", "op": operateur}], total)
        if client is not None and disponible >= total:
            return self._repartir([{"m": "credit"}], total)
        if client is not None and disponible > 0:
            # La part espèces est arrondie vers le haut : c'est elle qui absorbe les centimes,
            # sinon le crédit dépasserait le plafond de quelques francs.
            especes = (total - disponible).to_integral_value(rounding=ROUND_CEILING)
            return self._repartir([{"m": "cash", "amt": especes}, {"m": "credit"}], total)
        return self._repartir([{"m": "cash"}], total)

    def _repartir(self, intentions, total):
        """Transforme une intention de règlement en paiements qui couvrent exactement le total."""
        reste = quantize_money(total)
        rows = []
        for entry in intentions:
            method = entry["m"]
            amount = reste if entry.get("amt") is None else min(quantize_money(Decimal(entry["amt"])), reste)
            if amount <= 0:
                continue
            reste -= amount
            row = {"method": method, "amount": amount}
            if method == "cash":
                row["tendered"] = self._palier(amount)
            elif method == "mobile_money":
                row["operator"] = entry.get("op", "orange")
                row["reference"] = f"MM{abs(hash((method, str(total)))) % 10**10:010d}"
            elif method == "card":
                row["card_last4"] = self.rng.choice(["4312", "8890", "1047"])
            rows.append(row)
        if reste > 0 and rows:
            rows[-1]["amount"] = quantize_money(rows[-1]["amount"] + reste)
            if rows[-1]["method"] == "cash":
                rows[-1]["tendered"] = self._palier(rows[-1]["amount"])
        if not rows or reste > 0:
            rows = [{"method": "cash", "amount": quantize_money(total), "tendered": self._palier(total)}]
        return rows

    @staticmethod
    def _palier(montant):
        """Le client tend une coupe ronde : 4 300 FC deviennent 4 500 FC encaissés."""
        step = Decimal("500")
        value = quantize_money(montant)
        return (value / step).to_integral_value(rounding=ROUND_CEILING) * step

    # ------------------------------------------------------------------ stock et achats

    def _approvisionner(self, poste, lignes):
        """Commande ce qui manque avant d'encaisser ; renvoie False si le panier se vide."""
        branch = poste["branch"]
        manque = []
        for item, quantite in lignes.values():
            if not item["variante"].product.track_stock:
                continue
            disponible = available_quantity(branch, item["variante"])
            if disponible >= quantite:
                continue
            manque.append((item, (quantite - disponible) + self._couvre(item)))
        if manque:
            self._commander(poste, manque, urgent=True)
            for clef, (item, quantite) in list(lignes.items()):
                if not item["variante"].product.track_stock:
                    continue
                disponible = available_quantity(branch, item["variante"])
                if disponible <= 0:
                    del lignes[clef]
                elif disponible < quantite:
                    lignes[clef] = (item, disponible)
        return bool(lignes)

    def _couvre(self, item):
        """Marge de sécurité d'un réassort urgent : de quoi tenir jusqu'au prochain arrivage."""
        if item["prix"] >= 15000:
            return Decimal("4")
        if item["type"] == "weighted":
            return Decimal("8")
        return Decimal("24")

    def _arrivages(self, poste, jour):
        """Rythme des commandes : trois fois par semaine pour le frais, une fois pour le sec."""
        rythme = poste["rythme"]
        frais = jour.weekday() in (1, 3, 5)
        sec = jour.weekday() in ((1, 4) if poste["branch"].business_type == "supermarket" else (2,))
        pool = self._rayons_disponibles(poste)
        if sec:
            general = [i for rayon, items in pool["par_rayon"].items() if rayon not in ("frais", "bouche", "boulangerie")
                       for i in items if i["variante"].product.track_stock]
            if general:
                choix = self.rng.sample(general, k=min(len(general), self.rng.randint(4, 7)))
                self._commander(poste, [(i, self._quantite_commande(i)) for i in choix])
        if frais:
            frais_items = [i for rayon in ("frais", "bouche", "boulangerie") for i in pool["par_rayon"].get(rayon, [])
                           if i["variante"].product.track_stock]
            if frais_items:
                choix = [self.rng.choice(frais_items) for _ in range(self.rng.randint(2, 4))]
                self._commander(poste, [(i, self._quantite_commande(i)) for i in choix])

    def _quantite_commande(self, item):
        if item["type"] == "weighted":
            return Decimal(self.rng.randrange(8, 24))
        if item["prix"] >= 15000:
            return Decimal(self.rng.choice([2, 3, 4, 6]))
        return Decimal(self.rng.choice([12, 20, 24, 30, 40, 60]))

    def _commander(self, poste, lignes, urgent=False):
        """Bon de commande + réception du jour, avec facture fournisseur, lots et péremptions."""
        jour = self.horloge.jour
        by_supplier = {}
        for item, quantite in lignes:
            code = FOURNISSEUR_PAR_RAYON.get(item["rayon"], "FOU-CACAO")
            entries = by_supplier.setdefault(code, {})
            deja = entries.get(item["variante"].pk)
            if deja is None:
                entries[item["variante"].pk] = [item, Decimal(quantite)]
            else:
                deja[1] += Decimal(quantite)
        for code, articles in by_supplier.items():
            supplier = self.fournisseurs.get(code)
            if supplier is None:
                continue
            self.compteur_po += 1
            prefixe = "BC-HU" if urgent else "BC-H"
            order, created = PurchaseOrder.objects.get_or_create(
                company=self.company,
                reference=f"{prefixe}-{poste['code']}-{jour:%y%m%d}-{self.compteur_po}"[:32],
                defaults={
                    "branch": poste["branch"],
                    "supplier": supplier,
                    "status": PurchaseOrder.Status.ORDERED,
                    "order_date": jour,
                    "expected_date": jour,
                    "supplier_invoice_number": f"FAC-{supplier.code}-{jour:%y%m%d}-{self.compteur_po}"[:32],
                    "invoice_date": jour,
                    "created_by": poste["cashier"] if urgent else self.supervisor,
                    "notes": "Réassort urgent saisi depuis la caisse." if urgent
                    else "Commande hebdomadaire du point de vente.",
                },
            )
            if not created:
                continue
            for k, (item, quantite) in enumerate(articles.values(), start=1):
                variante = item["variante"]
                PurchaseOrderLine.objects.create(
                    order=order,
                    variant=variante,
                    quantity=quantite,
                    unit_cost=quantize_money(variante.cost * Decimal(self.rng.choice(["0.97", "1", "1", "1", "1.03"]))),
                    discount_percent=Decimal(self.rng.choice(["0", "0", "2.5", "5"])),
                    expiry_date=self._peremption(jour) if item["perime"] else None,
                    lot_code=f"LOT{jour:%y%m}{self.compteur_po:02d}{k}" if item["lots"] else "",
                    margin_type=PurchaseOrderLine.MarginType.PERCENT,
                    margin_value=Decimal("0") if self.rng.random() > 0.12 else Decimal(self.rng.choice(["25", "30", "35"])),
                )
            order.recalculate_totals()
            if not order.lines.exists():
                continue
            partiel = {line.id: (line.quantity * Decimal("0.6")).quantize(Decimal("1"))
                       for line in order.lines.all()} if self.rng.random() < 0.15 else None
            if partiel and all(v >= 1 for v in partiel.values()):
                self._tenter(
                    purchase_services.receive_purchase_order, order, self.supervisor,
                    received_lines=partiel, note="Réception partielle : un carton manque à l’enlèvement.",
                )
            else:
                self._tenter(
                    purchase_services.receive_purchase_order, order, self.supervisor,
                    note="Réception conforme au bon de livraison fournisseur.",
                )
            self._dater_receptions(order)
            self.stats["achats"] += 1

    def _dater_receptions(self, order):
        """``received_at`` a une valeur par défaut figée à l'import : il ne suit pas l'horloge simulée."""
        GoodsReceipt.objects.filter(order=order).update(received_at=self.horloge.moment)

    def _peremption(self, jour):
        """Quelques lots arrivent proches de la date limite : c'est ce qui allume la cloche."""
        if self.rng.random() < 0.12:
            return jour + timedelta(days=self.rng.randint(4, 16))
        return jour + timedelta(days=self.rng.randint(90, 540))

    # ------------------------------------------------------------------ autres écritures

    def _retours_et_annulations(self, poste, session, journees):
        if not journees:
            return
        if self.rng.random() < 0.12:
            sale = self.rng.choice(journees)
            line = sale.lines.order_by("position").last()
            if line is not None and line.quantity >= 1:
                self._tenter(
                    sale_services.create_return, sale,
                    lines=[{"sale_line": line.id, "quantity": Decimal("1")}],
                    reason=self.rng.choice(MOTIFS_RETOUR), user=self.supervisor,
                    restock=True, refund=self.rng.random() < 0.4, session=session,
                    idempotency_key=f"hist-ret-{sale.pk}"[:64],
                )
                self.stats["retours"] += 1
        if self.rng.random() < 0.06:
            candidate = next(
                (s for s in journees if s.status == s.Status.COMPLETED and s.credit_amount == 0 and s.cash_total > 0),
                None,
            )
            if candidate is not None:
                self._tenter(
                    sale_services.void_sale, candidate, self.admin,
                    "Erreur de saisie : article doublement encaissé.",
                )
                self.stats["annulations"] += 1

    def _casse(self, poste):
        pool = [i for i in self._rayons_disponibles(poste)["toutes"] if i["variante"].product.track_stock]
        if not pool:
            return
        item = self.rng.choice(pool)
        disponible = available_quantity(poste["branch"], item["variante"])
        if disponible <= 1:
            return
        quantite = Decimal("1") if item["type"] != "weighted" else min(Decimal("1"), disponible)
        quantite = min(quantite, disponible)
        adjust_stock(
            poste["branch"], item["variante"], -quantite,
            reason=self.rng.choice(MOTIFS_CASSE), created_by=self.supervisor,
            movement_type=MovementType.INVENTORY_LOSS,
        )

    def _depense(self, poste, session, jour):
        label, categorie, mini, maxi, methode = self.rng.choice(DEPENSES)
        cash_services.register_expense(Expense(
            company=self.company, branch=poste["branch"],
            session=session if methode == "cash" else None,
            label=label, category=categorie,
            amount=Decimal(self.rng.randrange(mini, maxi, 500)),
            reason=f"{label} — {jour:%B} {jour.year}",
            payment_method=methode, created_by=self.supervisor,
        ))
        self.stats["depenses"] += 1

    def _entree_sortie(self, poste, session):
        jour = self.horloge.jour
        if self.rng.random() < 0.5:
            cash_services.record_entry(
                session, self.supervisor, Decimal(self.rng.randrange(5000, 25000, 500)),
                "Apport de la banque pour la journée",
                idempotency_key=f"hist-ent-{poste['code']}-{jour:%Y%m%d}"[:64],
            )
        else:
            montant = min(Decimal(self.rng.randrange(4000, 20000, 500)), quantize_money(session.expected_fund / 3))
            if montant <= 0:
                return
            cash_services.record_exit(
                session, self.supervisor, montant, "Remise d’un excédent d’espèces au siège",
                idempotency_key=f"hist-sor-{poste['code']}-{jour:%Y%m%d}"[:64],
            )

    def _remboursements(self, poste, jour):
        for customer in self.clients:
            if self.rng.random() > 0.4:
                continue
            fresh = Customer.objects.get(pk=customer.pk)
            if fresh.credit_balance <= 0:
                continue
            self._tenter(
                customer_services.record_repayment, fresh,
                quantize_money(min(fresh.credit_balance, Decimal(self.rng.randrange(5000, 40000, 500)))),
                branch=poste["branch"], reason="Règlement du crédit client au guichet",
                created_by=self.supervisor,
                idempotency_key=f"hist-rem-{poste['code']}-{jour:%y%m%d}-{fresh.pk}"[:64],
            )

    def _transfert(self, poste, jour):
        autres = [p for p in self.postes if p["code"] != poste["code"]]
        if not autres:
            return
        cible = self.rng.choice(autres)["branch"]
        eligibles = [
            i for i in self._rayons_disponibles(poste)["toutes"]
            if i["variante"].product.track_stock and available_quantity(poste["branch"], i["variante"]) >= 6
        ]
        if not eligibles:
            return
        transfer, created = StockTransfer.objects.get_or_create(
            company=self.company,
            reference=f"TRF-H-{poste['code']}-{cible.code}-{jour:%y%m%d}"[:32],
            defaults={
                "source_branch": poste["branch"], "target_branch": cible, "requested_by": self.supervisor,
                "note": "Rééquilibrage entre succursales de la démonstration.",
            },
        )
        if not created:
            return
        for item in self.rng.sample(eligibles, k=min(len(eligibles), self.rng.randint(1, 3))):
            StockTransferLine.objects.get_or_create(
                transfer=transfer, variant=item["variante"],
                defaults={"quantity": min(available_quantity(poste["branch"], item["variante"]), Decimal("10"))},
            )
        if not transfer.lines.exists():
            return
        transfer_services.dispatch_transfer(transfer, self.supervisor)
        self.stats["transferts"] += 1
        if jour.weekday() < 5:
            self._tenter(transfer_services.receive_transfer, transfer, self.supervisor)

    def _cloturer(self, poste, session):
        self.horloge.poser(self.horloge.jour, 20, 15)
        expected = session.recomputed_expected()
        ecart = Decimal("0")
        motif = ""
        if self.rng.random() < 0.13:
            ecart = Decimal(self.rng.choice(["-1500", "-500", "-200", "200", "500", "1000"]))
            motif = self.rng.choice(MOTIFS_ECART)
            self.stats["ecarts"] += 1
        if expected + ecart < 0:
            ecart, motif = Decimal("0"), ""
        cash_services.close_session(session, poste["cashier"], quantize_money(expected + ecart), motif)

    # ------------------------------------------------------------------ archives, garde-fous, bilan

    def _archives(self):
        period = (self.jusqua.replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
        for poste in self.postes:
            if StockSnapshot.objects.filter(branch=poste["branch"], period=period).exists():
                continue
            data = build_snapshot_lines(poste["branch"])
            if not data["lines"]:
                continue
            self.horloge.poser(self.jusqua, 20, 45)
            StockSnapshot.objects.create(
                company=self.company, branch=poste["branch"], period=period,
                note=f"Archive mensuelle {period} de la démonstration.",
                total_items=data["total_items"], total_units=data["total_units"],
                cost_value=data["cost_value"], retail_value=data["retail_value"],
                lines=data["lines"], created_by=self.supervisor,
            )

    def _tenter(self, action, *args, **kwargs):
        """Écriture annexe : un refus métier la saute, elle ne fait jamais perdre la journée."""
        try:
            with transaction.atomic():
                return action(*args, **kwargs)
        except (BusinessRuleViolation, OutOfStock) as error:
            self.stdout.write(self.style.WARNING(f"    {getattr(action, '__name__', action)} ignoré : {error}"))
            return None

    def _rapport(self):
        self.stdout.write(self.style.SUCCESS(
            f"\nHistorique écrit du {self.depuis:%d/%m/%Y} au {self.jusqua:%d/%m/%Y} pour {self.company.name}."
        ))
        self.stdout.write(" · ".join(
            f"{label} : {value}" for label, value in [
                ("ventes", self.company.sales.count()),
                ("écritures de stock", self.company.stock_movements.count()),
                ("réceptions", self.stats["achats"]),
                ("transferts", self.stats["transferts"]),
                ("retours", self.stats["retours"]),
                ("annulations", self.stats["annulations"]),
                ("remises accordées", self.stats["remises"]),
                ("dépenses", self.stats["depenses"]),
                ("écarts de clôture", self.stats["ecarts"]),
                ("séances", self.stats["seances"]),
            ]
        ))
        self.stdout.write(
            f"Catalogue : {Product.objects.filter(company=self.company).count()} articles · "
            f"{ProductVariant.objects.filter(company=self.company).count()} variantes · "
            f"{Customer.objects.filter(company=self.company).count()} clients."
        )
        for poste in self.postes:
            branch = poste["branch"]
            self.stdout.write(
                f"  {branch.code} {branch.name} : {branch.sales.count()} ventes, "
                f"{branch.stock_movements.count()} mouvements, {branch.cash_sessions.count()} séances."
            )
        record_audit(
            action="settings", request=None, user=self.admin, company=self.company,
            reason="Historique de démonstration chargé (seed_historique)",
            changes={"depuis": str(self.depuis), "jusqua": str(self.jusqua), "ventes": self.stats["ventes"]},
        )
