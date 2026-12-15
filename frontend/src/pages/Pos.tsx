import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Empty, ErrorState, Field, Icon, Input, Modal, Select, Skeleton, cx, icons } from '../components/ui'
import { useApp } from '../components/AppShell'
import { InvoiceDocument, InvoicePrintOverlay } from '../components/Invoice'
import { ApiError } from '../api/client'
import { cash, customers as customersApi, platform, products, sales } from '../api/resources'
import type { DiscountApproval } from '../api/resources'
import type { CashRegister, CashSession, Customer, PendingBasket, ProductVariant, Sale, SaleTicket } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { CURRENCY, money, moneyOf, num, plural, qty, qtyOf } from '../lib/format'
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
  minStock: number
  unit: string
  category: number | null
  image: string
}

type CartLine = { variantId: number; name: string; sku: string; price: number; quantity: number; discount: number; stock: number | null; unit: string }

type Part = { id: number; method: Method; amount: number; tendered?: number; operator?: string; reference?: string; card_last4?: string }

const METHODS = [
  { key: 'cash', label: 'Espèces', icon: icons.cash },
  { key: 'mobile_money', label: 'Mobile Money', icon: icons.wifi },
  { key: 'card', label: 'Carte', icon: icons.pos },
  { key: 'bank', label: 'Virement', icon: icons.transfer },
  { key: 'credit', label: 'Crédit client', icon: icons.users },
] as const

type Method = (typeof METHODS)[number]['key']

const labelOf = (method: Method) => METHODS.find((m) => m.key === method)?.label ?? method

export default function Pos() {
  const { branch, user, net, can, server } = useApp()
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
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [quickClientOpen, setQuickClientOpen] = useState(false)
  const [cartW, setCartW] = useState(() => {
    const saved = Number(localStorage.getItem('pos.cartWidth'))
    return saved > 0 ? clampCart(saved) : CART_DEFAULT
  })
  const resizeDrag = useRef<{ startX: number; startW: number; width: number } | null>(null)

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
            stock: p.track_stock ? num(v.stock ?? '0') : null,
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
  const mayOpenTill = mayShift || mayManageTill
  const mayCloseOwnTill =
    openSession !== null && (mayCloseAnyTill || (mayShift && openSession.opened_by === user?.id))
  const [tillMode, setTillMode] = useState<'open' | 'close' | null>(null)
  const clientList = useAsync(() => customersApi.list({ ordering: 'name' }), [branch?.id])
  const parked = useAsync(() => sales.baskets({ status: 'open' }), [branch?.id])
  const rules = useAsync(() => platform.posRules(), [branch?.id], Boolean(branch))

  const customer = customerId === 'none' ? undefined : clientList.data?.find((c) => c.id === customerId)

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (catalog.data?.items ?? [])
      .filter((i) => (cat === 'all' ? true : i.category === cat))
      .filter((i) => (!q ? true : i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q) || i.barcode.includes(q)))
  }, [catalog.data, cat, query])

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
    drag.width = clampCart(drag.startW + drag.startX - event.clientX)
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
        operator: p.operator,
        reference: p.reference,
        card_last4: p.card_last4,
      })),
      customer: customerId === 'none' ? null : customerId,
      session: openSession?.id ?? null,
      register: openSession?.register ?? null,
      points_redeemed: points || undefined,
      basket: parkedId ?? undefined,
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
      className="grid gap-4 min-[1200px]:grid-cols-[minmax(0,1fr)_var(--cart-w)]"
      style={{ '--cart-w': `${cartW}px` } as React.CSSProperties}
    >
      {/* Catalogue */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rechercher un produit, un SKU, un code-barres…"
              className="pl-10"
              data-enter-ignore
            />
          </div>
          <div className="flex overflow-hidden border border-slate-200 dark:border-white/15" role="group" aria-label="Affichage du catalogue">
            <button
              type="button"
              title="Vue grille — vignettes"
              onClick={() => setView('grid')}
              className={cx(
                'grid h-11 w-11 place-items-center transition',
                view === 'grid' ? 'bg-brand-700 text-white' : 'bg-white text-slate-500 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
              )}
            >
              <Icon path={icons.grid} className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Vue liste — lignes compactes avec vignettes"
              onClick={() => setView('list')}
              className={cx(
                'grid h-11 w-11 place-items-center transition',
                view === 'list' ? 'bg-brand-700 text-white' : 'bg-white text-slate-500 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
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
        </div>

        {catalog.error ? (
          <div className="border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
            <ErrorState message={catalog.error} onRetry={catalog.refetch} />
          </div>
        ) : catalog.loading && !catalog.data ? (
          <div className="border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
            <Skeleton rows={6} />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Chip active={cat === 'all'} onClick={() => setCat('all')}>
                Tout ({catalog.data?.items.length ?? 0})
              </Chip>
              {(catalog.data?.cats ?? []).map((c) => {
                const count = (catalog.data?.items ?? []).filter((i) => i.category === c.id).length
                if (!count) return null
                return (
                  <Chip key={c.id} active={cat === c.id} onClick={() => setCat(c.id)}>
                    {c.name} ({count})
                  </Chip>
                )
              })}
            </div>

            {notice && (
              <p className="shake flex items-start gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
                <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                {notice}
              </p>
            )}

            {list.length === 0 ? (
              <div className="border border-dashed border-slate-300 py-16 text-center dark:border-white/15">
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Aucun produit trouvé</p>
                <p className="mt-1 text-xs text-slate-500">
                  {catalog.data?.items.length
                    ? 'Modifiez la recherche ou changez de catégorie.'
                    : `Aucune variante active vendable sur ${branch.name}.`}
                </p>
              </div>
            ) : view === 'grid' ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-4">
                {list.map((p) => (
                  <button
                    key={p.variant.id}
                    onClick={() => push(p)}
                    className={cx(
                      'touch-btn flex flex-col items-start gap-1 border bg-white p-3 text-left transition hover:border-brand-500 active:scale-[0.98]',
                      'border-slate-200 dark:border-white/10 dark:bg-slate-900',
                      p.stock === 0 && 'opacity-60',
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
                      {p.stock === null ? (
                        <Badge tone="slate">Sans stock suivi</Badge>
                      ) : p.stock === 0 ? (
                        <Badge tone="red">Rupture</Badge>
                      ) : p.stock <= p.minStock ? (
                        <Badge tone="amber">Faible</Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] font-bold leading-tight text-slate-800 dark:text-slate-100">
                      {p.name}
                    </p>
                    <p className="text-[11px] text-slate-400">{p.sku}</p>
                    <div className="mt-1 flex w-full items-end justify-between">
                      <span className="text-base font-extrabold text-brand-700 dark:text-brand-300">{money(p.price)}</span>
                      <span className="text-[11px] text-slate-500">
                        {p.stock === null ? '—' : `${qty(p.stock)} ${unitShort(p.unit)}`}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="overflow-hidden border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
                {list.map((p) => (
                  <button
                    key={p.variant.id}
                    onClick={() => push(p)}
                    className={cx(
                      'flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2.5 text-left transition last:border-b-0 hover:bg-brand-50/70 active:bg-brand-100/60 dark:border-white/5 dark:hover:bg-white/5',
                      p.stock === 0 && 'opacity-60',
                    )}
                  >
                    {p.image ? (
                      <img src={mediaUrl(p.image)} alt="" className="h-12 w-12 shrink-0 rounded-xl object-cover" />
                    ) : (
                      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-400 dark:bg-white/10">
                        <Icon path={icons.box} className="h-5 w-5" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-bold text-slate-800 dark:text-slate-100">{p.name}</span>
                      <span className="block truncate text-[11px] text-slate-400">
                        {p.sku}
                        {p.barcode ? ` · ${p.barcode}` : ''}
                      </span>
                    </span>
                    <span className="hidden w-24 text-right text-[11px] text-slate-500 sm:block">
                      {p.stock === null ? '—' : `${qty(p.stock)} ${unitShort(p.unit)}`}
                    </span>
                    <StockBadge item={p} />
                    <span className="w-28 shrink-0 text-right text-sm font-extrabold text-brand-700 dark:text-brand-300">{money(p.price)}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* Panier */}
      <aside className="relative sticky top-20 flex h-fit flex-col border border-slate-200 bg-white shadow-sm min-[1200px]:max-h-[calc(100vh-6rem)] dark:border-white/10 dark:bg-slate-900">
        <span
          role="separator"
          aria-orientation="vertical"
          title="Glisser pour élargir ou rétrécir l’encaissement — double-clic pour la largeur par défaut"
          onPointerDown={startResize}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
          onDoubleClick={() => setCartW(CART_DEFAULT)}
          className="absolute inset-y-3 -left-[14px] hidden w-3 cursor-col-resize touch-none min-[1200px]:block"
        >
          <span className="pointer-events-none absolute left-1/2 top-1/2 h-12 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-slate-300 hover:bg-brand-400 dark:bg-white/20" />
        </span>
        <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-white/10">
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">Panier en cours</p>
            <p className="truncate text-[11px] text-slate-500">
              {branch.name} ·{' '}
              {openSession
                ? `${openSession.register_name} — ${moneyOf(openSession.expected_fund)} en caisse`
                : 'aucune séance ouverte'}{' '}
              · {user?.full_name}
            </p>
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
                {mayOpenTill ? 'Votre caisse du jour n’est pas ouverte' : 'Aucune séance de caisse ouverte'}
              </p>
              <p
                className={cx(
                  'text-[10px]',
                  mayOpenTill ? 'text-emerald-700/80 dark:text-emerald-100/70' : 'text-amber-700/80 dark:text-amber-100/70',
                )}
              >
                {mayOpenTill
                  ? 'Ouvrez-la avant de prendre le premier client en espèces : le fond est celui fixé sur le tiroir par le gérant.'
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
                      ? 'Aucun tiroir libre sur cette branche'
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
          pending={sale.pending}
          error={sale.error}
          customerName={customer?.name}
          creditAvailable={customer ? num(customer.remaining_credit) : 0}
          onClose={() => setPayOpen(false)}
          onSubmit={(parts) => void sale.run(parts)}
          online={net === 'online'}
        />
      )}

      <HoldModal
        open={holdOpen}
        onClose={() => setHoldOpen(false)}
        baskets={parked.data ?? []}
        canPark={can('sale.create')}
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
    stock: num(v.stock ?? '0'),
    minStock: num(v.min_stock),
    unit: 'unit',
    category: v.category,
    image: v.image_urls[0] ?? '',
  }
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cx(
        'border px-4 py-2 text-xs font-bold transition',
        active
          ? 'border-brand-700 bg-brand-700 text-white'
          : 'border-slate-200 bg-white text-slate-600 hover:border-brand-400 dark:border-white/10 dark:bg-white/5 dark:text-slate-300',
      )}
    >
      {children}
    </button>
  )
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

function StockBadge({ item }: { item: Item }) {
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

function PaymentModal({
  total,
  onClose,
  onSubmit,
  pending,
  error,
  customerName,
  creditAvailable,
  online,
}: {
  total: number
  onClose: () => void
  onSubmit: (parts: Part[]) => void
  pending: boolean
  error: string | null
  customerName?: string
  creditAvailable: number
  online: boolean
}) {
  const [parts, setParts] = useState<Part[]>([])
  const [method, setMethod] = useState<Method>('cash')
  const [received, setReceived] = useState(total)
  const [operator, setOperator] = useState('orange_money')
  const [phone, setPhone] = useState('')
  const [reference, setReference] = useState('')
  const [cardLast4, setCardLast4] = useState('')
  const [localError, setLocalError] = useState('')

  // Hors connexion, le terminal ne peut confirmer ni un Mobile Money, ni une carte, ni un virement,
  // ni imputer le plafond de crédit d'un client : seules les espèces encaissées sont certaines.
  useEffect(() => {
    if (!online) setMethod('cash')
  }, [online])

  const paid = parts.reduce((s, p) => s + p.amount, 0)
  const remaining = Math.max(0, total - paid)
  const change = method === 'cash' ? Math.max(0, received - total) : 0
  const shown = localError || error || ''

  function addPart(cashGiven?: number) {
    if (remaining <= 0) return
    if (!online && method !== 'cash') {
      setLocalError('Hors connexion, la caisse n’enregistre que des espèces : le paiement reste à confirmer.')
      return
    }
    const given = method === 'cash' ? (cashGiven ?? received) : 0
    if (method === 'cash' && given < remaining) {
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
      amount: remaining,
      tendered: method === 'cash' ? given : undefined,
      operator: method === 'mobile_money' ? operator : undefined,
      reference: method === 'mobile_money' || method === 'bank' ? reference.trim() : undefined,
      card_last4: method === 'card' ? cardLast4 : undefined,
    }
    setParts((prev) => [...prev, part])
    setLocalError('')
  }

  function confirm() {
    if (remaining > 0) return setLocalError(`Il manque ${money(remaining)} pour solder la vente.`)
    if (parts.some((p) => p.method === 'credit') && total > creditAvailable + 0.01)
      return setLocalError(`Plafond de crédit probablement dépassé (disponible : ${money(creditAvailable)}).`)
    setLocalError('')
    onSubmit(parts)
  }

  /** « Entrée » = passe-espèces : la première encaisse le reste dû, la seconde valide la vente.
      Le caissier n'a donc plus à viser « Montant exact » ni le bouton Valider. */
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Enter' || pending) return
      event.preventDefault()
      if (remaining > 0) {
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
        <>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Annuler
          </Button>
          <Button variant="success" size="lg" onClick={confirm} disabled={pending || !parts.length} icon={<Icon path={icons.check} className="h-5 w-5" />}>
            {pending ? 'Enregistrement…' : 'Valider la vente'}
          </Button>
        </>
      }
    >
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
              <Field label="Montant reçu" required>
                <Input
                  type="number"
                  value={received}
                  onChange={(e) => setReceived(Number(e.target.value))}
                  className="text-lg font-bold"
                />
              </Field>
              <div className="flex flex-wrap gap-2">
                {[1000, 5000, 10000, 20000, 50000].map((v) => (
                  <button
                    key={v}
                    onClick={() => setReceived((r) => r + v)}
                    className="rounded-xl bg-white px-3 py-2 text-xs font-bold text-slate-700 ring-1 ring-slate-200 hover:ring-brand-400 dark:bg-white/10 dark:text-slate-200 dark:ring-white/10"
                  >
                    +{v.toLocaleString('fr-FR')}
                  </button>
                ))}
                <button
                  onClick={() => setReceived(remaining)}
                  className="rounded-xl bg-brand-600 px-3 py-2 text-xs font-bold text-white"
                >
                  Montant exact
                </button>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Monnaie à rendre : <span className="font-extrabold text-emerald-600">{money(change)}</span>
              </p>
            </div>
          )}

          {method === 'mobile_money' && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Opérateur" required>
                  <Select value={operator} onChange={(e) => setOperator(e.target.value)}>
                    <option value="orange_money">Orange Money</option>
                    <option value="mtn_momo">MTN MoMo</option>
                    <option value="wave">Wave</option>
                    <option value="airtel_money">Airtel Money</option>
                    <option value="moov">Moov Money</option>
                  </Select>
                </Field>
                <Field label="Référence de la transaction" required hint="Le numéro renvoyé par l’opérateur, à recopier ici.">
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="OM-2026-88421093" />
                </Field>
              </div>
              <Field label="Numéro du client">
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="07 88 41 20 09" />
              </Field>
              <div className="rounded-xl border border-amber-300/70 bg-amber-50 p-3 text-xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                La vente est enregistrée tout de suite, avec ce paiement marqué « déclaré en caisse ». Le rapprochement
                avec l’opérateur de mobile money se fait plus tard, en back-office.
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

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => addPart()} disabled={remaining <= 0} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
              Ajouter ce paiement
            </Button>
            <span className="text-[11px] text-slate-500">Paiement mixte autorisé — cumulez espèces, Mobile Money et carte.</span>
            <span className="w-full text-[11px] font-semibold text-brand-700 dark:text-brand-200">
              Touche Entrée : encaisse le reste dû en espèces, puis une seconde Entrée valide la vente.
            </span>
          </div>

          {parts.length > 0 && (
            <ul className="space-y-1.5">
              {parts.map((p) => (
                <li key={p.id} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-white/10">
                  <Badge tone="blue">{labelOf(p.method)}</Badge>
                  {p.reference && <span className="text-[11px] text-slate-400">{p.reference}</span>}
                  <span className="ml-auto font-bold text-slate-800 dark:text-slate-100">{money(p.amount)}</span>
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
          <div className="mt-3 space-y-1.5 border-t border-dashed border-slate-200 pt-3 text-xs dark:border-white/10">
            {parts.length === 0 && (
              <div className="flex justify-between">
                <span className="text-slate-500">À encaisser</span>
                <span className="font-semibold">{money(total)}</span>
              </div>
            )}
            {parts.map((p) => (
              <div key={p.id} className="flex justify-between">
                <span className="text-slate-500">{labelOf(p.method)}</span>
                <span className="font-semibold">{money(p.amount)}</span>
              </div>
            ))}
          </div>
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
  onTake: (basket: PendingBasket) => void
  onPark: () => void
  onDrop: () => void
}) {
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function park() {
    if (!current.lines.length) return setMessage('Le panier actuel est vide.')
    if (!label.trim()) return setMessage('Donnez un repère (ex. « Client file 3 »).')
    setBusy(true)
    setMessage('')
    try {
      await sales.createBasket({ label: label.trim(), lines: current.lines, customer: current.customer })
      setLabel('')
      onPark()
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Mise en attente impossible.')
    } finally {
      setBusy(false)
    }
  }

  async function drop(basket: PendingBasket) {
    setBusy(true)
    try {
      await sales.dropBasket(basket.id)
      onDrop()
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Suppression impossible.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} title="Paniers en attente" width="max-w-xl" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex gap-2">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Repère du panier à mettre en attente" />
          <Button onClick={park} disabled={busy || !canPark}>
            Mettre en attente
          </Button>
        </div>
        {!canPark && (
          <p className="text-[11px] text-slate-500">La mise en attente demande la permission « sale.create ».</p>
        )}

        {baskets.length === 0 ? (
          <Empty title="Aucun panier en attente" hint="Les paniers garés sur la branche réapparaissent ici." />
        ) : (
          <ul className="space-y-2">
            {baskets.map((b) => (
              <li key={b.id} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-white/10">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-slate-700 dark:text-slate-200">{b.label}</p>
                  <p className="text-[11px] text-slate-500">
                    {plural(b.lines.length, 'ligne')} · {moneyOf(b.total_preview)} · {b.branch_name}
                    {b.lines.some((row) => !items.some((i) => i.variant.id === row.variant)) && ' · lignes plus vendables'}
                  </p>
                </div>
                <div className="ml-auto flex gap-1">
                  <Button size="sm" onClick={() => onTake(b)} disabled={busy}>
                    Reprendre
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => drop(b)} disabled={busy} title="Écarter ce panier">
                    <Icon path={icons.trash} className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {message && <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">{message}</p>}
      </div>
    </Modal>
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
