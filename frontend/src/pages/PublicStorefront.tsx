import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { apiBase } from '../api/client'
import { publicStorefront } from '../api/resources'
import type { PublicOrder, PublicStorefront as StorefrontConfig, PublicStorefrontCatalog, PublicStorefrontProduct } from '../api/types'
import { Badge, Button, Icon, Input, Select, cx, icons } from '../components/ui'

type Tab = 'catalog' | 'cart' | 'checkout' | 'tracking'
type CartEntry = { item: PublicStorefrontProduct; qty: number }
type SavedTracking = { number: string; token: string }

const STATUS_TONE: Record<string, 'amber' | 'blue' | 'violet' | 'green' | 'red' | 'slate'> = {
  new: 'amber',
  confirmed: 'blue',
  ready: 'violet',
  in_delivery: 'blue',
  completed: 'green',
  rejected: 'red',
}

function publicAsset(path: string | null | undefined): string {
  const raw = (path ?? '').trim()
  if (!raw) return ''
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw
  if (raw.startsWith('/api/')) {
    const base = apiBase()
    if (/^https?:\/\//i.test(base)) return base.replace(/\/api\/v1\/?$/, '') + raw
  }
  return raw
}

function priceLabel(value: string | number | null | undefined, symbol: string): string {
  const number = Number(value ?? 0)
  if (!Number.isFinite(number)) return `0 ${symbol}`.trim()
  const formatted = number.toLocaleString('en-US', {
    minimumFractionDigits: number % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })
  return `${formatted} ${symbol}`.trim()
}

function trackingStorageKey(slug: string): string {
  return `np.storefront.tracking.${slug}`
}

function loadSavedTracking(slug: string): SavedTracking | null {
  try {
    const raw = localStorage.getItem(trackingStorageKey(slug))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SavedTracking>
    return parsed.number && parsed.token ? { number: parsed.number, token: parsed.token } : null
  } catch {
    return null
  }
}

function productTitle(item: PublicStorefrontProduct): string {
  const base = item.name.trim()
  const variant = item.variant_name.trim()
  return variant && variant !== base ? `${base} · ${variant}` : base || variant
}

function makeIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    /* repli ci-dessous */
  }
  return `commande-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export default function PublicStorefront({ slug: slugProp }: { slug?: string }) {
  const params = useParams<{ slug: string }>()
  const slug = slugProp ?? params.slug ?? ''
  const [config, setConfig] = useState<StorefrontConfig | null>(null)
  const [catalog, setCatalog] = useState<PublicStorefrontCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [tab, setTab] = useState<Tab>('catalog')
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState<number | 'all'>('all')
  const [visible, setVisible] = useState(60)
  const [cart, setCart] = useState<Record<number, CartEntry>>({})

  const [customerName, setCustomerName] = useState('')
  const [phone, setPhone] = useState('')
  const [fulfillment, setFulfillment] = useState<'pickup' | 'delivery'>('pickup')
  const [address, setAddress] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<'mobile_money' | 'cash_on_handover'>('mobile_money')
  const [paymentReference, setPaymentReference] = useState('')
  const [notes, setNotes] = useState('')
  const [prescriptionFile, setPrescriptionFile] = useState<File | null>(null)
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  // Clé stable pour un même panier/client : un renvoi après coupure réseau ne crée pas de doublon.
  const idempotencyKeyRef = useRef(makeIdempotencyKey())

  const [tracking, setTracking] = useState<SavedTracking | null>(() => loadSavedTracking(slug))
  const [order, setOrder] = useState<PublicOrder | null>(null)
  const [trackError, setTrackError] = useState('')
  const [trackLoading, setTrackLoading] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    Promise.all([publicStorefront.get(slug), publicStorefront.catalog(slug)])
      .then(([nextConfig, nextCatalog]) => {
        if (!active) return
        setConfig(nextConfig)
        setCatalog(nextCatalog)
        setFulfillment(nextConfig.pickup_enabled ? 'pickup' : 'delivery')
        setPaymentMethod(nextConfig.mobile_money_number ? 'mobile_money' : 'cash_on_handover')
      })
      .catch((error) => {
        if (!active) return
        setLoadError(error instanceof Error ? error.message : 'Boutique indisponible.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [slug])

  useEffect(() => {
    setTracking(loadSavedTracking(slug))
    setOrder(null)
    setTrackError('')
  }, [slug])

  // Toute modification du panier ou du contact prépare une nouvelle clé d'idempotence ; une
  // tentative échouée sans changement garde la même clé et sera donc rejouée sans doublon.
  useEffect(() => {
    idempotencyKeyRef.current = makeIdempotencyKey()
  }, [cart, customerName, phone, fulfillment, address, paymentMethod])

  async function refreshOrder(token = tracking?.token) {
    if (!token) return
    setTrackLoading(true)
    setTrackError('')
    try {
      setOrder(await publicStorefront.order(slug, token))
    } catch (error) {
      setTrackError(error instanceof Error ? error.message : 'Suivi indisponible.')
    } finally {
      setTrackLoading(false)
    }
  }

  useEffect(() => {
    if (!tracking?.token) return
    void refreshOrder(tracking.token)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshOrder(tracking.token)
    }, 6000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracking?.token, slug])

  const currencySymbol = config?.currency_symbol || catalog?.currency.symbol || 'FC'
  const categories = useMemo(() => catalog?.categories ?? [], [catalog])
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (catalog?.results ?? []).filter((item) => {
      if (categoryId !== 'all' && item.category_id !== categoryId) return false
      if (!needle) return true
      return `${item.name} ${item.variant_name} ${item.sku} ${item.category_name}`.toLowerCase().includes(needle)
    })
  }, [catalog, categoryId, search])
  const visibleProducts = filtered.slice(0, visible)
  const cartLines = Object.values(cart).filter((entry) => entry.qty > 0)
  const cartCount = cartLines.reduce((sum, entry) => sum + entry.qty, 0)
  const cartSubtotal = cartLines.reduce((sum, entry) => sum + Number(entry.item.price) * entry.qty, 0)
  const effectiveFulfillment: 'pickup' | 'delivery' =
    config && !config.pickup_enabled ? 'delivery' : config && !config.delivery_enabled ? 'pickup' : fulfillment
  const deliveryFee = effectiveFulfillment === 'delivery' ? Number(config?.delivery_fee ?? 0) : 0
  const cartTotal = cartSubtotal + deliveryFee

  function addToCart(item: PublicStorefrontProduct) {
    setCart((previous) => {
      const current = previous[item.id]
      const limit = item.max_quantity ?? 99
      const qty = Math.min(limit, (current?.qty ?? 0) + 1)
      return { ...previous, [item.id]: { item, qty } }
    })
  }

  function changeQty(item: PublicStorefrontProduct, delta: number) {
    setCart((previous) => {
      const current = previous[item.id]
      if (!current) return previous
      const nextQty = Math.min(item.max_quantity ?? 99, current.qty + delta)
      const next = { ...previous }
      if (nextQty <= 0) delete next[item.id]
      else next[item.id] = { ...current, qty: nextQty }
      return next
    })
  }

  function handlePrescription(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null
    setFormError('')
    if (!file) {
      setPrescriptionFile(null)
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setFormError('Ordonnance trop volumineuse : 2 Mo maximum.')
      event.target.value = ''
      setPrescriptionFile(null)
      return
    }
    setPrescriptionFile(file)
  }

  async function submitOrder(event: FormEvent) {
    event.preventDefault()
    setFormError('')
    if (cartLines.length === 0) {
      setFormError('Votre panier est vide.')
      return
    }
    if (customerName.trim().length < 2) {
      setFormError('Indiquez votre nom.')
      return
    }
    if (phone.trim().length < 6) {
      setFormError('Indiquez un numéro de téléphone valide.')
      return
    }
    if (effectiveFulfillment === 'delivery' && address.trim().length < 5) {
      setFormError('Indiquez l’adresse de livraison.')
      return
    }
    setSubmitting(true)
    try {
      const form = new FormData()
      form.append('customer_name', customerName.trim())
      form.append('phone', phone.trim())
      form.append('fulfillment', effectiveFulfillment)
      form.append('address', effectiveFulfillment === 'delivery' ? address.trim() : '')
      form.append('payment_method', paymentMethod)
      form.append('payment_reference', paymentReference.trim())
      form.append('notes', notes.trim())
      form.append('idempotency_key', idempotencyKeyRef.current)
      form.append(
        'lines',
        JSON.stringify(cartLines.map((entry) => ({ variant: entry.item.id, quantity: String(entry.qty) }))),
      )
      if (prescriptionFile) form.append('prescription', prescriptionFile)
      const created = await publicStorefront.createOrder(slug, form)
      const token = created.tracking_token || ''
      if (token) {
        const saved = { number: created.number, token }
        setTracking(saved)
        try {
          localStorage.setItem(trackingStorageKey(slug), JSON.stringify(saved))
        } catch {
          /* stockage indisponible : le suivi reste sur l'écran */
        }
      }
      setOrder(created)
      setCart({})
      setPrescriptionFile(null)
      setNotes('')
      setPaymentReference('')
      setTab('tracking')
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Commande impossible pour le moment.')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 p-6 text-sm text-slate-500">
        Chargement de la boutique…
      </div>
    )
  }

  if (loadError || !config || !catalog) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 p-6">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <p className="text-lg font-bold text-slate-900">Boutique indisponible</p>
          <p className="mt-2 text-sm text-slate-500">
            Cette boutique est fermée ou introuvable. Vérifiez l’adresse ou contactez la pharmacie.
          </p>
        </div>
      </div>
    )
  }

  const logo = publicAsset(config.company.logo_url) || '/icons/icon-192.png'

  return (
    <div className="min-h-screen bg-slate-100 pb-24 text-slate-800">
      <header className="sticky top-0 z-20 bg-[#082B52] text-white shadow-lg">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
          <img src={logo} alt="" className="h-11 w-11 rounded-xl bg-white object-contain p-1" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">{config.branch.name}</p>
            <p className="truncate text-[11px] text-[#67DDA4]">
              Commande en ligne{config.branch.city ? ` · ${config.branch.city}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTab('cart')}
            className="relative grid h-10 w-10 place-items-center rounded-xl bg-white/10 hover:bg-white/20"
            aria-label="Ouvrir le panier"
          >
            <Icon path={icons.pos} className="h-5 w-5" />
            {cartCount > 0 && (
              <span className="absolute -right-1 -top-1 rounded-full bg-[#10B8C4] px-1.5 text-[10px] font-bold text-[#082B52]">
                {cartCount}
              </span>
            )}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-3 py-4">
        {tab === 'catalog' && (
          <div className="space-y-3">
            <div className="relative">
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setVisible(60)
                }}
                placeholder="Rechercher un médicament, vitamine…"
                className="rounded-xl bg-white py-2.5 pl-9 text-sm"
              />
              <span className="pointer-events-none absolute left-2.5 top-3 text-slate-400">
                <Icon path={icons.search} className="h-4 w-4" />
              </span>
            </div>
            {categories.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => {
                    setCategoryId('all')
                    setVisible(60)
                  }}
                  className={cx(
                    'whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-semibold',
                    categoryId === 'all' ? 'bg-[#0e93a6] text-white' : 'border border-slate-200 bg-white text-slate-600',
                  )}
                >
                  Tout
                </button>
                {categories.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    onClick={() => {
                      setCategoryId(category.id)
                      setVisible(60)
                    }}
                    className={cx(
                      'whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-semibold',
                      categoryId === category.id
                        ? 'bg-[#0e93a6] text-white'
                        : 'border border-slate-200 bg-white text-slate-600',
                    )}
                  >
                    {category.name}
                  </button>
                ))}
              </div>
            )}
            <p className="text-[11px] font-medium text-slate-500">
              {filtered.length} produit{filtered.length > 1 ? 's' : ''} disponible{filtered.length > 1 ? 's' : ''}
              {config.delivery_enabled && Number(config.delivery_fee) > 0
                ? ` · livraison ${priceLabel(config.delivery_fee, currencySymbol)}`
                : ''}
            </p>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {visibleProducts.map((item) => {
                const inCart = cart[item.id]?.qty ?? 0
                const image = publicAsset(item.image)
                const limit = item.max_quantity ?? 99
                return (
                  <article key={item.id} className="flex flex-col rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm">
                    <div className="mb-2 grid h-24 place-items-center overflow-hidden rounded-xl bg-slate-50">
                      {image ? (
                        <img src={image} alt="" className="h-full w-full object-contain" loading="lazy" />
                      ) : (
                        <Icon path={icons.box} className="h-8 w-8 text-[#0e93a6]" />
                      )}
                    </div>
                    <p className="line-clamp-2 min-h-[34px] text-[12px] font-bold leading-tight text-slate-800">
                      {productTitle(item)}
                    </p>
                    <p className="mt-0.5 truncate text-[10px] text-slate-400">{item.category_name || item.sku}</p>
                    <p className="mt-1 text-sm font-extrabold text-teal-800">{priceLabel(item.price, currencySymbol)}</p>
                    <div className="mt-2 flex items-center justify-between gap-1">
                      {inCart > 0 ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => changeQty(item, -1)}
                            className="grid h-7 w-7 place-items-center rounded-lg border border-slate-200 text-slate-600"
                            aria-label="Retirer un"
                          >
                            −
                          </button>
                          <span className="min-w-5 text-center text-xs font-bold">{inCart}</span>
                          <button
                            type="button"
                            onClick={() => addToCart(item)}
                            disabled={inCart >= limit}
                            className="grid h-7 w-7 place-items-center rounded-lg bg-[#0e93a6] text-white disabled:opacity-40"
                            aria-label="Ajouter un"
                          >
                            +
                          </button>
                        </div>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => addToCart(item)}
                          icon={<Icon path={icons.plus} className="h-3.5 w-3.5" />}
                          className="px-2 py-1 text-[11px]"
                        >
                          Ajouter
                        </Button>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
            {filtered.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                Aucun produit ne correspond à votre recherche.
              </div>
            )}
            {filtered.length > visible && (
              <div className="text-center">
                <Button variant="outline" size="sm" onClick={() => setVisible((count) => count + 60)}>
                  Afficher plus ({filtered.length - visible})
                </Button>
              </div>
            )}
          </div>
        )}

        {tab === 'cart' && (
          <div className="space-y-3">
            <h2 className="text-lg font-bold text-slate-900">Mon panier</h2>
            {cartLines.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
                <p className="text-sm font-semibold text-slate-600">Votre panier est vide.</p>
                <Button className="mt-3" onClick={() => setTab('catalog')}>
                  Voir les produits
                </Button>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  {cartLines.map((entry) => (
                    <div key={entry.item.id} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold">{productTitle(entry.item)}</p>
                        <p className="text-xs text-slate-500">
                          {priceLabel(entry.item.price, currencySymbol)} × {entry.qty} ={' '}
                          <span className="font-semibold text-slate-700">
                            {priceLabel(Number(entry.item.price) * entry.qty, currencySymbol)}
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => changeQty(entry.item, -1)}
                          className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200"
                        >
                          −
                        </button>
                        <span className="min-w-6 text-center text-sm font-bold">{entry.qty}</span>
                        <button
                          type="button"
                          onClick={() => addToCart(entry.item)}
                          disabled={entry.qty >= (entry.item.max_quantity ?? 99)}
                          className="grid h-8 w-8 place-items-center rounded-lg bg-[#0e93a6] text-white disabled:opacity-40"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex justify-between text-sm text-slate-600">
                    <span>Sous-total</span>
                    <span>{priceLabel(cartSubtotal, currencySymbol)}</span>
                  </div>
                  <div className="mt-1 flex justify-between text-sm text-slate-600">
                    <span>Livraison</span>
                    <span>{effectiveFulfillment === 'delivery' ? priceLabel(deliveryFee, currencySymbol) : 'Retrait'}</span>
                  </div>
                  <div className="mt-2 flex justify-between border-t border-slate-100 pt-2 text-base font-extrabold text-slate-900">
                    <span>Total</span>
                    <span>{priceLabel(cartTotal, currencySymbol)}</span>
                  </div>
                  <Button className="mt-3 w-full" onClick={() => setTab('checkout')}>
                    Passer la commande
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'checkout' && (
          <form className="space-y-3" onSubmit={submitOrder}>
            <h2 className="text-lg font-bold text-slate-900">Finaliser la commande</h2>
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Nom complet *</span>
                <Input value={customerName} onChange={(event) => setCustomerName(event.target.value)} placeholder="Ex. : Grâce Mukendi" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Téléphone *</span>
                <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+243 8.. ... ..." inputMode="tel" />
              </label>
              <div>
                <span className="mb-1 block text-xs font-semibold text-slate-600">Mode de réception *</span>
                <div className="grid grid-cols-2 gap-2">
                  {config.pickup_enabled && (
                    <button
                      type="button"
                      onClick={() => setFulfillment('pickup')}
                      className={cx(
                        'rounded-xl border px-3 py-2 text-xs font-semibold',
                        effectiveFulfillment === 'pickup'
                          ? 'border-[#0e93a6] bg-[#e6f8f9] text-[#0e93a6]'
                          : 'border-slate-200 bg-white text-slate-600',
                      )}
                    >
                      Retrait au comptoir
                    </button>
                  )}
                  {config.delivery_enabled && (
                    <button
                      type="button"
                      onClick={() => setFulfillment('delivery')}
                      className={cx(
                        'rounded-xl border px-3 py-2 text-xs font-semibold',
                        effectiveFulfillment === 'delivery'
                          ? 'border-[#0e93a6] bg-[#e6f8f9] text-[#0e93a6]'
                          : 'border-slate-200 bg-white text-slate-600',
                      )}
                    >
                      Livraison
                    </button>
                  )}
                </div>
              </div>
              {effectiveFulfillment === 'delivery' && (
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-slate-600">Adresse de livraison *</span>
                  <Input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Avenue, quartier, commune" />
                </label>
              )}
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Paiement</span>
                <Select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as 'mobile_money' | 'cash_on_handover')}>
                  <option value="mobile_money">Mobile Money</option>
                  <option value="cash_on_handover">Paiement à la remise</option>
                </Select>
              </label>
              {paymentMethod === 'mobile_money' && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  {config.mobile_money_number ? (
                    <p>
                      Numéro Mobile Money : <span className="font-bold text-slate-800">{config.mobile_money_number}</span>
                    </p>
                  ) : (
                    <p>La pharmacie vous communiquera le numéro Mobile Money pour le paiement.</p>
                  )}
                  {config.instructions && <p className="mt-1">{config.instructions}</p>}
                  <label className="mt-2 block">
                    <span className="mb-1 block font-semibold text-slate-600">Référence Mobile Money (optionnel)</span>
                    <Input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Référence de la transaction" />
                  </label>
                </div>
              )}
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Note pour la pharmacie (facultatif)</span>
                <textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  rows={2}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs outline-none focus:border-[#0e93a6]"
                  placeholder="Précision sur l'adresse, heure de passage."
                />
              </label>
              <div>
                <span className="mb-1 block text-xs font-semibold text-slate-600">Ordonnance (facultatif)</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  onChange={handlePrescription}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                    Choisir une photo
                  </Button>
                  {prescriptionFile && (
                    <span className="text-[11px] text-slate-500">
                      {prescriptionFile.name} ·{' '}
                      <button
                        type="button"
                        className="font-semibold text-rose-600"
                        onClick={() => {
                          setPrescriptionFile(null)
                          if (fileRef.current) fileRef.current.value = ''
                        }}
                      >
                        Retirer
                      </button>
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
                  Image JPG ou PNG, 2 Mo maximum. Elle reste privée et n’est visible que par la pharmacie.
                </p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex justify-between text-sm text-slate-600">
                <span>{cartLines.length} ligne{cartLines.length > 1 ? 's' : ''}</span>
                <span className="font-bold text-slate-900">{priceLabel(cartTotal, currencySymbol)}</span>
              </div>
              {formError && <p className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{formError}</p>}
              <Button type="submit" className="mt-3 w-full" disabled={submitting || cartLines.length === 0}>
                {submitting ? 'Envoi en cours…' : 'Envoyer ma commande'}
              </Button>
              <button type="button" className="mt-2 w-full text-xs font-semibold text-slate-500" onClick={() => setTab('cart')}>
                Retour au panier
              </button>
            </div>
          </form>
        )}

        {tab === 'tracking' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Suivi de commande</h2>
              {tracking && (
                <Button size="sm" variant="outline" onClick={() => void refreshOrder()} disabled={trackLoading}>
                  {trackLoading ? 'Actualisation…' : 'Actualiser'}
                </Button>
              )}
            </div>
            {!tracking && (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
                <p className="text-sm font-semibold text-slate-600">Aucune commande à suivre sur cet appareil.</p>
                <Button className="mt-3" onClick={() => setTab('catalog')}>
                  Commander
                </Button>
              </div>
            )}
            {tracking && trackError && (
              <p className="rounded-2xl bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">{trackError}</p>
            )}
            {tracking && order && (
              <>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs text-slate-500">Commande</p>
                      <p className="text-base font-extrabold text-slate-900">{order.number}</p>
                    </div>
                    <Badge tone={STATUS_TONE[order.status] ?? 'slate'}>{order.status_label}</Badge>
                  </div>
                  <p className="mt-3 text-2xl font-extrabold text-teal-800">{priceLabel(order.total, order.currency.symbol)}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {order.fulfillment_label} · {order.payment_method_label}
                  </p>
                  {order.reject_reason && (
                    <p className="mt-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                      Motif : {order.reject_reason}
                    </p>
                  )}
                  <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
                    {order.lines.map((line) => (
                      <div key={line.id} className="flex justify-between gap-2 text-xs">
                        <span className="text-slate-600">
                          {line.product_name}
                          {line.variant_name ? ` · ${line.variant_name}` : ''} × {line.quantity}
                        </span>
                        <span className="font-semibold text-slate-800">{priceLabel(line.line_total, order.currency.symbol)}</span>
                      </div>
                    ))}
                    <div className="flex justify-between text-xs text-slate-500">
                      <span>Livraison</span>
                      <span>{priceLabel(order.delivery_fee, order.currency.symbol)}</span>
                    </div>
                  </div>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Étapes</p>
                  <ol className="mt-2 space-y-2">
                    {order.events.map((event, index) => (
                      <li key={`${event.created_at}-${index}`} className="flex gap-2 text-xs">
                        <Icon path={icons.clock} className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0e93a6]" />
                        <div>
                          <p className="font-semibold text-slate-700">{event.label}</p>
                          <p className="text-[10px] text-slate-400">
                            {new Date(event.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
                <Button variant="outline" className="w-full" onClick={() => setTab('catalog')}>
                  Nouvelle commande
                </Button>
              </>
            )}
          </div>
        )}

        {tab === 'tracking' && !order && tracking && !trackError && (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Chargement du suivi de {tracking.number}…
          </div>
        )}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-2xl justify-around px-2 py-1.5">
          {([
            ['catalog', 'Produits', icons.box],
            ['cart', `Panier${cartCount ? ` (${cartCount})` : ''}`, icons.pos],
            ['checkout', 'Commander', icons.receipt],
            ['tracking', 'Suivi', icons.clock],
          ] as [Tab, string, string][]).map(([key, label, icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cx(
                'flex flex-col items-center gap-0.5 rounded-xl px-3 py-1.5 text-[10px] font-semibold',
                tab === key ? 'text-[#0e93a6]' : 'text-slate-500',
              )}
            >
              <Icon path={icon} className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  )
}
