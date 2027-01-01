import { api, downloadFile, fetchBlob, list, listPage, type Paged, type Query } from './client'
import type { EntryFile, EntryFileLine } from '../lib/entryFile'
import type {
  AuditEntry,
  Branch,
  Category,
  Company,
  CreditMovement,
  CashCurrent,
  CashMovement,
  CashRegister,
  CashReport,
  CashSession,
  Customer,
  CustomerSummary,
  DailyReport,
  DashboardSummary,
  EcommerceState,
  EquivalentsResponse,
  BulkMarginResult,
  Expense,
  ImportReport,
  Lot,
  LoyaltyEntry,
  MonthlyReport,
  NotificationInput,
  NotificationItem,
  Payment,
  PendingBasket,
  PermissionOption,
  PinOperator,
  Product,
  ProductDocument,
  ProductHistory,
  ProductVariant,
  PosCatalogResponse,
  PosSelectResponse,
  PrintableDocument,
  OnlineOrdersResponse,
  PublicOrder,
  PublicStorefront,
  PublicStorefrontCatalog,
  SiteLiaisonConfig,
  SiteLiaisonSettingsInput,
  SiteRequest,
  SiteRequestStatus,
  SiteRequestsResponse,
  StaffOnlineOrder,
  StorefrontSettingsInput,
  Promotion,
  PromotionInput,
  ReferenceCatalogReport,
  ReferenceCatalogResponse,
  Proforma,
  PurchaseOrder,
  PurchaseOrderDocument,
  Requisition,
  ReturnOrder,
  ReturnTicket,
  Role,
  Sale,
  SaleTicket,
  Stock,
  StockCountLine,
  StockCountSession,
  StockMovement,
  StockRequestItem,
  StockSnapshot,
  StockTransfer,
  Supplier,
  TaxTemplate,
  TaxTemplateInput,
} from './types'
import { session, type BranchBrief, type SessionUser, type Tokens } from './session'

export type SessionPayload = Tokens & { user: SessionUser; requires_branch_selection: boolean }

/** Réponse d'un POST rejoué plus tard depuis l'outbox hors-ligne. */
export type QueuedAck = { queued: true }

/**
 * Le `dry_run` voyage dans le corps multipart, jamais en query string : le sérialiseur
 * Django lit `request.data` et ignorerait le paramètre d'URL, ce qui déclencherait
 * l'import définitif dès le premier clic d'aperçu.
 */
function csvImportForm(file: File, dryRun: boolean) {
  const form = new FormData()
  form.append('file', file)
  form.append('dry_run', dryRun ? 'true' : 'false')
  return form
}

export type SaleLineInput = { variant: number; quantity: string; discount_total?: string }

/**
 * Ce que l'écran « Nouvelle entrée » envoie. `receive: true` pose la marchandise en stock dans la
 * même requête : la marchandise est déjà payée et rangée quand on remplit l'écran.
 */
export type PurchaseEntryInput = {
  branch?: number
  supplier: number
  reference?: string
  order_date?: string
  expected_date?: string
  supplier_invoice_number?: string
  invoice_date?: string
  notes?: string
  receive?: boolean
  entry_note?: string
  transport_cost?: string
  handling_cost?: string
  lines: {
    variant: number
    quantity: string
    unit_cost: string
    discount_percent?: string
    expiry_date?: string
    lot_code?: string
    margin_type?: 'percent' | 'amount'
    margin_value?: string
    sale_price?: string
  }[]
}
export type PurchaseEntryImportResult = {
  order: PurchaseOrder | null
  import_duplicate: boolean
  supplier_created: boolean
  imported_skus: string[]
  already_imported_skus: string[]
  unknown_lines: EntryFileLine[]
}

export type PaymentInput = {
  method: 'cash' | 'card' | 'mobile_money' | 'bank' | 'credit'
  amount: string
  tendered?: string
  operator?: string
  reference?: string
  card_last4?: string
  /** Devise remise par le client (USD, CDF…). Vide = devise de la vente. */
  currency?: string
  /** Devise de la monnaie rendue. Vide = devise de la vente. */
  change_currency?: string
}
export type SaleCreateInput = {
  branch?: number
  register?: number | null
  session?: number | null
  customer?: number | null
  lines: SaleLineInput[]
  payments: PaymentInput[]
  notes?: string
  client_reference?: string
  idempotency_key?: string
  points_redeemed?: number
  basket?: number
  proforma?: number
  /** Moment réel du ticket en caisse ; le serveur le conserve même en cas de rejeu différée. */
  occurred_at?: string
  source?: 'online' | 'offline'
  /** Accord du gérant obtenu avant l'encaissement, exigé au-delà du seuil de remise. */
  discount_approval?: string
  /** Jeton du QR de vérification, généré par le poste hors-ligne ; sinon le serveur en crée un. */
  verification_token?: string
}

export type PosRules = {
  branch: number
  discount_max_percent_without_approval: string
  approval_valid_minutes: number
  can_approve_discount: boolean
}

export type DiscountApproval = {
  id: string
  percent: string
  amount: string
  approver_name: string
  expires_at: string
  used_at: string | null
}

export const auth = {
  login: (identifier: string, password: string) =>
    api.post<SessionPayload>('/auth/login/', { identifier, password }, { auth: false }),
  pinLogin: (user: number, pin: string) =>
    api.post<SessionPayload>('/auth/login-pin/', { user, pin }, { auth: false }),
  pinOperators: (branchId?: number | null) =>
    api.get<{ results: PinOperator[] }>('/auth/pin-operators/', {
      auth: false,
      branchId: null,
      query: branchId ? { branch: branchId } : {},
    }),
  me: () => api.get<SessionUser>('/auth/me/'),
  updateProfile: (body: { full_name?: string; phone?: string; language?: string; theme?: string; avatar_url?: string }) =>
    api.patch<SessionUser>('/auth/me/', body),
  branches: () => api.get<{ results: BranchBrief[] }>('/auth/branches/'),
  switchBranch: (branch: number) => api.post<{ branch: BranchBrief }>('/auth/switch-branch/', { branch }),
  logout: (refresh: string | null) => api.post<{ status: string }>('/auth/logout/', { refresh }, { auth: false }),
  changePassword: (current: string, next: string) =>
    api.post<{ status: string }>('/auth/password/change/', { old_password: current, new_password: next }),
  confirmPassword: (password: string) => api.post<{ ok: boolean }>('/auth/confirm-password/', { password }),
  forgotPassword: (identifier: string) =>
    api.post<{ sent: boolean }>('/auth/password/forgot/', { identifier }, { auth: false }),
  resetPassword: (token: string, newPassword: string) =>
    api.post<{ status: string }>(
      '/auth/password/reset/',
      { token, new_password: newPassword },
      { auth: false },
    ),
  resetPasswordWithPin: (identifier: string, pin: string, newPassword: string) =>
    api.post<{ status: string }>(
      '/auth/password/reset-pin/',
      { identifier, pin, new_password: newPassword },
      { auth: false },
    ),
  permissions: () => api.get<unknown>('/auth/permissions/'),
}

export const branches = {
  list: (query: Query = {}) => list<Branch>('/branches/', query),
  get: (id: number) => api.get<Branch>(`/branches/${id}/`),
  create: (body: Partial<Branch> & { company: number; name: string; code: string }) =>
    api.post<Branch>('/branches/', body),
  update: (id: number, body: Partial<Branch>) => api.patch<Branch>(`/branches/${id}/`, body),
  remove: (id: number) => api.del(`/branches/${id}/`),
}

export const companies = {
  list: (query: Query = {}) => list<Company>('/companies/', query),
  create: (body: Partial<Company> & { name: string }) => api.post<Company>('/companies/', body),
  update: (id: number, body: Partial<Company>) => api.patch<Company>(`/companies/${id}/`, body),
  uploadLogo: (id: number, file: File) => {
    const form = new FormData()
    form.append('logo', file)
    return api.post<Company>(`/companies/${id}/logo/`, form)
  },
  taxes: (query: Query = {}) => list<{ id: number; name: string; code: string; kind: string; rate: string; is_default: boolean }>('/tax-templates/', query),
}

/** Modèles de TVA : CRUD réservé à `settings.manage`, modèles globaux inclus en lecture. */
export const taxTemplates = {
  list: (query: Query = {}) => list<TaxTemplate>('/tax-templates/', query),
  create: (body: TaxTemplateInput) => api.post<TaxTemplate>('/tax-templates/', body),
  update: (id: number, body: Partial<TaxTemplateInput>) => api.patch<TaxTemplate>(`/tax-templates/${id}/`, body),
  remove: (id: number) => api.del<void>(`/tax-templates/${id}/`),
}

/** Promotions automatiques : calcul autoritaire côté serveur, gestion par le gérant. */
export const promotions = {
  list: (query: Query = {}) => list<Promotion>('/promotions/', query),
  /** Promotions éligibles à l'instant courant, pour l'affichage indicatif de la caisse. */
  active: () => api.get<{ count: number; results: Promotion[] }>('/promotions/active/'),
  create: (body: PromotionInput) => api.post<Promotion>('/promotions/', body),
  update: (id: number, body: Partial<PromotionInput>) => api.patch<Promotion>(`/promotions/${id}/`, body),
  remove: (id: number) => api.del<void>(`/promotions/${id}/`),
}

/** Notifications internes : lecture par tout compte, publication réservée à `notification.manage`. */
export const notifications = {
  list: (query: Query = {}) => list<NotificationItem>('/notifications/', query),
  create: (body: NotificationInput) => api.post<NotificationItem>('/notifications/', body),
  update: (id: number, body: Partial<NotificationInput>) => api.patch<NotificationItem>(`/notifications/${id}/`, body),
  remove: (id: number) => api.del<void>(`/notifications/${id}/`),
  read: (id: number) => api.post<NotificationItem>(`/notifications/${id}/read/`),
  readAll: () => api.post<{ marked: number }>('/notifications/read-all/'),
}

export const products = {
  list: (query: Query = {}) => list<Product>('/products/', query),
  /** Une page du catalogue lue côté serveur : indispensable quand le catalogue compte des milliers de fiches. */
  page: (query: Query = {}) => api.get<Paged<Product>>('/products/', { query }),
  /** Catalogue allégé pour la caisse : une seule requête, sans fiches ni attributs inutiles. */
  posCatalog: () => api.get<PosCatalogResponse>('/products/pos/'),
  /** Catalogue allégé pour les listes de choix (sans stock ni attributs de vente). */
  posSelect: () => api.get<PosSelectResponse>('/products/pos/', { query: { light: 1 } }),
  /** Produits en relation : équivalents par formule (DCI) et associations manuelles de l'équipe. */
  equivalents: (id: number) => api.get<EquivalentsResponse>(`/products/${id}/equivalents/`),
  linkEquivalent: (id: number, related: number, password: string) =>
    api.post<EquivalentsResponse>(`/products/${id}/equivalents/`, { related, password }),
  unlinkEquivalent: (id: number, related: number, password: string) =>
    api.del<EquivalentsResponse>(`/products/${id}/equivalents/`, { body: { related, password } }),
  /** Marge en % du coût : `set` fixe la marge, `add` ajoute des points à la marge actuelle. */
  bulkMargin: (
    body: {
      mode: 'set' | 'add'
      value: string
      ids?: number[]
      dry_run?: boolean
      confirm_scope?: boolean
    },
    query: Query = {},
    options: { signal?: AbortSignal } = {},
  ) => api.post<BulkMarginResult>('/products/bulk-margin/', body, { query, signal: options.signal }),
  get: (id: number) => api.get<Product>(`/products/${id}/`),
  create: (body: Record<string, unknown>) => api.post<Product>('/products/', body),
  update: (id: number, body: Record<string, unknown>) => api.patch<Product>(`/products/${id}/`, body),
  /** Vignette du produit : le fichier part sur le serveur de la boutique, qui répond la fiche actualisée. */
  uploadImage: (id: number, file: File) => {
    const form = new FormData()
    form.append('image', file)
    return api.post<Product>(`/products/${id}/image/`, form)
  },
  remove: (id: number) => api.del(`/products/${id}/`),
  history: (id: number, query: Query = {}) => api.get<ProductHistory>(`/products/${id}/history/`, { query }),
  variants: (query: Query = {}) => list<ProductVariant>('/variants/', query),
  /** Une page de variantes : le sélecteur d’entrée ne télécharge que les premiers résultats. */
  variantsPage: (query: Query = {}, options: { signal?: AbortSignal } = {}) =>
    listPage<ProductVariant>('/variants/', query, options),
  createVariant: (body: Record<string, unknown>) => api.post<ProductVariant>('/variants/', body),
  updateVariant: (id: number, body: Record<string, unknown>) => api.patch<ProductVariant>(`/variants/${id}/`, body),
  categories: (query: Query = {}) => list<Category>('/categories/', query),
  createCategory: (body: Record<string, unknown>) => api.post<Category>('/categories/', body),
  updateCategory: (id: number, body: Record<string, unknown>) => api.patch<Category>(`/categories/${id}/`, body),
  /** DELETE = archivage : un produit acheté avec cette catégorie garde sa fiche. */
  removeCategory: (id: number) => api.del(`/categories/${id}/`),
  scan: (code: string) =>
    api.get<ProductVariant>('/variants/scan/', { query: { barcode: code } }).catch(() => null),
  /**
   * Import CSV. `dry_run` = aperçu sans rien écrire ; `false` = importation définitive, qui crée
   * aussi les catégories absentes du fichier. Le serveur répond le même rapport dans les deux cas.
   */
  importCsv: (file: File, { dryRun = true }: { dryRun?: boolean } = {}) =>
    api.post<ImportReport>('/products/import-csv/', csvImportForm(file, dryRun)),
  /** Dossier documentaire du produit : liste des pièces jointes (notice, AMM, photo…). */
  documents: (id: number) => api.get<ProductDocument[]>(`/products/${id}/documents/`),
  uploadDocument: (
    id: number,
    file: File,
    fields: { title?: string; doc_type?: string; source_reference?: string; notes?: string } = {},
  ) => {
    const form = new FormData()
    form.append('file', file)
    for (const [key, value] of Object.entries(fields)) if (value) form.append(key, value)
    return api.post<ProductDocument>(`/products/${id}/documents/`, form)
  },
  downloadDocument: (id: number, filename: string) =>
    downloadFile(`/product-documents/${id}/download/`, filename || `document-${id}`, {
      accept: 'application/octet-stream',
    }),
  deleteDocument: (id: number) => api.del<void>(`/product-documents/${id}/`),
  /** Fiche produit A4 imprimable (identification, traçabilité et sommaire du dossier). */
  fiche: (id: number) =>
    downloadFile(`/products/${id}/fiche/`, `fiche-produit-${id}.pdf`, { accept: 'application/pdf' }),
}

export type ReferenceCatalogQuery = {
  search?: string
  category?: string
  verification?: string
  source_doc?: string
  imported?: string
  has_amm?: boolean
  letter?: string
  sort?: string
  page?: number
  page_size?: number
}

export type ReferenceCatalogImportInput = ReferenceCatalogQuery & {
  ids?: string[]
  all?: boolean
  dry_run?: boolean
}

export const referenceCatalog = {
  list: (query: ReferenceCatalogQuery = {}) =>
    api.get<ReferenceCatalogResponse>('/reference-catalog/', { query }),
  /** Aperçu (`dry_run: true`) puis import définitif sans doublon. */
  import: (body: ReferenceCatalogImportInput) =>
    api.post<ReferenceCatalogReport>('/reference-catalog/', body),
}

export const stock = {
  list: (query: Query = {}) => list<Stock>('/stocks/', query),
  alerts: () => api.get<unknown>('/stocks/alerts/'),
  valuation: (branch?: number) =>
    api.get<{ cost_value: string; retail_value: string; total_units: string }>('/stocks/valuation/', {
      query: branch !== undefined ? { branch } : {},
    }),
  movements: (query: Query = {}) => list<StockMovement>('/stock-movements/', query),
  /** Lots par branche avec statut de péremption (expired / expiring / ok / no_expiry). */
  lots: (query: Query = {}) => list<Lot>('/lots/', query),
  adjust: (body: { variant: number; quantity: string; mode: 'delta' | 'set'; reason: string; branch?: number; idempotency_key?: string }) =>
    api.post<StockMovement>('/stocks/adjust/', body),
  adjustBulk: (body: {
    branch: number
    items: { variant: number; mode: 'delta' | 'set'; quantity: string; reason: string }[]
  }) => api.post<{ applied: unknown[]; errors: { variant: string; message: string }[] }>('/stocks/adjust/', body),
  initial: (body: { branch?: number; variant: number; quantity: string; reason?: string }) =>
    api.post<StockMovement>('/stock/initial/', body),
  snapshots: (query: Query = {}) => list<StockSnapshot>('/stock-snapshots/', query),
  snapshot: (id: number) => api.get<StockSnapshot>(`/stock-snapshots/${id}/`),
  createSnapshot: (body: { branch?: number; period?: string; note?: string }) =>
    api.post<StockSnapshot>('/stock-snapshots/', body),
}

/** Inventaire tournant mobile : comptage sur les rayons puis validation définitive par un valideur. */
export const stockCounts = {
  list: (query: Query = {}) => list<StockCountSession>('/stock-counts/', query),
  get: (id: number) => api.get<StockCountSession>(`/stock-counts/${id}/`),
  create: (body: { note?: string; branch?: number }) => api.post<StockCountSession>('/stock-counts/', body),
  addLine: (id: number, body: { barcode?: string; variant?: number; counted_quantity: string }) =>
    api.post<StockCountLine>(`/stock-counts/${id}/lines/`, body),
  removeLine: (id: number, variant: number) =>
    api.post<{ removed: boolean }>(`/stock-counts/${id}/remove-line/`, { variant }),
  cancel: (id: number) => api.post<StockCountSession>(`/stock-counts/${id}/cancel/`, {}),
  validate: (id: number) => api.post<StockCountSession>(`/stock-counts/${id}/validate/`, {}),
}

export const transfers = {
  list: (query: Query = {}) => list<StockTransfer>('/transfers/', query),
  create: (body: { from_branch?: number; to_branch: number; note?: string; lines: { variant: number; quantity: string }[] }) =>
    api.post<StockTransfer>('/transfers/', body),
  dispatch: (id: number) => api.post<StockTransfer>(`/transfers/${id}/dispatch/`, {}),
  receive: (
    id: number,
    body: { lines?: { line: number; quantity: string; variance_reason?: string }[] } = {},
  ) => api.post<StockTransfer>(`/transfers/${id}/receive/`, body),
  cancel: (id: number, reason: string) => api.post<StockTransfer>(`/transfers/${id}/cancel/`, { reason }),
  availability: (branch: number, variants: number[]) =>
    api.get<{ branch: number; availability: { variant: number; available: string }[] }>('/transfer-availability/', {
      query: { branch, variant: variants },
    }),
}

export const purchases = {
  suppliers: (query: Query = {}) => list<Supplier>('/suppliers/', query),
  suppliersPage: (query: Query = {}, options: { signal?: AbortSignal } = {}) =>
    listPage<Supplier>('/suppliers/', query, options),
  createSupplier: (body: Record<string, unknown>) => api.post<Supplier>('/suppliers/', body),
  updateSupplier: (id: number, body: Record<string, unknown>) => api.patch<Supplier>(`/suppliers/${id}/`, body),
  /** DELETE = archivage logique côté serveur (AuditedModelMixin.archive) ; « status » est en lecture seule. */
  archiveSupplier: (id: number) => api.del(`/suppliers/${id}/`),
  /** Aperçu puis import définitif de la liste fournisseurs ; le code absent est généré depuis le nom. */
  importSuppliersCsv: (file: File, { dryRun = true }: { dryRun?: boolean } = {}) =>
    api.post<ImportReport>('/suppliers/import-csv/', csvImportForm(file, dryRun)),
  orders: (query: Query = {}) => list<PurchaseOrder>('/purchase-orders/', query),
  ordersPage: (query: Query = {}, options: { signal?: AbortSignal } = {}) =>
    listPage<PurchaseOrder>('/purchase-orders/', query, options),
  /**
   * Ligne de l'écran « Nouvelle entrée » : le prix d'achat, la remise consentie, la marge choisie
   * (pourcentage ou montant) et, si l'article périme, la date et le numéro de lot.
   */
  createOrder: (body: PurchaseEntryInput) => api.post<PurchaseOrder>('/purchase-orders/', body),
  /** Annule une entrée déjà validée : sortie de stock inverse et frais liés retirés. */
  cancelEntry: (id: number, reason: string) =>
    api.post<PurchaseOrder>(`/purchase-orders/${id}/cancel-entry/`, { reason }),
  /** Modifie une entrée déjà validée : annule l'ancienne et enregistre la version corrigée. */
  modifyEntry: (id: number, body: PurchaseEntryInput) =>
    api.post<PurchaseOrder>(`/purchase-orders/${id}/modify-entry/`, body),
  /**
   * Importe une fiche `.npentree` préparée sur un autre poste. `receive` vrai (compte autorisé à
   * ajuster le stock) enregistre l'entrée et met le stock à jour ; sinon un bon reste en attente.
   * Import partiel : `unknown_lines` liste les SKU à créer avant de relancer la même fiche.
   */
  importEntry: (file: EntryFile, options: { branch?: number; receive?: boolean } = {}) =>
    api.post<PurchaseEntryImportResult>('/purchase-orders/import-entry/', {
      payload: file,
      ...(options.branch !== undefined ? { branch: options.branch } : {}),
      receive: options.receive === true,
    }),
  /** Le serveur refuse la modification d'une commande déjà réceptionnée (brouillon ou commandée seulement). */
  updateOrder: (id: number, body: Record<string, unknown>) => api.patch<PurchaseOrder>(`/purchase-orders/${id}/`, body),
  /** DELETE = annulation logique : la commande passe au statut « cancelled », jamais supprimée. */
  cancelOrder: (id: number) => api.del(`/purchase-orders/${id}/`),
  receive: (id: number, body: { lines?: { line: number; quantity: string }[]; note?: string }) =>
    api.post<PurchaseOrder>(`/purchase-orders/${id}/receive/`, body),
  /** Passage brouillon → commandée : fige l'engagement auprès du fournisseur. */
  markOrdered: (id: number) => api.post<PurchaseOrder>(`/purchase-orders/${id}/order/`, {}),
  /** Pièce A4 imprimable : en-têtes, lignes, totaux, conditions et signatures. */
  document: (id: number) => api.get<PurchaseOrderDocument>(`/purchase-orders/${id}/document/`),
  /** Réquisition : fréquence de vente, stock, couverture et quantités suggérées sur la branche active. */
  requisition: (query: Query = {}) => api.get<Requisition>('/requisitions/suggestions/', { query }),
  /** Demandes « en rupture » saisies au comptoir : elles remontent dans la réquisition de la branche. */
  ruptureRequests: () => api.get<{ count: number; results: StockRequestItem[] }>('/requisitions/requests/'),
  createRuptureRequest: (body: { variant: number; quantity: string; note?: string }) =>
    api.post<StockRequestItem>('/requisitions/requests/', body),
}

export const cash = {
  registers: (query: Query = {}) => list<CashRegister>('/cash-registers/', query),
  createRegister: (body: Record<string, unknown>) => api.post<CashRegister>('/cash-registers/', body),
  /** Le gérant règle le fond du tiroir (et son étiquette) : `opening_float` reprend ce montant. */
  updateRegister: (id: number, body: Record<string, unknown>) => api.patch<CashRegister>(`/cash-registers/${id}/`, body),
  sessions: (query: Query = {}) => list<CashSession>('/cash-sessions/', query),
  current: () => api.get<CashCurrent>('/cash-sessions/current/'),
  /** Sans `opening_fund`, le serveur prend le fond écrit sur le registre — c'est le cas du caissier. */
  open: (body: { register?: number; branch?: number; opening_fund?: string }) =>
    api.post<CashSession>('/cash-sessions/open/', body),
  close: (id: number, body: { physical_fund: string; reason?: string }) =>
    api.post<CashSession>(`/cash-sessions/${id}/close/`, body),
  report: (id: number) => api.get<CashReport>(`/cash-sessions/${id}/report/`),
  entry: (id: number, body: { amount: string; reason: string }) => api.post<CashMovement>(`/cash-sessions/${id}/entry/`, body),
  exit: (id: number, body: { amount: string; reason: string }) => api.post<CashMovement>(`/cash-sessions/${id}/exit/`, body),
  movements: (query: Query = {}) => list<CashMovement>('/cash-movements/', query),
  expenses: (query: Query = {}) => list<Expense>('/expenses/', query),
  createExpense: (body: Record<string, unknown>) => api.post<Expense>('/expenses/', body),
  /** Justificatif de dépense : PNG/JPEG (2 Mo max) ou PDF (5 Mo max), renvoie l'adresse à poser sur `receipt_url`. */
  uploadReceipt: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return api.post<{ receipt_url: string; name: string; size: number }>('/expenses/upload-receipt/', form)
  },
  /** Justificatif privé : téléchargé via l'API authentifiée, jamais par /media/ public. */
  receiptBlob: (receiptUrl: string) => fetchBlob('/expenses/receipt/', { url: receiptUrl }),
}

export const customers = {
  list: (query: Query = {}) => list<Customer>('/customers/', query),
  get: (id: number) => api.get<Customer>(`/customers/${id}/`),
  create: (body: Record<string, unknown>) => api.post<Customer>('/customers/', body),
  update: (id: number, body: Record<string, unknown>) => api.patch<Customer>(`/customers/${id}/`, body),
  remove: (id: number) => api.del(`/customers/${id}/`),
  debtors: (query: Query = {}) => list<Customer & { total_outstanding?: string }>('/customers/debtors/', query),
  summary: (id: number) => api.get<CustomerSummary>(`/customers/${id}/summary/`),
  repay: (id: number, body: { amount: string; reason: string; branch?: number; idempotency_key?: string }) =>
    api.post<CreditMovement>(`/customers/${id}/repay/`, body),
  credit: (id: number, body: { amount: string; mode?: 'debt' | 'adjust'; reason?: string; branch?: number; idempotency_key?: string }) =>
    api.post<CreditMovement>(`/customers/${id}/credit/`, body),
  loyalty: (id: number, body: { points: number; reason?: string; branch?: number }) =>
    api.post<LoyaltyEntry>(`/customers/${id}/loyalty/`, body),
  /** Aperçu puis import définitif de la liste clients ; rattachement par téléphone, sinon par nom. */
  importCsv: (file: File, { dryRun = true }: { dryRun?: boolean } = {}) =>
    api.post<ImportReport>('/customers/import-csv/', csvImportForm(file, dryRun)),
  exportCsv: (query: Query = {}) => downloadFile('/customers/export/', 'clients.csv', { accept: 'text/csv', query }),
  movements: (query: Query = {}) => list<CreditMovement>('/credit-movements/', query),
  loyaltyEntries: (query: Query = {}) => list<LoyaltyEntry>('/loyalty-entries/', query),
}

export const sales = {
  list: (query: Query = {}) => list<Sale>('/sales/', query),
  get: (id: number) => api.get<Sale>(`/sales/${id}/`),
  create: (body: SaleCreateInput) =>
    api.post<Sale | QueuedAck>(
      '/sales/',
      body,
      {
        queue: body.idempotency_key
          ? { dedupeKey: body.idempotency_key, label: `Vente ${body.client_reference || body.idempotency_key}` }
          : undefined,
      },
    ),
  void: (id: number, reason: string) => api.post<Sale>(`/sales/${id}/void/`, { reason }),
  /** Le gérant tape son code en caisse : le serveur vérifie le PIN et rend un accord jetable. */
  requestApproval: (body: { pin: string; percent: string; amount: string }) =>
    api.post<DiscountApproval>('/discount-approvals/', body),
  ticket: (id: number) => api.get<SaleTicket>(`/sales/${id}/ticket/`),
  /** Bon de livraison : quantités, SKU et lots à contrôler à la remise. */
  deliveryNote: (id: number) => api.get<PrintableDocument>(`/sales/${id}/delivery-note/`),
  /** Export CSV serveur, filtres de la liste appliqués côté serveur (jamais de 406). */
  exportCsv: (query: Query = {}) =>
    downloadFile('/sales/export/', 'ventes.csv', { accept: 'text/csv', query }),
  payments: (query: Query = {}) => list<Payment>('/payments/', query),
  returns: (query: Query = {}) => list<ReturnOrder>('/sales-returns/', query),
  returnTicket: (id: number) => api.get<ReturnTicket>(`/sales-returns/${id}/ticket/`),
  createReturn: (body: {
    sale: number
    lines: { sale_line: number; quantity: string }[]
    reason: string
    restock?: boolean
    refund?: boolean
    refund_method?: string
    idempotency_key?: string
  }) => api.post<ReturnOrder>(
    '/sales-returns/',
    body,
    body.idempotency_key ? { queue: { dedupeKey: body.idempotency_key, label: `Retour ${body.sale}` } } : {},
  ),
  baskets: (query: Query = {}) => list<PendingBasket>('/pending-baskets/', query),
  createBasket: (body: { label?: string; lines: SaleLineInput[]; customer?: number | null; notes?: string }) =>
    api.post<PendingBasket>('/pending-baskets/', body),
  updateBasket: (id: number, body: { lines: SaleLineInput[]; customer?: number | null; notes?: string }) =>
    api.patch<PendingBasket>(`/pending-baskets/${id}/`, body),
  takeBasket: (id: number) => api.post<PendingBasket>(`/pending-baskets/${id}/take/`, {}),
  dropBasket: (id: number) => api.del(`/pending-baskets/${id}/`),
  proformas: (query: Query = {}) => list<Proforma>('/proformas/', query),
  createProforma: (body: { lines: SaleLineInput[]; customer?: number | null; notes?: string }) =>
    api.post<Proforma>('/proformas/', body),
  dropProforma: (id: number) => api.del(`/proformas/${id}/`),
}

export const audit = {
  list: (query: Query = {}) => list<AuditEntry>('/audit-logs/', query),
  actions: () => api.get<{ results: { code: string; label: string }[] }>('/audit-actions/'),
  exportCsv: (query: Query = {}) =>
    downloadFile('/audit-logs/export/', 'journal-audit.csv', { accept: 'text/csv', query }),
}

/** Rapport mensuel du gérant : `mois` (AAAA-MM) ou une période `debut`+`fin`, jamais les deux. */
export const reports = {
  monthly: (query: { mois?: string; debut?: string; fin?: string; branche?: number } = {}) =>
    api.get<MonthlyReport>('/reports/mensuel/', { query }),
  /** La même période, en pièce à garder : PDF pour signer, classeur pour recalculer. */
  monthlyFile: (format: 'pdf' | 'xlsx', query: { mois?: string; debut?: string; fin?: string; branche?: number } = {}) =>
    downloadFile(`/reports/mensuel/${format}/`, `rapport.${format}`, {
      accept: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      query,
    }),
  /** Rapport journalier du gérant : une journée, ou une plage « debut → fin », dans le fuseau du magasin. */
  daily: (query: { date?: string; debut?: string; fin?: string; branche?: number } = {}) =>
    api.get<DailyReport>('/reports/journalier/', { query }),
}

export const platform = {
  health: () => api.get<{ status: string; database: string }>('/health/', { auth: false }),
  modules: () => api.get<{ modules: { key: string; label: string }[]; profiles: { key: string; modules: string[] }[]; enabled_modules: string[] | null }>('/modules/'),
  dashboard: () => api.get<DashboardSummary>('/dashboard/summary/'),
  currencies: (query: Query = {}) =>
    list<{ id: number; code: string; name: string; symbol: string; decimal_places: number; is_active: boolean }>(
      '/currencies/', query,
    ),
  exchangeRates: (query: Query = {}) =>
    list<{
      id: number
      from_currency: number
      from_code: string
      to_currency: number
      to_code: string
      rate: string
      effective_at: string
      is_active: boolean
      created_at: string
    }>('/exchange-rates/', query),
  createExchangeRate: (body: { from_currency: number; to_currency: number; rate: string; effective_at: string }) =>
    api.post<{ id: number }>('/exchange-rates/', body),
  updateExchangeRate: (id: number, body: { rate?: string; is_active?: boolean; effective_at?: string }) =>
    api.patch<{ id: number }>(`/exchange-rates/${id}/`, body),
  currentRate: (from: string, to: string) =>
    api.get<{
      available: boolean
      from: string
      from_symbol: string
      to: string
      to_symbol: string
      rate: string | null
      effective_at: string | null
    }>('/exchange-rates/current/', { query: { from, to } }),
  setDailyRate: (body: { from: string; to: string; rate: string; effective_at?: string }) =>
    api.post<{ id: number; from: string; to: string; rate: string; effective_at: string }>(
      '/exchange-rates/set-daily/',
      body,
    ),
  settings: (query: Query = {}) => list<Record<string, unknown>>('/system-settings/', query),
  posRules: () => api.get<PosRules>('/pos-rules/'),
  setDiscountCeiling: (body: { discount_max_percent_without_approval: string; branch?: number }) =>
    api.put<PosRules>('/pos-rules/', body),
  users: (query: Query = {}) =>
    list<{
      id: number
      email: string | null
      login_identifier: string
      phone: string
      full_name: string
      job_title: string
      is_active: boolean
      has_pin: boolean
      branches: number[]
      default_branch: number | null
      username?: string
      roles: { id: number; slug: string; name: string }[]
    }>('/users/', query),
  createUser: (body: NewMemberBody) => api.post<CreatedMember>('/users/', body),
  updateMember: (id: number, body: Partial<NewMemberBody>) => api.patch<{ id: number }>(`/users/${id}/`, body),
  deactivateMember: (id: number) => api.del(`/users/${id}/`),
  restoreMember: (id: number) => api.post<{ id: number }>(`/users/${id}/restore/`, {}),
  resetMemberPassword: (id: number) =>
    api.post<{ status: string; temporary_password: string }>(`/users/${id}/reset_password/`, {}),
  revokeOtherPasswords: () => api.post<RevokedPasswords>('/users/revoke-passwords/', {}),
  permissions: () => api.get<{ results: PermissionOption[] }>('/auth/permissions/'),
  roles: (query: Query = {}) => list<Role>('/roles/', query),
  createRole: (body: {
    name: string
    slug: string
    description?: string
    company: number | null
    permissions: string[]
  }) => api.post<Role>('/roles/', body),
  updateRole: (
    id: number,
    body: { name?: string; description?: string; permissions?: string[]; password?: string },
  ) => api.patch<Role>(`/roles/${id}/`, body),
  restoreRoleDefault: (id: number, password: string) =>
    api.post<Role>(`/roles/${id}/restore-default/`, { password }),
  archiveRole: (id: number) => api.del(`/roles/${id}/`),
  setPin: (userId: number, pin: string) => api.post<{ status: string }>(`/users/${userId}/set-pin/`, { pin }),
}

export type NewMemberBody = {
  full_name: string
  job_title?: string
  phone?: string
  email?: string | null
  username?: string
  password?: string
  pin?: string
  roles: number[]
  branches: number[]
  default_branch?: number
}

export type CreatedMember = {
  id: number
  full_name: string
  email: string | null
  username?: string
  login_identifier: string
  temporary_password?: string
}

export type RevokedPasswords = {
  count: number
  results: {
    id: number
    full_name: string
    login_identifier: string
    temporary_password: string
  }[]
}

export type BackupInfo = { name: string; size_kb: number; created_at: string }

/** Écoute réseau du serveur local : boucle locale par défaut, partage sur demande du gérant. */
export type LocalNetwork = {
  lan: boolean
  listening: string | null
  port: number | null
  lan_url: string | null
  web_url: string | null
  web_available: boolean
  restart_required: boolean
}

/** État Tailscale / Serve du poste, tel que le serveur local le constate. */
export type RemoteAccessState = {
  lan: boolean
  listening: string | null
  port: number | null
  local_url: string | null
  lan_url: string | null
  web_url: string | null
  web_available: boolean
  restart_required: boolean
  remote_url: string | null
  remote_ready: boolean
  tailscale: {
    installed: boolean
    running: boolean
    needs_login: boolean
    backend_state: string
    dns_name: string | null
    ipv4: string | null
    tailnet: string | null
    version: string | null
    error: string | null
  }
  serve: { available: boolean; enabled: boolean; url: string | null; target: string | null; port: number | null; error: string | null }
  qr: { lan: string | null; remote: string | null }
  commands: { serve: string; disable: string; login: string; install: string }
}

/** Version publiée dans le manifeste de mise à jour (adresse relative au manifeste résolue côté serveur). */
export type UpdateAvailable = {
  version: string
  installer_url: string
  sha256: string
  size: number | null
  notes: string
}

/** État de la mise à jour silencieuse du poste : vérification, téléchargement, prêt à redémarrer. */
export type UpdateState = {
  current_version: string
  source: string
  default_source?: string
  source_configured: boolean
  status: 'idle' | 'available' | 'downloading' | 'ready' | 'error' | 'uptodate'
  available: UpdateAvailable | null
  progress: { received: number; total: number; percent: number }
  error: string | null
  checked_at: string | null
  ready_to_restart: boolean
  installer: string | null
  restarting?: boolean
  version?: string
}

/** Sauvegardes du poste, file hors-ligne et mise à jour silencieuse. */
export const maintenance = {
  backups: () => api.get<{ backups: BackupInfo[]; folder: string }>('/backups/'),
  createBackup: () => api.post<BackupInfo>('/backups/', { kind: 'manuelle' }),
  restoreBackup: (name: string) =>
    api.post<{ restored: BackupInfo; previous: BackupInfo }>(`/backups/${encodeURIComponent(name)}/restore/`),
  downloadBackup: (name: string) => downloadFile(`/backups/${encodeURIComponent(name)}/`, name),
  journalCount: async () => (await api.get<{ entries: unknown[] }>('/outbox/journal/')).entries.length,
  network: () => api.get<LocalNetwork>('/local-server/network/'),
  shareNetwork: (lan: boolean) => api.post<LocalNetwork>('/local-server/network/', { lan }),
  remoteAccess: () => api.get<RemoteAccessState>('/local-server/remote-access/'),
  setRemoteAccess: (action: 'enable' | 'disable' | 'refresh') =>
    api.post<RemoteAccessState & { message?: string }>('/local-server/remote-access/', { action }),
  updateState: () => api.get<UpdateState>('/updates/'),
  updateAction: (
    body:
      | { action: 'source'; source: string; password: string }
      | { action: 'check' }
      | { action: 'download' }
      | { action: 'restart' },
  ) => api.post<UpdateState>('/updates/', body),
  ecommerce: () => api.get<EcommerceState>('/ecommerce/'),
  ecommerceAction: (
    body:
      | { action: 'configure'; enabled: boolean; url?: string; secret?: string; password: string }
      | { action: 'reveal'; password: string }
      | { action: 'test' }
      | { action: 'flush' }
      | { action: 'retry-failed' }
      | { action: 'retry'; event_id: string },
  ) => api.post<EcommerceState>('/ecommerce/', body),
}

/** Commandes en ligne : API interne authentifiée (liste delta, actions, réglages de la vitrine). */
export const onlineOrders = {
  list: (query: Query = {}) => api.get<OnlineOrdersResponse>('/online-orders/', { query }),
  get: (id: number) => api.get<StaffOnlineOrder>(`/online-orders/${id}/`),
  confirm: (id: number, body: { version: number; lines?: { id: number; confirmed_quantity: string }[] }) =>
    api.post<StaffOnlineOrder>(`/online-orders/${id}/confirm/`, body),
  reject: (id: number, body: { version: number; reason: string }) =>
    api.post<StaffOnlineOrder>(`/online-orders/${id}/reject/`, body),
  ready: (id: number, body: { version: number }) =>
    api.post<StaffOnlineOrder>(`/online-orders/${id}/ready/`, body),
  delivery: (id: number, body: { version: number }) =>
    api.post<StaffOnlineOrder>(`/online-orders/${id}/delivery/`, body),
  complete: (id: number, body: { version: number; payment_reference?: string }) =>
    api.post<StaffOnlineOrder>(`/online-orders/${id}/complete/`, body),
  reopen: (id: number, body: { version: number }) =>
    api.post<StaffOnlineOrder>(`/online-orders/${id}/reopen/`, body),
  settings: () => api.get<PublicStorefront>('/online-orders/settings/'),
  updateSettings: (body: StorefrontSettingsInput) =>
    api.patch<PublicStorefront>('/online-orders/settings/', body),
  prescriptionBlob: (url: string) => fetchBlob(url.replace(/^\/api\/v1(?=\/)/, '')),
}

/** Vitrine client publique : accessible au téléphone du client, sans compte ni jeton de licence. */
export const siteRequests = {
  list: () => api.get<SiteRequestsResponse>('/site-requests/'),
  settings: () => api.get<SiteLiaisonConfig>('/site-requests/settings/'),
  updateSettings: (body: SiteLiaisonSettingsInput) =>
    api.patch<SiteLiaisonConfig & { message?: string }>('/site-requests/settings/', body),
  reply: (id: string, body: { reply?: string; status?: SiteRequestStatus }) =>
    api.post<{ ok: boolean; demande: SiteRequest }>(`/site-requests/${encodeURIComponent(id)}/reply/`, body),
  prescriptionBlob: (id: string) => fetchBlob(`/site-requests/${encodeURIComponent(id)}/prescription/`),
}

export const publicStorefront = {
  get: (slug: string) =>
    api.get<PublicStorefront>(`/public/storefront/${encodeURIComponent(slug)}/`, { auth: false }),
  catalog: (slug: string) =>
    api.get<PublicStorefrontCatalog>(`/public/storefront/${encodeURIComponent(slug)}/catalog/`, { auth: false }),
  createOrder: (slug: string, form: FormData) =>
    api.post<PublicOrder>(`/public/storefront/${encodeURIComponent(slug)}/orders/`, form, { auth: false }),
  order: (slug: string, token: string) =>
    api.get<PublicOrder>(
      `/public/storefront/${encodeURIComponent(slug)}/orders/${encodeURIComponent(token)}/`,
      { auth: false },
    ),
}

export { session }
