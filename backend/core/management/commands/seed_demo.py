"""Demo dataset: company, branches, catalogue and a full month of POS activity.

Everything that carries a business meaning (stock, credit, loyalty, till, sales,
purchases, transfers) is written through the domain services, never by editing a
field by hand. The command is idempotent and can be re-run with ``--reset`` to
rebuild the whole demonstration from scratch.
"""

from datetime import timedelta
from decimal import ROUND_CEILING, Decimal

from django.conf import settings
from django.core.management.base import BaseCommand
from django.core.management import call_command
from django.db import transaction
from django.utils import timezone

from accounts.models import DEFAULT_ROLE_PERMISSIONS, Role, User, UserRole
from audit.services import record_audit
from branches.models import Branch
from companies.models import Company
from cash.models import CashRegister, Expense
from cash import services as cash_services
from core.module_catalog import PROFILE_MODULES
from core.models import Currency, ExchangeRate, TaxTemplate, quantize_money
from customers import services as customer_services
from customers.models import Customer
from inventory.services import available_quantity, initial_stock
from licensing.models import License
from products.models import Category, Product, ProductVariant
from products.services import ensure_default_variant, make_ean13
from purchases.models import PurchaseOrder, PurchaseOrderLine, Supplier
from purchases import services as purchase_services
from sales.models import PendingBasket
from sales import services as sale_services
from transfers.models import StockTransfer, StockTransferLine
from transfers import services as transfer_services

# A single shared demo password: it is what smoke_api and the docs log in with.
DEMO_PASSWORD = "Soleil#2026"

CATEGORIES = [
    ("boisson", "Boissons"),
    ("epicerie", "Épicerie"),
    ("frais", "Fruits & légumes"),
    ("hygiene", "Hygiène & pharmacie"),
    ("textile", "Textile"),
]

PRODUCTS = [
    ("Eau minérale 1,5 L", "BOI-0001", "boisson", 600, 420, 40),
    ("Riz parfumé 5 kg", "EPI-0102", "epicerie", 4800, 3900, 25),
    ("Huile végétale 1 L", "EPI-0110", "epicerie", 1500, 1180, 30),
    ("Tomates fraîches (kg)", "FRA-0201", "frais", 900, 650, 15),
    ("Savon de Marseille", "HYG-0310", "hygiene", 750, 520, 40),
    ("Shampoing 400 ml", "HYG-0322", "hygiene", 2200, 1650, 20),
    ("T-shirt coton", "TEX-0412", "textile", 5000, 3100, 15),
    ("Café soluble 100 g", "EPI-0135", "epicerie", 3200, 2500, 25),
    ("Paracétamol 500 mg", "PHA-0501", "hygiene", 1100, 780, 30),
    ("Jus d’ananas 1 L", "BOI-0022", "boisson", 1800, 1320, 30),
    ("Sucre en poudre 1 kg", "EPI-0140", "epicerie", 1050, 860, 50),
    ("Pompe à eau manuelle", "QUI-0601", "hygiene", 18500, 14200, 2),
]

# Vignettes livrées dans backend/media/products/ : servies en même origine que l'app, donc
# mises en cache par le service worker et visibles en réception même sans réseau.
PRODUCT_IMAGES = {
    "BOI-0001": "eau-minerale-1-5l.jpg",
    "BOI-0022": "jus-ananas-1l.jpg",
    "EPI-0102": "riz-parfume-5kg.jpg",
    "EPI-0110": "huile-vegetale-1l.jpg",
    "EPI-0135": "cafe-soluble-100g.jpg",
    "EPI-0140": "sucre-1kg.jpg",
    "FRA-0201": "tomates-fraiches.jpg",
    "HYG-0310": "savon-marseille.jpg",
    "HYG-0322": "shampoing-400ml.jpg",
    "PHA-0501": "paracetamol-500mg.jpg",
    "TEX-0412": "tshirt-coton.jpg",
    "QUI-0601": "pompe-a-eau-manuelle.jpg",
}
MEDIA_PREFIX = "/media/products/"

BRANCHES = [
    ("BLV01", "Marché Central", "Abidjan", "supermarket", True),
    ("COC02", "Cocody Mode", "Abidjan", "fashion", False),
    ("PHA03", "Pharmacie Nord", "Bouaké", "pharmacy", False),
    ("QUI04", "Quincaillerie Sud", "San-Pédro", "hardware", False),
]

STOCK_PLAN = {
    "BOI-0001": {1: 148, 2: 22, 3: 0},
    "EPI-0102": {1: 34, 2: 8, 3: 0},
    "EPI-0110": {1: 12, 2: 40, 3: 0},
    "FRA-0201": {1: 26, 2: 0, 3: 0},
    "HYG-0310": {1: 96, 2: 14, 3: 0},
    "HYG-0322": {1: 8, 2: 31, 3: 0},
    "TEX-0412": {1: 0, 2: 44, 3: 0},
    "EPI-0135": {1: 61, 2: 9, 3: 0},
    "PHA-0501": {1: 5, 2: 0, 3: 120},
    "BOI-0022": {1: 74, 2: 18, 3: 0},
    "EPI-0140": {1: 110, 2: 26, 3: 0},
    "QUI-0601": {1: 3, 2: 0, 3: 0},
}

TEXTILE_MATRIX = [("M", "Bleu nuit"), ("L", "Bleu nuit"), ("XL", "Bleu nuit")]

# name, type, phone, city, credit_limit, notes
CUSTOMERS = [
    ("Aïcha Bamba", "individual", "+225 07 01 00 00 01", "Abidjan", 0, "Fidèle depuis 2021."),
    ("Kouamé Adjoua", "individual", "+225 07 01 00 00 02", "Abidjan", 50000, "Règle souvent à crédit."),
    ("Ibrahim Sanogo", "individual", "+225 07 01 00 00 03", "Bouaké", 25000, ""),
    ("Fatou Diarra", "individual", "+225 07 01 00 00 04", "Bouaké", 0, ""),
    ("Société Soleil Logistique", "company", "+225 27 20 30 00 05", "Abidjan", 250000, "Compte entreprise."),
    ("Boutique Lagune SARL", "company", "+225 27 20 30 00 06", "Abidjan", 150000, "Revendeuse."),
    ("Restaurant Le Baobab", "company", "+225 27 20 30 00 07", "Abidjan", 100000, "Livraisons hebdomadaires."),
    ("Yao Konan", "individual", "+225 07 01 00 00 08", "San-Pédro", 75000, ""),
]

SUPPLIERS = [
    ("FOU-CACAO", "Import Cacao SARL", "M. Aké", "+225 27 20 40 10 10", "abidjan@importcacao.ci", "30 jours fin de mois"),
    ("FOU-BOISS", "Brasserie du Golfe", "Mme Zadi", "+225 07 40 20 30 40", "commandes@golfe.ci", "Comptant"),
    ("FOU-TEXT", "Grossiste Mode Lagune", "M. Traoré", "+225 05 60 70 80 90", "ventes@lagunemode.ci", "15 jours"),
    ("FOU-PHARM", "Pharma Distribution CI", "Dr. Koné", "+225 27 21 50 60 70", "dlg@pharmadist.ci", "60 jours"),
]

# branch, cashier key, customer name or None, lines[(tag,qty,discount)], pay spec, days ago, notes[, points]
# pay spec: list of {'m': method, 'amt': int|None(None = remainder), 'op': mobile operator}
SALES = [
    ("BLV01", "koffi", None, [("BOI-0001", 6, 0), ("EPI-0140", 2, 0)], [{"m": "cash"}], 6, ""),
    ("BLV01", "koffi", None, [("EPI-0102", 3, 0), ("EPI-0110", 2, 0)], [{"m": "mobile_money", "op": "orange"}], 6, ""),
    ("BLV01", "koffi", None, [("HYG-0310", 4, 0)], [{"m": "cash"}], 5, ""),
    ("BLV01", "koffi", None, [("EPI-0135", 5, 400), ("BOI-0022", 3, 0)], [{"m": "cash", "amt": 8000}, {"m": "mobile_money", "op": "wave"}], 5, "Panier mixte."),
    ("BLV01", "koffi", None, [("FRA-0201", 4, 0)], [{"m": "cash"}], 4, ""),
    ("BLV01", "koffi", "Kouamé Adjoua", [("BOI-0001", 20, 0)], [{"m": "credit"}], 4, "Crédit accordé en caisse."),
    ("BLV01", "koffi", None, [("EPI-0110", 4, 0)], [{"m": "cash"}], 3, ""),
    ("BLV01", "koffi", "Restaurant Le Baobab", [("EPI-0140", 20, 0), ("EPI-0102", 5, 0)], [{"m": "cash", "amt": 20000}, {"m": "credit"}], 3, "Livraison restaurant."),
    ("BLV01", "koffi", None, [("HYG-0322", 3, 0)], [{"m": "cash"}], 2, ""),
    ("BLV01", "koffi", "Yao Konan", [("BOI-0001", 20, 0)], [{"m": "cash"}], 1, "Fidélité utilisée.", 200),
    ("BLV01", "koffi", None, [("QUI-0601", 1, 0)], [{"m": "bank"}], 1, "Paiement par chèque."),
    ("BLV01", "koffi", "Société Soleil Logistique", [("EPI-0102", 10, 0)], [{"m": "credit"}], 0, "Commande entreprise."),
    ("BLV01", "koffi", None, [("BOI-0022", 6, 0), ("EPI-0140", 4, 0)], [{"m": "mobile_money", "op": "mtn"}], 0, ""),
    ("COC02", "aicha", None, [("TEX-0412:M", 2, 0)], [{"m": "cash"}], 5, ""),
    ("COC02", "aicha", None, [("TEX-0412:XL", 1, 0), ("HYG-0322", 2, 0)], [{"m": "card"}], 4, ""),
    ("COC02", "aicha", "Aïcha Bamba", [("TEX-0412:L", 3, 0)], [{"m": "cash"}], 2, "Cabine essayée."),
    ("COC02", "aicha", None, [("EPI-0110", 3, 0), ("BOI-0001", 4, 0)], [{"m": "mobile_money", "op": "wave"}], 1, ""),
    ("COC02", "aicha", None, [("EPI-0140", 5, 0)], [{"m": "cash"}], 0, ""),
    ("PHA03", "fatou", None, [("PHA-0501", 6, 0)], [{"m": "cash"}], 6, ""),
    ("PHA03", "fatou", "Fatou Diarra", [("PHA-0501", 10, 0)], [{"m": "cash"}], 3, ""),
    ("PHA03", "fatou", None, [("PHA-0501", 4, 0)], [{"m": "mobile_money", "op": "orange"}], 1, ""),
]

RETURNS = [("seed-sale-3", 0, 1, "Produit endommagé, échangé.", False),
           ("seed-sale-20", 0, 1, "Client trompé de dosage.", False)]

# reference, source, target, [(tag,qty)], action: pending|dispatch|receive|cancel
TRANSFERS = [
    ("TRF-DEMO-001", "BLV01", "COC02", [("EPI-0140", 5)], "pending"),
    ("TRF-DEMO-002", "BLV01", "COC02", [("EPI-0110", 6)], "dispatch"),
    ("TRF-DEMO-003", "BLV01", "PHA03", [("BOI-0001", 20)], "receive"),
    ("TRF-DEMO-004", "COC02", "BLV01", [("HYG-0322", 2)], "cancel"),
]

# reference, supplier code, branch, status, [(tag,qty)], received qty or None (all)
PURCHASES = [
    ("BC-DEMO-001", "FOU-CACAO", "BLV01", "ordered", [("EPI-0102", 30)], "all"),
    ("BC-DEMO-002", "FOU-BOISS", "BLV01", "ordered", [("BOI-0001", 100)], 40),
    ("BC-DEMO-003", "FOU-TEXT", "COC02", "ordered", [("TEX-0412:M", 20)], None),
    ("BC-DEMO-004", "FOU-PHARM", "PHA03", "draft", [("PHA-0501", 200)], None),
]


def _ceil_step(amount, step=500):
    value = quantize_money(amount)
    return (value / Decimal(step)).to_integral_value(rounding=ROUND_CEILING) * Decimal(step)


class Command(BaseCommand):
    help = "Charge un jeu de données de démonstration (idempotent, --reset pour reconstruire)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--reset",
            action="store_true",
            help="Vide la base avant de recharger le jeu de démonstration.",
        )

    def handle(self, *args, **options):
        if options.get("reset"):
            call_command("flush", interactive=False, verbosity=0)
            self.stdout.write("Base vidée (--reset), rechargement du jeu de démonstration…")
        with transaction.atomic():
            context = self._seed_base()
            self._seed_users(**context)
            self._seed_catalogue(**context)
            self._seed_registers(**context)
            self._seed_customers(**context)
            self._seed_sales(**context)
            self._seed_pending_baskets(**context)
            self._seed_cash_extra(**context)
            self._seed_purchases(**context)
            self._seed_transfers(**context)
            self._seed_licensing(**context)
            record_audit(
                action="settings",
                request=None,
                user=context["people"]["admin"],
                company=context["company"],
                reason="Jeu de démonstration chargé",
                changes={"branches": len(context["branches"]), "produits": len(PRODUCTS)},
            )
        self._report(context)

    def _seed_base(self):
        cdf, _ = Currency.objects.get_or_create(
            code="CDF", defaults={"name": "Franc congolais", "symbol": "FC", "decimal_places": 0}
        )
        usd, _ = Currency.objects.get_or_create(
            code="USD", defaults={"name": "Dollar américain", "symbol": "$", "decimal_places": 2}
        )
        # Taux par défaut 1 USD = 2 300 FC, modifiable dans Paramètres → Devises.
        ExchangeRate.objects.get_or_create(
            from_currency=usd,
            to_currency=cdf,
            effective_at=timezone.localdate(),
            defaults={"rate": Decimal("2300")},
        )

        company, _ = Company.objects.get_or_create(
            name="Groupe Soleil Commerce",
            defaults={
                "legal_name": "Soleil Commerce SA",
                "email": "contact@soleil.ci",
                "phone": "+225 27 20 30 40",
                "address": "Bd de la République, Marcory",
                "city": "Abidjan",
                "country": "Côte d’Ivoire",
                "tax_id": "CI-ABJ-2019-A-118",
                "base_currency": cdf,
                "timezone": "Africa/Abidjan",
                "business_type": "supermarket",
                "enabled_modules": sorted({m for mods in PROFILE_MODULES.values() for m in mods}),
                "max_branches": 6,
            },
        )
        for label, code, kind, rate, is_default in [
            ("TVA 0 %", "TVA0", "zero", 0, True),
            ("TVA 16 %", "TVA16", "standard", 16, False),
            ("Exonéré", "EXON", "exempt", 0, False),
        ]:
            TaxTemplate.objects.get_or_create(
                company=company,
                code=code,
                defaults={"name": label, "kind": kind, "rate": Decimal(rate), "is_default": is_default},
            )
        # Le taux par défaut est 0 % : la TVA ne s'applique que si le produit porte un taux.
        vat = TaxTemplate.objects.filter(company=company, code="TVA0").first()

        branches = []
        for code, name, city, profile, is_main in BRANCHES:
            branch, _ = Branch.objects.get_or_create(
                company=company,
                code=code,
                defaults={
                    "name": name,
                    "city": city,
                    "address": f"Quartier {city}",
                    "phone": "+225 07 00 00 00 00",
                    "email": f"{code.lower()}@soleil.ci",
                    "is_main": is_main,
                    "is_active": code != "QUI04",
                    "timezone": "Africa/Abidjan",
                    "currency": cdf,
                    "business_type": profile,
                    "enabled_modules": PROFILE_MODULES[profile],
                    "receipt_footer": "Merci de votre visite · À bientôt !",
                },
            )
            branches.append(branch)

        roles = {}
        for slug, permissions in DEFAULT_ROLE_PERMISSIONS.items():
            scope = None if slug == "super_admin" else company
            roles[slug], _ = Role.objects.update_or_create(
                slug=slug,
                company=scope,
                defaults={
                    "name": slug.replace("_", " ").title(),
                    "permissions": sorted(set(permissions)),
                    "is_system": True,
                    "is_active": True,
                },
            )
        return {
            "currency": cdf,
            "company": company,
            "vat": vat,
            "branches": branches,
            "branch_by_code": {b.code: b for b in branches},
            "roles": roles,
            "people": {},
        }

    def _make_user(self, roles, email, full_name, job_title, default_branch, branch_list, role, pin, super_admin=False):
        user, _ = User.objects.get_or_create(
            email=email,
            defaults={"username": email, "full_name": full_name, "job_title": job_title, "default_branch": default_branch},
        )
        user.phone = user.phone or f"+225 07 {pin} 00 00"
        if super_admin:
            user.is_staff = True
            user.is_superuser = True
            user.is_super_admin = True
        user.set_password(DEMO_PASSWORD)
        user.set_pin(pin)
        user.save()
        user.branches.set(branch_list)
        UserRole.objects.get_or_create(user=user, role=roles[role])
        return user

    def _seed_users(self, company, branches, roles, people, branch_by_code, **_):
        koffi = self._make_user(
            roles, "koffi.n@soleil.ci", "Koffi N’Guessan", "Caissier", branches[0], [branch_by_code["BLV01"]], "cashier", "135724"
        )
        admin = self._make_user(
            roles, "admin@soleil.ci", "Awa Traoré", "Directrice", branches[0], branches, "super_admin", "246824", super_admin=True
        )
        manager = self._make_user(
            roles, "marc.manager@soleil.ci", "Marc Kouassi", "Responsable régional", branches[0], branches, "manager", "909090"
        )
        aicha = self._make_user(
            roles, "aicha.cocody@soleil.ci", "Aïcha Coulibaly", "Caissière", branch_by_code["COC02"], [branch_by_code["COC02"]], "cashier", "112233"
        )
        fatou = self._make_user(
            roles, "fatou.pharma@soleil.ci", "Fatou Camara", "Caissière", branch_by_code["PHA03"], [branch_by_code["PHA03"]], "cashier", "334455"
        )
        people.update(admin=admin, manager=manager, koffi=koffi, aicha=aicha, fatou=fatou)
        self.users = people
        self.credentials = [
            (admin.email, "246824"), (manager.email, "909090"), (koffi.email, "135724"),
            (aicha.email, "112233"), (fatou.email, "334455"),
        ]

    def _seed_catalogue(self, company, currency, vat, branches, people, **_):
        admin = people["admin"]
        categories = {}
        for code, label in CATEGORIES:
            categories[code], _ = Category.objects.get_or_create(
                company=company, name=label, parent=None, defaults={"code": code.upper()}
            )

        for index, (name, sku, category, price, cost, minimum) in enumerate(PRODUCTS):
            product, _ = Product.objects.get_or_create(
                company=company,
                name=name,
                defaults={
                    "category": categories[category],
                    "type": "batch" if category == "frais" else "simple",
                    "base_unit": "kg" if category == "frais" else "unit",
                    "tax": vat,
                    "track_stock": True,
                    "min_stock": Decimal(minimum),
                    "cost_price": Decimal(cost),
                    "sale_price": Decimal(price),
                    "currency": currency,
                    "created_by": admin,
                    "tags": [sku],
                },
            )
            if sku == "TEX-0412":
                for size_index, (size, colour) in enumerate(TEXTILE_MATRIX):
                    # make_ean13() keeps only the first 12 digits: the variant index
                    # must sit inside that window or every size shares one barcode.
                    textile_variant, _ = ProductVariant.objects.get_or_create(
                        product=product,
                        sku=f"{sku}-{size}",
                        defaults={
                            "company": company,
                            "name": f"{name} · {size} · {colour}",
                            "barcode": make_ean13(f"61810{index:02d}{size_index}0000"),
                            "attributes": {"taille": size, "couleur": colour},
                            "price": Decimal(price),
                            "cost": Decimal(cost),
                            "currency": currency,
                            "min_stock": Decimal(minimum),
                            "is_default": size == "M",
                        },
                    )
                    self._attach_image(textile_variant, sku)
            self._attach_image(product, sku)
            ensure_default_variant(product)
            variants = list(product.variants.all())
            for branch_index, quantity in STOCK_PLAN[sku].items():
                branch = branches[branch_index - 1]
                for offset, item in enumerate(variants):
                    amount = quantity if offset == 0 else max(0, quantity - 6 * offset)
                    if amount and not item.stocks.filter(branch=branch).exists():
                        initial_stock(branch, item, Decimal(amount), created_by=admin, reason="Import de démonstration")

    def _attach_image(self, instance, sku):
        """Rattache la vignette livrée avec le dépôt ; ne touche jamais à un visuel déjà posé."""
        filename = PRODUCT_IMAGES.get(sku)
        if not filename or instance.image_urls:
            return
        if not (settings.MEDIA_ROOT / "products" / filename).exists():
            return
        instance.image_urls = [f"{MEDIA_PREFIX}{filename}"]
        instance.save(update_fields=["image_urls"])

    def _seed_licensing(self, company, **_):
        """Licence de démonstration à clé fixe : c'est elle qu'on saisit dans le .exe."""
        license_obj, created = License.objects.get_or_create(
            key="NPHA-DEMO-SOLEIL-2026",
            defaults={
                "company": company,
                "label": "Démonstration — 12 mois",
                "max_devices": 5,
                "expires_at": timezone.now() + timedelta(days=365),
                "notes": "Clé fixe du jeu de démonstration, à saisir dans l'application desktop.",
            },
        )
        if created:
            self.stdout.write(f"  licence de démonstration : {license_obj.key}")

    def _seed_registers(self, company, branches, branch_by_code, people, **_):
        admin = people["admin"]
        sessions = {}
        opening = {"BLV01": Decimal("20000"), "COC02": Decimal("15000"), "PHA03": Decimal("10000")}
        for code in ("BLV01", "COC02", "PHA03"):
            branch = branch_by_code[code]
            register, _ = CashRegister.objects.get_or_create(
                branch=branch,
                code=f"{code}-C1",
                defaults={
                    "company": company,
                    "name": f"Caisse principale {branch.name}",
                    "device_label": f"TP-{code}-01",
                    "opening_float": opening[code],
                    "created_by": admin,
                },
            )
            if register.open_session is None:
                sessions[code] = cash_services.open_session(register, admin, register.opening_float)
            else:
                sessions[code] = register.open_session
        self.tills = sessions
        self.registers = {code: CashRegister.objects.get(branch=branch_by_code[code], code=f"{code}-C1") for code in sessions}

    def _customer(self, company, admin, name, ctype, phone, city, limit, notes):
        customer, _ = Customer.objects.get_or_create(
            company=company,
            name=name,
            defaults={
                "customer_type": ctype,
                "phone": phone,
                "city": city,
                "address": f"Quartier {city}",
                "credit_limit": Decimal(limit),
                "notes": notes,
                "currency": company.base_currency,
                "created_by": admin,
            },
        )
        return customer

    def _seed_customers(self, company, branch_by_code, people, **_):
        admin = people["admin"]
        customers = {}
        for name, ctype, phone, city, limit, notes in CUSTOMERS:
            customers[name] = self._customer(company, admin, name, ctype, phone, city, limit, notes)
        self.clients = customers

        adjoua = customers["Kouamé Adjoua"]
        customer_services.record_debt(
            adjoua, Decimal("15000"), branch=branch_by_code["BLV01"], reason="Crédit accordé hors caisse",
            reference_type="Manual", created_by=admin, idempotency_key="seed-debt-adjoua",
        )
        customer_services.record_repayment(
            adjoua, Decimal("5000"), branch=branch_by_code["BLV01"], reason="Remboursement espèces au guichet",
            created_by=admin, idempotency_key="seed-repay-adjoua",
        )
        sanogo = customers["Ibrahim Sanogo"]
        customer_services.record_debt(
            sanogo, Decimal("8000"), branch=branch_by_code["PHA03"], reason="Avance sur commande",
            reference_type="Manual", created_by=admin, idempotency_key="seed-debt-sanogo",
        )
        customer_services.adjust_credit(
            sanogo, Decimal("2000"), "Régularisation solde après litige", created_by=admin, branch=branch_by_code["PHA03"]
        )
        baobab = customers["Aïcha Bamba"]
        customer_services.add_points(
            baobab, Decimal("300"), reason="Programme de parrainage", branch=branch_by_code["BLV01"], created_by=admin
        )
        customer_services.redeem_points(
            baobab, Decimal("100"), reason="Remise de bienvenue", branch=branch_by_code["BLV01"], created_by=admin
        )
        customer_services.add_points(
            customers["Yao Konan"], Decimal("500"), reason="Bonus fidélité anniversaire",
            branch=branch_by_code["BLV01"], created_by=admin
        )

    def _resolve_variant(self, tag):
        product_sku, _, size = tag.partition(":")
        variants = self.variant_index[product_sku]
        if size:
            for variant in variants:
                if (variant.attributes or {}).get("taille") == size:
                    return variant
            return variants[0]
        return variants[0]

    def _build_variant_index(self, company):
        index = {}
        for name, sku, *_ in PRODUCTS:
            product = Product.objects.filter(company=company, name=name).first()
            if product is not None:
                index[sku] = list(product.variants.all())
        return index

    def _line_total(self, variant, quantity, discount):
        gross = quantize_money(Decimal(variant.price) * Decimal(quantity))
        return gross - quantize_money(discount or 0)

    def _sale_total(self, lines):
        total = Decimal("0")
        for variant, quantity, discount in lines:
            total += self._line_total(variant, quantity, discount)
        return quantize_money(total)

    def _payments(self, spec, total):
        remaining = quantize_money(total)
        rows = []
        for entry in spec:
            method = entry["m"]
            amount = remaining if entry.get("amt") is None else quantize_money(Decimal(entry["amt"]))
            remaining -= amount
            row = {"method": method, "amount": amount}
            if method == "cash":
                row["tendered"] = _ceil_step(amount)
            elif method == "mobile_money":
                row["operator"] = entry.get("op", "orange")
                row["reference"] = f"MM{abs(hash(method + str(total))) % 10**10:010d}"
            elif method == "card":
                row["card_last4"] = "4312"
            rows.append(row)
        if remaining != 0:
            rows[-1]["amount"] = quantize_money(rows[-1]["amount"] + remaining)
            if rows[-1]["method"] == "cash":
                rows[-1]["tendered"] = _ceil_step(rows[-1]["amount"])
        return rows

    def _seed_sales(self, company, branch_by_code, people, **_):
        self.variant_index = self._build_variant_index(company)
        self.sales_by_key = {}
        pending_backdates = []
        for number, spec in enumerate(SALES, start=1):
            branch_code, cashier_key, customer_name, lines, pay_spec, days, notes = (list(spec) + [None] * 7)[:7]
            points = spec[7] if len(spec) > 7 else 0
            branch = branch_by_code[branch_code]
            resolved = [(self._resolve_variant(tag), Decimal(qty), Decimal(discount)) for tag, qty, discount in lines]
            for variant, qty, _ in resolved:
                if available_quantity(branch, variant) < qty:
                    raise RuntimeError(
                        f"Stock insuffisant en démo pour {variant.sku} à {branch.code} : "
                        f"demandé {qty}, disponible {available_quantity(branch, variant)}."
                    )
            key = f"seed-sale-{number}"
            grand = quantize_money(
                self._sale_total(resolved) - quantize_money(Decimal(points) * sale_services.LOYALTY_POINT_VALUE)
            )
            sale, created = sale_services.create_sale(
                branch=branch,
                cashier=people[cashier_key],
                lines=[{"variant": v.id, "quantity": q, "discount_total": d} for v, q, d in resolved],
                payments=self._payments(pay_spec, grand),
                customer=self.clients.get(customer_name) if customer_name else None,
                register=self.registers[branch_code],
                session=self.tills[branch_code],
                notes=notes or "",
                idempotency_key=key,
                points_redeemed=points,
            )
            self.sales_by_key[key] = sale
            if created:
                pending_backdates.append((sale, days))

        for sale, days in pending_backdates:
            self._backdate(sale, days)

        for key, line_index, quantity, reason, _ in RETURNS:
            sale = self.sales_by_key.get(key)
            if sale is None:
                continue
            line = sale.lines.all()[line_index] if line_index < sale.lines.count() else sale.lines.first()
            if line is None:
                continue
            sale_services.create_return(
                sale,
                lines=[{"sale_line": line.id, "quantity": Decimal(quantity)}],
                reason=reason,
                user=self.users["manager"],
                restock=True,
                refund=False,
                idempotency_key=f"seed-return-{key}",
            )

        void_sale = self.sales_by_key.get("seed-sale-7")
        if void_sale is not None and void_sale.status == void_sale.Status.COMPLETED:
            sale_services.void_sale(void_sale, self.users["admin"], "Erreur de saisie au clavier", request=None)

    def _backdate(self, sale, days):
        if not days:
            return
        moment = timezone.now() - timedelta(days=days)
        sale.__class__.objects.filter(pk=sale.pk).update(created_at=moment)
        sale.payments.model.objects.filter(sale=sale).update(created_at=moment)

    def _seed_purchases(self, company, branch_by_code, people, **_):
        admin = people["admin"]
        for code, name, contact, phone, email, terms in SUPPLIERS:
            Supplier.objects.get_or_create(
                company=company,
                code=code,
                defaults={
                    "name": name, "contact": contact, "phone": phone, "email": email,
                    "payment_terms": terms, "address": "Zone industrielle, Abidjan",
                },
            )
        for reference, supplier_code, branch_code, status, order_lines, received in PURCHASES:
            supplier = Supplier.objects.get(company=company, code=supplier_code)
            branch = branch_by_code[branch_code]
            order, created = PurchaseOrder.objects.get_or_create(
                company=company,
                reference=reference,
                defaults={
                    "supplier": supplier, "branch": branch, "status": status,
                    "expected_date": timezone.localdate() + timedelta(days=5),
                    "notes": "Bon de commande de démonstration.",
                },
            )
            for tag, qty in order_lines:
                variant = self._resolve_variant(tag)
                PurchaseOrderLine.objects.get_or_create(
                    order=order, variant=variant, defaults={"quantity": Decimal(qty), "unit_cost": variant.cost}
                )
            order.recalculate_totals()
            if created and received is not None and order.status not in (
                PurchaseOrder.Status.RECEIVED, PurchaseOrder.Status.CANCELLED
            ):
                lines = list(order.lines.all())
                if received == "all":
                    purchase_services.receive_purchase_order(order, admin, note="Réception complète")
                else:
                    partial = {lines[0].id: Decimal(received)}
                    purchase_services.receive_purchase_order(order, admin, received_lines=partial, note="Réception partielle")

    def _seed_transfers(self, company, branch_by_code, people, **_):
        admin = people["admin"]
        for reference, source, target, order_lines, action in TRANSFERS:
            transfer, created = StockTransfer.objects.get_or_create(
                company=company,
                reference=reference,
                defaults={
                    "source_branch": branch_by_code[source], "target_branch": branch_by_code[target],
                    "requested_by": admin, "note": "Mouvement inter-bancs de démonstration.",
                },
            )
            for tag, qty in order_lines:
                variant = self._resolve_variant(tag)
                StockTransferLine.objects.get_or_create(
                    transfer=transfer, variant=variant, defaults={"quantity": Decimal(qty)}
                )
            if not created:
                continue
            if action in ("dispatch", "receive"):
                transfer_services.dispatch_transfer(transfer, admin)
            if action == "receive":
                transfer_services.receive_transfer(transfer, admin)
            if action == "cancel":
                transfer_services.cancel_transfer(transfer, admin)

    def _seed_cash_extra(self, company, branch_by_code, people, **_):
        admin = people["admin"]
        till = self.tills.get("BLV01")
        if till is not None and till.is_open:
            cash_services.record_entry(till, admin, Decimal("10000"), "Apport banque (rapprochement)", idempotency_key="seed-cash-entry")
            cash_services.record_exit(till, admin, Decimal("5000"), "Retrait GEDS mensuel", idempotency_key="seed-cash-exit")
            expense = Expense(
                company=company, branch=branch_by_code["BLV01"], session=till, label="Facture SODECI",
                category="fluides", amount=Decimal("7500"), reason="Eau du point de vente",
                payment_method=Expense.Method.CASH, created_by=admin,
            )
            cash_services.register_expense(expense)
        pha = self.tills.get("PHA03")
        if pha is not None and pha.is_open:
            cash_services.record_entry(pha, admin, Decimal("5000"), "Fond complémentaire", idempotency_key="seed-cash-pha")

    def _seed_pending_baskets(self, company, branch_by_code, people, **_):
        admin = people["admin"]
        specs = [
            ("BLV01", "Panier 2", [("BOI-0001", 3), ("EPI-0140", 2)], None),
            ("COC02", "Panier 1", [("TEX-0412:M", 1), ("EPI-0110", 2)], "Client en train d’essayer."),
        ]
        for branch_code, label, lines, notes in specs:
            branch = branch_by_code[branch_code]
            payload = []
            preview = Decimal("0")
            for tag, qty in lines:
                variant = self._resolve_variant(tag)
                payload.append({"variant": variant.id, "quantity": str(qty)})
                preview += quantize_money(Decimal(variant.price) * Decimal(qty))
            PendingBasket.objects.get_or_create(
                branch=branch,
                label=label,
                status=PendingBasket.Status.OPEN,
                defaults={
                    "company": company, "register": self.registers[branch_code], "held_by": admin,
                    "lines": payload, "notes": notes or "", "total_preview": quantize_money(preview),
                },
            )

    def _report(self, context):
        company = context["company"]
        counts = {
            "branches": Branch.objects.filter(company=company).count(),
            "utilisateurs": User.objects.count(),
            "produits": Product.objects.filter(company=company).count(),
            "variantes": ProductVariant.objects.filter(company=company).count(),
            "clients": Customer.objects.filter(company=company).count(),
            "ventes": company.sales.count(),
            "paniers en attente": PendingBasket.objects.filter(company=company, status="open").count(),
            "retours": company.returns.count(),
            "fournisseurs": company.suppliers.count(),
            "bons de commande": company.purchase_orders.count(),
            "transferts": company.stock_transfers.count(),
            "caisses": company.registers.count(),
            "séances ouvertes": company.cash_sessions.filter(status="open").count(),
        }
        summary = " · ".join(f"{label} : {value}" for label, value in counts.items())
        self.stdout.write(self.style.SUCCESS(f"\nDémo prête ({company.name}).\n{summary}\n"))
        self.stdout.write(f"Identifiants de démonstration — mot de passe commun : {DEMO_PASSWORD}")
        for email, pin in self.credentials:
            self.stdout.write(f"  - {email}  /  {DEMO_PASSWORD}  (PIN caisse {pin})")
