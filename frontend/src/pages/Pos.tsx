import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Empty, ErrorState, Field, Icon, Input, Modal, Select, Skeleton, cx, icons } from '../components/ui'
import { useApp } from '../components/AppShell'
import { InvoiceDocument, InvoicePrintOverlay } from '../components/Invoice'
import { CompanyIdentity } from '../components/CompanyIdentity'
import { ApiError } from '../api/client'
import { cash, customers as customersApi, platform, products, purchases, sales } from '../api/resources'
import type { DiscountApproval } from '../api/resources'
import type { CashRegister, CashSession, Customer, PendingBasket, ProductVariant, Proforma, ProformaDocument as ProformaDoc, Sale, SaleTicket } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { CURRENCY, dateTimeLabel, money, moneyOf, num, plural, qty, qtyOf } from '../lib/format'
import { mediaUrl } from '../lib/media'
import { unitShort } from '../lib/units'

/** Reflet de `LOYALTY_POINT_VALUE` côté `sales/services.py` : sert à l'estimation pré-encaissement uniquement. */
const POINT_VALUE = 10

/** Largeur du panneau d'encaissement : redimensionnable à la souris, mémorisée dans le navigateur. */
const CART_MIN = 320
const CART_MAX = 720
const CART_DEFAULT = 420
const clampCart = (width: number) => Math.min(CART_MAX, Math.max(CART_MIN, width))

type Item = {
  variant: ProductVariant
  name: string
  sku: string
  barcode: string
  price: number
  stock: number | null
  /** Disponibilité sans la quantité exacte (caissier) : rupture, en stock ou stock non suivi. */
  stockState: 'untracked' | 'in' | 'out' | null
  minStock: number
  unit: string
  category: number | null
  image: string
}

type CartLine = { variantId: number; name: string; sku: string; price: number; quantity: number; discount: number; stock: number | null; unit: string }

type Part = {
  id: number
  method: Method
  /** Montant dans la devise du paiement (devise du ticket sauf espèces remises en devise étrangère). */
  amount: number
  /** Équivalent imputé sur le total du ticket, dans la devise de la vente. */
  amountInSale: number
  tendered?: number
  currency?: string
  change_currency?: string
  exchange_rate?: number
  operator?: string
  reference?: string
  card_last4?: string
}

const METHODS = [
  { key: 'cash', label: 'Espèces', icon: icons.cash },
  { key: 'mobile_money', label: 'Mobile Money', icon: icons.wifi },
  { key: 'card', label: 'Carte', icon: icons.pos },
  { key: 'bank', label: 'Virement', icon: icons.transfer },
  { key: 'credit', label: 'Crédit client', icon: icons.users },
] as const

type Method = (typeof METHODS)[number]['key']

const labelOf = (method: Method) => METHODS.find((m) => m.key === method)?.label ?? method

const OPERATORS = [
  { key: 'orange', label: 'Orange Money' },
  { key: 'mpesa', label: 'M-Pesa' },
  { key: 'airtel', label: 'Airtel Money' },
  { key: 'mtn', label: 'MTN MoMo' },
  { key: 'wave', label: 'Wave' },
  { key: 'moov', label: 'Moov Money' },
] as const

const operatorLabel = (key?: string) => (key ? OPERATORS.find((o) => o.key === key)?.label ?? key : '')

/** Colonnes redimensionnables de la liste produits (largeurs mémorisées dans le navigateur). */
type ColKey = 'sku' | 'name' | 'category' | 'stock' | 'price'
const COL_MIN: Record<ColKey, number> = { sku: 60, name: 120, category: 60, stock: 60, price: 70 }
const COL_DEFAULT: Record<ColKey, number> = { sku: 110, name: 320, category: 130, stock: 90, price: 110 }

function loadColWidths(): Record<ColKey, number> {
  const base = { ...COL_DEFAULT }
  try {
    const saved = JSON.parse(localStorage.getItem('pos.colWidths') ?? '{}') as Partial<Record<ColKey, number>>
    for (const key of Object.keys(base) as ColKey[]) {
      const width = Number(saved[key])
      if (width > 0) base[key] = Math.max(COL_MIN[key], Math.round(width))
    }
  } catch {
    // stockage illisible : largeurs par défaut
  }
  return base
}

type ColFilters = { sku: string; name: string; category: string; stock: string; price: string }
const EMPTY_FILTERS: ColFilters = { sku: '', name: '', category: '', stock: '', price: '' }

/** Filtre numérique façon tableur : « 5 », « =5 », « >5 », « >=5 », « <5 », « <=5 ». */
function matchNumberFilter(value: number | null, raw: string): boolean {
  const text = raw.trim().replace(',', '.')
  if (!text) return true
  if (value === null || !Number.isFinite(value)) return false
  const match = text.match(/^(>=|<=|>|<|=)?\s*(-?\d+(?:\.\d+)?)$/)
  if (!match) return true
  const target = Number(match[2])
  switch (match[1]) {
    case '>':
      return value > target
    case '>=':
      return value >= target
    case '<':
      return value < target
    case '<=':
      return value <= target
    default:
      return Math.abs(value - target) < 1e-9
  }
}

const filterInput =
  'h-6 w-full min-w-0 border border-teal-600/50 bg-white px-1 text-[11px] font-medium text-slate-800 placeholder:text-slate-400 focus:border-teal-300 focus:outline-none dark:bg-slate-800 dark:text-slate-100'

/** Navigation clavier de proche en proche dans le catalogue (lignes ou vignettes). */
function movePosFocus(current: HTMLElement, delta: number) {
  const scope = current.closest('[data-pos-catalog]')
  if (!scope) return
  const items = Array.from(scope.querySelectorAll<HTMLElement>('[data-pos-item]'))
  const index = items.indexOf(current)
  const next = items[index + delta]
  if (next) next.focus()
}

export default function Pos() {
  const { branch, user, net, can, server } = useApp()
  // Seuls les rôles autorisés lisent la quantité exacte ; le caissier ne voit que disponible/rupture.
  const showStockQty = can('stock.quantity')
  // Le poste peut être branché sur un port repris par un autre logiciel : encaisser là ferait
  // croire au ticket qu'il est enregistré. La caisse s'arrête avant d'encaisser.
  const foreignServer = Boolean(server && server.reachable && !server.ours)
  const navigate = useNavigate()
  const [cat, setCat] = useState<number | 'all'>('all')
  const [query, setQuery] = useState('')
  const [lines, setLines] = useState<CartLine[]>([])
  const [customerId, setCustomerId] = useState<number | 'none'>('none')
  const [points, setPoints] = useState(0)
  const [payOpen, setPayOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [holdOpen, setHoldOpen] = useState(false)
  const [discountOpen, setDiscountOpen] = useState(false)
  const [approval, setApproval] = useState<DiscountApproval | null>(null)
  const [ticketOf, setTicketOf] = useState<Sale | null>(null)
  const [parkedId, setParkedId] = useState<number | null>(null)
  const [proformaId, setProformaId] = useState<number | null>(null)
  const [proformaLabel, setProformaLabel] = useState('')
  const [proformaOpen, setProformaOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<'grid' | 'list'>('list')
  const [quickClientOpen, setQuickClientOpen] = useState(false)
  const [cartW, setCartW] = useState(() => {
    const saved = Number(localStorage.getItem('pos.cartWidth'))
    return saved > 0 ? clampCart(saved) : CART_DEFAULT
  })
  const resizeDrag = useRef<{ startX: number; startW: number; width: number } | null>(null)
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(null)
  const [ruptureFor, setRuptureFor] = useState<Item | null>(null)
  const [colWidths, setColWidths] = useState<Record<ColKey, number>>(loadColWidths)
  const colDrag = useRef<{ key: ColKey; startX: number; startW: number; width: number } | null>(null)
  const [filters, setFilters] = useState<ColFilters>(EMPTY_FILTERS)
  const [proformaPrint, setProformaPrint] = useState<ProformaDoc | null>(null)

  const catalog = useAsync(
    async () => {
      const [cats, prods] = await Promise.all([products.categories(), products.list({ status: 'active' })])
      const items: Item[] = []
      for (const p of prods) {
        for (const v of p.variants) {
          items.push({
            variant: v,
            name: `${p.name}${v.name && v.name !== p.name ? ` · ${v.name}` : ''}`,
            sku: v.sku,
            barcode: v.barcode,
            price: num(v.price),
            stock: p.track_stock ? (v.stock === null ? null : num(v.stock)) : null,
            stockState: !p.track_stock
              ? 'untracked'
              : v.stock_state ?? (v.stock === null ? null : num(v.stock) > 0 ? 'in' : 'out'),
            minStock: num(v.min_stock || p.min_stock),
            unit: p.base_unit,
            category: v.category ?? p.category,
            image: p.image_urls[0] ?? '',
          })
        }
      }
      return { cats, items }
    },
    [branch?.id],
    Boolean(branch),
  )

  const till = useAsync(() => cash.current(), [branch?.id], Boolean(branch))
  const openSession = till.data?.session ?? null
  // Le caissier qui arrive avant son patron doit pouvoir démarrer : `cash.shift` lui ouvre SA caisse,
  // avec le fond écrit sur le tiroir par le gérant. Il ne gère ni les entrées/sorties, ni la caisse
  // d'un autre. Le droit du gérant (`cash.manage`) reste plus large : il choisit son fond.
  const mayShift = can('cash.shift')
  const mayManageTill = can('cash.manage')
  const mayCloseAnyTill = can('cash.close')
  const freeRegisters = (till.data?.registers ?? []).filter((r) => !r.is_open)
  const occupiedRegister = (till.data?.registers ?? []).find((r) => r.is_open && r.open_session)
  const mayOpenTill = mayShift || mayManageTill
  const mayCloseOwnTill =
    openSession !== null && (mayCloseAnyTill || (mayShift && openSession.opened_by === user?.id))
  const [tillMode, setTillMode] = useState<'open' | 'close' | null>(null)

  // La caisse du jour s'ouvre seule dès l'arrivée sur la caisse, avec le fond réglé sur le tiroir.
  // Si un autre compte occupe déjà le tiroir, le serveur refuse : on affiche qui doit le clôturer.
  const autoOpenKey = useRef('')
  useEffect(() => {
    if (!branch || till.loading || !till.data || openSession) return
    if (!mayOpenTill || net !== 'online' || freeRegisters.length === 0) return
    const key = `${branch.id}:${user?.id ?? 0}`
    if (autoOpenKey.current === key) return
    autoOpenKey.current = key
    const register = freeRegisters[0]
    void cash
      .open({ register: register.id })
      .then(() => {
        setNotice(`Caisse ${register.name} ouverte automatiquement — vous pouvez encaisser.`)
        till.refetch()
      })
      .catch((cause) => {
        setNotice(
          cause instanceof ApiError
            ? cause.details?.[0]?.message || cause.message
            : 'L’ouverture automatique de la caisse a échoué.',
        )
        till.refetch()
      })
  }, [branch, till, openSession, mayOpenTill, net, freeRegisters, user?.id])
  const clientList = useAsync(() => customersApi.list({ ordering: 'name' }), [branch?.id])
  const parked = useAsync(() => sales.baskets({ status: 'open' }), [branch?.id])
  const proformas = useAsync(() => sales.proformas({ status: 'open', ordering: '-created_at' }), [branch?.id])
  const rules = useAsync(() => platform.posRules(), [branch?.id], Boolean(branch))

  const customer = customerId === 'none' ? undefined : clientList.data?.find((c) => c.id === customerId)
  const categoryNames = useMemo(
    () => new Map((catalog.data?.cats ?? []).map((c) => [c.id, c.name])),
    [catalog.data],
  )
  const catCounts = useMemo(() => {
    const counts = new Map<number, number>()
    for (const item of catalog.data?.items ?? []) {
      if (item.category !== null) counts.set(item.category, (counts.get(item.category) ?? 0) + 1)
    }
    return counts
  }, [catalog.data])

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (catalog.data?.items ?? [])
      .filter((i) => (cat === 'all' ? true : i.category === cat))
      .filter((i) => (!q ? true : i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q) || i.barcode.includes(q)))
  }, [catalog.data, cat, query])

  const filtersActive = Object.values(filters).some((v) => v.trim() !== '')
  const tableList = useMemo(() => {
    if (!filtersActive) return list
    const fSku = filters.sku.trim().toLowerCase()
    const fName = filters.name.trim().toLowerCase()
    const fCat = filters.category.trim().toLowerCase()
    return list.filter((i) => {
      if (fSku && !i.sku.toLowerCase().includes(fSku)) return false
      if (fName && !`${i.name} ${i.barcode}`.toLowerCase().includes(fName)) return false
      if (fCat) {
        const label = (i.category === null ? '—' : categoryNames.get(i.category) ?? '—').toLowerCase()
        if (!label.includes(fCat)) return false
      }
      if (showStockQty && !matchNumberFilter(i.stock, filters.stock)) return false
      if (!matchNumberFilter(i.price, filters.price)) return false
      return true
    })
  }, [list, filters, filtersActive, categoryNames, showStockQty])
  const visibleList = view === 'list' ? tableList : list
  const selectedItem = useMemo(
    () => (catalog.data?.items ?? []).find((i) => i.variant.id === selectedVariantId) ?? null,
    [catalog.data, selectedVariantId],
  )
  const colTotal = 36 + 44 + (Object.keys(COL_MIN) as ColKey[]).reduce((s, key) => s + colWidths[key], 0)

  const gross = lines.reduce((s, l) => s + l.price * l.quantity, 0)
  const discounts = lines.reduce((s, l) => s + l.discount, 0)
  const loyaltyValue = Math.min(POINT_VALUE * points, Math.max(0, gross - discounts - 1))
  const total = Math.max(0, gross - discounts - loyaltyValue)

  // Le serveur applique son propre plafond : le pourcentage qui compte est le plus sévère
  // entre la ligne la plus remise et le ticket entier.
  const ceiling = num(rules.data?.discount_max_percent_without_approval ?? '10')
  const worstPercent = lines.reduce(
    (s, l) => Math.max(s, l.price * l.quantity > 0 ? (Math.min(l.discount, l.price * l.quantity) / (l.price * l.quantity)) * 100 : 0),
    0,
  )
  const neededPercent = Math.max(worstPercent, gross > 0 ? (discounts / gross) * 100 : 0)
  const needsApproval = discounts > 0 && neededPercent > ceiling
  const approvalCovers =
    !needsApproval ||
    Boolean(
      approval &&
        num(approval.percent) + 1e-9 >= neededPercent &&
        num(approval.amount) + 1e-9 >= discounts &&
        new Date(approval.expires_at).getTime() > Date.now(),
    )

  function push(item: Item, quantity = 1) {
    const inCart = lines.find((l) => l.variantId === item.variant.id)?.quantity ?? 0
    if (item.stock !== null && inCart + quantity > item.stock) {
      const enough = can('stock.allow_negative')
      setNotice(
        enough
          ? `Stock insuffisant (${qtyOf(item.stock)} ${unitShort(item.unit)} en stock) — votre compte autorise la sortie en négatif.`
          : `Stock insuffisant : ${qtyOf(item.stock)} ${unitShort(item.unit)} en stock en caisse pour « ${item.name} ».`,
      )
      if (!enough) return
    } else if (item.stock === null && item.stockState === 'out') {
      const enough = can('stock.allow_negative')
      setNotice(
        enough
          ? `Rupture de stock pour « ${item.name} » — votre compte autorise la sortie en négatif.`
          : `Rupture de stock : « ${item.name} » n’est pas disponible.`,
      )
      if (!enough) return
    } else {
      setNotice('')
    }
    setLines((prev) => {
      const found = prev.find((l) => l.variantId === item.variant.id)
      return found
        ? prev.map((l) => (l.variantId === item.variant.id ? { ...l, quantity: l.quantity + quantity } : l))
        : [
            ...prev,
            {
              variantId: item.variant.id,
              name: item.name,
              sku: item.sku,
              price: item.price,
              quantity,
              discount: 0,
              stock: item.stock,
              unit: item.unit,
            },
          ]
    })
  }

  function change(id: number, delta: number) {
    setLines((prev) =>
      prev.flatMap((l) => {
        if (l.variantId !== id) return [l]
        const next = l.quantity + delta
        return next <= 0 ? [] : [{ ...l, quantity: next }]
      }),
    )
  }

  function clearCart() {
    setLines([])
    setPoints(0)
    setParkedId(null)
    setProformaId(null)
    setProformaLabel('')
    setApproval(null)
    setNotice('')
  }

  function startResize(event: React.PointerEvent<HTMLSpanElement>) {
    event.preventDefault()
    resizeDrag.current = { startX: event.clientX, startW: cartW, width: cartW }
    event.currentTarget.setPointerCapture(event.pointerId)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }

  function moveResize(event: React.PointerEvent<HTMLSpanElement>) {
    const drag = resizeDrag.current
    if (!drag) return
    drag.width = clampCart(drag.startW + event.clientX - drag.startX)
    setCartW(drag.width)
  }

  function endResize() {
    const drag = resizeDrag.current
    if (!drag) return
    resizeDrag.current = null
    document.body.style.userSelect = ''
    document.body.style.cursor = ''
    localStorage.setItem('pos.cartWidth', String(drag.width))
  }

  function startColResize(event: React.PointerEvent<HTMLSpanElement>, key: ColKey) {
    event.preventDefault()
    event.stopPropagation()
    colDrag.current = { key, startX: event.clientX, startW: colWidths[key], width: colWidths[key] }
    event.currentTarget.setPointerCapture(event.pointerId)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }

  function moveColResize(event: React.PointerEvent<HTMLSpanElement>) {
    const drag = colDrag.current
    if (!drag) return
    drag.width = Math.max(COL_MIN[drag.key], Math.round(drag.startW + event.clientX - drag.startX))
    setColWidths((prev) => ({ ...prev, [drag.key]: drag.width }))
  }

  function endColResize() {
    const drag = colDrag.current
    if (!drag) return
    colDrag.current = null
    document.body.style.userSelect = ''
    document.body.style.cursor = ''
    setColWidths((prev) => {
      localStorage.setItem('pos.colWidths', JSON.stringify(prev))
      return prev
    })
  }

  // Ctrl+R sur le produit sélectionné : noter une rupture demandée au comptoir. F8 : passer à l'encaissement.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'r') {
        const modalOpen =
          payOpen || scanOpen || holdOpen || discountOpen || proformaOpen || quickClientOpen || Boolean(ticketOf) ||
          Boolean(tillMode) || Boolean(ruptureFor) || Boolean(proformaPrint)
        if (modalOpen || !selectedItem) return
        event.preventDefault()
        setRuptureFor(selectedItem)
        return
      }
      if (event.key === 'F8') {
        event.preventDefault()
        if (payOpen || ruptureFor || proformaPrint) return
        if (lines.length && can('sale.create') && approvalCovers && !foreignServer) setPayOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function createProformaFromCart() {
    const created = await sales.createProforma({
      lines: lines.map((l) => ({
        variant: l.variantId,
        quantity: String(l.quantity),
        discount_total: l.discount ? String(l.discount) : undefined,
      })),
      customer: customerId === 'none' ? null : customerId,
    })
    setProformaId(created.id)
    setProformaLabel(created.number)
    proformas.refetch()
    setPayOpen(false)
    setProformaPrint(created.document)
    setNotice(`Proforma ${created.number} établi depuis le panier — le panier reste chargé pour le convertir en facture à l’encaissement.`)
  }

  const sale = useMutation(async (parts: Part[]) => {
    const idempotency = crypto.randomUUID()
    const result = await sales.create({
      lines: lines.map((l) => ({
        variant: l.variantId,
        quantity: String(l.quantity),
        discount_total: l.discount ? String(l.discount) : undefined,
      })),
      payments: parts.map((p) => ({
        method: p.method,
        amount: String(p.amount),
        tendered: p.tendered === undefined ? undefined : String(p.tendered),
        currency: p.currency,
        change_currency: p.change_currency,
        operator: p.operator,
        reference: p.reference,
        card_last4: p.card_last4,
      })),
      customer: customerId === 'none' ? null : customerId,
      session: openSession?.id ?? null,
      register: openSession?.register ?? null,
      points_redeemed: points || undefined,
      basket: parkedId ?? undefined,
      proforma: proformaId ?? undefined,
      idempotency_key: idempotency,
      client_reference: idempotency.slice(0, 8),
      occurred_at: new Date().toISOString(),
      source: net === 'online' ? 'online' : 'offline',
      discount_approval: approval?.id,
    })
    if ('queued' in result) {
      setNotice('Le moteur de la caisse ne répond pas : la vente est gardée sur ce poste et partira seule à son retour.')
      clearCart()
      setPayOpen(false)
      return
    }
    setTicketOf(result)
    clearCart()
    setPayOpen(false)
    parked.refetch()
    proformas.refetch()
    // Le tiroir vient de grossir : le caissier doit le voir tout de suite, sinon il compte faux ce soir.
    till.refetch()
  })

  if (!branch) {
    return (
      <div className="border border-dashed border-slate-300 py-20 text-center dark:border-white/15">
        <Empty title="Aucune branche active" hint="Choisissez une branche dans l’en-tête pour ouvrir la caisse." />
      </div>
    )
  }

  return (
    <div
      className="grid gap-4 min-[1200px]:h-full min-[1200px]:min-h-0 min-[1200px]:grid-cols-[var(--cart-w)_minmax(0,1fr)]"
      style={{ '--cart-w': `${cartW}px` } as React.CSSProperties}
    >
      {/* Catalogue */}
      <section className="flex min-h-0 min-w-0 flex-col gap-3 min-[1200px]:order-2" data-pos-catalog>
        <div className="sticky top-0 z-20 -mx-1 shrink-0 space-y-2 border-b border-slate-200 bg-paper/95 px-1 pb-2 pt-1 backdrop-blur min-[1200px]:static min-[1200px]:z-auto dark:border-white/10 dark:bg-slate-950/95">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Rechercher un produit, un SKU, un code-barres…"
                className="pl-10"
                data-shortcut-search
                data-enter-ignore
              />
            </div>
            <div className="flex overflow-hidden border border-slate-300 dark:border-white/15" role="group" aria-label="Affichage du catalogue">
              <button
                type="button"
                title="Vue grille — vignettes"
                onClick={() => setView('grid')}
                className={cx(
                  'grid h-11 w-11 place-items-center transition',
                  view === 'grid' ? 'bg-teal-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
                )}
              >
                <Icon path={icons.grid} className="h-4 w-4" />
              </button>
              <button
                type="button"
                title="Vue liste compacte — tableau dense"
                onClick={() => setView('list')}
                className={cx(
                  'grid h-11 w-11 place-items-center transition',
                  view === 'list' ? 'bg-teal-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
                )}
              >
                <Icon path={icons.list} className="h-4 w-4" />
              </button>
            </div>
            <Button variant="outline" icon={<Icon path={icons.scan} className="h-4 w-4" />} onClick={() => setScanOpen(true)}>
              Scanner
            </Button>
            <Button
              variant="outline"
              icon={<Icon path={icons.clock} className="h-4 w-4" />}
              onClick={() => setHoldOpen(true)}
            >
              En attente{parked.data?.length ? ` (${parked.data.length})` : ''}
            </Button>
            <Button
              variant="outline"
              icon={<Icon path={icons.receipt} className="h-4 w-4" />}
              onClick={() => setProformaOpen(true)}
            >
              Proforma{proformas.data?.length ? ` (${proformas.data.length})` : ''}
            </Button>
            <span
              className="hidden text-[10px] font-semibold leading-tight text-slate-400 xl:inline"
              title="Sélectionnez un produit (flèches ou clic) puis Ctrl+R pour signaler une rupture. F8 ouvre l’encaissement."
            >
              Ctrl+R rupture · F8 encaisser
            </span>
          </div>
          {catalog.data && (
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="pos-category"
                className="text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400"
              >
                Rayon
              </label>
              <Select
                id="pos-category"
                value={cat === 'all' ? 'all' : String(cat)}
                onChange={(e) => setCat(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                className="h-9 w-auto min-w-[220px] py-1 text-xs"
              >
                <option value="all">Tous les rayons ({catalog.data.items.length})</option>
                {catalog.data.cats.map((c) => {
                  const count = catCounts.get(c.id) ?? 0
                  if (!count) return null
                  return (
                    <option key={c.id} value={c.id}>
                      {c.name} ({count})
                    </option>
                  )
                })}
              </Select>
            </div>
          )}
        </div>

        {catalog.error ? (
          <div className="border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
            <ErrorState message={catalog.error} onRetry={catalog.refetch} />
          </div>
        ) : catalog.loading && !catalog.data ? (
          <div className="border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
            <Skeleton rows={8} />
          </div>
        ) : (
          <>
            {notice && (
              <p className="shake flex items-start gap-2 border border-amber-300/70 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
                <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                {notice}
              </p>
            )}

            {visibleList.length === 0 ? (
              <div className="border border-dashed border-slate-300 py-16 text-center dark:border-white/15">
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Aucun produit trouvé</p>
                <p className="mt-1 text-xs text-slate-500">
                  {catalog.data?.items.length
                    ? filtersActive && view === 'list'
                      ? 'Aucun produit ne correspond aux filtres de colonnes.'
                      : 'Modifiez la recherche ou changez de catégorie.'
                    : `Aucune variante active vendable sur ${branch.name}.`}
                </p>
                {filtersActive && view === 'list' && (
                  <Button size="sm" variant="secondary" className="mt-3" onClick={() => setFilters(EMPTY_FILTERS)}>
                    Effacer les filtres
                  </Button>
                )}
              </div>
            ) : view === 'grid' ? (
              <div className="grid auto-rows-max grid-cols-2 gap-3 sm:grid-cols-3 min-[1200px]:min-h-0 min-[1200px]:flex-1 min-[1200px]:content-start min-[1200px]:overflow-y-auto 2xl:grid-cols-4">
                {list.map((p) => (
                  <button
                    key={p.variant.id}
                    data-pos-item
                    data-variant-id={p.variant.id}
                    onClick={() => {
                      setSelectedVariantId(p.variant.id)
                      push(p)
                    }}
                    onFocus={() => setSelectedVariantId(p.variant.id)}
                    onMouseEnter={() => setSelectedVariantId(p.variant.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                        event.preventDefault()
                        movePosFocus(event.currentTarget, event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1)
                      }
                    }}
                    title="Entrée : ajouter au panier · Ctrl+R : signaler une rupture"
                    className={cx(
                      'touch-btn flex flex-col items-start gap-1 border bg-white p-3 text-left transition hover:border-teal-600 active:scale-[0.98]',
                      'border-slate-200 dark:border-white/10 dark:bg-slate-900',
                      p.stock === 0 && 'opacity-60',
                      p.stockState === 'out' && 'opacity-60',
                      selectedVariantId === p.variant.id && 'ring-1 ring-inset ring-teal-600 dark:ring-teal-400',
                    )}
                  >
                    <div className="flex w-full items-start justify-between">
                      {p.image ? (
                        <img src={mediaUrl(p.image)} alt="" className="h-9 w-9 rounded-xl object-cover" />
                      ) : (
                        <span className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100 text-slate-400 dark:bg-white/10">
                          <Icon path={icons.box} className="h-5 w-5" />
                        </span>
                      )}
                      <StockBadge item={p} showQty={showStockQty} />
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] font-bold leading-tight text-slate-800 dark:text-slate-100">
                      {p.name}
                    </p>
                    <p className="text-[11px] text-slate-400">{p.sku}</p>
                    <div className="mt-1 flex w-full items-end justify-between">
                      <span className="text-base font-extrabold text-teal-800 dark:text-teal-300">{money(p.price)}</span>
                      <span className="text-[11px] text-slate-500">
                        {showStockQty
                          ? p.stock === null
                            ? '—'
                            : `${qty(p.stock)} ${unitShort(p.unit)}`
                          : p.stockState === 'out'
                            ? 'Rupture'
                            : p.stockState === 'in'
                              ? 'En stock'
                              : '—'}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="max-h-[calc(100vh-8.5rem)] min-h-[320px] overflow-auto border border-slate-300 bg-white min-[1200px]:max-h-none min-[1200px]:min-h-0 min-[1200px]:flex-1 dark:border-white/10 dark:bg-slate-900">
                <table className="w-full table-fixed border-collapse text-left">
                  <colgroup>
                    <col style={{ width: `${(36 / colTotal) * 100}%` }} />
                    {(['sku', 'name', 'category', 'stock', 'price'] as ColKey[]).map((key) => (
                      <col key={key} style={{ width: `${(colWidths[key] / colTotal) * 100}%` }} />
                    ))}
                    <col style={{ width: `${(44 / colTotal) * 100}%` }} />
                  </colgroup>
                  <thead className="sticky top-0 z-10 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50">
                    <tr className="bg-teal-800 dark:bg-teal-900">
                      <th className="border-b border-teal-950/40 bg-teal-800 px-2 py-1.5 text-center dark:bg-teal-900">#</th>
                      <th className="relative border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900">
                        Code produit
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          title="Glisser pour élargir ou rétrécir la colonne"
                          onPointerDown={(event) => startColResize(event, 'sku')}
                          onPointerMove={moveColResize}
                          onPointerUp={endColResize}
                          onPointerCancel={endColResize}
                          className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none hover:bg-teal-400/70"
                        />
                      </th>
                      <th className="relative border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900">
                        Produit
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          title="Glisser pour élargir ou rétrécir la colonne"
                          onPointerDown={(event) => startColResize(event, 'name')}
                          onPointerMove={moveColResize}
                          onPointerUp={endColResize}
                          onPointerCancel={endColResize}
                          className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none hover:bg-teal-400/70"
                        />
                      </th>
                      <th className="relative border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900">
                        Catégorie
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          title="Glisser pour élargir ou rétrécir la colonne"
                          onPointerDown={(event) => startColResize(event, 'category')}
                          onPointerMove={moveColResize}
                          onPointerUp={endColResize}
                          onPointerCancel={endColResize}
                          className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none hover:bg-teal-400/70"
                        />
                      </th>
                      <th className="relative border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 text-right dark:bg-teal-900">
                        Stock
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          title="Glisser pour élargir ou rétrécir la colonne"
                          onPointerDown={(event) => startColResize(event, 'stock')}
                          onPointerMove={moveColResize}
                          onPointerUp={endColResize}
                          onPointerCancel={endColResize}
                          className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none hover:bg-teal-400/70"
                        />
                      </th>
                      <th className="relative border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 text-right dark:bg-teal-900">
                        Prix de vente
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          title="Glisser pour élargir ou rétrécir la colonne"
                          onPointerDown={(event) => startColResize(event, 'price')}
                          onPointerMove={moveColResize}
                          onPointerUp={endColResize}
                          onPointerCancel={endColResize}
                          className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize touch-none hover:bg-teal-400/70"
                        />
                      </th>
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 text-center dark:bg-teal-900">+</th>
                    </tr>
                    <tr className="bg-teal-800 normal-case tracking-normal dark:bg-teal-900">
                      <th className="border-b border-teal-950/40 bg-teal-800 dark:bg-teal-900" />
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                        <input
                          value={filters.sku}
                          onChange={(e) => setFilters((f) => ({ ...f, sku: e.target.value }))}
                          placeholder="Filtrer…"
                          aria-label="Filtrer par code produit"
                          data-enter-ignore
                          className={filterInput}
                        />
                      </th>
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                        <input
                          value={filters.name}
                          onChange={(e) => setFilters((f) => ({ ...f, name: e.target.value }))}
                          placeholder="Filtrer…"
                          aria-label="Filtrer par produit ou code-barres"
                          data-enter-ignore
                          className={filterInput}
                        />
                      </th>
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                        <input
                          value={filters.category}
                          onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}
                          placeholder="Filtrer…"
                          aria-label="Filtrer par catégorie"
                          data-enter-ignore
                          className={filterInput}
                        />
                      </th>
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                        {showStockQty ? (
                          <input
                            value={filters.stock}
                            onChange={(e) => setFilters((f) => ({ ...f, stock: e.target.value }))}
                            placeholder="=, >0…"
                            inputMode="decimal"
                            title="Filtre numérique : 0, =0, >5, >=5, <10, <=10"
                            aria-label="Filtrer par stock (nombre ou comparaison)"
                            data-enter-ignore
                            className={cx(filterInput, 'text-right')}
                          />
                        ) : (
                          <span className="block text-center text-[10px] text-teal-100/70">—</span>
                        )}
                      </th>
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                        <input
                          value={filters.price}
                          onChange={(e) => setFilters((f) => ({ ...f, price: e.target.value }))}
                          placeholder="=, >1000…"
                          inputMode="decimal"
                          title="Filtre numérique : 1000, >1000, >=1000, <5000, <=5000"
                          aria-label="Filtrer par prix de vente (nombre ou comparaison)"
                          data-enter-ignore
                          className={cx(filterInput, 'text-right')}
                        />
                      </th>
                      <th className="border-b border-l border-teal-950/40 bg-teal-800 dark:bg-teal-900" />
                    </tr>
                  </thead>
                  <tbody>
                    {tableList.map((p, index) => {
                      const category = p.category === null ? '—' : categoryNames.get(p.category) ?? '—'
                      return (
                        <tr
                          key={p.variant.id}
                          data-pos-item
                          data-variant-id={p.variant.id}
                          tabIndex={0}
                          onClick={() => {
                            setSelectedVariantId(p.variant.id)
                            push(p)
                          }}
                          onFocus={() => setSelectedVariantId(p.variant.id)}
                          onMouseEnter={() => setSelectedVariantId(p.variant.id)}
                          onKeyDown={(event) => {
                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                              event.preventDefault()
                              movePosFocus(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1)
                              return
                            }
                            if (event.key === 'Enter' && event.target === event.currentTarget) {
                              event.preventDefault()
                              push(p)
                            }
                          }}
                          title="Cliquer ou Entrée : ajouter au panier · Ctrl+R : signaler une rupture"
                          className={cx(
                            'cursor-pointer border-b border-slate-100 transition odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 focus:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/50 dark:hover:bg-teal-500/10 dark:focus:bg-teal-500/10',
                            p.stock === 0 && 'opacity-55',
                            p.stockState === 'out' && 'opacity-55',
                            selectedVariantId === p.variant.id && 'ring-1 ring-inset ring-teal-600 dark:ring-teal-400',
                          )}
                        >
                          <td className="overflow-hidden px-2 py-[5px] text-center font-mono text-[10px] text-slate-400">{index + 1}</td>
                          <td className="overflow-hidden border-l border-slate-100 px-2 py-[5px] font-mono text-[11px] text-slate-500 dark:border-white/5">
                            <span className="block truncate">{p.sku}</span>
                          </td>
                          <td className="overflow-hidden border-l border-slate-100 px-2 py-[5px] dark:border-white/5">
                            <div className="flex min-w-0 items-center gap-1.5">
                              {p.image ? (
                                <img src={mediaUrl(p.image)} alt="" className="h-5 w-5 shrink-0 object-cover" />
                              ) : null}
                              <span className="min-w-0 truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100">{p.name}</span>
                              {p.barcode && (
                                <span className="hidden shrink-0 font-mono text-[10px] text-slate-400 xl:inline">{p.barcode}</span>
                              )}
                            </div>
                          </td>
                          <td className="overflow-hidden border-l border-slate-100 px-2 py-[5px] text-[11px] text-slate-500 dark:border-white/5">
                            <span className="block truncate">{category}</span>
                          </td>
                          <td
                            className={cx(
                              'overflow-hidden whitespace-nowrap border-l border-slate-100 px-2 py-[5px] text-right font-mono text-[11px] font-semibold dark:border-white/5',
                              p.stock === 0 || p.stockState === 'out'
                                ? 'text-rose-600'
                                : p.stock === null
                                  ? p.stockState === 'in'
                                    ? 'font-sans text-teal-700 dark:text-teal-300'
                                    : 'text-slate-400'
                                  : p.stock <= p.minStock
                                    ? 'text-amber-600'
                                    : 'text-slate-700 dark:text-slate-200',
                            )}
                          >
                            {showStockQty
                              ? p.stock === null
                                ? '—'
                                : `${qty(p.stock)} ${unitShort(p.unit)}`
                              : p.stockState === 'out'
                                ? 'Rupture'
                                : p.stockState === 'in'
                                  ? 'En stock'
                                  : '—'}
                          </td>
                          <td className="overflow-hidden whitespace-nowrap border-l border-slate-100 px-2 py-[5px] text-right font-mono text-[12px] font-bold text-teal-800 dark:border-white/5 dark:text-teal-300">
                            {money(p.price)}
                          </td>
                          <td className="border-l border-slate-100 px-2 py-[5px] text-center dark:border-white/5">
                            <span className="inline-grid h-5 w-5 place-items-center bg-teal-700 text-white">
                              <Icon path={icons.plus} className="h-3 w-3" />
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {/* Panier */}
      <aside className="relative flex h-fit min-h-0 flex-col border border-slate-200 bg-white shadow-sm min-[1200px]:order-1 min-[1200px]:max-h-full dark:border-white/10 dark:bg-slate-900">
        <span
          role="separator"
          aria-orientation="vertical"
          title="Glisser pour élargir ou rétrécir le panier — double-clic pour la largeur par défaut"
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={() => setCartW(CART_DEFAULT)}
          className="absolute inset-y-3 -right-[14px] hidden w-3 cursor-col-resize touch-none min-[1200px]:block"
        >
          <span className="pointer-events-none absolute left-1/2 top-1/2 h-12 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-300 hover:bg-brand-400 dark:bg-white/20" />
        </span>
        <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5 dark:border-white/10">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {proformaId && <Badge tone="violet">Proforma {proformaLabel}</Badge>}
            {parkedId && <Badge tone="amber">Mise en attente</Badge>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {openSession && mayCloseOwnTill && (
              <Button
                size="sm"
                variant="outline"
                disabled={!mayCloseOwnTill}
                title={
                  net === 'online'
                    ? 'Compter le tiroir et terminer la journée'
                    : 'La caisse est hors connexion : la clôture ne peut pas être enregistrée'
                }
                onClick={() => setTillMode('close')}
              >
                Clôturer
              </Button>
            )}
            <Badge tone={net === 'online' ? 'green' : net === 'syncing' ? 'blue' : net === 'offline' ? 'amber' : 'red'}>
              {net === 'online' ? 'En ligne' : net === 'syncing' ? 'Envoi…' : net === 'offline' ? 'Hors-ligne' : 'Injoignable'}
            </Badge>
          </div>
        </header>

        {!till.loading && !openSession && (
          <div
            className={cx(
              'flex items-center gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-white/5',
              mayOpenTill ? 'bg-emerald-500/10' : 'bg-amber-500/10',
            )}
          >
            <div className="min-w-0 flex-1">
              <p
                className={cx(
                  'text-[11px] font-bold',
                  mayOpenTill ? 'text-emerald-800 dark:text-emerald-200' : 'text-amber-800 dark:text-amber-200',
                )}
              >
                {mayOpenTill
                  ? occupiedRegister
                    ? 'Le tiroir est déjà ouvert par un autre compte'
                    : 'Votre caisse du jour n’est pas ouverte'
                  : 'Aucune séance de caisse ouverte'}
              </p>
              <p
                className={cx(
                  'text-[10px]',
                  mayOpenTill ? 'text-emerald-700/80 dark:text-emerald-100/70' : 'text-amber-700/80 dark:text-amber-100/70',
                )}
              >
                {mayOpenTill
                  ? occupiedRegister && occupiedRegister.open_session
                    ? `${occupiedRegister.name} est ouverte par ${occupiedRegister.open_session.opened_by_name} depuis le ${dateTimeLabel(occupiedRegister.open_session.opened_at)}. Cette personne doit la clôturer avant que vous puissiez ouvrir la vôtre.`
                    : 'Ouverture automatique en cours avec le fond réglé sur le tiroir ; sinon touchez « Ouvrir la caisse ».'
                  : 'Les espèces ne peuvent pas être journalisées : le gérant doit ouvrir la caisse ou vous donner la caisse du jour.'}
              </p>
            </div>
            {mayOpenTill ? (
              <Button
                size="sm"
                variant="success"
                className="shrink-0"
                disabled={net !== 'online' || freeRegisters.length === 0}
                title={
                  net !== 'online'
                    ? 'La caisse est hors connexion : l’ouverture ne peut pas être enregistrée'
                    : freeRegisters.length === 0
                      ? occupiedRegister
                        ? `Clôturez d’abord la caisse ouverte par ${occupiedRegister.open_session?.opened_by_name ?? 'un autre compte'}`
                        : 'Aucun tiroir libre sur cette branche'
                      : 'Démarrer la caisse du jour'
                }
                onClick={() => setTillMode('open')}
              >
                Ouvrir la caisse
              </Button>
            ) : (
              <button
                onClick={() => navigate('/app/caisse')}
                className="shrink-0 text-[11px] font-semibold text-amber-800 underline-offset-2 hover:underline dark:text-amber-200"
              >
                Voir la caisse →
              </button>
            )}
          </div>
        )}

        <div className="min-h-[140px] flex-1 overflow-y-auto px-2 py-2">
          {lines.length === 0 ? (
            <div className="grid h-full place-items-center py-10 text-center">
              <div>
                <p className="text-3xl">🛒</p>
                <p className="mt-2 text-sm font-semibold text-slate-600 dark:text-slate-300">Panier vide</p>
                <p className="text-xs text-slate-500">Touchez un produit pour l’ajouter.</p>
              </div>
            </div>
          ) : (
            lines.map((l) => (
              <div key={l.variantId} className="flex items-center gap-2 rounded-2xl px-2 py-2 transition hover:bg-slate-50 dark:hover:bg-white/5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-bold text-slate-800 dark:text-slate-100">{l.name}</p>
                  <p className="text-[11px] text-slate-500">
                    {money(l.price)} × {qty(l.quantity)}
                    {l.discount > 0 && <span className="ml-1 text-amber-600">· remise {money(l.discount)}</span>}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <QtyBtn icon={icons.minus} onClick={() => change(l.variantId, -1)} />
                  <span className="w-7 text-center text-sm font-bold text-slate-800 dark:text-slate-100">{l.quantity}</span>
                  <QtyBtn icon={icons.plus} onClick={() => change(l.variantId, 1)} />
                </div>
                <span className="w-24 text-right text-sm font-extrabold text-slate-900 dark:text-white">
                  {money(l.price * l.quantity - l.discount)}
                </span>
              </div>
            ))
          )}
        </div>

        <div className="space-y-3 border-t border-slate-100 px-4 py-3 dark:border-white/10">
          <div className="flex items-center gap-2">
            <Select
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value === 'none' ? 'none' : Number(e.target.value))
                setPoints(0)
              }}
              className="flex-1"
            >
              <option value="none">Client de passage</option>
              {(clientList.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {num(c.credit_balance) > 0 ? `dette ${moneyOf(c.credit_balance)}` : 'sans dette'} ·{' '}
                  {c.loyalty_points} pts
                </option>
              ))}
            </Select>
            <Button
              variant="secondary"
              className="shrink-0 px-3"
              title="Créer un client à la volée et l’affecter à cette vente"
              onClick={() => setQuickClientOpen(true)}
            >
              <Icon path={icons.plus} className="h-5 w-5" />
            </Button>
          </div>

          {customer && customer.loyalty_points > 0 && (
            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs dark:bg-emerald-500/10">
              <Icon path={icons.check} className="h-4 w-4 text-emerald-600" />
              <span className="text-slate-600 dark:text-slate-300">{customer.loyalty_points} points</span>
              <input
                type="number"
                min={0}
                max={customer.loyalty_points}
                value={points}
                onChange={(e) => setPoints(Math.max(0, Math.min(customer.loyalty_points, Number(e.target.value))))}
                className="ml-auto w-20 rounded-xl border border-slate-200 bg-white px-2 py-1 text-right dark:border-white/10 dark:bg-white/5"
              />
              <span className="font-semibold text-emerald-700 dark:text-emerald-300">−{money(loyaltyValue)}</span>
            </div>
          )}

          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              className="flex-1"
              disabled={!lines.length}
              onClick={() => setHoldOpen(true)}
            >
              Mettre en attente
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="flex-1"
              disabled={!lines.length}
              title={can('sale.discount') ? undefined : 'Votre rôle ne permet pas de retirer sur une ligne : voyez avec le gérant'}
              onClick={() => setDiscountOpen(true)}
            >
              Remise ligne
            </Button>
          </div>

          {needsApproval && (
            <p
              className={
                approvalCovers
                  ? 'rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200'
                  : 'rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200'
              }
            >
              {approvalCovers && approval ? (
                <>
                  Remise {neededPercent.toFixed(2)} % validée par {approval.approver_name} — accord valable jusqu’à{' '}
                  {new Date(approval.expires_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.
                </>
              ) : (
                <>
                  Remise de {neededPercent.toFixed(2)} % au-dessus du seuil autorisé ({ceiling.toFixed(2)} %) : le code du gérant est
                  requis dans « Remise ligne ». {net !== 'online' && 'Impossible hors connexion : le code du gérant ne peut pas être vérifié.'}
                </>
              )}
            </p>
          )}

          <div className="space-y-1 text-sm">
            <Row label="Sous-total" value={money(gross)} />
            {discounts > 0 && <Row label="Remises lignes" value={`−${money(discounts)}`} muted />}
            {loyaltyValue > 0 && <Row label={`Fidélité (${points} pts)`} value={`−${money(loyaltyValue)}`} muted />}
            <div className="flex items-baseline justify-between border-t border-dashed border-slate-200 pt-2 dark:border-white/10">
              <span className="text-sm font-bold text-slate-600 dark:text-slate-300">Total à payer</span>
              <span className="text-2xl font-extrabold text-slate-900 dark:text-white">{money(total)}</span>
            </div>
            <p className="text-[10px] text-slate-400">
              Montant indicatif : la taxe et l’arrondi sont recalculés au moment de l’encaissement.
            </p>
          </div>

          {foreignServer && (
            <p className="shake flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
              <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
              Encaissement suspendu : ce poste pointe sur un autre logiciel ({server?.product || 'réponse inconnue'}) et non
              sur la caisse. Corrigez l’adresse dans Paramètres.
            </p>
          )}

          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Button
              size="xl"
              className="w-full"
              disabled={!lines.length || !can('sale.create') || !approvalCovers || foreignServer}
              title={
                !can('sale.create')
                  ? 'Votre rôle ne permet pas d’encaisser : demandez au gérant d’ouvrir la caisse'
                  : !approvalCovers
                    ? 'Remise au-dessus du seuil : le code du gérant est requis'
                    : foreignServer
                      ? 'Ce poste n’est pas branché sur la caisse : aucune vente ne peut y être enregistrée.'
                      : undefined
              }
              onClick={() => setPayOpen(true)}
            >
              Encaisser {money(total, { symbol: false })}
            </Button>
            <Button
              size="xl"
              variant="outline"
              disabled={lines.length === 0}
              onClick={() => setNotice('Le ticket s’affiche après l’encaissement : le numéro de vente est donné à ce moment-là.')}
              title="Aperçu du ticket"
            >
              <Icon path={icons.print} className="h-5 w-5" />
            </Button>
          </div>
        </div>
      </aside>

      {payOpen && (
        <PaymentModal
          total={total}
          saleCurrency={branch.currency_code || CURRENCY}
          pending={sale.pending}
          error={sale.error}
          customerName={customer?.name}
          creditAvailable={customer ? num(customer.remaining_credit) : 0}
          customers={clientList.data ?? []}
          customerId={customerId}
          onCustomerChange={(next) => {
            setCustomerId(next)
            setPoints(0)
          }}
          onProforma={can('sale.create') && !proformaId ? createProformaFromCart : undefined}
          onClose={() => setPayOpen(false)}
          onSubmit={(parts) => void sale.run(parts)}
          online={net === 'online'}
          onHold={async () => {
            const rows = lines.map((l) => ({ variant: l.variantId, quantity: String(l.quantity) }))
            const body = { lines: rows, customer: customerId === 'none' ? null : customerId }
            const basket = parkedId ? await sales.updateBasket(parkedId, body) : await sales.createBasket(body)
            parked.refetch()
            return basket
          }}
          onHeld={(basket) => {
            clearCart()
            setPayOpen(false)
            parked.refetch()
            setNotice(`Facture ${basket.number || basket.label} · ${moneyOf(basket.total_preview)} mise en attente.`)
          }}
        />
      )}

      <HoldModal
        open={holdOpen}
        onClose={() => setHoldOpen(false)}
        baskets={parked.data ?? []}
        canPark={can('sale.create')}
        parkedId={parkedId}
        current={{
          lines: lines.map((l) => ({ variant: l.variantId, quantity: String(l.quantity) })),
          customer: customerId === 'none' ? null : customerId,
        }}
        items={catalog.data?.items ?? []}
        onTake={(basket) => {
          const rows = basket.lines
            .map((row) => rehydrate(catalog.data?.items ?? [], row))
            .filter((row): row is CartLine => Boolean(row))
          if (!rows.length) {
            setNotice('Les lignes de ce panier ne sont plus vendables sur cette branche.')
            return
          }
          setLines(rows)
          setParkedId(basket.id)
          setHoldOpen(false)
          parked.refetch()
        }}
        onDrop={() => parked.refetch()}
        onPark={() => {
          clearCart()
          setHoldOpen(false)
          parked.refetch()
        }}
      />

      <ProformaModal
        open={proformaOpen}
        onClose={() => setProformaOpen(false)}
        proformas={proformas.data ?? []}
        current={{
          lines: lines.map((l) => ({ variant: l.variantId, quantity: String(l.quantity) })),
          customer: customerId === 'none' ? null : customerId,
          total,
          count: lines.length,
        }}
        customerName={customer?.name}
        canCreate={can('sale.create') && lines.length > 0}
        onRefresh={() => proformas.refetch()}
        onLoaded={(entry) => {
          const items = catalog.data?.items ?? []
          const rows = entry.lines.map((row) => {
            const found = items.find((i) => i.variant.id === row.variant)
            const hydrated = found ? rehydrate([found], { variant: row.variant, quantity: row.quantity }) : null
            return (
              hydrated ?? {
                variantId: row.variant,
                name: row.name,
                sku: row.sku,
                price: num(row.unit_price),
                quantity: num(row.quantity),
                discount: 0,
                stock: null,
                stockState: null,
                unit: 'unit',
              }
            )
          })
          setLines(rows)
          setParkedId(null)
          setApproval(null)
          setProformaId(entry.id)
          setProformaLabel(entry.number)
          setCustomerId(entry.customer ?? 'none')
          setNotice(`Proforma ${entry.number} chargé : modifiez si besoin puis encaissez pour le convertir en facture.`)
          setProformaOpen(false)
        }}
      />

      {ruptureFor && (
        <RuptureModal
          item={ruptureFor}
          onClose={() => setRuptureFor(null)}
          onSaved={(item, quantity, note) => {
            setRuptureFor(null)
            setNotice(`« ${item.name} » ajouté à la réquisition (rupture × ${quantity}${note ? ` — ${note}` : ''}).`)
          }}
        />
      )}

      {proformaPrint && (
        <InvoicePrintOverlay intro="Proforma — aperçu avant impression." onClose={() => setProformaPrint(null)}>
          <ProformaDocument doc={proformaPrint} />
        </InvoicePrintOverlay>
      )}

      <DiscountModal
        open={discountOpen}
        lines={lines}
        ceiling={ceiling}
        online={net === 'online'}
        approval={approval}
        onClose={() => setDiscountOpen(false)}
        onApproved={(granted) => {
          setApproval(granted)
          setNotice(`Remise approuvée par ${granted.approver_name} — accord valable 10 minutes, pour ce ticket uniquement.`)
        }}
        onApply={(next) => {
          setLines(next)
          setDiscountOpen(false)
          setNotice('Remise inscrite sur la ligne ; elle est vérifiée à l’encaissement.')
        }}
      />

      <ScanModal
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        onFound={(item) => {
          setScanOpen(false)
          if (!item) {
            setNotice('Code-barres inconnu sur ce compte.')
            return
          }
          push(variantToItem(item))
        }}
      />

      {ticketOf && <TicketModal sale={ticketOf} onClose={() => setTicketOf(null)} />}

      {quickClientOpen && (
        <QuickCustomerModal
          onClose={() => setQuickClientOpen(false)}
          onCreated={(created) => {
            setQuickClientOpen(false)
            setCustomerId(created.id)
            setPoints(0)
            setNotice(`Client « ${created.name} » créé et sélectionné pour cette vente.`)
            clientList.refetch()
          }}
        />
      )}
      {tillMode !== null && (
        <TillModal
          mode={tillMode}
          session={openSession}
          registers={freeRegisters}
          mayChooseFund={mayManageTill}
          onClose={() => setTillMode(null)}
          onDone={(message) => {
            setTillMode(null)
            setNotice(message)
            till.refetch()
          }}
        />
      )}
    </div>
  )
}

function rehydrate(items: Item[], row: { variant: number; quantity: string }): CartLine | null {
  const item = items.find((i) => i.variant.id === row.variant)
  if (!item) return null
  return {
    variantId: item.variant.id,
    name: item.name,
    sku: item.sku,
    price: item.price,
    quantity: num(row.quantity),
    discount: 0,
    stock: item.stock,
    unit: item.unit,
  }
}

function variantToItem(v: ProductVariant): Item {
  return {
    variant: v,
    name: v.product_name === v.name ? v.product_name : `${v.product_name} · ${v.name}`,
    sku: v.sku,
    barcode: v.barcode,
    price: num(v.price),
    stock: v.stock === null ? null : num(v.stock),
    stockState: v.stock_state ?? (v.stock === null ? null : num(v.stock) > 0 ? 'in' : 'out'),
    minStock: num(v.min_stock),
    unit: 'unit',
    category: v.category,
    image: v.image_urls[0] ?? '',
  }
}

function QtyBtn({ icon, onClick }: { icon: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="grid h-8 w-8 place-items-center rounded-full bg-slate-100 text-slate-600 transition hover:bg-brand-100 hover:text-brand-700 active:scale-95 dark:bg-white/10 dark:text-slate-200"
    >
      <Icon path={icon} className="h-4 w-4" />
    </button>
  )
}

function Row({ label, value, children, muted }: { label: string; value?: string; children?: React.ReactNode; muted?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className={cx('text-xs', muted ? 'text-slate-400' : 'text-slate-500')}>{label}</span>
      {children ?? (
        <span className={cx('text-sm', muted ? 'text-slate-500' : 'font-semibold text-slate-800 dark:text-slate-100')}>{value}</span>
      )}
    </div>
  )
}

function StockBadge({ item, showQty }: { item: Item; showQty: boolean }) {
  if (!showQty) {
    if (item.stockState === 'untracked') return <Badge tone="slate">Sans stock suivi</Badge>
    if (item.stockState === 'out') return <Badge tone="red">Rupture</Badge>
    if (item.stockState === 'in') return <Badge tone="green">En stock</Badge>
    return null
  }
  if (item.stock === null) return <Badge tone="slate">Sans stock suivi</Badge>
  if (item.stock === 0) return <Badge tone="red">Rupture</Badge>
  if (item.stock <= item.minStock) return <Badge tone="amber">Faible</Badge>
  return null
}

function QuickCustomerModal({ onClose, onCreated }: { onClose: () => void; onCreated: (customer: Customer) => void }) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  async function submit() {
    if (name.trim().length < 2) {
      setMessage('Saisissez le nom du client (2 caractères minimum).')
      return
    }
    setBusy(true)
    setMessage('')
    setFieldErrors({})
    try {
      const created = await customersApi.create({ name: name.trim(), phone: phone.trim() })
      onCreated(created)
    } catch (error) {
      if (error instanceof ApiError) {
        setFieldErrors(error.fieldErrors)
        setMessage(error.message)
      } else {
        setMessage('Création du client impossible.')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title="Nouveau client"
      width="max-w-md"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button onClick={() => void submit()} disabled={busy} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
            {busy ? 'Création…' : 'Créer et vendre'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Nom du client" required error={fieldErrors.name}>
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex. Mama Nzuzi"
            onKeyDown={(e) => e.key === 'Enter' && !busy && void submit()}
            data-enter-ignore
          />
        </Field>
        <Field label="Téléphone" error={fieldErrors.phone} hint="Facultatif — utile pour le suivi de crédit et les rappels.">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="+243 81 234 5678" />
        </Field>
        <p className="text-[11px] leading-relaxed text-slate-500">
          Le client est créé sur l’entreprise active puis affecté immédiatement à la vente en cours.
        </p>
        {message && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {message}
          </p>
        )}
      </div>
    </Modal>
  )
}

/**
 * La caisse du jour : ouvrir son tiroir le matin, le compter le soir.
 *
 * Un caissier qui n'a pas les droits du gérant ne choisit pas son fond — le serveur le reprend sur le
 * registre. Ce que l'écran affiche n'est donc qu'un reflet du montant qui sera réellement écrit, et
 * l'ouverture reste possible même si le gérant n'a rien réglé (caisse à zéro, mais boutique ouverte).
 */
function TillModal({
  mode,
  session,
  registers,
  mayChooseFund,
  onClose,
  onDone,
}: {
  mode: 'open' | 'close'
  session: CashSession | null
  registers: CashRegister[]
  mayChooseFund: boolean
  onClose: () => void
  onDone: (message: string) => void
}) {
  const [registerId, setRegisterId] = useState(registers.length === 1 ? String(registers[0].id) : '')
  const [fund, setFund] = useState('')
  const [counted, setCounted] = useState('')
  const [reason, setReason] = useState('')
  const picked = registers.find((r) => String(r.id) === registerId) ?? null
  const fixedFund = num(picked?.opening_float ?? '0')
  const submittedFund = num(fund)
  const opening = mayChooseFund && fund.trim() !== '' ? submittedFund : fixedFund
  const expected = num(session?.expected_fund ?? '0')
  const countedFund = num(counted)
  const gap = countedFund - expected
  const openInvalid = picked === null || !(opening >= 0) || (mayChooseFund && fund.trim() !== '' && !(submittedFund >= 0))
  const closeInvalid = counted.trim() === '' || !(countedFund >= 0) || (gap !== 0 && reason.trim() === '')

  const run = useMutation(async (open: boolean) => {
    if (open) {
      if (picked === null) throw new ApiError(0, 'validation_error', 'Choisissez le tiroir à ouvrir.')
      await cash.open({
        register: picked.id,
        ...(mayChooseFund && fund.trim() !== '' ? { opening_fund: opening.toFixed(2) } : {}),
      })
      return
    }
    if (session === null) throw new ApiError(0, 'validation_error', 'Aucune séance ouverte à clôturer.')
    await cash.close(session.id, { physical_fund: countedFund.toFixed(2), reason: reason.trim() })
  })

  return (
    <Modal
      open
      title={mode === 'open' ? 'Ouvrir la caisse du jour' : 'Compter et clôturer la caisse'}
      subtitle={
        mode === 'open'
          ? 'Le tiroir démarre avec le fond fixé par le gérant : vous pourrez encaisser immédiatement.'
          : `Fond attendu : ${money(expected)} — comptez les billets et pièces du tiroir.`
      }
      width="max-w-lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button
            variant={mode === 'open' ? 'success' : 'danger'}
            disabled={(mode === 'open' ? openInvalid : closeInvalid) || run.pending}
            onClick={() =>
              void run.run(mode === 'open').then((ok) => {
                if (!ok) return
                onDone(
                  mode === 'open'
                    ? `Caisse ${picked?.name ?? ''} ouverte avec un fond de ${money(opening)} — vous pouvez encaisser.`
                    : gap === 0
                      ? 'Caisse clôturée : comptage conforme au fond attendu.'
                      : `Caisse clôturée avec un écart de ${money(gap)} — le gérant le verra dans le journal.`,
                )
              })
            }
          >
            {run.pending ? 'Enregistrement…' : mode === 'open' ? 'Ouvrir la caisse' : 'Clôturer la caisse'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {mode === 'open' ? (
          <>
            {registers.length > 1 ? (
              <Field label="Tiroir" required hint="Un seul tiroir peut tourner à la fois sur ce poste.">
                <Select value={registerId} onChange={(e) => setRegisterId(e.target.value)}>
                  <option value="">— Choisir —</option>
                  {registers.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name} · {r.code}
                      {r.device_label ? ` (${r.device_label})` : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : picked ? (
              <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-700 dark:bg-white/5 dark:text-slate-200">
                Tiroir : {picked.name}
                {picked.device_label ? ` · ${picked.device_label}` : ''}
              </p>
            ) : (
              <p className="rounded-xl bg-amber-500/10 px-3 py-2.5 text-xs font-semibold text-amber-800 dark:text-amber-200">
                Aucun tiroir libre sur cette branche : le gérant doit d’abord clôturer la caisse en cours ou ajouter un tiroir.
              </p>
            )}
            {mayChooseFund ? (
              <Field
                label={`Fond initial (${CURRENCY})`}
                hint={`Le tiroir est réglé à ${money(fixedFund)} par le gérant ; en tant que gérant vous pouvez le modifier.`}
                error={fund.trim() !== '' && !(submittedFund >= 0) ? 'Le fond ne peut pas être négatif.' : undefined}
              >
                <Input value={fund} onChange={(e) => setFund(e.target.value)} inputMode="decimal" placeholder={String(fixedFund)} />
              </Field>
            ) : (
              <Field
                label="Fond de caisse"
                hint={
                  fixedFund > 0
                    ? 'Montant fixé sur le tiroir par le gérant : il n’est pas modifiable par un caissier.'
                    : 'Le gérant n’a pas encore réglé ce tiroir : la caisse s’ouvre à zéro, vous encaisserez quand même.'
                }
              >
                <Input value={money(fixedFund)} readOnly />
              </Field>
            )}
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Fond attendu" hint="Ventes espèces, monnaie rendue et dépenses déjà comptées.">
                <Input value={money(expected)} readOnly />
              </Field>
              <Field label={`Comptage du tiroir (${CURRENCY})`} required>
                <Input value={counted} onChange={(e) => setCounted(e.target.value)} inputMode="decimal" placeholder="Ex. 24800" />
              </Field>
            </div>
            {counted.trim() !== '' && (
              <p
                className={cx(
                  'rounded-xl px-3 py-2.5 text-xs font-bold tabular-nums',
                  gap === 0
                    ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-500/10 text-rose-800 dark:text-rose-200',
                )}
              >
                {gap === 0
                  ? 'Comptage conforme : aucun écart à justifier.'
                  : `Écart de ${money(gap)} entre le comptage et le fond attendu.`}
              </p>
            )}
            <Field
              label="Motif"
              required={gap !== 0}
              hint={
                gap === 0
                  ? 'Facultatif tant que le comptage est conforme.'
                  : 'Obligatoire : l’écart est enregistré à votre nom et revient au gérant.'
              }
            >
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. pièce de 500 tombée derrière le comptoir" />
            </Field>
          </>
        )}
        {run.error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{run.error}</p>}
      </div>
    </Modal>
  )
}

/** Ctrl+R sur un produit : le caissier note au comptoir que le produit est demandé mais en rupture. */
function RuptureModal({
  item,
  onClose,
  onSaved,
}: {
  item: Item
  onClose: () => void
  onSaved: (item: Item, quantity: string, note: string) => void
}) {
  const [quantity, setQuantity] = useState('1')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    if (busy) return
    const value = Number(quantity.replace(',', '.'))
    if (!Number.isFinite(value) || value <= 0) {
      setError('Indiquez une quantité positive (ex. 1, 2, 5).')
      return
    }
    setBusy(true)
    setError('')
    try {
      await purchases.createRuptureRequest({
        variant: item.variant.id,
        quantity: String(value),
        note: note.trim(),
      })
      onSaved(item, String(value), note.trim())
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Enregistrement de la rupture impossible.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title="Produit en rupture"
      subtitle={`${item.name} · ${item.sku}`}
      width="max-w-md"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button onClick={() => void save()} disabled={busy} icon={<Icon path={icons.check} className="h-4 w-4" />}>
            {busy ? 'Enregistrement…' : 'Marquer à la réquisition'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          Demandé au comptoir mais en rupture : la quantité rejoint la réquisition de la branche pour le prochain
          approvisionnement.
        </p>
        <Field label="Quantité demandée (à commander)" required>
          <Input
            autoFocus
            type="number"
            min={1}
            step="any"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void save()
              }
            }}
            data-enter-ignore
          />
        </Field>
        <Field label="Note (facultatif)" hint="Ex. « demandé pour un enfant », « revenir mercredi ».">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={255}
            placeholder="Demandé mais en rupture"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void save()
              }
            }}
          />
        </Field>
        <p className="text-[11px] text-slate-500">
          {item.stock !== null
            ? `Stock actuel : ${qty(item.stock)} ${unitShort(item.unit)}`
            : item.stockState === 'out'
              ? 'Stock : rupture'
              : item.stockState === 'in'
                ? 'Stock : disponible'
                : 'Stock non suivi'}{' '}
          · Entrée enregistre.
        </p>
        {error && (
          <p
            role="alert"
            className="border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
          >
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function PaymentModal({
  total,
  saleCurrency,
  onClose,
  onSubmit,
  onHold,
  onHeld,
  onProforma,
  pending,
  error,
  customerName,
  creditAvailable,
  customers,
  customerId,
  onCustomerChange,
  online,
}: {
  total: number
  saleCurrency: string
  onClose: () => void
  onSubmit: (parts: Part[]) => void
  onHold: () => Promise<PendingBasket>
  onHeld: (basket: PendingBasket) => void
  onProforma?: () => Promise<void>
  pending: boolean
  error: string | null
  customerName?: string
  creditAvailable: number
  customers: Customer[]
  customerId: number | 'none'
  onCustomerChange: (id: number | 'none') => void
  online: boolean
}) {
  const [parts, setParts] = useState<Part[]>([])
  const [method, setMethod] = useState<Method>('cash')
  const [received, setReceived] = useState(total)
  const [operator, setOperator] = useState('orange')
  const [phone, setPhone] = useState('')
  const [reference, setReference] = useState('')
  const [cardLast4, setCardLast4] = useState('')
  const [localError, setLocalError] = useState('')
  const [proformaBusy, setProformaBusy] = useState(false)
  const [holdStep, setHoldStep] = useState<'idle' | 'confirm' | 'done'>('idle')
  const [holdBusy, setHoldBusy] = useState(false)
  const [held, setHeld] = useState<PendingBasket | null>(null)
  const [holdError, setHoldError] = useState('')
  const [currencies, setCurrencies] = useState<{ code: string; symbol: string }[]>([])
  const [payCurrency, setPayCurrency] = useState(saleCurrency)
  const [changeCurrency, setChangeCurrency] = useState(saleCurrency)
  const [rate, setRate] = useState<number | null>(saleCurrency ? 1 : null)
  const [rateEffectiveAt, setRateEffectiveAt] = useState<string | null>(null)
  const [rateLoading, setRateLoading] = useState(false)

  // Devises actives proposées à la caisse : la devise du ticket reste toujours disponible.
  useEffect(() => {
    let alive = true
    platform
      .currencies()
      .then((rows) => {
        if (!alive) return
        const active = rows.filter((r) => r.is_active).map((r) => ({ code: r.code, symbol: r.symbol }))
        setCurrencies(active)
      })
      .catch(() => {
        if (alive) setCurrencies([])
      })
    return () => {
      alive = false
    }
  }, [])

  const currencyOptions = useMemo(() => {
    const map = new Map(currencies.map((c) => [c.code, c]))
    if (!map.has(saleCurrency)) map.set(saleCurrency, { code: saleCurrency, symbol: CURRENCY })
    return [...map.values()]
  }, [currencies, saleCurrency])

  // Le taux du jour est toujours lu sur le serveur (jamais calculé par le poste).
  useEffect(() => {
    if (payCurrency === saleCurrency) {
      setRate(1)
      setRateEffectiveAt(null)
      setRateLoading(false)
      return
    }
    let alive = true
    setRateLoading(true)
    setRate(null)
    platform
      .currentRate(payCurrency, saleCurrency)
      .then((info) => {
        if (!alive) return
        setRate(info.available && info.rate ? Number(info.rate) : null)
        setRateEffectiveAt(info.effective_at)
      })
      .catch(() => {
        if (alive) {
          setRate(null)
          setRateEffectiveAt(null)
        }
      })
      .finally(() => {
        if (alive) setRateLoading(false)
      })
    return () => {
      alive = false
    }
  }, [payCurrency, saleCurrency])

  useEffect(() => {
    if (payCurrency === saleCurrency) setChangeCurrency(saleCurrency)
    else if (changeCurrency !== saleCurrency && changeCurrency !== payCurrency) setChangeCurrency(saleCurrency)
  }, [payCurrency, saleCurrency, changeCurrency])

  async function makeProforma() {
    if (!onProforma || proformaBusy) return
    setProformaBusy(true)
    setLocalError('')
    try {
      await onProforma()
    } catch (cause) {
      setLocalError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Création du proforma impossible.',
      )
    } finally {
      setProformaBusy(false)
    }
  }

  async function parkInvoice() {
    setHoldBusy(true)
    setHoldError('')
    try {
      const basket = await onHold()
      setHeld(basket)
      setHoldStep('done')
    } catch (cause) {
      setHoldError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Mise en attente impossible.',
      )
      setHoldStep('idle')
    } finally {
      setHoldBusy(false)
    }
  }

  // Hors connexion, le terminal ne peut confirmer ni un Mobile Money, ni une carte, ni un virement,
  // ni imputer le plafond de crédit d'un client : seules les espèces encaissées sont certaines.
  useEffect(() => {
    if (!online) setMethod('cash')
  }, [online])

  const paid = parts.reduce((s, p) => s + p.amountInSale, 0)
  const remaining = Math.max(0, total - paid)
  const cashForeign = method === 'cash' && payCurrency !== saleCurrency
  const effectiveRate = cashForeign ? rate ?? 0 : 1
  const change = method === 'cash' ? Math.max(0, received * effectiveRate - remaining) : 0
  const changeForeignAmount = changeCurrency !== saleCurrency && effectiveRate > 0 ? change / effectiveRate : 0
  const shown = localError || error || ''

  function addPart(cashGiven?: number) {
    if (remaining <= 0) return
    if (!online && method !== 'cash') {
      setLocalError('Hors connexion, la caisse n’enregistre que des espèces : le paiement reste à confirmer.')
      return
    }
    const given = method === 'cash' ? (cashGiven ?? received) : 0
    if (cashForeign) {
      if (rateLoading) {
        setLocalError('Lecture du taux du jour en cours…')
        return
      }
      if (!effectiveRate || effectiveRate <= 0) {
        setLocalError(
          `Aucun taux du jour ${payCurrency} → ${saleCurrency}. Le gérant doit le saisir dans Paramètres → Devises.`,
        )
        return
      }
      if (given <= 0) {
        setLocalError(`Saisissez le montant reçu en ${payCurrency}.`)
        return
      }
      if (given * effectiveRate + 0.01 < remaining) {
        setLocalError(
          `Montant reçu (${given.toLocaleString('fr-FR')} ${payCurrency}) insuffisant pour le reste dû (${money(remaining)}).`,
        )
        return
      }
    } else if (method === 'cash' && given + 0.001 < remaining) {
      setLocalError(`Montant reçu (${money(given)}) inférieur au reste dû (${money(remaining)}).`)
      return
    }
    if (method === 'mobile_money' && reference.trim().length < 4) {
      setLocalError('Le Mobile Money exige la référence de la transaction (4 caractères minimum).')
      return
    }
    if (method === 'card' && cardLast4.length !== 4) {
      setLocalError('Saisissez les 4 derniers chiffres de la carte.')
      return
    }
    if (method === 'credit' && !customerName) {
      setLocalError('Sélectionnez un client pour une vente à crédit.')
      return
    }
    const part: Part = {
      id: parts.length + 1,
      method,
      amount: cashForeign ? given : remaining,
      amountInSale: cashForeign ? Math.min(given * effectiveRate, remaining) : remaining,
      tendered: method === 'cash' ? given : undefined,
      currency: cashForeign ? payCurrency : undefined,
      change_currency: cashForeign ? changeCurrency : undefined,
      exchange_rate: cashForeign ? effectiveRate : undefined,
      operator: method === 'mobile_money' ? operator : undefined,
      reference: method === 'mobile_money' || method === 'bank' ? reference.trim() : undefined,
      card_last4: method === 'card' ? cardLast4 : undefined,
    }
    setParts((prev) => [...prev, part])
    setLocalError('')
  }

  function confirm() {
    if (remaining > 0.01) return setLocalError(`Il manque ${money(remaining)} pour solder la vente.`)
    if (parts.some((p) => p.method === 'credit') && total > creditAvailable + 0.01)
      return setLocalError(`Plafond de crédit probablement dépassé (disponible : ${money(creditAvailable)}).`)
    setLocalError('')
    onSubmit(parts)
  }

  /** « Entrée » = passe-espèces : la première encaisse le reste dû, la seconde valide la vente.
      Le caissier n'a donc plus à viser « Montant exact » ni le bouton Valider. */
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Enter' || pending || holdStep !== 'idle') return
      const target = event.target as HTMLElement | null
      // Un bouton ou une liste déroulante focalisés gardent leur action naturelle (Tab + Entrée).
      if (target && (target.tagName === 'SELECT' || target.closest('button'))) return
      event.preventDefault()
      if (remaining > 0) {
        if (method === 'cash' && cashForeign && effectiveRate > 0) {
          const exact = Math.ceil((remaining / effectiveRate) * 100) / 100
          const given = Math.max(received, exact)
          setReceived(given)
          addPart(given)
          return
        }
        const given = method === 'cash' ? Math.max(received, remaining) : received
        if (method === 'cash') setReceived(given)
        addPart(given)
        return
      }
      confirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  return (
    <Modal
      open
      title="Encaissement"
      width="max-w-2xl"
      onClose={onClose}
      footer={
        holdStep === 'done' && held ? (
          <Button onClick={() => onHeld(held)} icon={<Icon path={icons.check} className="h-5 w-5" />}>
            OK
          </Button>
        ) : (
          <div className="flex w-full flex-wrap items-center gap-2">
            <div className="mr-auto flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setLocalError('')
                  setHoldError('')
                  setHoldStep('confirm')
                }}
                disabled={pending || holdBusy || proformaBusy}
                icon={<Icon path={icons.clock} className="h-3.5 w-3.5" />}
              >
                Mettre en attente
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void makeProforma()}
                disabled={pending || holdBusy || proformaBusy || !onProforma}
                title={
                  onProforma
                    ? 'Transformer ce panier en facture proforma numérotée et imprimable'
                    : 'Proforma indisponible pour ce panier'
                }
                icon={<Icon path={icons.receipt} className="h-3.5 w-3.5" />}
              >
                {proformaBusy ? 'Proforma…' : 'Proforma'}
              </Button>
            </div>
            <Button variant="ghost" onClick={onClose} disabled={pending || holdBusy}>
              Annuler
            </Button>
            <Button
              variant="success"
              size="lg"
              onClick={confirm}
              disabled={pending || holdBusy || !parts.length}
              icon={<Icon path={icons.check} className="h-5 w-5" />}
            >
              {pending ? 'Enregistrement…' : 'Valider la vente'}
            </Button>
          </div>
        )
      }
    >
      {holdStep === 'confirm' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 dark:border-amber-500/30 dark:bg-amber-500/10">
          <p className="text-sm font-bold text-amber-900 dark:text-amber-100">Voulez-vous mettre cette facture en attente ?</p>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setHoldStep('idle')} disabled={holdBusy}>
              Non
            </Button>
            <Button size="sm" onClick={() => void parkInvoice()} disabled={holdBusy}>
              {holdBusy ? 'Mise en attente…' : 'Oui'}
            </Button>
          </div>
        </div>
      )}
      {holdError && (
        <p className="shake mb-4 border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
          {holdError}
        </p>
      )}
      <div className="grid gap-5 sm:grid-cols-[1fr_240px]">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {METHODS.map((m) => {
              const locked = !online && m.key !== 'cash'
              return (
              <button
                key={m.key}
                onClick={() => {
                  if (locked) {
                    setLocalError(`${m.label} demande le réseau : encaissez en espèces ou attendez la connexion.`)
                    return
                  }
                  setMethod(m.key)
                  setLocalError('')
                }}
                aria-disabled={locked}
                title={locked ? 'Paiement impossible hors connexion' : m.label}
                className={cx(
                  'touch-btn flex flex-col items-center gap-1 rounded-2xl border text-xs',
                  method === m.key
                    ? 'border-brand-500 bg-brand-50 text-brand-800 dark:bg-brand-500/15 dark:text-brand-200'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-brand-300 dark:border-white/10 dark:bg-white/5 dark:text-slate-300',
                  locked && 'opacity-40 saturate-0 hover:border-slate-200 dark:hover:border-white/10',
                )}
              >
                <Icon path={m.icon} className="h-5 w-5" />
                {m.label}
              </button>
              )
            })}
          </div>

          {!online && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
              Poste hors connexion : seuls les espèces sont acceptés. La vente sera enregistrée à la date
              réelle du ticket et rattachée à la caisse de ce jour-là.
            </p>
          )}

          {method === 'cash' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
              {currencyOptions.length > 1 && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Devise remise" hint={`Ticket libellé en ${saleCurrency}`}>
                    <Select
                      value={payCurrency}
                      onChange={(e) => {
                        setPayCurrency(e.target.value)
                        setChangeCurrency(saleCurrency)
                        setReceived(e.target.value === saleCurrency ? remaining : 0)
                        setLocalError('')
                      }}
                      className="h-10 w-full"
                    >
                      {currencyOptions.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.code} ({c.symbol})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {payCurrency !== saleCurrency && (
                    <Field label="Monnaie rendue en" hint="Monnaie mixte USD / CDF autorisée">
                      <Select
                        value={changeCurrency}
                        onChange={(e) => setChangeCurrency(e.target.value)}
                        className="h-10 w-full"
                      >
                        <option value={saleCurrency}>{saleCurrency}</option>
                        <option value={payCurrency}>{payCurrency}</option>
                      </Select>
                    </Field>
                  )}
                </div>
              )}
              {cashForeign && (
                <p
                  className={cx(
                    'rounded-xl px-3 py-2 text-xs font-semibold',
                    !rateLoading && effectiveRate <= 0
                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                      : 'bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-200',
                  )}
                >
                  {rateLoading
                    ? 'Lecture du taux du jour…'
                    : effectiveRate > 0
                      ? `Taux du jour : 1 ${payCurrency} = ${effectiveRate.toLocaleString('fr-FR', { maximumFractionDigits: 6 })} ${saleCurrency}${
                          rateEffectiveAt ? ` (du ${rateEffectiveAt})` : ''
                        } · Reste dû ≈ ${(remaining / effectiveRate).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${payCurrency}`
                      : `Aucun taux du jour ${payCurrency} → ${saleCurrency}. Saisissez-le dans Paramètres → Devises.`}
                </p>
              )}
              <Field label={`Montant reçu${cashForeign ? ` (${payCurrency})` : ''}`} required>
                <Input
                  type="number"
                  step="any"
                  min="0"
                  value={received}
                  onChange={(e) => setReceived(Number(e.target.value))}
                  className="text-lg font-bold"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                {(cashForeign ? [1, 5, 10, 20, 50, 100] : [1000, 5000, 10000, 20000, 50000]).map((v) => (
                  <button
                    key={v}
                    onClick={() => setReceived((r) => r + v)}
                    className="rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:ring-brand-400 dark:bg-white/10 dark:text-slate-200 dark:ring-white/10"
                  >
                    +{v.toLocaleString('fr-FR')}
                  </button>
                ))}
                <button
                  onClick={() =>
                    setReceived(
                      cashForeign && effectiveRate > 0
                        ? Math.ceil((remaining / effectiveRate) * 100) / 100
                        : remaining,
                    )
                  }
                  className="rounded-xl bg-brand-600 px-3 py-2 text-xs font-bold text-white"
                >
                  Montant exact
                </button>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Monnaie à rendre :{' '}
                <span className="font-extrabold text-emerald-600">{money(change)}</span>
                {cashForeign && changeCurrency !== saleCurrency && change > 0 && effectiveRate > 0 && (
                  <>
                    {' '}
                    soit{' '}
                    <span className="font-extrabold text-emerald-600">
                      {changeForeignAmount.toLocaleString('fr-FR', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}{' '}
                      {changeCurrency}
                    </span>
                  </>
                )}
              </p>
            </div>
          )}

          {method === 'mobile_money' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
              <div>
                <p className="mb-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Opérateur <span className="text-rose-600">*</span>
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {OPERATORS.map((op) => (
                    <button
                      key={op.key}
                      type="button"
                      onClick={() => {
                        setOperator(op.key)
                        setLocalError('')
                      }}
                      aria-pressed={operator === op.key}
                      className={cx(
                        'h-10 border px-2 text-xs font-semibold transition',
                        operator === op.key
                          ? 'border-teal-700 bg-teal-800 text-white'
                          : 'border-slate-200 bg-white text-slate-600 hover:border-teal-400 dark:border-white/10 dark:bg-white/5 dark:text-slate-300',
                      )}
                    >
                      {op.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Référence de la transaction" required hint="Le numéro renvoyé par l’opérateur, à recopier ici.">
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="OM-2026-88421093" />
                </Field>
                <Field label="Numéro du client">
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="07 88 41 20 09" />
                </Field>
              </div>
            </div>
          )}

          {method === 'card' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
              <p className="text-xs text-slate-500">Terminal Visa / Voucher — PIN saisi sur le TPE.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="4 derniers chiffres" required>
                  <Input
                    value={cardLast4}
                    onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    inputMode="numeric"
                    placeholder="4242"
                  />
                </Field>
                <Field label="Référence TPE">
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="TPE-000123" />
                </Field>
              </div>
            </div>
          )}

          {method === 'bank' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
              <Field label="Référence du virement" required>
                <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="VIR-2026-0007" />
              </Field>
              <p className="text-xs text-slate-500">Le rapprochement bancaire se fait depuis les rapports.</p>
            </div>
          )}

          {method === 'credit' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                {customerName ? `Crédit — ${customerName}` : 'Aucun client sélectionné'}
              </p>
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Crédit disponible</span>
                <span className="font-bold text-slate-700 dark:text-slate-200">{money(creditAvailable)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                <div
                  className="h-full rounded-full bg-brand-500"
                  style={{ width: `${Math.min(100, (total / Math.max(1, creditAvailable)) * 100)}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-500">
                Le plafond et l’encours sont vérifiés à l’encaissement : la vente est refusée s’ils sont dépassés.
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Button
              size="lg"
              variant="primary"
              className="w-full"
              onClick={() => addPart()}
              disabled={remaining <= 0}
              icon={<Icon path={icons.plus} className="h-5 w-5" />}
            >
              Ajouter ce paiement
            </Button>
            <p className="text-[11px] text-slate-500">Paiement mixte autorisé — cumulez espèces, Mobile Money et carte.</p>
            <p className="text-[11px] font-semibold text-brand-700 dark:text-brand-200">
              Touche Entrée : encaisse le reste dû en espèces, puis une seconde Entrée valide la vente.
            </p>
          </div>

          {parts.length > 0 && (
            <ul className="space-y-1.5">
              {parts.map((p) => (
                <li key={p.id} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-white/10">
                  <Badge tone="blue">
                    {labelOf(p.method)}
                    {p.operator ? ` · ${operatorLabel(p.operator)}` : ''}
                  </Badge>
                  {p.reference && <span className="text-[11px] text-slate-400">{p.reference}</span>}
                  <span className="ml-auto text-right font-bold text-slate-800 dark:text-slate-100">
                    {p.currency && p.currency !== saleCurrency ? (
                      <>
                        <span className="block">
                          {p.amount.toLocaleString('fr-FR')} {p.currency}
                        </span>
                        <span className="block text-[10px] font-semibold text-slate-500">
                          ≈ {money(p.amountInSale)}
                        </span>
                      </>
                    ) : (
                      money(p.amount)
                    )}
                  </span>
                  <button
                    onClick={() => setParts((prev) => prev.filter((x) => x.id !== p.id))}
                    className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600 dark:hover:bg-white/10"
                  >
                    <Icon path={icons.trash} className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {shown && (
            <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {shown}
            </p>
          )}
        </div>

        <div className="space-y-2 rounded-2xl border border-slate-200 p-4 dark:border-white/10">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Récapitulatif</p>
          <p className="text-2xl font-extrabold text-slate-900 dark:text-white">{money(total)}</p>
          <p className="text-xs text-slate-500">
            {remaining > 0 ? `Reste à payer ${money(remaining)}` : 'Entièrement soldé'} · encaissé {money(paid)}
          </p>
          <div className="border-t border-dashed border-slate-200 pt-3 dark:border-white/10">
            <label
              htmlFor="pos-pay-customer"
              className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400"
            >
              Client
            </label>
            <Select
              id="pos-pay-customer"
              value={customerId}
              onChange={(e) => onCustomerChange(e.target.value === 'none' ? 'none' : Number(e.target.value))}
              className="h-9 w-full py-1 text-xs"
            >
              <option value="none">Client de passage</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {num(c.credit_balance) > 0 ? `dette ${moneyOf(c.credit_balance)}` : 'sans dette'}
                </option>
              ))}
            </Select>
            {customerName && (
              <p className="mt-1 text-[10px] text-slate-500">
                {customerName} · crédit disponible {money(creditAvailable)}
              </p>
            )}
          </div>
          <div className="mt-3 space-y-1.5 border-t border-dashed border-slate-200 pt-3 text-xs dark:border-white/10">
            {parts.length === 0 && (
              <div className="flex justify-between">
                <span className="text-slate-500">À encaisser</span>
                <span className="font-semibold">{money(total)}</span>
              </div>
            )}
            {parts.map((p) => (
              <div key={p.id} className="flex justify-between">
                <span className="text-slate-500">
                  {labelOf(p.method)}
                  {p.operator ? ` · ${operatorLabel(p.operator)}` : ''}
                </span>
                <span className="font-semibold">
                  {p.currency && p.currency !== saleCurrency ? `${p.amount.toLocaleString('fr-FR')} ${p.currency}` : money(p.amountInSale)}
                </span>
              </div>
            ))}
          </div>
          <div className="flex justify-between">
            <span>Reste dû</span>
            <span className="font-semibold">{money(remaining)}</span>
          </div>
          <p className="text-[10px] text-slate-400">Devise du ticket : {saleCurrency}</p>
          <p className="pt-2 text-[11px] leading-relaxed text-slate-400">
            Tout est enregistré d’un seul coup : stock retiré, ticket numéroté, trace conservée. Si l’un échoue, la vente n’est pas passée.
          </p>
        </div>
      </div>
    </Modal>
  )
}

function HoldModal({
  open,
  onClose,
  baskets,
  current,
  items,
  canPark,
  parkedId,
  onTake,
  onPark,
  onDrop,
}: {
  open: boolean
  onClose: () => void
  baskets: PendingBasket[]
  current: { lines: { variant: number; quantity: string }[]; customer: number | null }
  items: Item[]
  canPark: boolean
  parkedId: number | null
  onTake: (basket: PendingBasket) => void
  onPark: () => void
  onDrop: () => void
}) {
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [confirmId, setConfirmId] = useState<number | null>(null)

  async function park() {
    if (!current.lines.length) return setMessage('Le panier actuel est vide.')
    setBusy(true)
    setMessage('')
    try {
      if (parkedId) {
        await sales.updateBasket(parkedId, {
          lines: current.lines,
          customer: current.customer,
          notes: label.trim() || undefined,
        })
      } else {
        await sales.createBasket({
          label: label.trim() || undefined,
          lines: current.lines,
          customer: current.customer,
        })
      }
      setLabel('')
      setConfirmId(null)
      onPark()
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Mise en attente impossible.')
    } finally {
      setBusy(false)
    }
  }

  async function drop(basket: PendingBasket) {
    setBusy(true)
    setMessage('')
    try {
      await sales.dropBasket(basket.id)
      setConfirmId(null)
      onDrop()
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Suppression impossible.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} title="Factures en attente" width="max-w-2xl" onClose={onClose}>
      <div className="space-y-3">
        {current.lines.length > 0 && (
          <div className="border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/5">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
              {parkedId ? 'Mettre à jour la facture en attente' : 'Mettre le panier en attente'}
            </p>
            <div className="mt-2 flex gap-2">
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Repère facultatif (ex. Client file 3)"
              />
              <Button onClick={() => void park()} disabled={busy || !canPark}>
                {parkedId ? 'Mettre à jour' : 'Mettre en attente'}
              </Button>
            </div>
          </div>
        )}
        {!canPark && (
          <p className="text-[11px] text-slate-500">La mise en attente demande la permission « sale.create ».</p>
        )}

        {baskets.length === 0 ? (
          <Empty title="Aucune facture en attente" hint="Les factures mises en attente sur la branche réapparaissent ici." />
        ) : (
          <ul className="space-y-2">
            {baskets.map((b) => {
              const missing = b.lines.some((row) => !items.some((i) => i.variant.id === row.variant))
              return (
                <li key={b.id} className="border border-slate-200 px-3 py-2.5 dark:border-white/10">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                        <span className="font-mono text-xs text-teal-700 dark:text-teal-300">{b.number || b.label}</span>
                        <span className="truncate text-xs font-semibold text-slate-500">
                          {b.customer_name || b.label}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {plural(b.lines.length, 'ligne')} · {moneyOf(b.total_preview)} · {dateTimeLabel(b.created_at)}
                        {b.held_by_name ? ` · ${b.held_by_name}` : ''}
                      </p>
                      {missing && (
                        <p className="text-[10px] font-semibold text-amber-600">Certaines lignes ne sont plus vendables.</p>
                      )}
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Icon path={icons.edit} className="h-3.5 w-3.5" />}
                        onClick={() => onTake(b)}
                        disabled={busy}
                        title="Reprendre dans le panier pour modifier ou encaisser"
                      >
                        Modifier
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmId(b.id)}
                        disabled={busy}
                        title="Supprimer cette facture en attente"
                      >
                        <Icon path={icons.trash} className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  {confirmId === b.id && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-white/10">
                      <span className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                        Supprimer la facture {b.number || b.label} ?
                      </span>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setConfirmId(null)} disabled={busy}>
                          Non
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => void drop(b)} disabled={busy}>
                          Oui, supprimer
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {message && (
          <p className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
            {message}
          </p>
        )}
      </div>
    </Modal>
  )
}

function ProformaModal({
  open,
  onClose,
  proformas,
  current,
  customerName,
  canCreate,
  onRefresh,
  onLoaded,
}: {
  open: boolean
  onClose: () => void
  proformas: Proforma[]
  current: { lines: { variant: number; quantity: string }[]; customer: number | null; total: number; count: number }
  customerName?: string
  canCreate: boolean
  onRefresh: () => void
  onLoaded: (entry: Proforma) => void
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [printing, setPrinting] = useState<ProformaDoc | null>(null)
  const [confirmId, setConfirmId] = useState<number | null>(null)

  async function establish() {
    if (!current.lines.length) return
    setBusy(true)
    setMessage('')
    try {
      const created = await sales.createProforma({ lines: current.lines, customer: current.customer })
      setPrinting(created.document)
      onRefresh()
    } catch (error) {
      setMessage(error instanceof ApiError ? error.details?.[0]?.message || error.message : 'Création du proforma impossible.')
    } finally {
      setBusy(false)
    }
  }

  async function cancel(entry: Proforma) {
    setBusy(true)
    setMessage('')
    try {
      await sales.dropProforma(entry.id)
      setConfirmId(null)
      onRefresh()
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Annulation impossible.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Modal open={open} title="Proformas" width="max-w-3xl" onClose={onClose}>
        <div className="space-y-4">
          <div className="border border-slate-200 bg-slate-50 px-4 py-3 dark:border-white/10 dark:bg-white/5">
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Établir un proforma depuis le panier</p>
            <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">
              {current.count ? `${plural(current.count, 'ligne')} · ${money(current.total)}` : 'Le panier est vide.'}
              {customerName ? ` · ${customerName}` : ' · Client de passage'}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Le proforma est numéroté et imprimable. Chargé à la caisse, il se convertit en facture au moment de
              l’encaissement.
            </p>
            <Button className="mt-3" onClick={() => void establish()} disabled={!canCreate || busy}>
              {busy ? 'Enregistrement…' : 'Enregistrer le proforma'}
            </Button>
          </div>

          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">
              Proformas en cours ({proformas.length})
            </p>
            {proformas.length === 0 ? (
              <Empty title="Aucun proforma en cours" hint="Les proformas établis depuis la caisse apparaissent ici." />
            ) : (
              <ul className="space-y-2">
                {proformas.map((entry) => (
                  <li key={entry.id} className="border border-slate-200 px-3 py-2.5 dark:border-white/10">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                          <span className="font-mono text-xs text-teal-700 dark:text-teal-300">{entry.number}</span>
                          <span className="truncate text-xs font-semibold text-slate-500">
                            {entry.customer_name || 'Client de passage'}
                          </span>
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {plural(entry.lines.length, 'ligne')} · {moneyOf(entry.total)} · {dateTimeLabel(entry.created_at)}
                          {entry.created_by_name ? ` · ${entry.created_by_name}` : ''}
                        </p>
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<Icon path={icons.edit} className="h-3.5 w-3.5" />}
                          onClick={() => onLoaded(entry)}
                          disabled={busy}
                          title="Charger dans le panier pour convertir en facture"
                        >
                          Charger
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          icon={<Icon path={icons.print} className="h-3.5 w-3.5" />}
                          onClick={() => setPrinting(entry.document)}
                          disabled={busy}
                        >
                          Imprimer
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmId(entry.id)}
                          disabled={busy}
                          title="Annuler ce proforma"
                        >
                          <Icon path={icons.trash} className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    {confirmId === entry.id && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 dark:border-white/10">
                        <span className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                          Annuler le proforma {entry.number} ?
                        </span>
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setConfirmId(null)} disabled={busy}>
                            Non
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => void cancel(entry)} disabled={busy}>
                            Oui, annuler
                          </Button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {message && (
            <p className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
              {message}
            </p>
          )}
        </div>
      </Modal>

      {printing && (
        <InvoicePrintOverlay intro="Proforma — aperçu avant impression." onClose={() => setPrinting(null)}>
          <ProformaDocument doc={printing} />
        </InvoicePrintOverlay>
      )}
    </>
  )
}

function ProformaDocument({ doc }: { doc: ProformaDoc }) {
  const headOffice = [doc.company_address, doc.company_city].filter(Boolean).join(', ')
  const place = [doc.branch_address, doc.branch_city].filter(Boolean).join(', ')
  return (
    <div className="mx-auto w-full max-w-[760px] bg-white px-10 py-9 text-slate-800 print:max-w-none print:p-0">
      <div className="flex items-start justify-between gap-8">
        <CompanyIdentity
          company={doc.company}
          legalName={doc.company_legal_name}
          addressLine={headOffice}
          contactLine={[doc.company_phone && `Tél. ${doc.company_phone}`, doc.company_email].filter(Boolean).join(' · ')}
          taxId={doc.company_tax_id}
          logo={doc.company_logo}
          accent="teal"
        />
        <div className="shrink-0 text-right">
          <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-slate-400">Facture proforma</p>
          <p className="mt-1 font-mono text-[15px] font-semibold text-slate-900">{doc.number}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            {new Date(doc.date).toLocaleString('fr-FR', {
              day: '2-digit',
              month: 'long',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              timeZone: doc.timezone ?? undefined,
            })}
          </p>
          <p className="mt-2 inline-block border border-teal-700/40 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-teal-800">
            {doc.status === 'converted' ? `Converti en facture ${doc.sale_number}` : 'En cours de validité'}
          </p>
        </div>
      </div>

      <div className="mt-6 border-t-2 border-teal-800" />

      <div className="mt-5 grid grid-cols-3 gap-8 text-[11px] leading-5">
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Établissement</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">{doc.branch}</p>
          {doc.branch_code && <p className="text-slate-500">Code {doc.branch_code}</p>}
          {place && <p className="text-slate-500">{place}</p>}
          {doc.branch_phone && <p className="text-slate-500">Tél. {doc.branch_phone}</p>}
        </div>
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Client</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">{doc.customer || 'Client de passage'}</p>
        </div>
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Établi par</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">{doc.prepared_by || '—'}</p>
        </div>
      </div>

      <div className="mt-6">
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr className="bg-teal-800 text-[9px] font-semibold uppercase tracking-[0.1em] text-teal-50">
              <th className="px-2 py-1.5 text-left">Désignation</th>
              <th className="w-24 px-2 py-1.5 text-left">Code</th>
              <th className="w-16 px-2 py-1.5 text-right">Qté</th>
              <th className="w-28 px-2 py-1.5 text-right">Prix unitaire</th>
              <th className="w-28 px-2 py-1.5 text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((line, index) => (
              <tr key={`${line.variant}-${index}`} className="border-b border-slate-200">
                <td className="px-2 py-1.5 font-semibold text-slate-800">{line.name}</td>
                <td className="px-2 py-1.5 font-mono text-[10px] text-slate-500">{line.sku}</td>
                <td className="px-2 py-1.5 text-right font-mono">{qtyOf(line.quantity)}</td>
                <td className="px-2 py-1.5 text-right font-mono">{moneyOf(line.unit_price)}</td>
                <td className="px-2 py-1.5 text-right font-mono font-semibold text-slate-900">{moneyOf(line.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-6 flex justify-end">
        <div className="w-full max-w-[280px] border-t-2 border-teal-800 pt-3">
          <div className="flex items-baseline justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Total proforma</span>
            <span className="font-mono text-[20px] font-bold text-slate-900">{moneyOf(doc.total)}</span>
          </div>
        </div>
      </div>

      {doc.notes && <p className="mt-4 text-[11px] text-slate-600">Note : {doc.notes}</p>}

      <p className="mt-5 text-[10px] leading-relaxed text-slate-500">
        Ce document est un proforma : il ne constitue pas une facture et ne vaut pas preuve de paiement. Il sera converti
        en facture au moment de l’encaissement, dans la limite des stocks disponibles.
      </p>

      <div className="mt-10 grid grid-cols-2 gap-10 text-[10px] text-slate-500">
        <div>
          <p className="border-t border-slate-400 pt-1">Bon pour accord — le client</p>
        </div>
        <div>
          <p className="border-t border-slate-400 pt-1">Cachet et signature — {doc.branch}</p>
        </div>
      </div>
    </div>
  )
}

function DiscountModal({
  open,
  lines,
  ceiling,
  online,
  approval,
  onClose,
  onApply,
  onApproved,
}: {
  open: boolean
  lines: CartLine[]
  ceiling: number
  online: boolean
  approval: DiscountApproval | null
  onClose: () => void
  onApply: (lines: CartLine[]) => void
  onApproved: (approval: DiscountApproval) => void
}) {
  const [draft, setDraft] = useState<Record<number, string>>({})
  const [pin, setPin] = useState('')

  const rows = lines.map((l) => {
    const gross = l.price * l.quantity
    const value = num(draft[l.variantId] ?? String(l.discount))
    return { ...l, discount: Number.isFinite(value) ? Math.max(0, Math.min(gross, value)) : 0 }
  })
  const ticketGross = rows.reduce((s, l) => s + l.price * l.quantity, 0)
  const ticketDiscount = rows.reduce((s, l) => s + l.discount, 0)
  const worstLine = rows.reduce(
    (s, l) => Math.max(s, l.price * l.quantity > 0 ? (l.discount / (l.price * l.quantity)) * 100 : 0),
    0,
  )
  const needed = Math.ceil(Math.max(worstLine, ticketGross > 0 ? (ticketDiscount / ticketGross) * 100 : 0) * 100) / 100
  const needsApproval = ticketDiscount > 0 && needed > ceiling
  const covers =
    !needsApproval ||
    Boolean(
      approval &&
        num(approval.percent) + 1e-9 >= needed &&
        num(approval.amount) + 1e-9 >= ticketDiscount &&
        new Date(approval.expires_at).getTime() > Date.now(),
    )

  const approve = useMutation(async () => {
    const granted = await sales.requestApproval({ pin, percent: needed.toFixed(2), amount: ticketDiscount.toFixed(2) })
    setPin('')
    onApproved(granted)
  })

  return (
    <Modal
      open={open}
      title="Remise par ligne"
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button onClick={() => onApply(rows)} disabled={!covers} title={covers ? undefined : 'Accord du gérant requis'}>
            Appliquer
          </Button>
        </>
      }
    >
      <div className="space-y-2.5">
        <p className="text-xs text-slate-500">
          Indiquez le montant à retirer sur chaque ligne. La remise est enregistrée avec votre nom, la date et l’heure.
        </p>
        {rows.map((l) => {
          const gross = l.price * l.quantity
          const net = gross - l.discount
          return (
            <div key={l.variantId} className="rounded-2xl border border-slate-200 px-3 py-2.5 dark:border-white/10">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-700 dark:text-slate-200">{l.name}</p>
                  <p className="mt-1 text-[11px] tabular-nums text-slate-500">
                    {l.quantity > 1 ? `${qty(l.quantity)} × ${money(l.price)} · ` : 'Total de la ligne : '}
                    <span className="font-semibold text-slate-600 dark:text-slate-300">{money(gross)}</span>
                  </p>
                </div>
                <label className="shrink-0">
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Remise ({CURRENCY})
                  </span>
                  <div className="w-32">
                    <Input
                      type="number"
                      min={0}
                      max={gross}
                      step={50}
                      value={draft[l.variantId] ?? String(l.discount)}
                      onChange={(e) => setDraft((prev) => ({ ...prev, [l.variantId]: e.target.value }))}
                      className="text-right"
                    />
                  </div>
                </label>
              </div>
              {l.discount > 0 && (
                <p className="mt-2 border-t border-dashed border-slate-200 pt-2 text-xs dark:border-white/10">
                  <span className="text-slate-500">Le client paie </span>
                  <span className="font-bold tabular-nums text-emerald-700 dark:text-emerald-300">{money(net)}</span>
                </p>
              )}
            </div>
          )
        })}

        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-2xl bg-slate-50 px-3 py-2.5 text-xs dark:bg-white/5">
          <span className="font-semibold text-slate-600 dark:text-slate-300">Remise sur le ticket</span>
          <span className="tabular-nums text-slate-700 dark:text-slate-200">
            −{money(ticketDiscount)}
            <span className="ml-2 font-normal text-slate-500">soit {needed.toFixed(2)} % du total</span>
          </span>
        </div>
        <p className="text-[11px] text-slate-500">
          Sans l’accord du gérant, vous pouvez retirer jusqu’à {ceiling.toFixed(2)} % sur une ligne.
        </p>

        {needsApproval &&
          (covers ? (
            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">
              Accord du gérant acquis : {approval?.approver_name} a validé jusqu’à {num(approval?.percent).toFixed(2)} % et{' '}
              {money(approval ? num(approval.amount) : 0)} — l’accord expire à{' '}
              {new Date(approval?.expires_at ?? '').toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} et ne sert
              qu’une fois.
            </p>
          ) : online ? (
            <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-400/30 dark:bg-amber-500/10">
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                Remise au-dessus du seuil : le code du gérant est requis. L’accord ne vaut que pour{' '}
                {needed.toFixed(2)} % et {money(ticketDiscount)}, dans ce magasin, pendant 10 minutes et pour un seul ticket.
              </p>
              <div className="flex gap-2">
                <div className="w-52">
                  <Input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={8}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    onKeyDown={(e) => e.key === 'Enter' && !approve.pending && pin.length >= 4 && void approve.run({})}
                    placeholder="Code du gérant (4 à 8 chiffres)"
                    data-enter-ignore
                  />
                </div>
                <Button size="sm" className="shrink-0" disabled={approve.pending || pin.length < 4} onClick={() => void approve.run({})}>
                  {approve.pending ? 'Vérification…' : 'Obtenir l’accord'}
                </Button>
              </div>
              {approve.error && (
                <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                  {approve.error}
                </p>
              )}
            </div>
          ) : (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              Hors connexion : le code du gérant ne peut pas être vérifié. Réduisez la remise sous {ceiling.toFixed(2)} % ou encaissez
              cette vente quand la liaison revient.
            </p>
          ))}
      </div>
    </Modal>
  )
}

function ScanModal({
  open,
  onClose,
  onFound,
}: {
  open: boolean
  onClose: () => void
  onFound: (item: ProductVariant | null) => void
}) {
  const [code, setCode] = useState('')
  const scan = useMutation(async () => onFound(await products.scan(code.trim())))

  return (
    <Modal
      open={open}
      title="Scanner un code-barres"
      onClose={() => {
        setCode('')
        onClose()
      }}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Fermer
          </Button>
          <Button
            onClick={() => void scan.run({})}
            disabled={scan.pending || code.trim().length < 3}
            icon={<Icon path={icons.scan} className="h-4 w-4" />}
          >
            {scan.pending ? 'Recherche…' : 'Ajouter au panier'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Code-barres ou SKU" required>
          <Input
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="6001234567890"
            onKeyDown={(e) => e.key === 'Enter' && !scan.pending && code.trim().length >= 3 && void scan.run({})}
            data-enter-ignore
          />
        </Field>
        <p className="text-[11px] text-slate-500">
          Le code-barre doit exister dans le catalogue de votre branche et le produit être en vente.
        </p>
        {scan.error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">{scan.error}</p>}
      </div>
    </Modal>
  )
}

function TicketModal({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const navigate = useNavigate()
  const view = useAsync(() => sales.ticket(sale.id), [sale.id])
  const ticket = view.data as SaleTicket | null
  const [printing, setPrinting] = useState(false)

  function download(text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${sale.number}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <>
      <Modal
        open
        title={`Facture ${sale.number}`}
        width="max-w-2xl"
        onClose={onClose}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Fermer
            </Button>
            <Button
              variant="secondary"
              icon={<Icon path={icons.download} className="h-4 w-4" />}
              disabled={!ticket}
              onClick={() => ticket && download(ticket.text)}
            >
              Ticket .txt
            </Button>
            <Button
              icon={<Icon path={icons.print} className="h-4 w-4" />}
              disabled={!ticket}
              onClick={() => setPrinting(true)}
            >
              Imprimer le ticket
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2 text-[11px]">
            <Badge tone="green">{sale.status_label}</Badge>
            <Badge tone="blue">{sale.branch_name}</Badge>
            <Badge tone="slate">{sale.cashier_name || 'caissier'}</Badge>
          </div>
          {view.error && !ticket ? (
            <ErrorState message={view.error} onRetry={view.refetch} />
          ) : !ticket ? (
            <Skeleton rows={8} />
          ) : (
            <div className="max-h-[65vh] overflow-auto rounded-xl border border-slate-200 bg-white dark:border-white/10">
              <InvoiceDocument payload={ticket.payload} />
            </div>
          )}
          <p className="text-[11px] leading-relaxed text-slate-500">
            L’impression directe sur l’imprimante de ticket arrive avec la prochaine version de la caisse.{' '}
            <button className="font-semibold text-brand-700 hover:underline dark:text-brand-300" onClick={() => navigate('/app/rapports')}>
              Voir toutes les ventes
            </button>
          </p>
        </div>
      </Modal>

      {printing && ticket !== null && (
        <InvoicePrintOverlay
          payload={ticket.payload}
          allowTicket
          defaultFormat="ticket80"
          intro="Ticket de caisse — choisissez le rouleau 58 mm ou 80 mm."
          onClose={() => setPrinting(false)}
        >
          <InvoiceDocument payload={ticket.payload} />
        </InvoicePrintOverlay>
      )}
    </>
  )
}
