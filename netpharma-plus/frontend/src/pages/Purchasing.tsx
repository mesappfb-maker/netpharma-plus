import { useEffect, useState } from 'react'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  ErrorState,
  Field,
  Icon,
  Input,
  Modal,
  Select,
  ServerRemedy,
  Skeleton,
  Stat,
  Table,
  cx,
  icons,
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { CsvImport } from '../components/CsvImport'
import { InvoicePrintOverlay } from '../components/Invoice'
import { PurchaseOrderDocument } from '../components/PurchaseOrderDocument'
import { ApiError } from '../api/client'
import { products, purchases } from '../api/resources'
import type { BranchBrief, ProductVariant, PurchaseOrder, PurchaseOrderDocument as OrderDocument, Supplier } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { dateLabel, num, parseDecimalInput, parseFcInput, personLabel, qtyOf } from '../lib/format'
import { useDisplayCurrency } from '../lib/displayCurrency'
import { Money } from '../components/Money'
import { UsdPriceHelper } from '../components/UsdPriceHelper'
import { PriceWarningModal } from '../components/PriceWarningModal'
import { findPriceAnomalies, parseCdfInput } from '../lib/currencyDisplay'
import type { PriceAnomaly } from '../lib/currencyDisplay'
import { mediaUrl } from '../lib/media'

type Tab = 'fournisseurs' | 'commandes'
type OrderLineRow = PurchaseOrder['lines'][number]
type Tone = 'slate' | 'blue' | 'amber' | 'green' | 'red'
type SupplierModalState = { mode: 'create' } | { mode: 'edit'; supplier: Supplier } | null
type OrderInput = Parameters<typeof purchases.createOrder>[0]

type SupplierDraft = {
  name: string
  code: string
  contact: string
  phone: string
  email: string
  address: string
  notes: string
  payment_terms: string
}

type LineDraft = { variant: number; sku: string; name: string; image: string; quantity: string; unit_cost: string; catalog_cost: number }

/** purchase.manage autorise l’écriture ; la LECTURE de /purchase-orders/ exige « report.view » (backend/purchases/views.py). */
const ORDER_STATUSES: { value: string; label: string; tone: Tone }[] = [
  { value: 'draft', label: 'Brouillon', tone: 'slate' },
  { value: 'ordered', label: 'Commandée', tone: 'blue' },
  { value: 'partially_received', label: 'Partiellement reçue', tone: 'amber' },
  { value: 'received', label: 'Reçue', tone: 'green' },
  { value: 'cancelled', label: 'Annulée', tone: 'red' },
]

const RECEIVABLE_STATUSES = ['draft', 'ordered', 'partially_received']

function statusMeta(status: string): { value: string; label: string; tone: Tone } {
  return ORDER_STATUSES.find((item) => item.value === status) ?? { value: status, label: status || '—', tone: 'slate' }
}

const SUPPLIER_TONES: Record<string, 'green' | 'amber' | 'red'> = { active: 'green', inactive: 'amber', archived: 'red' }

// Le serveur renvoie le statut en anglais : on le traduit à l'affichage, la valeur brute reste en secours.
const SUPPLIER_STATUS_LABELS: Record<string, string> = { active: 'Actif', inactive: 'Inactif', archived: 'Archivé' }

// Le modèle serveur expose un CharField texte libre (« 30 jours fin de mois ») alors que types.ts déclare
// payment_terms: number : on affiche la valeur telle quelle, sans conversion numérique.
function termsLabel(value: string | number) {
  const text = String(value).trim()
  return text === '' ? '—' : text
}

const EMAIL_PATTERN = /^[^@\s]+@[^@\s.]+\.[^@\s]{2,}$/
const PHONE_PATTERN = /^\+?[0-9 ()\-.]{6,20}$/

const isoToday = () => new Date().toISOString().slice(0, 10)

const remainingOf = (line: OrderLineRow) => num(line.quantity) - num(line.received_quantity)

export function orderProductsSummary(lines: OrderLineRow[]) {
  const shown = lines.slice(0, 3)
  return {
    shown,
    moreCount: Math.max(0, lines.length - shown.length),
    tooltip: lines.map((line) => `${line.product_name || line.variant_sku} × ${qtyOf(line.quantity)}`).join('\n'),
  }
}

const variantLabel = (variant: ProductVariant) => `${variant.sku} · ${variant.product_name} · ${variant.name}`

/** Vignette de reconnaissance : photo produit si disponible, initiales sinon.
    L'image vient du catalogue et reste servie par le cache hors-ligne du service worker. */
function Thumb({ url, label, size = 'md' }: { url: string; label: string; size?: 'sm' | 'md' }) {
  const [broken, setBroken] = useState(false)
  const box = cx(
    size === 'sm' ? 'h-8 w-8 text-[10px]' : 'h-10 w-10 text-xs',
    'shrink-0 rounded-xl bg-slate-100 dark:bg-white/10',
  )
  if (url !== '' && !broken) {
    return <img src={mediaUrl(url)} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} className={cx(box, 'object-cover')} />
  }
  const initials = label.replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, 2).toUpperCase()
  return (
    <span className={cx(box, 'grid place-items-center font-bold text-slate-500 dark:text-slate-300')} title={label}>
      {initials || '—'}
    </span>
  )
}

const emptyDraft = (): SupplierDraft => ({
  name: '',
  code: '',
  contact: '',
  phone: '',
  email: '',
  address: '',
  notes: '',
  payment_terms: '',
})

const draftOf = (supplier: Supplier): SupplierDraft => ({
  name: supplier.name,
  code: supplier.code,
  contact: supplier.contact,
  phone: supplier.phone,
  email: supplier.email,
  address: supplier.address,
  notes: supplier.notes,
  payment_terms: String(supplier.payment_terms ?? ''),
})

function validateDraft(draft: SupplierDraft): string {
  if (draft.name.trim().length < 2) return 'Le nom doit compter au moins 2 caractères.'
  if (draft.code.trim().length < 2) return 'Le code court est obligatoire : 2 caractères minimum, unique dans l’entreprise.'
  if (draft.email.trim() !== '' && !EMAIL_PATTERN.test(draft.email.trim())) return 'Adresse e-mail invalide.'
  if (draft.phone.trim() !== '' && !PHONE_PATTERN.test(draft.phone.trim())) {
    return 'Numéro invalide : 6 à 20 caractères, chiffres, espaces, tirets, points et « + » initial seulement.'
  }
  if (draft.payment_terms.trim().length > 64) return 'Conditions de paiement : 64 caractères maximum.'
  return ''
}

export default function Purchasing() {
  const { user, branch, can, net, pendingSync } = useApp()
  const { mainText } = useDisplayCurrency()
  const maySuppliers = can('supplier.manage')
  const mayPurchase = can('purchase.manage')
  const canCost = can('product.cost')
  // La réception écrit dans le stock : réservée à l'admin, comme les ajustements de stock.
  const mayReceive = can('stock.adjust')
  const mayReadOrders = can('report.view')
  const mayProducts = can('product.view')

  const [tab, setTab] = useState<Tab>('commandes')
  const [supplierQuery, setSupplierQuery] = useState('')
  const [supplierSearch, setSupplierSearch] = useState('')
  const [supplierOrdering, setSupplierOrdering] = useState('name')
  const [supplierModal, setSupplierModal] = useState<SupplierModalState>(null)
  const [supplierImportOpen, setSupplierImportOpen] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<Supplier | null>(null)

  const [orderQuery, setOrderQuery] = useState('')
  const [orderSearch, setOrderSearch] = useState('')
  const [orderStatus, setOrderStatus] = useState('all')
  const [orderBranch, setOrderBranch] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [receiveTarget, setReceiveTarget] = useState<PurchaseOrder | null>(null)
  const [cancelTarget, setCancelTarget] = useState<PurchaseOrder | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setSupplierSearch(supplierQuery.trim()), 350)
    return () => clearTimeout(timer)
  }, [supplierQuery])

  useEffect(() => {
    const timer = setTimeout(() => setOrderSearch(orderQuery.trim()), 350)
    return () => clearTimeout(timer)
  }, [orderQuery])

  const suppliersView = useAsync(
    () => purchases.suppliers({ search: supplierSearch || undefined, ordering: supplierOrdering }),
    [supplierSearch, supplierOrdering],
    maySuppliers && tab === 'fournisseurs',
  )

  // Les cartes de synthèse sont affichées sur les deux onglets : la lecture des bons reste donc active
  // quel que soit l’onglet (jamais de re-provisionnement local, uniquement les totaux serveur).
  const ordersView = useAsync(
    () =>
      purchases.orders({
        // search serveur : reference, supplier__name, branch__name, lines__variant__sku.
        search: orderSearch || undefined,
        status: orderStatus === 'all' ? undefined : orderStatus,
        branch: orderBranch === '' ? undefined : Number(orderBranch),
        ordering: '-order_date',
      }),
    [orderSearch, orderStatus, orderBranch],
    mayReadOrders,
  )

  const supplierRows = suppliersView.data ?? []
  const orderRows = ordersView.data ?? []

  const pendingOrders = orderRows.filter((order) => RECEIVABLE_STATUSES.includes(order.status))
  const pendingAmount = pendingOrders.reduce((sum, order) => sum + num(order.total), 0)
  const pendingUnits = pendingOrders.reduce((sum, order) => sum + order.lines.reduce((s, l) => s + remainingOf(l), 0), 0)
  const draftCount = orderRows.filter((order) => order.status === 'draft').length
  const lateCount = pendingOrders.filter((order) => order.expected_date !== null && order.expected_date < isoToday()).length

  const [archiveError, setArchiveError] = useState('')

  const archive = useMutation(async (id: number) => {
    // « status » est en lecture seule côté serveur : l'archivage logique passe par DELETE,
    // qu'AuditedModelMixin traduit en archive() + ligne d'audit, jamais en suppression physique.
    try {
      return await purchases.archiveSupplier(id)
    } catch (cause) {
      setArchiveError(cause instanceof ApiError ? cause.message : 'Archivage impossible.')
      throw cause
    }
  })

  const [orderActionError, setOrderActionError] = useState('')
  const [orderDoc, setOrderDoc] = useState<OrderDocument | null>(null)
  const [docOrderId, setDocOrderId] = useState<number | null>(null)
  const [orderingId, setOrderingId] = useState<number | null>(null)

  async function printOrder(order: PurchaseOrder) {
    if (docOrderId !== null) return
    setOrderActionError('')
    setDocOrderId(order.id)
    try {
      setOrderDoc(await purchases.document(order.id))
    } catch (cause) {
      setOrderActionError(cause instanceof ApiError ? cause.message : 'Pièce du bon indisponible.')
    } finally {
      setDocOrderId(null)
    }
  }

  async function confirmOrder(order: PurchaseOrder) {
    if (orderingId !== null) return
    setOrderActionError('')
    setOrderingId(order.id)
    try {
      await purchases.markOrdered(order.id)
      ordersView.refetch()
    } catch (cause) {
      setOrderActionError(cause instanceof ApiError ? cause.message : 'Passage en commandé impossible.')
    } finally {
      setOrderingId(null)
    }
  }

  const cancel = useMutation(async (id: number) => {
    // Le serveur annule par statut (jamais de suppression) et refuse une commande déjà réceptionnée.
    try {
      return await purchases.cancelOrder(id)
    } catch (cause) {
      setOrderActionError(cause instanceof ApiError ? cause.message : 'Annulation impossible.')
      throw cause
    }
  })

  if (!maySuppliers && !mayReadOrders) {
    return (
      <Card title="Achats">
        <Empty
          title="Accès refusé"
          hint="Les fournisseurs sont gérés par les gérants et l’administrateur ; la lecture des bons de commande est réservée aux comptes autorisés à voir les rapports, la création de bons aux gérants, et la réception à l’administrateur."
        />
      </Card>
    )
  }

  const supplierColumns: Column<Supplier>[] = [
    {
      key: 'name',
      label: 'Fournisseur',
      cell: (s) => (
        <div>
          <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{s.name}</p>
          <p className="font-mono text-[11px] text-slate-500">{s.code}</p>
        </div>
      ),
    },
    { key: 'contact', label: 'Interlocuteur', cell: (s) => <span className="text-xs">{s.contact || '—'}</span> },
    { key: 'phone', label: 'Téléphone', cell: (s) => <span className="text-xs">{s.phone || '—'}</span> },
    { key: 'email', label: 'E-mail', cell: (s) => <span className="text-xs">{s.email || '—'}</span> },
    { key: 'terms', label: 'Conditions', cell: (s) => <span className="text-xs">{termsLabel(s.payment_terms)}</span> },
    {
      key: 'status',
      label: 'Statut',
      align: 'center',
      cell: (s) => <Badge tone={SUPPLIER_TONES[s.status] ?? 'slate'}>{SUPPLIER_STATUS_LABELS[s.status] ?? s.status}</Badge>,
    },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      cell: (s) =>
        maySuppliers ? (
          <div className="flex flex-wrap justify-end gap-1">
            <Button size="sm" variant="secondary" onClick={() => setSupplierModal({ mode: 'edit', supplier: s })}>
              Modifier
            </Button>
            {s.status === 'active' && (
              <Button size="sm" variant="ghost" title="La fiche est conservée, elle disparaît simplement de la liste" onClick={() => setArchiveTarget(s)}>
                Archiver
              </Button>
            )}
          </div>
        ) : null,
    },
  ]

  const orderColumns: Column<PurchaseOrder>[] = [
    {
      key: 'reference',
      label: 'Bon de commande',
      cell: (order) => {
        const summary = orderProductsSummary(order.lines)
        return (
          <div>
            <p className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{order.reference}</p>
            {summary.shown.length > 0 && (
              <div className="mt-1 space-y-0.5" title={summary.tooltip}>
                {summary.shown.map((line) => (
                  <p key={line.id} className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    {line.product_name || line.variant_sku}
                    <span className="ml-1 font-normal text-slate-500">× {qtyOf(line.quantity)}</span>
                  </p>
                ))}
                {summary.moreCount > 0 && (
                  <p className="text-[11px] font-medium text-brand-700 dark:text-brand-300">
                    + {summary.moreCount} autre{summary.moreCount > 1 ? 's' : ''} produit{summary.moreCount > 1 ? 's' : ''}
                  </p>
                )}
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              {order.order_date ? dateLabel(order.order_date) : '—'} · {order.lines.length} ligne{order.lines.length > 1 ? 's' : ''}
            </p>
            <p className="text-[11px] text-slate-400">
              {order.supplier_invoice_number === ''
                ? 'sans n° de facture'
                : `facture ${order.supplier_invoice_number}${order.invoice_date ? ` du ${dateLabel(order.invoice_date)}` : ''}`}
              {order.created_by_name ? ` · saisi par ${personLabel(order.created_by_name, order.created_by_role_slugs ?? [])}` : ''}
            </p>
          </div>
        )
      },
    },
    {
      key: 'supplier',
      label: 'Fournisseur',
      cell: (order) => (
        <div>
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">{order.supplier_name}</p>
          <p className="text-[11px] text-slate-500">{order.branch_name}</p>
        </div>
      ),
    },
    {
      key: 'expected',
      label: 'Prévue le',
      cell: (order) =>
        order.expected_date === null ? (
          <span className="text-xs text-slate-400">non datée</span>
        ) : (
          <span className={cx('text-xs', order.status !== 'received' && order.expected_date < isoToday() ? 'font-bold text-rose-600' : 'text-slate-500')}>
            {dateLabel(order.expected_date)}
          </span>
        ),
    },
    {
      key: 'status',
      label: 'Statut',
      align: 'center',
      cell: (order) => <Badge tone={statusMeta(order.status).tone}>{order.status_label}</Badge>,
    },
    {
      key: 'progress',
      label: 'Reçu',
      align: 'center',
      cell: (order) => {
        const ordered = order.lines.reduce((sum, line) => sum + num(line.quantity), 0)
        const received = order.lines.reduce((sum, line) => sum + num(line.received_quantity), 0)
        return (
          <span className="text-[11px] text-slate-500">
            {qtyOf(received)} / {qtyOf(ordered)} u
          </span>
        )
      },
    },
    ...(canCost
      ? [
          { key: 'subtotal', label: 'Sous-total', align: 'right' as const, cell: (order: PurchaseOrder) => <Money value={order.subtotal} className="text-xs" /> },
          { key: 'total', label: 'Total TTC', align: 'right' as const, cell: (order: PurchaseOrder) => <Money value={order.total} className="font-semibold" /> },
        ]
      : []),
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      cell: (order) => {
        const receivable = RECEIVABLE_STATUSES.includes(order.status)
        const cancellable = order.status !== 'received' && order.status !== 'cancelled'
        return (
          <div className="flex justify-end gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={docOrderId === order.id}
              title="Aperçu et impression du bon de commande (A4)"
              onClick={() => void printOrder(order)}
            >
              {docOrderId === order.id ? '…' : 'Imprimer'}
            </Button>
            {order.status === 'draft' && mayPurchase && (
              <Button
                size="sm"
                variant="outline"
                disabled={orderingId === order.id}
                title="Passer le brouillon au statut « commandée » : l’engagement auprès du fournisseur est inscrit au journal d’audit"
                onClick={() => void confirmOrder(order)}
              >
                {orderingId === order.id ? 'Envoi…' : 'Commander'}
              </Button>
            )}
            <Button
              size="sm"
              variant={receivable && mayReceive ? 'success' : 'secondary'}
              disabled={receivable && !mayReceive}
              title={
                !mayReceive
                  ? 'La réception écrit dans le stock : elle est réservée aux gérants et à l’administrateur'
                  : receivable
                    ? 'Réception totale ou partielle'
                    : `Statut ${order.status_label} : aucune réception possible`
              }
              onClick={() => setReceiveTarget(order)}
            >
              {receivable ? 'Réception' : 'Détail'}
            </Button>
            {cancellable && (
              <Button
                size="sm"
                variant="danger"
                disabled={!mayPurchase}
                title={
                  mayPurchase
                    ? 'Annulation logique : la commande reste consultable, aucun bon n’est effacé'
                    : 'L’annulation d’un bon est réservée aux gérants et à l’administrateur'
                }
                onClick={() => setCancelTarget(order)}
              >
                Annuler
              </Button>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <div className="space-y-4">
      {net !== 'online' && (
        <Card>
          <div className="flex flex-wrap items-start gap-2 px-5 py-3 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">
              {net === 'syncing'
                ? 'Enregistrement en cours. '
                : net === 'error'
                  ? 'La caisse ne répond pas. '
                  : 'Poste hors-ligne. '}
              Les ventes, elles, continuent d’être enregistrées sur ce poste. En revanche, un fournisseur, un bon de
              commande ou une réception se fait en direct : ces gestes échouent tant que la caisse ne répond pas.
              {pendingSync.length > 0 && ` ${pendingSync.length} écriture${pendingSync.length > 1 ? 's' : ''} en file d’attente.`}
            </span>
            {net === 'error' && <ServerRemedy />}
          </div>
        </Card>
      )}

      {mayReadOrders && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Stat
              label="À réceptionner"
              tone="blue"
              icon={<Icon path={icons.box} className="h-5 w-5" />}
              value={ordersView.loading ? '…' : pendingOrders.length}
            />
            {canCost && (
              <Stat
                label="Montant commandé en attente"
                tone="violet"
                icon={<Icon path={icons.cash} className="h-5 w-5" />}
                value={ordersView.loading ? '…' : <Money value={pendingAmount} />}
              />
            )}
            <Stat
              label="Unités restées"
              tone="green"
              icon={<Icon path={icons.stock} className="h-5 w-5" />}
              value={ordersView.loading ? '…' : qtyOf(pendingUnits)}
            />
            <Stat
              label="Brouillons"
              tone="amber"
              icon={<Icon path={icons.settings} className="h-5 w-5" />}
              value={ordersView.loading ? '…' : draftCount}
            />
            <Stat
              label="En retard"
              tone="rose"
              icon={<Icon path={icons.clock} className="h-5 w-5" />}
              value={ordersView.loading ? '…' : lateCount}
            />
          </div>

          <p className="text-[11px] text-slate-500">
            Cartes calculées sur les {orderRows.length} bon{orderRows.length > 1 ? 's' : ''} chargé{orderRows.length > 1 ? 's' : ''} pour ces filtres,
            à partir des totaux transmis par la caisse ; rien n’est recalculé sur ce poste.
          </p>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['commandes', 'Bons de commande'],
            ['fournisseurs', 'Fournisseurs'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={cx(
              'rounded-xl px-4 py-2 text-xs font-bold transition',
              tab === key
                ? 'bg-brand-700 text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-white/5 dark:text-slate-300 dark:ring-white/10',
            )}
          >
            {label}
          </button>
        ))}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            icon={<Icon path={icons.clock} className="h-4 w-4" />}
            onClick={() => (tab === 'commandes' ? ordersView.refetch() : suppliersView.refetch())}
          >
            Recharger
          </Button>
          {tab === 'commandes' && mayPurchase && canCost && branch !== null && (
            <Button size="sm" icon={<Icon path={icons.plus} className="h-4 w-4" />} onClick={() => setCreateOpen(true)}>
              Nouveau bon
            </Button>
          )}
          {tab === 'fournisseurs' && maySuppliers && branch !== null && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSupplierImportOpen(true)}
                icon={<Icon path={icons.download} className="h-4 w-4" />}
              >
                Importer Excel / CSV
              </Button>
              <Button size="sm" icon={<Icon path={icons.plus} className="h-4 w-4" />} onClick={() => setSupplierModal({ mode: 'create' })}>
                Nouveau fournisseur
              </Button>
            </>
          )}
        </div>
      </div>

      {tab === 'commandes' && (
        <Card
          title="Bons de commande"
          subtitle="Réception totale ou partielle : le stock et le statut du bon sont mis à jour automatiquement."
          action={
            <div className="flex flex-wrap gap-2">
              <div className="w-44">
                <Select value={orderStatus} onChange={(e) => setOrderStatus(e.target.value)}>
                  <option value="all">Tous les statuts</option>
                  {ORDER_STATUSES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="w-40">
                <Select value={orderBranch} onChange={(e) => setOrderBranch(e.target.value)}>
                  <option value="">Toutes mes branches</option>
                  {(user?.branches ?? []).map((item) => (
                    <option key={item.id} value={String(item.id)}>
                      {item.name} ({item.code})
                    </option>
                  ))}
                </Select>
              </div>
            </div>
          }
        >
          <div className="px-5 pt-4">
            <div className="relative">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={orderQuery}
                onChange={(e) => setOrderQuery(e.target.value)}
                placeholder="Référence, fournisseur, branche ou SKU…"
                className="pl-10"
              />
            </div>
          </div>

          {!mayReadOrders ? (
            <Empty
              title="Lecture des bons refusée"
              hint="La lecture des bons de commande est réservée aux comptes autorisés à voir les rapports."
            />
          ) : ordersView.loading ? (
            <Skeleton rows={6} />
          ) : ordersView.error && orderRows.length === 0 ? (
            <ErrorState message={ordersView.error} onRetry={ordersView.refetch} />
          ) : orderRows.length === 0 ? (
            <Empty
              title="Aucun bon de commande"
              hint={
                ordersView.error ??
                (mayPurchase
                  ? 'Créez un bon : il naît en « brouillon », le statut étant calculé automatiquement.'
                  : 'Aucun bon pour ces filtres — la création est réservée aux gérants et à l’administrateur.')
              }
            />
          ) : (
            <>
              <Table columns={orderColumns} rows={orderRows} rowKey={(order) => order.id} />
              {orderActionError && (
                <p className="border-t border-rose-100 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300">
                  {orderActionError}
                </p>
              )}
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {orderRows.length} bon{orderRows.length > 1 ? 's' : ''} · {ordersView.error ?? 'à jour'} · l’annulation
                marque le bon « annulée » et le refuse s’il est déjà réceptionné. La modification d’un bon
                n’est acceptée que sur les statuts brouillon et commandée.
              </p>
            </>
          )}
        </Card>
      )}

      {tab === 'fournisseurs' && (
        <Card
          title="Fournisseurs"
          subtitle="Recherche par nom, code, interlocuteur et e-mail. Un fournisseur archivé reste consultable, il n’est jamais effacé."
          action={
            <div className="w-44">
              <Select value={supplierOrdering} onChange={(e) => setSupplierOrdering(e.target.value)}>
                <option value="name">Nom A → Z</option>
                <option value="-name">Nom Z → A</option>
                <option value="code">Code</option>
                <option value="-created_at">Créés récemment</option>
              </Select>
            </div>
          }
        >
          <div className="px-5 pt-4">
            <div className="relative">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={supplierQuery}
                onChange={(e) => setSupplierQuery(e.target.value)}
                placeholder="Nom, code, interlocuteur ou e-mail…"
                className="pl-10"
              />
            </div>
          </div>

          {archiveError !== '' && (
            <p className="shake mx-5 mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {archiveError}
            </p>
          )}

          {!maySuppliers ? (
            <Empty
              title="Fournisseurs réservés"
              hint="La gestion des fournisseurs est réservée aux gérants et à l’administrateur."
            />
          ) : suppliersView.loading ? (
            <Skeleton rows={5} />
          ) : suppliersView.error && supplierRows.length === 0 ? (
            <ErrorState message={suppliersView.error} onRetry={suppliersView.refetch} />
          ) : supplierRows.length === 0 ? (
            <Empty
              title="Aucun fournisseur"
              hint={suppliersView.error ?? 'Créez un fournisseur (nom + code court uniques dans l’entreprise) avant de bâtir un bon de commande.'}
            />
          ) : (
            <>
              <Table columns={supplierColumns} rows={supplierRows} rowKey={(s) => s.id} />
              <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-white/5">
                {supplierRows.length} fournisseur{supplierRows.length > 1 ? 's' : ''} · {suppliersView.error ?? 'à jour'} ·
                l’archivage passe par le statut de la fiche, que ce formulaire ne modifie pas directement.
              </p>
            </>
          )}
        </Card>
      )}

      <CsvImport
        open={supplierImportOpen}
        onClose={() => setSupplierImportOpen(false)}
        onImported={() => suppliersView.refetch()}
        title="Import de la liste fournisseurs (Excel ou CSV)"
        hint="Le fichier .xlsx ou .csv est accepté : le code court est facultatif, la caisse le fabrique à partir du nom s’il manque. Un fournisseur existant est reconnu par son code, sinon par son nom."
        templateName="modele-fournisseurs-netpharma.csv"
        columns={[
          { name: 'name', required: true, help: 'Nom du fournisseur ou du laboratoire.' },
          { name: 'code', help: 'Code court unique ; laissé vide, il est généré (ex. LABO-CENTRAL).' },
          { name: 'contact', help: 'Interlocuteur principal.' },
          { name: 'phone', help: 'Téléphone du fournisseur.' },
          { name: 'email', help: 'Adresse e-mail de commande.' },
          { name: 'address', help: 'Adresse complète.' },
          { name: 'payment_terms', help: 'Conditions de paiement, ex. « 30 jours fin de mois ».' },
          { name: 'notes', help: 'Remarques utiles aux achats.' },
        ]}
        sample={['Laboratoire Central', 'LABO-CENTRAL', 'M. Koffi', '0700112233', 'commandes@labo.example', 'Kinshasa', '30 jours', 'Livraison le mardi']}
        importFile={(file, options) => purchases.importSuppliersCsv(file, options)}
        successNote="Liste fournisseurs importée. Relancer le même fichier met à jour les fiches existantes au lieu de créer des doublons."
      />

      {supplierModal !== null && branch !== null && (
        <SupplierModal
          company={branch.company}
          supplier={supplierModal.mode === 'edit' ? supplierModal.supplier : null}
          onClose={() => setSupplierModal(null)}
          onSaved={() => {
            setSupplierModal(null)
            suppliersView.refetch()
          }}
        />
      )}

      {receiveTarget !== null && (
        <ReceiveModal
          order={receiveTarget}
          mayReceive={mayReceive}
          showCost={canCost}
          onClose={() => setReceiveTarget(null)}
          onDone={() => {
            setReceiveTarget(null)
            ordersView.refetch()
          }}
        />
      )}

      {createOpen && branch !== null && canCost && (
        <CreateOrderModal
          sources={user?.branches ?? [branch]}
          activeBranch={branch}
          mayProducts={mayProducts}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false)
            ordersView.refetch()
          }}
        />
      )}

      <ConfirmDialog
        open={archiveTarget !== null}
        danger
        title="Archiver le fournisseur"
        confirmLabel={archive.pending ? 'Envoi…' : 'Archiver'}
        message={
          archiveTarget === null
            ? ''
            : `Passer ${archiveTarget.name} (${archiveTarget.code}) au statut « archivé » ? La fiche est conservée, pas détruite : les bons liés et l’historique d’audit restent consultables.`
        }
        onCancel={() => {
          setArchiveTarget(null)
          setArchiveError('')
        }}
        onConfirm={() => {
          if (archiveTarget === null || archive.pending) return
          void archive.run(archiveTarget.id).then((ok) => {
            // La confirmation se ferme dans les deux cas : une 4xx ne s’affiche pas dans le ConfirmDialog,
            // la raison reste lisible sous la barre de recherche fournisseurs.
            setArchiveTarget(null)
            if (ok) setArchiveError('')
            suppliersView.refetch()
          })
        }}
      />
      <ConfirmDialog
        open={cancelTarget !== null}
        danger
        title="Annuler le bon de commande"
        confirmLabel={cancel.pending ? 'Envoi…' : 'Annuler le bon'}
        message={
          cancelTarget === null
            ? ''
            : `Annuler ${cancelTarget.reference} (${cancelTarget.supplier_name}${canCost && cancelTarget.total !== null ? `, ${mainText(cancelTarget.total)}` : ''}) ? Le bon passe au statut « annulée » et l’opération est inscrite au journal d’audit : rien n’est supprimé, les lignes restent consultables. Les quantités déjà réceptionnées sur ce bon ne sont pas retournées en stock.`
        }
        onCancel={() => {
          setCancelTarget(null)
          setOrderActionError('')
        }}
        onConfirm={() => {
          if (cancelTarget === null || cancel.pending) return
          void cancel.run(cancelTarget.id).then((ok) => {
            setCancelTarget(null)
            if (ok) setOrderActionError('')
            ordersView.refetch()
          })
        }}
      />
      {orderDoc && (
        <InvoicePrintOverlay intro="Bon de commande — aperçu avant impression." onClose={() => setOrderDoc(null)}>
          <PurchaseOrderDocument doc={orderDoc} />
        </InvoicePrintOverlay>
      )}
    </div>
  )
}

function SupplierModal({
  company,
  supplier,
  onClose,
  onSaved,
}: {
  company: number
  supplier: Supplier | null
  onClose: () => void
  onSaved: () => void
}) {
  const [draft, setDraft] = useState<SupplierDraft>(() => (supplier === null ? emptyDraft() : draftOf(supplier)))
  const [localError, setLocalError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const save = useMutation(async (body: Record<string, unknown>) => {
    try {
      return supplier === null ? await purchases.createSupplier({ ...body, company }) : await purchases.updateSupplier(supplier.id, body)
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })

  function update<K extends keyof SupplierDraft>(key: K, value: string) {
    setDraft((prev) => ({ ...prev, [key]: value }))
    setLocalError('')
  }

  function submit() {
    const message = validateDraft(draft)
    setLocalError(message)
    if (message !== '') return
    void save
      .run({
        name: draft.name.trim(),
        code: draft.code.trim().toUpperCase(),
        contact: draft.contact.trim(),
        phone: draft.phone.trim(),
        email: draft.email.trim(),
        address: draft.address.trim(),
        notes: draft.notes.trim(),
        payment_terms: draft.payment_terms.trim(),
      })
      .then((ok) => ok && onSaved())
  }

  return (
    <Modal
      open
      title={supplier === null ? 'Nouveau fournisseur' : `Fournisseur ${supplier.code}`}
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.pending}>
            Annuler
          </Button>
          <Button onClick={submit} disabled={save.pending} icon={<Icon path={icons.check} className="h-4 w-4" />}>
            {save.pending ? 'Envoi…' : supplier === null ? 'Créer' : 'Enregistrer'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nom" required error={fieldErrors.name} hint="2 caractères minimum.">
          <Input value={draft.name} onChange={(e) => update('name', e.target.value)} placeholder="Ex. Sahel Distribution" />
        </Field>
        <Field label="Code court" required error={fieldErrors.code} hint="Unique dans l’entreprise ; il passe automatiquement en capitales.">
          <Input value={draft.code} onChange={(e) => update('code', e.target.value)} placeholder="Ex. SAHD" />
        </Field>
        <Field label="Interlocuteur" error={fieldErrors.contact}>
          <Input value={draft.contact} onChange={(e) => update('contact', e.target.value)} placeholder="Ex. M. Amadou" />
        </Field>
        <Field label="Téléphone" error={fieldErrors.phone} hint="Ex. +221 33 800 12 34.">
          <Input value={draft.phone} onChange={(e) => update('phone', e.target.value)} inputMode="tel" />
        </Field>
        <Field label="E-mail" error={fieldErrors.email}>
          <Input value={draft.email} onChange={(e) => update('email', e.target.value)} type="email" placeholder="contact@fournisseur.sn" />
        </Field>
        <Field label="Conditions de paiement" error={fieldErrors.payment_terms} hint="Texte libre (64 caractères), ex. 30 jours fin de mois.">
          <Input value={draft.payment_terms} onChange={(e) => update('payment_terms', e.target.value)} placeholder="Ex. 30 jours fin de mois" />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Adresse" error={fieldErrors.address}>
            <Input value={draft.address} onChange={(e) => update('address', e.target.value)} placeholder="Quartier, ville, pays" />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Notes internes" error={fieldErrors.notes}>
            <Input value={draft.notes} onChange={(e) => update('notes', e.target.value)} placeholder="Ex. livrer le samedi matin" />
          </Field>
        </div>
        <p className="rounded-xl border border-slate-200 px-3 py-2 text-[11px] leading-relaxed text-slate-500 sm:col-span-2 dark:border-white/10">
          L’entreprise est prise de la branche active : l’application refuse toute entreprise hors de votre
          périmètre. Le statut (actif / inactif / archivé) n’est pas modifiable depuis ce formulaire, il passe par l’archivage.
        </p>
        {(localError !== '' || save.error) && (
          <p className="shake text-xs font-semibold text-rose-600 dark:text-rose-400 sm:col-span-2">{localError || save.error}</p>
        )}
      </div>
    </Modal>
  )
}

function ReceiveModal({
  order,
  mayReceive,
  showCost,
  onClose,
  onDone,
}: {
  order: PurchaseOrder
  mayReceive: boolean
  showCost: boolean
  onClose: () => void
  onDone: () => void
}) {
  const [quantities, setQuantities] = useState<Record<number, string>>(() => {
    const values: Record<number, string> = {}
    for (const line of order.lines) values[line.id] = String(remainingOf(line))
    return values
  })
  const [note, setNote] = useState('')
  const [localError, setLocalError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [result, setResult] = useState<{ reference: string; status: string } | null>(null)

  const receivable = RECEIVABLE_STATUSES.includes(order.status)
  const parsedQuantity = (lineId: number) => parseDecimalInput((quantities[lineId] ?? '0').trim(), 3)
  const totalUnits = order.lines.reduce((sum, line) => {
    const parsed = parsedQuantity(line.id)
    return sum + (parsed === null ? Number.NaN : Number(parsed))
  }, 0)

  const receive = useMutation(async (input: { note: string }) => {
    // Écart API : resources.ts type les lignes de réception en { variant, quantity } alors que
    // /purchase-orders/[id]/receive/ exige { line, quantity } (identifiant de LIGNE — backend/purchases/views.py).
    // On envoie les deux clés : le serveur lit « line » et ignore « variant », ce qui rend la réception partielle possible.
    const rows = order.lines.map((line) => ({
      line: line.id,
      quantity: parsedQuantity(line.id) ?? '0',
    }))
    try {
      const updated = await purchases.receive(order.id, { lines: rows, note: input.note })
      setResult({ reference: updated.reference, status: updated.status_label })
      return updated
    } catch (cause) {
      setLocalError(cause instanceof ApiError ? cause.message : 'Réception impossible.')
      throw cause
    }
  })

  function prepare() {
    if (!receivable) {
      setLocalError(`Statut ${order.status_label} : aucune réception possible sur ce bon.`)
      return
    }
    const parsedRows = order.lines.map((line) => ({ line, canonical: parsedQuantity(line.id) }))
    const invalid = parsedRows.find((row) => row.canonical === null || Number(row.canonical) < 0)
    if (invalid) {
      setLocalError(
        `${invalid.line.variant_sku} : quantité invalide (format Excel, 3 décimales max, ex. 2 ou 0.500).`,
      )
      return
    }
    if (!(totalUnits > 0)) {
      setLocalError('Saisissez au moins une quantité reçue : une réception vide est rejetée.')
      return
    }
    const overflow = parsedRows.find((row) => Number(row.canonical) > remainingOf(row.line))
    if (overflow) {
      setLocalError(
        `${overflow.line.variant_sku} : quantité demandée ${qtyOf(Number(overflow.canonical))} pour ${qtyOf(remainingOf(overflow.line))} au maximum.`,
      )
      return
    }
    setLocalError('')
    setConfirmOpen(true)
  }

  return (
    <>
      <Modal
        open
        title={`Bon ${order.reference} — ${order.status_label}`}
        width="max-w-2xl"
        onClose={onClose}
        footer={
          result !== null ? (
            <Button variant="secondary" onClick={onDone}>
              Fermer et recharger
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={receive.pending}>
                Annuler
              </Button>
              <Button
                variant="success"
                disabled={!mayReceive || !receivable || receive.pending || !(totalUnits > 0)}
                title={
                  !mayReceive
                    ? 'La réception écrit dans le stock : elle est réservée aux gérants et à l’administrateur'
                    : !receivable
                      ? `Statut ${order.status_label} : réception impossible`
                      : undefined
                }
                onClick={prepare}
                icon={<Icon path={icons.box} className="h-4 w-4" />}
              >
                {receive.pending ? 'Envoi…' : 'Réceptionner'}
              </Button>
            </>
          )
        }
      >
        {result !== null ? (
          <div className="space-y-3 text-xs">
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-50 px-4 py-3 dark:bg-emerald-500/10">
              <p className="font-bold text-emerald-700 dark:text-emerald-300">{result.reference} — statut : {result.status}</p>
              <p className="mt-1 text-emerald-700 dark:text-emerald-300">
                Quantités ajoutées au stock de {order.branch_name} au coût unitaire du bon ; statut passé à « {result.status} »
                après recalcul automatique.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={statusMeta(order.status).tone}>{order.status_label}</Badge>
              <Badge tone="slate">{order.supplier_name}</Badge>
              <Badge tone="blue">Destination {order.branch_name}</Badge>
              <span className="ml-auto text-xs text-slate-500">
                Commandé le {order.order_date ? dateLabel(order.order_date) : '—'}
                {order.expected_date === null ? '' : ` · prévu le ${dateLabel(order.expected_date)}`}
              </span>
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
              <p className="mb-3 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                Lignes ({order.lines.length}) — quantités restées à recevoir
              </p>
              {order.lines.length === 0 ? (
                <p className="text-xs text-slate-500">Ce bon ne contient aucune ligne.</p>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-white/5">
                  {order.lines.map((line) => {
                    const left = remainingOf(line)
                    return (
                      <li key={line.id} className="flex flex-wrap items-center gap-3 py-2 text-xs">
                        <Thumb url={line.image_url} label={line.product_name} size="sm" />
                        <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">{line.product_name}</span>
                        <span className="font-mono text-[11px] text-slate-500">{line.variant_sku}</span>
                        <span className="w-28 text-right text-[11px] text-slate-500">
                          cmd {qtyOf(line.quantity)} · reçu {qtyOf(line.received_quantity)}
                        </span>
                        <Badge tone={left <= 0 ? 'green' : 'amber'}>{qtyOf(left)} à recevoir</Badge>
                        <Input
                          value={quantities[line.id] ?? '0'}
                          inputMode="decimal"
                          className="w-24"
                          disabled={!receivable || !mayReceive || left <= 0}
                          onChange={(e) => {
                            setQuantities((prev) => ({ ...prev, [line.id]: e.target.value }))
                            setLocalError('')
                          }}
                        />
                        {showCost && (
                          <div className="text-right text-[11px] text-slate-500"><Money value={line.unit_cost} /></div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
              {showCost && (
                <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
                  Totaux du bon : sous-total <Money value={order.subtotal} layout="inline" />, TVA <Money value={order.tax_total} layout="inline" />, total <Money value={order.total} layout="inline" /> —
                  la réception ne modifie pas ces montants, seul le stock et le statut bougent.
                </p>
              )}
            </div>

            <Field label="Note de réception" error={undefined} hint="255 caractères maximum, conservée avec la réception.">
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. 2 cartons abîmés refusés au déchargement" maxLength={255} />
            </Field>

            {localError !== '' && (
              <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">{localError}</p>
            )}
            {receive.error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{receive.error}</p>}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        title="Confirmer la réception"
        confirmLabel={receive.pending ? 'Envoi…' : 'Réceptionner'}
        message={`Enregistrer ${qtyOf(totalUnits)} unité${totalUnits > 1 ? 's' : ''} sur ${order.reference} (${order.supplier_name} → ${order.branch_name}) ? Les quantités sont ajoutées au stock au coût du bon, aucun dépassement de la quantité commandée n’est possible, et le statut du bon est mis à jour automatiquement.`}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          if (receive.pending) return
          // En cas d’échec la confirmation se ferme et l’erreur s’affiche dans le modal de réception.
          void receive.run({ note: note.trim() }).then(() => setConfirmOpen(false))
        }}
      />
    </>
  )
}

function CreateOrderModal({
  sources,
  activeBranch,
  mayProducts,
  onClose,
  onCreated,
}: {
  sources: BranchBrief[]
  activeBranch: BranchBrief
  mayProducts: boolean
  onClose: () => void
  onCreated: () => void
}) {
  const [branchId, setBranchId] = useState(activeBranch.id)
  const [supplierId, setSupplierId] = useState('')
  const [expected, setExpected] = useState('')
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState('')
  const [notes, setNotes] = useState('')
  const [variantQuery, setVariantQuery] = useState('')
  const [variantSearch, setVariantSearch] = useState('')
  const [variantId, setVariantId] = useState('')
  const [quantity, setQuantity] = useState('')
  const [cost, setCost] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([])
  const [localError, setLocalError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [priceWarnings, setPriceWarnings] = useState<PriceAnomaly[] | null>(null)
  const [pendingBody, setPendingBody] = useState<OrderInput | null>(null)
  const [warningVariant, setWarningVariant] = useState<number | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setVariantSearch(variantQuery.trim()), 350)
    return () => clearTimeout(timer)
  }, [variantQuery])

  const destination = sources.find((item) => item.id === branchId) ?? activeBranch

  // Les variantes sont filtrées sur l’entreprise de la branche destination (règle serveur : même entreprise que le bon).
  const suppliersView = useAsync(() => purchases.suppliers({ status: 'active', ordering: 'name' }), [], true)
  const variantsView = useAsync(
    () => products.variants({ company: destination.company, status: 'active', search: variantSearch || undefined, ordering: 'sku' }),
    [destination.company, variantSearch],
    mayProducts,
  )

  const create = useMutation(async (body: OrderInput) => {
    try {
      return await purchases.createOrder(body)
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })

  const variantRows = variantsView.data ?? []
  const supplierRows = suppliersView.data ?? []
  const chosenVariant = variantRows.find((item) => item.id === Number(variantId))

  function addLine() {
    const chosen = variantRows.find((item) => item.id === Number(variantId))
    if (chosen === undefined) {
      setLocalError('Sélectionnez une variante de l’entreprise de la branche destination.')
      return
    }
    const quantityCanonical = parseDecimalInput(quantity.trim(), 3)
    if (quantityCanonical === null || !(Number(quantityCanonical) > 0)) {
      setLocalError('Quantité strictement positive requise (minimum 0.001, 3 décimales max).')
      return
    }
    const costCanonical = cost.trim() === '' ? null : parseFcInput(cost)
    if (costCanonical === null) {
      setLocalError('Coût unitaire invalide : saisissez un montant en francs (ex. 13,800 ou 13800). 0 est accepté, le négatif est refusé.')
      return
    }
    if (lines.some((item) => item.variant === chosen.id)) {
      setLocalError(`${chosen.sku} est déjà en ligne : une variante ne peut figurer qu’une fois sur un bon.`)
      return
    }
    setLocalError('')
    setLines((prev) => [
      ...prev,
      {
        variant: chosen.id,
        sku: chosen.sku,
        name: `${chosen.product_name} · ${chosen.name}`,
        image: chosen.image_urls[0] ?? '',
        quantity: quantityCanonical,
        unit_cost: costCanonical,
        catalog_cost: num(chosen.cost),
      },
    ])
    setVariantId('')
    setQuantity('')
    setCost('')
  }

  function submit() {
    const supplier = supplierRows.find((item) => item.id === Number(supplierId))
    if (supplier === undefined) {
      setLocalError('Choisissez un fournisseur actif.')
      return
    }
    if (supplier.company !== destination.company) {
      setLocalError(`${supplier.name} est rattaché à une autre entreprise : la branche destination et le fournisseur doivent partager l’entreprise.`)
      return
    }
    if (lines.length === 0) {
      setLocalError('Au moins une ligne est requise.')
      return
    }
    const preparedLines = lines.map((item) => ({
      item,
      quantity: parseDecimalInput(item.quantity.trim(), 3),
      unitCost: parseFcInput(item.unit_cost),
    }))
    const badLine = preparedLines.find(
      (entry) => entry.unitCost === null || entry.quantity === null || !(Number(entry.quantity) > 0),
    )
    if (badLine) {
      setLocalError(`Ligne ${badLine.item.sku} invalide : vérifiez la quantité (3 décimales max) et le coût unitaire (ex. 13,800).`)
      return
    }
    setLocalError('')
    const body: OrderInput = {
      branch: destination.id,
      supplier: supplier.id,
      ...(expected === '' ? {} : { expected_date: expected }),
      supplier_invoice_number: invoiceNumber.trim(),
      invoice_date: invoiceDate || undefined,
      notes: notes.trim(),
      lines: preparedLines.map(({ item, quantity, unitCost }) => ({
        variant: item.variant,
        quantity: quantity ?? '0',
        unit_cost: unitCost ?? '0',
      })),
    }
    const anomalies = findPriceAnomalies(
      lines.map((item) => ({
        key: `${item.variant}-cost`,
        lineName: item.name,
        fieldLabel: 'Coût unitaire',
        valueCdf: parseCdfInput(item.unit_cost) ?? 0,
        referenceCdf: item.catalog_cost,
      })),
    )
    if (anomalies.length > 0) {
      setPendingBody(body)
      const firstKey = anomalies[0].key
      setWarningVariant(lines.find((item) => `${item.variant}-cost` === firstKey)?.variant ?? null)
      setPriceWarnings(anomalies)
      return
    }
    setPendingBody(null)
    void create.run(body).then((ok) => ok && onCreated())
  }

  return (
    <>
    <Modal
      open
      title="Nouveau bon de commande"
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={create.pending}>
            Annuler
          </Button>
          <Button onClick={submit} disabled={create.pending || lines.length === 0} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
            {create.pending ? 'Envoi…' : 'Créer le brouillon'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Branche destination" required error={fieldErrors.branch} hint="Branches de votre compte ; la marchandise y entre à la réception.">
            <Select
              value={String(branchId)}
              onChange={(e) => {
                setBranchId(Number(e.target.value))
                setLines([])
              }}
            >
              {sources.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name} ({item.code})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Fournisseur" required error={fieldErrors.supplier} hint="Fournisseurs actifs de l’entreprise.">
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={suppliersView.loading}>
              <option value="">{suppliersView.loading ? 'Chargement…' : '— Choisir —'}</option>
              {supplierRows.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name} · {item.code}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Date prévue de réception" error={fieldErrors.expected_date} hint="Champ date simple ; laissez vide pour une commande sans échéance.">
            <Input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
          </Field>
          <Field label="N° facture fournisseur" error={fieldErrors.supplier_invoice_number} hint="Le numéro écrit sur la pièce papier, pour la retrouver dans dix mois.">
            <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="FAC-2026-118" />
          </Field>
          <Field label="Date de la facture" error={fieldErrors.invoice_date}>
            <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
          </Field>
          <Field label="Note du bon" error={fieldErrors.notes}>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex. réapprovisionnement avant la saison des pluies" />
          </Field>
          {suppliersView.error && (
            <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-[11px] font-semibold text-rose-700 sm:col-span-2 dark:text-rose-300">
              {suppliersView.error} — seuls les gérants et l’administrateur peuvent consulter la liste des fournisseurs.
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
          <p className="mb-3 text-[11px] font-bold uppercase tracking-wide text-slate-400">Lignes</p>
          {!mayProducts ? (
            <p className="text-xs text-slate-500">
              Votre compte ne peut pas consulter le catalogue : aucune ligne ne peut être ajoutée ici.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Input
                  value={variantQuery}
                  onChange={(e) => setVariantQuery(e.target.value)}
                  placeholder="Filtrer : SKU, code-barres, nom…"
                  className="w-full min-w-[180px] flex-1"
                />
                <Select
                  value={variantId}
                  onChange={(e) => {
                    setVariantId(e.target.value)
                    const picked = variantRows.find((item) => item.id === Number(e.target.value))
                    if (picked !== undefined) setCost(String(num(picked.cost)))
                    setLocalError('')
                  }}
                  className="min-w-[220px] flex-1"
                  disabled={variantsView.loading}
                >
                  <option value="">{variantsView.loading ? 'Chargement des variantes…' : '— Variante —'}</option>
                  {variantRows.map((item) => (
                    <option key={item.id} value={String(item.id)}>
                      {variantLabel(item)}
                    </option>
                  ))}
                </Select>
                <div className="w-24">
                  <Input value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" placeholder="Qté" />
                </div>
                <div className="w-44">
                  <Input value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" placeholder="Coût u. (FC)" aria-label="Coût unitaire du bon" />
                  <UsdPriceHelper
                    valueCdf={cost}
                    fieldLabel="Coût unitaire du bon"
                    usdAriaLabel="Zone dollars : coût du bon"
                    onApplyCdf={(v) => {
                      setCost(v)
                      setLocalError('')
                    }}
                  />
                </div>
                <Button variant="secondary" onClick={addLine} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
                  Ajouter
                </Button>
              </div>
              {chosenVariant !== undefined && (
                <div className="mt-2 flex items-center gap-2 rounded-xl bg-slate-50 px-2 py-1.5 text-[11px] text-slate-600 dark:bg-white/5 dark:text-slate-300">
                  <Thumb url={chosenVariant.image_urls[0] ?? ''} label={chosenVariant.product_name} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{variantLabel(chosenVariant)}</span>
                  <span className="tabular-nums text-slate-500">coût catalogue <Money value={chosenVariant.cost} layout="inline" /></span>
                </div>
              )}
              {variantsView.error && <p className="mt-2 text-xs font-semibold text-rose-600">{variantsView.error}</p>}
              <p className="mt-2 text-[11px] text-slate-500">
                {variantRows.length} variante{variantRows.length > 1 ? 's' : ''} retenue{variantRows.length > 1 ? 's' : ''} par la
                recherche — le coût proposé vient du catalogue et reste modifiable ; les totaux seront calculés par la caisse.
              </p>
            </>
          )}

          {lines.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-white/5">
              {lines.map((item) => (
                <li key={item.variant} className="flex flex-wrap items-center gap-3 py-2 text-xs">
                  <Thumb url={item.image} label={item.name} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">{item.name}</span>
                  <span className="font-mono text-[11px] text-slate-500">{item.sku}</span>
                  <div className="w-24">
                    <Input
                      value={item.quantity}
                      inputMode="decimal"
                      aria-label={`Quantité pour ${item.name}`}
                      onChange={(e) => setLines((prev) => prev.map((row) => (row.variant === item.variant ? { ...row, quantity: e.target.value } : row)))}
                    />
                  </div>
                  <div className="w-32">
                    <Input
                      id={`po-cost-${item.variant}`}
                      value={item.unit_cost}
                      inputMode="decimal"
                      aria-label={`Coût unitaire pour ${item.name}`}
                      onChange={(e) => setLines((prev) => prev.map((row) => (row.variant === item.variant ? { ...row, unit_cost: e.target.value } : row)))}
                    />
                  </div>
                  <button
                    onClick={() => setLines((prev) => prev.filter((row) => row.variant !== item.variant))}
                    className="text-slate-400 hover:text-rose-600"
                    title="Retirer la ligne"
                  >
                    <Icon path={icons.trash} className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="rounded-xl border border-slate-200 px-3 py-2 text-[11px] leading-relaxed text-slate-500 dark:border-white/10">
          Le bon naît en « brouillon » : le statut et les totaux sont calculés par la caisse, la référence est générée
          automatiquement (PO-[entreprise]-[séquence]). Le bouton « Annuler » du tableau marque le bon « annulée » : il reste
          consultable, rien n’est effacé. Il n’y a pas d’étape « commandée » à part : c’est le premier récépissé qui fait
          quitter le statut brouillon.
        </p>

        {(localError !== '' || create.error) && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {localError || create.error}
          </p>
        )}
      </div>
    </Modal>
    <PriceWarningModal
      anomalies={priceWarnings}
      pending={create.pending}
      onFix={() => {
        setPriceWarnings(null)
        setPendingBody(null)
        if (warningVariant !== null) {
          const id = warningVariant
          window.setTimeout(() => {
            document.getElementById(`po-cost-${id}`)?.focus()
          }, 0)
        }
      }}
      onConfirm={() => {
        const body = pendingBody
        setPriceWarnings(null)
        setPendingBody(null)
        if (body === null) return
        void create.run(body).then((ok) => ok && onCreated())
      }}
    />
    </>
  )
}
