"""Module catalogue: which features each business profile turns on."""

MODULES = {
    "catalog": "Catalogue produits",
    "stock": "Stocks et inventaires",
    "transfers": "Transferts entre branches",
    "purchases": "Achats fournisseurs",
    "pos": "Point de vente",
    "customers": "Clients et fidélité",
    "credit": "Crédit client",
    "cash": "Caisse",
    "expenses": "Dépenses",
    "returns": "Retours et avoirs",
    "promotions": "Promotions et remises",
    "reports": "Rapports",
    "audit": "Journal d'audit",
    "notifications": "Notifications",
    "backups": "Sauvegardes",
    "printing": "Impression tickets",
    "offline": "Mode hors-ligne",
    "multi_currency": "Multi-devise",
    "tax": "Gestion fiscale",
    "lots": "Lots et péremption",
    "weighted": "Produits pondérés",
    "mobile_money": "Mobile Money",
}

PROFILE_MODULES = {
    "supermarket": [
        "catalog", "stock", "transfers", "purchases", "pos", "customers", "cash", "expenses", "returns",
        "promotions", "reports", "audit", "notifications", "backups", "printing", "offline", "multi_currency",
        "tax", "lots", "weighted", "mobile_money",
    ],
    "fashion": [
        "catalog", "stock", "transfers", "purchases", "pos", "customers", "credit", "cash", "expenses",
        "returns", "promotions", "reports", "audit", "notifications", "backups", "printing", "offline",
        "multi_currency", "tax", "mobile_money",
    ],
    "general": [
        "catalog", "stock", "transfers", "purchases", "pos", "customers", "credit", "cash", "expenses",
        "returns", "promotions", "reports", "audit", "notifications", "backups", "printing", "offline",
        "multi_currency", "tax", "mobile_money",
    ],
    "pharmacy": [
        "catalog", "stock", "transfers", "purchases", "pos", "customers", "cash", "expenses", "returns",
        "promotions", "reports", "audit", "notifications", "backups", "printing", "offline", "multi_currency", "tax", "lots",
    ],
    "hardware": [
        "catalog", "stock", "transfers", "purchases", "pos", "customers", "credit", "cash", "expenses",
        "returns", "promotions", "reports", "audit", "notifications", "backups", "printing", "offline",
        "multi_currency", "tax",
    ],
    "restaurant": [
        "catalog", "stock", "purchases", "pos", "customers", "credit", "cash", "expenses", "promotions",
        "reports", "audit", "notifications", "backups", "printing", "offline", "multi_currency", "tax",
        "mobile_money",
    ],
}


def modules_for(business_type):
    return PROFILE_MODULES.get(business_type, PROFILE_MODULES["general"])


def enabled_for(branch, company):
    """Branch settings win over company settings, profile defaults fill the gaps."""
    explicit = branch.enabled_modules or company.enabled_modules
    if explicit:
        return [key for key, label in MODULES.items() if key in explicit]
    return modules_for(branch.effective_business_type)
