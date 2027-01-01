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
  website: string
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
  /** Coût, prix et marge réellement pratiqués en caisse (variante active par défaut, sinon fiche produit). */
  reference_cost: string | null
  reference_price: string
  margin: string | null
  currency: string
  tags: string[]
  image_urls: string[]
  status: Status
  variant_count: number
  variants: ProductVariant[]
  /** Fiche d'identification pharmaceutique enrichie (catalogue de référence ou saisie locale). */
  dci: string
  dosage: string
  form: string
  packaging: string
  amm_number: string
  amm_document: string
  reference_id: string
  reference_source: string
  reference_item: string
  reference_page: string
  verification_status: 'verifie' | 'a-confirmer' | 'non-verifie' | ''
  catalog_note: string
  sale_mode: string
  package_size: number | null
  document_count: number
  documentation_status: 'documente' | 'a-completer' | string
}

/** Pièce du dossier documentaire d'un produit (PDF, PNG ou JPEG, 10 Mo maximum). */
export type ProductDocument = {
  id: number
  product: number
  title: string
  doc_type: string
  doc_type_label: string
  original_name: string
  mime_type: string
  size: number
  source_reference: string
  notes: string
  uploaded_by_name: string
  created_at: string
}

/** Référence du catalogue pharmaceutique embarqué (lecture seule, aucun prix). */
export type ReferenceCatalogItem = {
  id: string
  n: number
  name: string
  category: string
  barcode: string
  alternate_barcodes: string[]
  sale_mode: 'detail' | 'whole' | string
  sale_mode_label: string
  package_size: number | null
  dci: string
  dosage: string
  form: string
  brand: string
  packaging: string
  verification: 'verifie' | 'a-confirmer' | string
  verification_label: string
  source_doc: string
  source_item: string
  source_page: number | string | null
  source_note: string
  amm: string
  amm_doc: string
  imported: boolean
  product_id: number | null
  product_status: string | null
}

export type ReferenceCatalogResponse = {
  meta: {
    title: string
    version: string
    source_application: string
    source_package: string
    source_rows: number
    total: number
    duplicates_merged: number
    categories: { name: string; count: number }[]
    verified: number
    to_confirm: number
    with_amm: number
    with_barcode: number
    with_dci: number
    with_dosage: number
    with_form: number
    with_brand: number
    with_packaging: number
    prices_included: boolean
    clinical_content_included: boolean
    notice: string
    company?: number
  }
  filters: {
    search: string
    category: string
    verification: string
    source_doc: string
    imported: string
    has_amm: boolean
    letter: string
    sort: string
  }
  counts: {
    all: number
    filtered: number
    base_filtered: number
    imported: number
    missing: number
    letters?: Record<string, number>
  }
  pagination: { page: number; pages: number; page_size: number; total: number }
  results: ReferenceCatalogItem[]
}

export type ReferenceCatalogReport = {
  dry_run: boolean
  selected: number
  created: { id: string; name: string; barcode?: string; category?: string; product_id?: number }[]
  updated: {
    id: string
    product_id: number
    name: string
    reference_name: string
    barcode?: string
    fields?: string[]
  }[]
  skipped: { id: string; name: string; reason: string }[]
  errors: { id: string; name?: string; message: string }[]
  warnings: string[]
  summary: {
    selected: number
    created: number
    updated: number
    skipped: number
    errors: number
    categories: number
  }
}

export type PosCatalogItem = {
  id: number
  product: number
  product_name: string
  variant_name: string
  sku: string
  barcode: string
  price: string
  stock: string | null
  stock_state: 'untracked' | 'in' | 'out' | null
  min_stock: string | null
  unit: string
  category: number | null
  /** Type métier du produit : simple, weighted, batch, service, combo. */
  type: string
  image: string
  track_stock: boolean
  is_weighted: boolean
  sale_mode: string
  package_size: number | null
  has_lots: boolean
  has_expiry: boolean
}

export type PosCatalogResponse = { count: number; results: PosCatalogItem[] }

/** Ligne allégée du catalogue caisse (sélecteurs d'étiquettes et de promotions) : ni stock ni attributs. */
export type PosSelectItem = Pick<
  PosCatalogItem,
  'id' | 'product' | 'product_name' | 'variant_name' | 'sku' | 'barcode' | 'price'
>

export type PosSelectResponse = { count: number; results: PosSelectItem[] }

/** Produit proposé dans la fenêtre « produits en relation » (même forme que le catalogue caisse). */
export type EquivalentItem = PosCatalogItem & {
  dci: string
  dosage: string
  form: string
  brand: string
  /** same = même formule ; close = principes actifs proches ; manual = association de l'équipe. */
  match: 'same' | 'close' | 'manual'
  reason: string
  relation_id: number | null
}

export type EquivalentTarget = {
  id: number
  name: string
  brand: string
  dci: string
  dosage: string
  form: string
  category: number | null
  image: string
}

export type EquivalentsResponse = {
  product: EquivalentTarget
  count: number
  results: EquivalentItem[]
}

export type BulkMarginSample = {
  id: number
  name: string
  cost: string | null
  old_price: string
  new_price: string
  old_margin: string | null
  new_margin: string
}

export type BulkMarginResult = {
  dry_run: boolean
  matched: number
  updated: number
  unchanged: number
  skipped: number
  skipped_details: { id: number; name: string; reason: string }[]
  sample: BulkMarginSample[]
  mode: 'set' | 'add'
  value: string
}

export type ProductVariant = {
  id: number
  product: number
  product_name: string
  category: number | null
  product_type?: string
  is_weighted?: boolean
  track_stock?: boolean
  unit?: string
  company: number
  name: string
  sku: string
  barcode: string
  attributes: Record<string, string>
  price: string
  /** Masqué (null) sans la permission product.cost. */
  cost: string | null
  currency: string
  unit_weight: string
  is_default: boolean
  min_stock: string
  max_stock: string | null
  image_urls: string[]
  status: Status
  stock: string | null
  stock_state: 'untracked' | 'in' | 'out' | null
  total_stock: string | null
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
  /** Masqué (null) sans la permission product.cost. */
  cost: string | null
  /** Masquées (null) sans la permission stock.quantity. */
  quantity: string | null
  reserved: string | null
  available: string | null
  min_qty: string | null
  max_qty: string | null
  is_low: boolean
  /** Masquée (null) sans product.cost ou stock.quantity. */
  value: string | null
  last_movement_at: string | null
}

export type StockMovement = {
  id: number
  branch: number
  branch_name: string
  variant: number
  sku: string
  product_name: string
  lot: string | null
  lot_code?: string
  lot_expiry_date?: string | null
  movement_type: string
  movement_type_label: string
  quantity: string | null
  balance_after: string | null
  unit_cost: string | null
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
  /** Masqué (null) sans la permission product.cost. */
  unit_cost: string | null
  unit_price: string
  /** Masquée (null) sans la permission product.cost. */
  cost_value: string | null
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
  /** Masquée (null) sans la permission product.cost. */
  cost_value: string | null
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
  promotion: number | null
  promotion_name: string
  promotion_discount: string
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
  currency_code: string | null
  exchange_rate: string
  amount_original: string
  tendered_original: string
  change_currency_code: string | null
  change_rate: string
  change_original: string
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
  promotion_discount: string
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
  number: string
  label: string
  status: 'open' | 'converted' | 'discarded'
  status_label: string
  customer: number | null
  customer_name: string
  held_by: number | null
  held_by_name: string
  lines: { variant: number; quantity: string }[]
  notes: string
  total_preview: string
  sale: number | null
  created_at: string
  updated_at: string
}

export type ProformaLine = {
  variant: number
  name: string
  sku: string
  quantity: string
  unit_price: string
  total: string
}

export type ProformaDocument = {
  kind: 'proforma'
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
  company_website?: string
  support_phone?: string
  branch: string
  branch_code?: string
  branch_address?: string
  branch_city?: string
  branch_phone?: string
  prepared_by: string
  customer: string
  lines: ProformaLine[]
  total: string
  notes: string
  status: 'open' | 'converted' | 'cancelled'
  sale_number: string
}

export type Proforma = {
  id: number
  company: number
  branch: number
  branch_name: string
  register: number | null
  number: string
  status: 'open' | 'converted' | 'cancelled'
  status_label: string
  customer: number | null
  customer_name: string
  created_by: number | null
  created_by_name: string
  lines: ProformaLine[]
  total: string
  notes: string
  sale: number | null
  sale_number: string
  converted_at: string | null
  created_at: string
  updated_at: string
  document: ProformaDocument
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
  open_session: CashSession | null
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

export type Lot = {
  id: number
  company: number
  branch: number
  branch_name: string
  variant: number
  variant_sku: string
  variant_name: string
  product_name: string
  code: string
  expiry_date: string | null
  /** Masquée (null) sans la permission stock.quantity. */
  quantity: string | null
  unit_cost: string
  supplier_reference: string
  status: 'expired' | 'expiring' | 'ok' | 'no_expiry'
  days_to_expiry: number | null
}

export type TransferLine = {
  id: number
  variant: number
  variant_sku: string
  variant_name: string
  product_name: string
  quantity: string
  received_quantity: string
  variance_reason: string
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
  /** Masquée (null) sans la permission product.cost. */
  estimated_value: string | null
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
  /** Masqués (null) sans la permission product.cost. */
  unit_cost: string | null
  discount_percent: string
  /** Date de péremption du lot, facultative. */
  expiry_date: string | null
  lot_code: string
  margin_type: 'percent' | 'amount'
  margin_value: string | null
  /** Prix de vente forcé par le gérant ; vide = prix calculé depuis la marge. */
  sale_price: string | null
  unit_landed_cost: string | null
  line_total: string | null
  suggested_sale_price: string | null
  expected_benefit: string | null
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
  /** Masqués (null) sans la permission product.cost. */
  subtotal: string | null
  tax_total: string | null
  total: string | null
  /** Ce qui a réellement été payé (remise déduite) et le gain prévisionnel. */
  cost_total: string | null
  benefit_total: string | null
  /** Frais d'approche saisis à l'entrée, enregistrés comme dépenses de la branche. */
  transport_cost?: string | null
  handling_cost?: string | null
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
    units_sold_today: string
    cash_today: string
    expenses_today: string
    open_sessions: number
    debtors: number
  }
  sales: {
    scope: 'all' | 'own' | 'none'
    series: { date: string; label: string; total: string; count: number }[]
    payment_mix: { method: string; label: string; amount: string; count: number }[]
    top_products: { sku: string; name: string; units: string; revenue: string }[]
    today_products: { sku: string; name: string; units: string; revenue: string }[]
    by_cashier: { cashier: number | null; name: string; tickets: number; total: string }[]
    branch_performance: { branch: number; name: string; total: string; count: number }[]
  }
  alerts: {
    low_stock: { variant: number; sku: string; product: string; branch: number; branch_name: string; quantity: string | null; threshold: string | null }[]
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
      quantity: string | null
    }[]
  }
  recent_activity: { id: string; action: string; label: string; user: string; model: string; created_at: string }[]
  recent_movements: { id: number; sku: string; product: string; quantity: string | null; type: string; created_at: string }[]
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
  company_website?: string
  support_phone?: string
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
    lots?: { code: string; expiry_date: string | null; quantity: string }[]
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
  payments: {
    method: string
    amount: string
    reference: string
    currency?: string
    exchange_rate?: string
    amount_original?: string
    tendered_original?: string
    change_currency?: string
    change_rate?: string
    change_original?: string
  }[]
  points_earned: number
  points_redeemed?: number
  status: string
  verification_token?: string
  verify_path?: string
  verify_url?: string
  verify_qr?: string | null
}

export type SaleTicket = {
  text: string
  escpos_base64: string
  payload: InvoicePayload
}

/** Document remis au client : texte lisible + octets ESC/POS pour l'imprimante thermique. */
export type PrintableDocument = {
  text: string
  escpos_base64: string
}

export type ReturnOrderLine = {
  id: number
  sale_line: number
  sku: string
  product_name: string
  quantity: string
  amount: string
}

export type ReturnOrder = {
  id: number
  number: string
  sale: number
  sale_number: string
  company: number
  branch: number
  status: string
  reason: string
  restock: boolean
  refund_amount: string
  refund_method: string
  session: number | null
  created_by: number | null
  created_at: string
  lines: ReturnOrderLine[]
}

export type ReturnTicketPayload = {
  number: string
  date: string
  timezone: string | null
  company: string
  company_legal_name: string
  company_address: string
  company_city: string
  company_phone: string
  company_email: string
  company_tax_id: string
  branch: string
  branch_code: string
  branch_address: string
  branch_city: string
  branch_phone: string
  receipt_footer: string
  sale_number: string
  customer: string
  reason: string
  restock: boolean
  currency: string
  currency_symbol: string
  lines: { name: string; sku: string; quantity: string; amount: string }[]
  total: string
  refund_amount: string
  refund_method: string
  refund_method_label: string
}

export type ReturnTicket = PrintableDocument & { payload: ReturnTicketPayload }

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

export type ReportStockNegative = {
  variant: number
  branche_id: number
  sku: string
  nom: string
  variante: string
  branche: string
  quantite: string
  valeur_cout: string
}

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
    negatifs?: ReportStockNegative[]
    negatifs_nombre?: number
    negatifs_valeur?: string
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
    ventes_brutes?: string
    retours_deduits?: string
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

/**
 * Miroir de `backend/reports/services.py::rapport_journalier()` — le tableau du gérant pour une
 * journée (stock d'ouverture, ventes de la caisse, stock de clôture, bénéfice, caissiers).
 * Montants en chaînes à 2 décimales, quantités à 3 décimales ; `analyse` est réécrite côté écran
 * avec `<Money>` pour suivre la devise d'affichage.
 */
export type DailyReport = {
  perimetre: { branches: number[]; fuseau: string; noms: string[] }
  devise_reference: { code: string; symbol: string; nom: string } | null
  periode: { debut: string; fin: string; jours: number }
  genere_le: string
  stock: {
    valeur_ouverture: string
    valeur_cloture: string
    valeur_vente_ouverture: string
    valeur_vente_cloture: string
    marge_potentielle_ouverture: string
    marge_potentielle_cloture: string
    unites_ouverture: string
    unites_cloture: string
    references_ouverture: number
    references_cloture: number
    achats: string
    autres_entrees: string
    entrees: string
    negatifs?: ReportStockNegative[]
    negatifs_nombre?: number
    negatifs_valeur?: string
  }
  ventes: {
    total: string
    transactions: number
    encaisse: string
    credit_accorde: string
    remises: string
    taxe: string
    cout_direct: string
    par_caissier: { nom: string; tickets: number; total: string; cout: string; benefice: string; marge: string }[]
    par_produit: { sku: string; nom: string; unites: string; total: string; cout: string; benefice: string; marge: string }[]
    tickets: { numero: string; heure: string; caissier: string; total: string; cout: string; benefice: string }[]
    retours: { montant: string; nombre: number }
  }
  depenses: { total: string; nombre: number }
  resultat: MonthlyReport['resultat']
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


export type ProductHistoryLot = {
  id: number
  variant: number
  variant_name: string
  sku: string
  code: string
  expiry_date: string | null
  days_to_expiry: number | null
  quantity: string | null
  unit_cost: string | null
  supplier_reference: string
  state: 'ok' | 'soon' | 'expired' | 'empty'
}

export type ProductHistoryMovement = StockMovement & {
  variant_name: string
  lot_code: string
  lot_expiry_date: string | null
  kind: 'sale' | 'return' | 'purchase' | 'transfer' | 'arrival' | 'other'
  label: string
  number?: string
  sale_id?: number | null
  sale_number?: string
  sale_status?: string
  customer_name?: string
  supplier_name?: string
}

export type ProductHistory = {
  product: { id: number; name: string; base_unit: string; track_stock: boolean; has_lots: boolean; has_expiry: boolean }
  perimetre: { branch_id: number; branch_name: string; branch_code: string }
  summary: {
    stock_quantity: string | null
    stock_value: string | null
    total_sold: string | null
    sale_count: number
    last_sale: {
      sale_id: number
      number: string
      occurred_at: string
      status: string
      quantity: string | null
      returned_quantity: string | null
      customer_name: string
      variant_name: string
      sku: string
    } | null
    last_arrival: {
      movement_id: number
      created_at: string
      movement_type: string
      movement_type_label: string
      quantity: string | null
      reason: string
      variant_name: string
      sku: string
      lot_code: string
      lot_expiry_date: string | null
      reference_type: string
      reference_id: string
      supplier_name?: string
      document_number?: string
    } | null
    last_movement_at: string | null
    lots_count: number
    lots_expired: number
    lots_soon: number
    next_expiry: ProductHistoryLot | null
  }
  lots: ProductHistoryLot[]
  movements: { total: number; page: number; page_size: number; results: ProductHistoryMovement[] }
  variants: { id: number; name: string; sku: string }[]
  today: string
}

export type RequisitionLastSupplier = {
  id: number
  name: string
  code: string
  order_date: string
  unit_cost: string
}

export type RequisitionItem = {
  variant: number
  sku: string
  name: string
  product_name: string
  variant_name: string
  category: string
  barcode: string
  sold: string
  avg_per_day: string
  avg_per_day_value: number
  stock: string
  stock_value: number
  coverage_days: number | null
  suggested: number
  /** Masqués (null) sans la permission product.cost. */
  unit_cost: string | null
  price: string
  estimated_cost: string | null
  last_sale_at: string | null
  last_supplier: RequisitionLastSupplier | null
  requested: string
  request_note: string
}

export type StockRequestItem = {
  id: number
  variant: number
  sku: string
  name: string
  quantity: string
  note: string
  status: string
  requested_by_name: string
  created_at: string
}

export type Requisition = {
  period: 'day' | 'week' | 'month' | 'custom'
  date_from: string
  date_to: string
  days: number
  horizon_days: number
  today: string
  timezone: string
  perimetre: { branch_id: number; branch_name: string; branch_code: string }
  items: RequisitionItem[]
  totals: { items: number; to_order: number; suggested_units: string; estimated_cost: string | null }
}

export type PurchaseOrderDocumentLine = {
  variant: number
  name: string
  sku: string
  quantity: string
  received_quantity: string
  unit_cost: string | null
  discount_percent: string
  line_total: string | null
}

export type PurchaseOrderDocument = {
  kind: 'purchase_order'
  reference: string
  status: string
  status_label: string
  date: string
  expected_date: string | null
  created_at: string
  timezone: string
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
  supplier: string
  supplier_code?: string
  supplier_contact?: string
  supplier_phone?: string
  supplier_email?: string
  supplier_address?: string
  payment_terms?: string
  prepared_by: string
  lines: PurchaseOrderDocumentLine[]
  subtotal: string | null
  tax_total: string | null
  total: string | null
  notes: string
  supplier_invoice_number: string
}

export type StockCountLine = {
  id: number
  variant: number
  sku: string
  barcode: string
  product_name: string
  variant_name: string
  counted_quantity: string
  counted_by_name: string | null
  counted_at: string
  system_quantity: string | null
  variance: string | null
}

export type StockCountSession = {
  id: number
  company: number
  branch: number
  branch_name: string
  branch_code: string
  number: string
  status: 'draft' | 'validated' | 'cancelled'
  status_label: string
  note: string
  created_by_name: string | null
  created_at: string
  validated_by_name: string | null
  validated_at: string | null
  line_count: number
  lines: StockCountLine[]
}

export type EcommerceEvent = {
  id: string
  event_type: string
  event_label: string
  object_id: string
  branch_id: number | null
  status: 'pending' | 'delivered' | 'failed'
  status_label: string
  attempts: number
  next_attempt_at: string | null
  last_attempt_at: string | null
  delivered_at: string | null
  last_status_code: number | null
  last_error: string
  created_at: string
}

/** Modèle de TVA réutilisable : standard, réduit, nul ou exonéré. */
export type TaxTemplateKind = 'standard' | 'reduced' | 'zero' | 'exempt'

export type TaxTemplate = {
  id: number
  company: number | null
  name: string
  code: string
  kind: TaxTemplateKind
  rate: string
  is_default: boolean
  is_active: boolean
  created_at: string
  updated_at: string
}

export type TaxTemplateInput = {
  company?: number | null
  name: string
  code: string
  kind: TaxTemplateKind
  rate: string
  is_default?: boolean
  is_active?: boolean
}

/** Promotion automatique calculée par le serveur à l'encaissement. */
export type PromotionKind = 'percent' | 'amount'
export type PromotionScope = 'all' | 'category' | 'product' | 'variant'

export type Promotion = {
  id: number
  company: number | null
  name: string
  code: string
  kind: PromotionKind
  kind_label: string
  value: string
  scope: PromotionScope
  scope_label: string
  category: number | null
  category_name: string
  product: number | null
  product_name: string
  variant: number | null
  variant_sku: string
  min_purchase: string
  starts_at: string | null
  ends_at: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export type PromotionInput = {
  name: string
  code?: string
  kind: PromotionKind
  value: string
  scope: PromotionScope
  category?: number | null
  product?: number | null
  variant?: number | null
  min_purchase?: string
  starts_at?: string | null
  ends_at?: string | null
  is_active?: boolean
}

export type NotificationLevel = 'info' | 'success' | 'warning'

export type NotificationItem = {
  id: number
  company: number
  branch: number | null
  branch_name: string
  author: number | null
  author_name: string
  title: string
  message: string
  level: NotificationLevel
  level_label: string
  expires_at: string | null
  is_active: boolean
  is_read: boolean
  created_at: string
  updated_at: string
}

export type NotificationInput = {
  title: string
  message?: string
  level?: NotificationLevel
  branch?: number | null
  expires_at?: string | null
  is_active?: boolean
}

export type PublicStorefrontCurrency = {
  code: string
  symbol: string
  name: string
  decimal_places: number
}

export type PublicStorefront = {
  slug: string
  public_path: string
  is_enabled: boolean
  pickup_enabled: boolean
  delivery_enabled: boolean
  delivery_fee: string
  mobile_money_number: string
  instructions: string
  branch: { id: number; name: string; code: string; city: string; phone: string }
  company: { name: string; logo_url: string | null }
  currency: PublicStorefrontCurrency
  currency_symbol: string
}

export type PublicStorefrontProduct = {
  id: number
  product_id: number
  name: string
  variant_name: string
  sku: string
  category_id: number | null
  category_name: string
  unit: string
  price: string
  image: string | null
  track_stock: boolean
  is_weighted: boolean
  max_quantity: number | null
}

export type PublicStorefrontCatalog = {
  count: number
  currency: PublicStorefrontCurrency
  categories: { id: number; name: string }[]
  results: PublicStorefrontProduct[]
}

export type PublicOrderLine = {
  id: number
  variant: number
  product_name: string
  variant_name: string
  sku: string
  unit_price: string
  requested_quantity: string
  confirmed_quantity: string
  quantity: string
  line_total: string
}

export type PublicOrderEvent = {
  status: string
  status_label: string
  label: string
  created_at: string
}

export type PublicOrder = {
  number: string
  status: string
  status_label: string
  fulfillment: 'pickup' | 'delivery'
  fulfillment_label: string
  payment_method: 'mobile_money' | 'cash_on_handover'
  payment_method_label: string
  customer_name: string
  delivery_fee: string
  subtotal: string
  total: string
  currency: PublicStorefrontCurrency
  reject_reason: string
  lines: PublicOrderLine[]
  events: PublicOrderEvent[]
  created_at: string
  updated_at: string
  tracking_token?: string
  tracking_url?: string
}

export type StaffOnlineOrderLine = PublicOrderLine & {
  unit: string
  is_weighted: boolean
  track_stock: boolean
  stock_quantity: string | null
  stock_state: 'untracked' | 'in' | 'out'
}

export type StaffOnlineOrderEvent = PublicOrderEvent & {
  actor_id: number | null
  actor_name: string
}

export type StaffOnlineOrder = {
  id: number
  number: string
  branch: number
  branch_name: string
  status: PublicOrder['status']
  status_label: string
  customer_name: string
  phone: string
  fulfillment: PublicOrder['fulfillment']
  fulfillment_label: string
  address: string
  payment_method: PublicOrder['payment_method']
  payment_method_label: string
  payment_reference: string
  notes: string
  has_prescription: boolean
  prescription_url: string | null
  delivery_fee: string
  subtotal: string
  total: string
  currency: PublicStorefrontCurrency
  reject_reason: string
  version: number
  completed_at: string | null
  created_at: string
  updated_at: string
  lines: StaffOnlineOrderLine[]
  events: StaffOnlineOrderEvent[]
}

export type OnlineOrdersResponse = {
  server_time: string
  orders: StaffOnlineOrder[]
  storefront: PublicStorefront | null
  new_count: number
}

export type StorefrontSettingsInput = {
  is_enabled?: boolean
  pickup_enabled?: boolean
  delivery_enabled?: boolean
  delivery_fee?: string
  mobile_money_number?: string
  instructions?: string
}

/** Demandes reçues du vrai site Bella (SITE OFFICINE) via /api/liaison/demandes. */
export type SiteRequestStatus = 'nouvelle' | 'repondue' | 'traitee'

export type SiteRequestItem = {
  product_id: string
  product_slug: string
  product_name: string
  quantity: number
  requires_prescription: boolean
  free: boolean
}

export type SiteRequest = {
  id: string
  pickup_no: string
  created_at: string
  updated_at: string
  name: string
  phone: string
  note: string
  status: SiteRequestStatus
  status_label: string
  reply: string
  replied_at: string
  requires_prescription: boolean
  has_prescription_photo: boolean
  items: SiteRequestItem[]
}

export type SiteLiaisonConfig = {
  configured: boolean
  enabled: boolean
  site_url: string
  key_hint: string
  last_revision: string
  last_sync_at: string | null
  last_error: string
}

export type SiteLiaisonSettingsInput = {
  site_url: string
  liaison_key?: string
}

export type SiteRequestsResponse = {
  configured: boolean
  revision: string
  demandes: SiteRequest[]
  config: SiteLiaisonConfig
  branch: { id: number; code: string; name: string }
}

export type EcommerceState = {
  enabled: boolean
  url: string
  secret_configured: boolean
  secret_hint: string
  last_delivery_at: string | null
  last_error: string
  stats: { pending: number; delivered: number; failed: number }
  events: EcommerceEvent[]
  signature_header: string
  signature_format: string
  /** Présent uniquement après l'action explicite « reveal » confirmée par mot de passe. */
  secret?: string
  message?: string
  requeued?: number
  flush?: { attempted: number; delivered: number; failed: number; pending: number }
}
