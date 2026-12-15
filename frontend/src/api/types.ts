import type { BranchBrief, SessionUser } from './session'

export type { BranchBrief, SessionUser }

export type Status = 'active' | 'inactive' | 'archived'

/** Un visage de l'écran de caisse : le strict nécessaire pour choisir qui encaisse. */
export type PinOperator = { id: number; name: string; job_title: string; branch: string }

export type Company = {
  id: number
  name: string
  legal_name: string
  email: string
  phone: string
  city: string
  country: string
  tax_id: string
  logo: string
  invoice_initials: string
  tax_enabled: boolean
  base_currency: number | null
  timezone: string
  business_type: string
  business_type_label: string
  enabled_modules: string[]
  max_branches: number | null
  status: Status
  branch_count: number
}

export type Branch = {
  id: number
  company: number
  company_name: string
  name: string
  code: string
  address: string
  city: string
  phone: string
  email: string
  is_main: boolean
  is_active: boolean
  timezone: string
  currency: number | null
  effective_currency: string
  business_type: string
  business_type_label: string
  enabled_modules: string[]
  receipt_footer: string
  manager: string
  user_count: number
}

export type Category = {
  id: number
  company: number
  parent: number | null
  name: string
  code: string
  icon: string
  /** Couleur du rayon, hexadécimale ; vide = couleur par défaut du thème. */
  color: string
  sort_order: number
  allow_negative_stock: boolean
  status: Status
  full_path: string
  product_count: number
  /** Les unités de base réellement rangées dans ce rayon ; absent d'un cache de lecture ancien. */
  base_units?: string[]
  /** Ce que le rayon pèse en stock, calculé serveur : c'est ce que le gérant veut voir ici. */
  stock_quantity: string | null
  stock_value: string | null
}

export type Product = {
  id: number
  company: number
  category: number | null
  category_name: string
  name: string
  description: string
  brand: string
  type: string
  base_unit: string
  tax: number | null
  track_stock: boolean
  is_weighted: boolean
  has_lots: boolean
  has_expiry: boolean
  min_stock: string
  cost_price: string
  sale_price: string
  default_price: string
  currency: string
  tags: string[]
  image_urls: string[]
  status: Status
  variant_count: number
  variants: ProductVariant[]
}

export type ProductVariant = {
  id: number
  product: number
  product_name: string
  category: number | null
  company: number
  name: string
  sku: string
  barcode: string
  attributes: Record<string, string>
  price: string
  cost: string
  currency: string
  unit_weight: string
  is_default: boolean
  min_stock: string
  max_stock: string | null
  image_urls: string[]
  status: Status
  stock: string | null
  total_stock: string
}

/** Ce que l'import CSV répond, en aperçu comme en importation définitive. */
export type ImportReport = {
  dry_run: boolean
  created: { row: number; name: string; sku?: string; code?: string }[]
  updated: { row: number; name: string; sku?: string; code?: string }[]
  skipped: { row: number; name?: string; sku?: string; reason: string }[]
  errors: { row: number; field: string; message: string }[]
  warnings?: string[]
  summary: { created: number; updated: number; skipped: number; errors: number; categories: number }
}

export type Stock = {
  id: number
  company: number
  branch: number
  branch_name: string
  branch_code: string
  variant: number
  variant_name: string
  product_name: string
  sku: string
  barcode: string
  price: string
  cost: string
  quantity: string
  reserved: string
  available: string
  min_qty: string | null
  max_qty: string | null
  is_low: boolean
  value: string
  last_movement_at: string | null
}

export type StockMovement = {
  id: number
  branch: number
  branch_name: string
  variant: number
  sku: string
  product_name: string
  lot: string
  movement_type: string
  movement_type_label: string
  quantity: string
  balance_after: string
  unit_cost: string
  reason: string
  reference_type: string
  reference_id: string
  created_by_name: string
  created_at: string
}

export type StockSnapshotLine = {
  variant: number
  sku: string
  barcode: string
  product_name: string
  variant_name: string
  quantity: string
  min_qty: string
  unit_cost: string
  unit_price: string
  cost_value: string
  retail_value: string
}

export type StockSnapshot = {
  id: number
  company: number
  branch: number
  branch_name: string
  branch_code: string
  period: string
  note: string
  total_items: number
  total_units: string
  cost_value: string
  retail_value: string
  lines: StockSnapshotLine[]
  created_by_name: string
  created_at: string
}

export type SaleLine = {
  id: number
  variant: number
  product_name: string
  variant_name: string
  sku: string
  barcode: string
  quantity: string
  unit_price: string
  unit_cost: string
  discount_total: string
  tax_rate: string
  tax_amount: string
  net_amount: string
  line_total: string
  returned_quantity: string
  position: number
}

export type Payment = {
  id: number
  sale: number
  method: 'cash' | 'card' | 'mobile_money' | 'bank' | 'credit'
  method_label: string
  operator: string
  amount: string
  tendered: string | null
  change: string | null
  reference: string
  card_last4: string
  created_at: string
}

export type SaleStatus = 'completed' | 'voided' | 'partially_returned' | 'returned'

export type Sale = {
  id: number
  number: string
  status: SaleStatus
  status_label: string
  source: 'online' | 'offline'
  source_label: string
  company: number
  branch: number
  branch_name: string
  register: number | null
  session: number | null
  customer: CustomerBrief | null
  cashier: number | null
  cashier_name: string
  currency: string
  subtotal: string
  discount_total: string
  loyalty_discount: string
  tax_total: string
  total_without_tax: string
  grand_total: string
  paid_total: string
  cash_total: string
  change_total: string
  credit_amount: string
  balance_due: string
  points_earned: number
  points_redeemed: number
  notes: string
  client_reference: string
  voided_at: string | null
  void_reason: string
  occurred_at: string
  created_at: string
  /** Accord du gérant quand la remise a dépassé le seuil ; null sous le seuil. */
  discount_approval: {
    id: string
    percent: string
    amount: string
    approver: string
    approved_at: string | null
  } | null
  lines: SaleLine[]
  payments: Payment[]
}

export type PendingBasket = {
  id: number
  company: number
  branch: number
  branch_name: string
  register: number | null
  label: string
  status: 'open' | 'converted' | 'discarded'
  status_label: string
  customer: number | null
  held_by: number | null
  lines: { variant: number; quantity: string }[]
  notes: string
  total_preview: string
  sale: number | null
  created_at: string
}

export type CustomerBrief = {
  id: number
  name: string
  code: string
  phone: string
  customer_type: string
  credit_balance: string
  loyalty_points: number
}

export type Customer = CustomerBrief & {
  company: number
  email: string
  city: string
  address: string
  area: string
  commune: string
  account_group: string
  sub_group: string
  sales_person: string
  tax_id: string
  id_nat: string
  rccm: string
  currency: string | null
  credit_limit: string
  remaining_credit: string
  total_spent: string
  last_purchase_at: string | null
  status: Status
  notes: string
  is_debtor: boolean
}

export type CreditMovement = {
  id: number
  customer: number
  branch: number | null
  direction: 'sale_debt' | 'repayment' | 'adjustment'
  direction_label?: string
  amount: string
  balance_after: string
  reason: string
  reference_type: string
  reference_id: string
  created_by_name?: string
  created_at: string
}

export type LoyaltyEntry = {
  id: number
  customer: number
  branch: number | null
  points: number
  balance_after: number
  reason: string
  accrual: 'purchase' | 'manual' | 'redemption'
  reference_type: string
  reference_id: string
  created_at: string
}

export type CashRegister = {
  id: number
  company: number
  branch: number
  branch_name: string
  name: string
  code: string
  device_label: string
  /** Fond remis dans ce tiroir chaque matin, réglé par le gérant : le caissier ne le choisit pas. */
  opening_float: string
  status: Status
  is_open: boolean
  open_session: number | null
}

export type CashSession = {
  id: number
  company: number
  branch: number
  branch_name: string
  register: number
  register_name: string
  status: 'open' | 'closed'
  opening_fund: string
  expected_fund: string
  physical_fund: string | null
  difference: string | null
  closing_reason: string
  opened_by: number
  opened_by_name: string
  opened_at: string
  closed_by?: number | null
  closed_at: string | null
  cash_sales: string
  expenses_total: string
  movements_count: number
}

export type CashMovement = {
  id: number
  session: number
  branch: number
  kind: string
  kind_label: string
  amount: string
  balance_after: string
  reason: string
  reference_type: string
  created_by_name: string
  created_at: string
}

/** Envelope de /cash-sessions/current/ : la séance ouverte du moment, son journal et les registres libres. */
export type CashCurrent = {
  session: CashSession | null
  movements?: CashMovement[]
  registers?: CashRegister[]
}

export type CashReport = {
  session?: CashSession
  totals?: { kind: string; total: string }[]
  expenses?: Expense[]
}

export type Expense = {
  id: number
  company: number
  branch: number
  branch_name: string
  session: number | null
  label: string
  category: string
  amount: string
  reason: string
  payment_method: string
  receipt_url: string
  created_at: string
}

export type TransferLine = {
  id: number
  variant: number
  variant_sku: string
  variant_name: string
  product_name: string
  quantity: string
  received_quantity: string
  lot: string
}

export type StockTransfer = {
  id: number
  company: number
  from_branch: number
  to_branch: number
  source_branch_name: string
  target_branch_name: string
  reference: string
  status: string
  status_label: string
  note: string
  requested_by_name: string
  approved_by_name: string
  received_by_name: string
  estimated_value: string
  total_items: string
  lines: TransferLine[]
  created_at: string
}

export type Supplier = {
  id: number
  company: number
  name: string
  code: string
  contact: string
  phone: string
  email: string
  address: string
  notes: string
  payment_terms: number
  status: Status
}

/** Une ligne d'entrée : ce qui est saisi + ce que le serveur calcule. */export type PurchaseEntryLine = {
  id: number
  variant: number
  variant_sku: string
  product_name: string
  image_url: string
  quantity: string
  received_quantity: string
  unit_cost: string
  discount_percent: string
  /** Date de péremption du lot, facultative. */
  expiry_date: string | null
  lot_code: string
  margin_type: 'percent' | 'amount'
  margin_value: string
  /** Prix de vente forcé par le gérant ; vide = prix calculé depuis la marge. */
  sale_price: string | null
  unit_landed_cost: string
  line_total: string
  suggested_sale_price: string | null
  expected_benefit: string
}

export type GoodsReceiptBrief = {
  id: number
  reference: string
  /** Horodatage complet de l'entrée : l'écran l'affiche à la minute près. */
  received_at: string
  received_by: string
  /** Arrive avec la 1.0.3 : un poste qui relit son cache de lecture ne l'a pas. */
  received_by_id?: number | null
  received_by_role_slugs?: string[]
}

export type PurchaseOrder = {
  id: number
  company: number
  branch: number
  branch_name: string
  supplier: number
  supplier_name: string
  reference: string
  status: string
  status_label: string
  order_date: string
  expected_date: string | null
  /** La pièce papier du fournisseur, numérotée et datée, pour la retrouver. */
  supplier_invoice_number: string
  invoice_date: string | null
  /** Qui a saisi le bon : absent du cache d'un poste qui n'a pas rechargé. */
  created_by?: number | null
  created_by_name?: string
  created_by_role_slugs?: string[]
  notes: string
  subtotal: string
  tax_total: string
  total: string
  /** Ce qui a réellement été payé (remise déduite) et le gain prévisionnel. */
  cost_total: string
  benefit_total: string
  lines: PurchaseEntryLine[]
  receipts: GoodsReceiptBrief[]
}

export type AuditEntry = {
  id: number
  company: number | null
  company_name: string
  branch: number | null
  branch_name?: string
  user: number | null
  user_label: string
  action: string
  action_label: string
  model_name: string
  object_id: string
  reason: string
  changes: Record<string, unknown>
  ip_address: string | null
  request_id: string
  created_at: string
}

export type DashboardSummary = {
  branch: number | null
  enabled_modules: string[]
  kpis: {
    branches: number
    active_users: number
    products: number
    variants: number
    stock_units: string
    stock_cost_value: string
    stock_retail_value: string
    low_stock: number
    out_of_stock: number
    sales_today: string
    sales_count_today: number
    cash_today: string
    expenses_today: string
    open_sessions: number
    debtors: number
  }
  sales: {
    series: { date: string; label: string; total: string; count: number }[]
    payment_mix: { method: string; label: string; amount: string; count: number }[]
    top_products: { sku: string; name: string; units: string; revenue: string }[]
    branch_performance: { branch: number; name: string; total: string; count: number }[]
  }
  alerts: {
    low_stock: { variant: number; sku: string; product: string; branch: number; branch_name: string; quantity: string; threshold: string }[]
    out_of_stock: { variant: number; sku: string; product: string; branch: number; branch_name: string }[]
    expiring_lots: {
      lot: number
      code: string
      variant: number
      sku: string
      product: string
      branch: number
      branch_name: string
      expiry_date: string
      days_left: number
      quantity: string
    }[]
  }
  recent_activity: { id: string; action: string; label: string; user: string; model: string; created_at: string }[]
  recent_movements: { id: number; sku: string; product: string; quantity: string; type: string; created_at: string }[]
}

/** Miroir de ticket_payload() côté serveur (backend/sales/receipts.py) — facture complète. */
export type InvoicePayload = {
  number: string
  date: string
  timezone?: string | null
  company: string
  company_legal_name?: string
  company_address?: string
  company_city?: string
  company_phone?: string
  company_email?: string
  company_tax_id?: string
  company_logo?: string
  branch: string
  branch_code?: string
  branch_address?: string
  branch_city?: string
  branch_phone?: string
  receipt_footer?: string
  cashier: string
  customer: string
  currency?: string
  currency_symbol?: string
  tax_enabled?: boolean
  lines: {
    name: string
    sku: string
    quantity: string
    unit_price: string
    discount: string
    tax_rate: string
    tax: string
    total: string
  }[]
  subtotal: string
  discount_total: string
  discount_approval?: { percent: string; amount: string; approver: string; approved_at: string | null } | null
  loyalty_discount: string
  total_without_tax?: string
  tax_total: string
  grand_total: string
  paid_total: string
  change_total: string
  credit_amount: string
  payments: { method: string; amount: string; reference: string }[]
  points_earned: number
  points_redeemed?: number
  status: string
}

export type SaleTicket = {
  text: string
  escpos_base64: string
  payload: InvoicePayload
}

export type CustomerSummary = {
  customer: Customer
  available_credit: string
  credit_movements: CreditMovement[]
  loyalty_entries: LoyaltyEntry[]
  stats: { sale_count: number; sale_total: string } | null
}

/**
 * Miroir de `backend/reports/services.py::rapport()` — le compte de résultat du gérant sur une période.
 * Tous les montants arrivent en chaîne déjà quantifiée à 2 décimales, les quantités à 3.
 */
export type ReportReference = { sku: string; nom: string; unites: string; total: string }

export type ReportStockAlert = {
  sku: string
  nom: string
  variante: string
  branche: string
  quantite: string
  disponible: string
  valeur: string
  jours_de_couverture?: number
}

export type ReportEvolution = { actuel: string; precedent: string; evolution: string | null }

export type MonthlyReport = {
  perimetre: { branches: number[]; fuseau: string; noms: string[] }
  periode: { debut: string; fin: string; jours: number }
  genere_le: string
  ventes: {
    total: string
    transactions: number
    encaisse: string
    credit_accorde: string
    remises: string
    taxe: string
    cout_direct: string
    moyenne_par_jour: string
    jours_actifs: number
    jour_record: { date: string; total: string } | null
    par_jour: { date: string; total: string; transactions: number }[]
    par_rayon: { categorie: string; total: string; unites: string }[]
    par_caissier: { nom: string; total: string; transactions: number }[]
    par_reglement: { mode: string; total: string; nombre: number }[]
    par_produit: ReportReference[]
    produit_le_plus_vendu: ReportReference | null
    produit_le_moins_vendu: ReportReference | null
    retours: { montant: string; nombre: number }
  }
  achats: {
    marchandises: string
    receptions: number
    factures: number
    commandes: number
    par_fournisseur: { fournisseur: string; total: string; receptions: number }[]
  }
  inventaire: {
    stock_initial: string
    stock_final: string
    entrees: string
    sorties: string
    unites_initiales: string
    unites_finale: string
    references_initiales: number
    references_finales: number
    ecarts_inventaire: string
    pertes_constatees: string
    par_nature: { nature: string; code: string; quantite: string; valeur: string }[]
    stocks_actuels: {
      rupture: ReportStockAlert[]
      dormants: ReportStockAlert[]
      faible_rotation: ReportStockAlert[]
    }
  }
  depenses: {
    total: string
    nombre: number
    par_famille: { code: string; libelle: string; total: string; nombre: number }[]
    detail: { date: string; libelle: string; famille: string; montant: string }[]
  }
  resultat: {
    chiffre_affaires: string
    stock_initial: string
    achats: string
    autres_entrees: string
    entrees_de_marchandise: string
    stock_final: string
    cout_marchandises_vendues: string
    cout_direct_des_ventes: string
    ecart_cout: string
    benefice_brut: string
    marge_brute: string
    taux_de_marque: string
    depenses_exploitation: string
    benefice_net: string
    marge_nette: string
    situation: 'benefice' | 'perte' | 'equilibre'
  }
  produits: {
    forte_marge: { sku: string; nom: string; unites: string; total: string; benefice: string; marge: string }[]
    rupture: ReportStockAlert[]
    dormants: ReportStockAlert[]
    faible_rotation: ReportStockAlert[]
  }
  comparaison: {
    periode_precedente: { debut: string; fin: string }
    ventes: ReportEvolution
    transactions: { actuel: number; precedent: number; evolution: string | null }
    achats: ReportEvolution
    depenses: ReportEvolution
    benefice_brut: ReportEvolution
    benefice_net: ReportEvolution
    stock_final: ReportEvolution
  }
  analyse: string[]
}

/** Rôle et catalogue de permissions renvoyés par /roles/ et /auth/permissions/. */
export type Role = {
  id: number
  name: string
  slug: string
  description: string
  company: number | null
  permissions: string[]
  permission_labels: string[]
  is_system: boolean
  is_active: boolean
  created_at: string
  updated_at: string
}

export type PermissionOption = {
  code: string
  label: string
}
