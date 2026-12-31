"""Catalogue of permission codes used across the platform."""

COMPANY_VIEW = "company.view"
COMPANY_MANAGE = "company.manage"
BRANCH_VIEW = "branch.view"
BRANCH_MANAGE = "branch.manage"
USER_VIEW = "user.view"
USER_MANAGE = "user.manage"
ROLE_MANAGE = "role.manage"
PRODUCT_VIEW = "product.view"
PRODUCT_MANAGE = "product.manage"
PRODUCT_IMPORT = "product.import"
PRODUCT_PRICE = "product.price"
PRODUCT_COST = "product.cost"
STOCK_VIEW = "stock.view"
STOCK_QUANTITY = "stock.quantity"
STOCK_COUNT = "stock.count"
STOCK_VALIDATE = "stock.validate"
STOCK_ADJUST = "stock.adjust"
STOCK_OUT_OF_STOCK_SALE = "stock.allow_negative"
TRANSFER_VIEW = "transfer.view"
TRANSFER_MANAGE = "transfer.manage"
SUPPLIER_MANAGE = "supplier.manage"
PURCHASE_MANAGE = "purchase.manage"
SALE_VIEW = "sale.view"
SALE_VIEW_ALL = "sale.view.all"
SALE_CREATE = "sale.create"
SALE_VOID = "sale.void"
DISCOUNT_APPLY = "sale.discount"
DISCOUNT_APPROVE = "sale.discount.approve"
CASH_VIEW = "cash.view"
CASH_SHIFT = "cash.shift"
CASH_MANAGE = "cash.manage"
CASH_CLOSE = "cash.close"
EXPENSE_MANAGE = "expense.manage"
CUSTOMER_VIEW = "customer.view"
CUSTOMER_MANAGE = "customer.manage"
CREDIT_MANAGE = "credit.manage"
LOYALTY_MANAGE = "loyalty.manage"
RETURN_MANAGE = "return.manage"
PROMOTION_MANAGE = "promotion.manage"
NOTIFICATION_MANAGE = "notification.manage"
REPORT_VIEW = "report.view"
REPORT_FINANCIAL = "report.financial"
AUDIT_VIEW = "audit.view"
SETTINGS_MANAGE = "settings.manage"
UPDATE_MANAGE = "update.manage"
BACKUP_MANAGE = "backup.manage"
PRINT_MANAGE = "print.manage"

ALL_PERMISSIONS = {
    COMPANY_VIEW: "Consulter les entreprises",
    COMPANY_MANAGE: "Créer et modifier les entreprises",
    BRANCH_VIEW: "Consulter les branches",
    BRANCH_MANAGE: "Créer et modifier les branches",
    USER_VIEW: "Consulter les utilisateurs",
    USER_MANAGE: "Créer et modifier les utilisateurs",
    ROLE_MANAGE: "Gérer les rôles et permissions",
    PRODUCT_VIEW: "Consulter le catalogue",
    PRODUCT_MANAGE: "Gérer produits et variantes (hors prix de vente)",
    PRODUCT_IMPORT: "Importer des produits",
    PRODUCT_PRICE: "Modifier les prix de vente et les prix d'achat",
    PRODUCT_COST: "Voir les prix d'achat, coûts et marges",
    STOCK_VIEW: "Consulter les stocks",
    STOCK_QUANTITY: "Voir les quantités exactes et la valeur du stock",
    STOCK_COUNT: "Compter le stock (inventaire mobile / scan)",
    STOCK_VALIDATE: "Valider définitivement les entrées et écarts d'inventaire",
    STOCK_ADJUST: "Ajuster les stocks",
    STOCK_OUT_OF_STOCK_SALE: "Vendre au-delà du stock disponible",
    TRANSFER_VIEW: "Consulter les transferts",
    TRANSFER_MANAGE: "Créer et valider les transferts",
    SUPPLIER_MANAGE: "Gérer les fournisseurs",
    PURCHASE_MANAGE: "Gérer les achats",
    SALE_VIEW: "Consulter les ventes",
    SALE_VIEW_ALL: "Consulter les ventes de tous les caissiers",
    SALE_CREATE: "Enregistrer une vente",
    SALE_VOID: "Annuler une vente",
    DISCOUNT_APPLY: "Appliquer une remise",
    DISCOUNT_APPROVE: "Approuver une remise au-delà du seuil (gérant)",
    CASH_VIEW: "Consulter la caisse",
    CASH_SHIFT: "Ouvrir et clôturer sa propre caisse du jour, avec le fond fixé par le gérant",
    CASH_MANAGE: "Ouvrir la caisse avec le fond choisi, enregistrer les entrées et sorties",
    CASH_CLOSE: "Clôturer n'importe quelle séance de caisse",
    EXPENSE_MANAGE: "Enregistrer une dépense",
    CUSTOMER_VIEW: "Consulter les clients",
    CUSTOMER_MANAGE: "Gérer les clients",
    CREDIT_MANAGE: "Gérer le crédit client",
    LOYALTY_MANAGE: "Gérer la fidélité",
    RETURN_MANAGE: "Gérer les retours et avoirs",
    PROMOTION_MANAGE: "Gérer les promotions",
    NOTIFICATION_MANAGE: "Publier et gérer les notifications",
    REPORT_VIEW: "Consulter les rapports",
    REPORT_FINANCIAL: "Voir le chiffre d'affaires global, les marges et les rapports financiers",
    AUDIT_VIEW: "Consulter le journal d'audit",
    SETTINGS_MANAGE: "Modifier les paramètres système",
    UPDATE_MANAGE: "Déclencher les mises à jour de l'application",
    BACKUP_MANAGE: "Déclencher et restaurer les sauvegardes",
    PRINT_MANAGE: "Configurer l'impression",
}

READ_ONLY = {COMPANY_VIEW, BRANCH_VIEW, USER_VIEW, PRODUCT_VIEW, STOCK_VIEW, TRANSFER_VIEW,
             SALE_VIEW, CASH_VIEW, CUSTOMER_VIEW, REPORT_VIEW, AUDIT_VIEW}
WRITE_ONLY = set(ALL_PERMISSIONS) - READ_ONLY
