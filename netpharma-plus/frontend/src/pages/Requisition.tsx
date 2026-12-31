import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Button,
  Card,
  Empty,
  ErrorState,
  Icon,
  Input,
  Modal,
  Select,
  Skeleton,
  Stat,
  cx,
  icons,
} from '../components/ui'
import { useApp } from '../components/AppShell'
import { InvoicePrintOverlay } from '../components/Invoice'
import { PurchaseOrderDocument } from '../components/PurchaseOrderDocument'
import { ApiError } from '../api/client'
import { products as productsApi, purchases } from '../api/resources'
import type { Product, ProductVariant, PurchaseOrderDocument as OrderDoc, RequisitionItem, Supplier } from '../api/types'
import { useAsync } from '../api/useAsync'
import { dateTimeLabel, parseDecimalInput, qtyOf } from '../lib/format'
import { Money } from '../components/Money'

type Period = 'day' | 'week' | 'month' | 'custom'

const PERIOD_CHIPS: { value: Period; label: string }[] = [
  { value: 'day', label: 'Jour' },
  { value: 'week', label: 'Semaine' },
  { value: 'month', label: 'Mois' },
  { value: 'custom', label: 'Personnalisé' },
]

const isoToday = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const isoDaysAgo = (days: number) => {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function coverageClass(days: number | null) {
  if (days === null) return 'text-slate-400'
  if (days <= 3) return 'font-bold text-rose-600 dark:text-rose-400'
  if (days <= 7) return 'font-semibold text-amber-600 dark:text-amber-400'
  return 'text-teal-800 dark:text-teal-300'
}

export default function Requisition() {
  const { branch, can, net } = useApp()
  const navigate = useNavigate()
  const mayRead = can('purchase.manage') || can('report.view')
  const mayWrite = can('purchase.manage')
  const canCost = can('product.cost')

  const [period, setPeriod] = useState<Period>('week')
  const [dateFrom, setDateFrom] = useState(() => isoDaysAgo(6))
  const [dateTo, setDateTo] = useState(() => isoToday())
  const [horizon, setHorizon] = useState('14')
  const [supplierFilter, setSupplierFilter] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [onlyToOrder, setOnlyToOrder] = useState(false)

  const [selection, setSelection] = useState<Set<number>>(new Set())
  const [selectionTouched, setSelectionTouched] = useState(false)
  const [qtyEdits, setQtyEdits] = useState<Record<number, string>>({})

  const [orderSupplier, setOrderSupplier] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [doc, setDoc] = useState<OrderDoc | null>(null)
  const [printing, setPrinting] = useState(false)
  const [manualRows, setManualRows] = useState<RequisitionItem[]>([])
  const [addOpen, setAddOpen] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 350)
    return () => clearTimeout(timer)
  }, [query])

  // Tout changement de périmètre repart des suggestions du serveur.
  useEffect(() => {
    setSelection(new Set())
    setSelectionTouched(false)
    setQtyEdits({})
    setManualRows([])
  }, [period, dateFrom, dateTo, horizon, supplierFilter, onlyToOrder, branch?.id])

  const suppliersView = useAsync(
    () => purchases.suppliers({ status: 'active', ordering: 'name' }),
    [],
    mayRead,
  )
  const suppliers = suppliersView.data ?? []

  const customReady = period !== 'custom' || (dateFrom !== '' && dateTo !== '' && dateTo >= dateFrom)
  const horizonCanonical = horizon.trim() === '' ? null : parseDecimalInput(horizon.trim(), 0)
  const horizonNumber = horizonCanonical === null ? Number.NaN : Number(horizonCanonical)
  const horizonValid =
    horizonCanonical !== null &&
    Number.isInteger(horizonNumber) &&
    horizonNumber >= 1 &&
    horizonNumber <= 120

  const view = useAsync(
    () =>
      purchases.requisition({
        period,
        horizon: horizonValid ? horizonNumber : 14,
        supplier: supplierFilter || undefined,
        search: search || undefined,
        only: onlyToOrder ? 1 : undefined,
        date_from: period === 'custom' ? dateFrom : undefined,
        date_to: period === 'custom' ? dateTo : undefined,
      }),
    [period, dateFrom, dateTo, horizonNumber, supplierFilter, search, onlyToOrder, horizonValid, branch?.id],
    mayRead && customReady,
  )

  const items = useMemo(() => view.data?.items ?? [], [view.data])
  const totals = view.data?.totals
  const manualIds = useMemo(() => new Set(manualRows.map((row) => row.variant)), [manualRows])
  const rows = useMemo(
    () => [...manualRows, ...items.filter((row) => !manualIds.has(row.variant))],
    [manualRows, manualIds, items],
  )

  const effectiveQty = (item: RequisitionItem) => qtyEdits[item.variant] ?? String(item.suggested)
  const isSelected = (item: RequisitionItem) =>
    selectionTouched ? selection.has(item.variant) : item.suggested > 0

  const addToSelection = (variantId: number) => {
    const next = selectionTouched
      ? new Set(selection)
      : new Set(rows.filter((row) => row.suggested > 0).map((row) => row.variant))
    next.add(variantId)
    setSelection(next)
    setSelectionTouched(true)
  }

  const applyCoverage = (item: RequisitionItem) => {
    const horizonDays = horizonValid ? horizonNumber : (view.data?.horizon_days ?? 14)
    const computed = Math.ceil(item.avg_per_day_value * horizonDays - item.stock_value)
    const quantity = Math.max(item.suggested, Number.isFinite(computed) ? computed : 0, 0)
    setQtyEdits({ ...qtyEdits, [item.variant]: String(quantity) })
    addToSelection(item.variant)
  }

  const toggle = (item: RequisitionItem) => {
    const next = selectionTouched
      ? new Set(selection)
      : new Set(rows.filter((row) => row.suggested > 0).map((row) => row.variant))
    if (next.has(item.variant)) next.delete(item.variant)
    else next.add(item.variant)
    setSelection(next)
    setSelectionTouched(true)
  }

  const allSelected = rows.length > 0 && rows.every(isSelected)
  const toggleAll = () => {
    if (allSelected) {
      setSelection(new Set())
      setSelectionTouched(true)
      return
    }
    setSelection(new Set(rows.map((row) => row.variant)))
    setSelectionTouched(true)
  }

  const parsedQuantityOf = (item: RequisitionItem) => {
    const raw = effectiveQty(item)
    const canonical = parseDecimalInput(raw.trim(), 3)
    return canonical === null ? null : Number(canonical)
  }
  const selectedRows = useMemo(
    () =>
      rows
        .filter((row) => isSelected(row))
        .map((row) => {
          const canonical = parseDecimalInput(effectiveQty(row).trim(), 3)
          return { item: row, canonical, quantity: canonical === null ? Number.NaN : Number(canonical) }
        })
        .filter((row) => row.canonical !== null && Number.isFinite(row.quantity) && row.quantity > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, selection, selectionTouched, qtyEdits],
  )
  const invalidSelected = rows.filter((row) => {
    if (!isSelected(row)) return false
    const quantity = parsedQuantityOf(row)
    return quantity === null || !Number.isFinite(quantity) || quantity <= 0
  })
  const selectedUnits = selectedRows.reduce((sum, row) => sum + row.quantity, 0)
  const selectedCost = selectedRows.reduce((sum, row) => sum + row.quantity * Number(row.item.unit_cost), 0)

  function addManualRow(variant: ProductVariant, product: Product, quantity: number) {
    const variantName = (variant.name || '').trim()
    const generic = variantName.toLowerCase() === 'standard' || variantName.toLowerCase() === 'par défaut' || variantName.toLowerCase() === 'defaut'
    const label = variantName && !generic ? `${product.name} · ${variantName}` : product.name
    if (!rows.some((row) => row.variant === variant.id)) {
      const stockValue = variant.stock === null || variant.stock === undefined ? 0 : Number(variant.stock) || 0
      const row: RequisitionItem = {
        variant: variant.id,
        sku: variant.sku,
        name: label,
        product_name: product.name,
        variant_name: variantName,
        category: product.category_name ?? '',
        barcode: variant.barcode,
        sold: '0.000',
        avg_per_day: '0.000',
        avg_per_day_value: 0,
        stock: stockValue.toFixed(3),
        stock_value: stockValue,
        coverage_days: null,
        suggested: quantity,
        unit_cost: variant.cost || '0.00',
        price: variant.price || '0.00',
        estimated_cost: '0.00',
        last_sale_at: null,
        last_supplier: null,
        requested: '0.000',
        request_note: '',
      }
      setManualRows([...manualRows, row])
    }
    setQtyEdits({ ...qtyEdits, [variant.id]: String(quantity) })
    addToSelection(variant.id)
    setAddOpen(false)
  }

  function removeManualRow(variantId: number) {
    setManualRows(manualRows.filter((row) => row.variant !== variantId))
    const nextQty = { ...qtyEdits }
    delete nextQty[variantId]
    setQtyEdits(nextQty)
    const nextSelection = new Set(selectionTouched ? selection : rows.filter((row) => row.suggested > 0).map((row) => row.variant))
    nextSelection.delete(variantId)
    setSelection(nextSelection)
    setSelectionTouched(true)
  }

  async function generate() {
    if (!branch || !mayWrite || !canCost || selectedRows.length === 0 || !orderSupplier || busyRef.current) return
    if (invalidSelected.length > 0) {
      setActionError(
        `Quantité invalide pour ${invalidSelected[0].sku} : format Excel, 3 décimales max, valeur strictement positive (ex. 2 ou 0.500).`,
      )
      return
    }
    if (selectedRows.some((row) => row.item.unit_cost === null)) {
      setActionError('Prix d’achat indisponible pour une ligne sélectionnée : rechargez la réquisition avant de générer le bon.')
      return
    }
    busyRef.current = true
    setBusy(true)
    setActionError('')
    setNotice('')
    let orderedReference = ''
    try {
      const order = await purchases.createOrder({
        branch: branch.id,
        supplier: Number(orderSupplier),
        notes: notes.trim() || undefined,
        lines: selectedRows.map((row) => ({
          variant: row.item.variant,
          quantity: row.canonical ?? '0',
          unit_cost: row.item.unit_cost ?? '0',
        })),
      })
      const ordered = await purchases.markOrdered(order.id)
      orderedReference = ordered.reference
      setNotice(`Bon de commande ${ordered.reference} créé et marqué « commandé ».`)
      setSelection(new Set())
      setSelectionTouched(false)
      setQtyEdits({})
      setManualRows([])
      setNotes('')
      view.refetch()
      try {
        setDoc(await purchases.document(ordered.id))
        setPrinting(true)
      } catch {
        setActionError(`Bon ${ordered.reference} créé, mais son aperçu imprimable est momentanément indisponible : rouvrez-le depuis « Bons de commande ».`)
      }
    } catch (cause) {
      setActionError(
        orderedReference
          ? `Bon ${orderedReference} créé, mais le passage en « commandé » a échoué : ${cause instanceof ApiError ? cause.message : 'réessayez depuis les bons de commande.'}`
          : cause instanceof ApiError
            ? cause.message
            : 'Génération du bon impossible.',
      )
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (!mayRead) {
    return (
      <Card title="Réquisition des produits">
        <Empty
          title="Accès refusé"
          hint="La réquisition est réservée aux comptes autorisés à gérer les achats ou à consulter les rapports."
        />
      </Card>
    )
  }

  const perimetre = view.data?.perimetre

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">Réquisition des produits</h1>
          <p className="text-[11px] text-slate-500">
            Ventes de la période, stock restant, couverture et quantités à commander
            {perimetre ? ` — ${perimetre.branch_name} (${perimetre.branch_code})` : ''}.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => navigate('/app/achats')}>
          Bons de commande
        </Button>
      </div>

      {net !== 'online' && (
        <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          La caisse ne répond pas : la réquisition et la génération du bon demandent une connexion active.
        </p>
      )}

      <div className="sticky top-[57px] z-20 -mx-1 space-y-2 border-b border-slate-200 bg-paper/95 px-1 py-2 backdrop-blur dark:border-white/10 dark:bg-slate-950/95">
        <div className="flex flex-wrap items-center gap-2">
          {PERIOD_CHIPS.map((chip) => (
            <button
              key={chip.value}
              type="button"
              onClick={() => setPeriod(chip.value)}
              className={cx(
                'border px-2.5 py-1 text-[11px] font-bold transition',
                period === chip.value
                  ? 'border-teal-700 bg-teal-700 text-white'
                  : 'border-slate-300 bg-white text-slate-600 hover:border-teal-700 hover:text-teal-800 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300',
              )}
            >
              {chip.label}
            </button>
          ))}
          {period === 'custom' && (
            <div className="flex items-center gap-1.5">
              <Input
                type="date"
                value={dateFrom}
                max={dateTo || undefined}
                onChange={(e) => setDateFrom(e.target.value)}
                className="h-8 w-36 px-2 py-1 text-xs"
              />
              <span className="text-[11px] text-slate-400">au</span>
              <Input
                type="date"
                value={dateTo}
                min={dateFrom || undefined}
                onChange={(e) => setDateTo(e.target.value)}
                className="h-8 w-36 px-2 py-1 text-xs"
              />
            </div>
          )}
          <label className="ml-auto flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            Couvrir
            <Input
              type="text"
              inputMode="numeric"
              value={horizon}
              onChange={(e) => setHorizon(e.target.value)}
              className={cx('h-8 w-16 px-2 py-1 text-xs', !horizonValid && 'border-rose-500')}
            />
            jours
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Icon path={icons.search} className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Produit, code ou code-barres…"
              className="h-8 py-1 pl-8 text-xs"
            />
          </div>
          {mayWrite && (
            <Button
              size="sm"
              variant="secondary"
              disabled={!customReady || !horizonValid}
              onClick={() => setAddOpen(true)}
              icon={<Icon path={icons.plus} className="h-3.5 w-3.5" />}
            >
              Ajouter un produit
            </Button>
          )}
          <div className="w-52">
            <Select
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              className="h-8 py-1 text-xs"
            >
              <option value="">Tous les fournisseurs</option>
              <option value="none">Sans fournisseur historique</option>
              {suppliers.map((supplier) => (
                <option key={supplier.id} value={String(supplier.id)}>
                  {supplier.name}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={onlyToOrder}
              onChange={(e) => setOnlyToOrder(e.target.checked)}
              className="h-3.5 w-3.5 accent-teal-700"
            />
            À commander seulement
          </label>
        </div>
      </div>

      {!customReady && (
        <p className="border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          La période personnalisée exige une date de début et une date de fin, la fin après le début.
        </p>
      )}
      {!horizonValid && (
        <p className="border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          L’horizon de couverture doit être un nombre entier entre 1 et 120 jours.
        </p>
      )}
      {invalidSelected.length > 0 && (
        <p className="border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          Quantité invalide pour {invalidSelected[0].sku} : format Excel, 3 décimales max, valeur strictement positive (ex. 2 ou 0.500).
        </p>
      )}

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Articles vendus sur la période" value={view.loading ? '…' : (totals?.items ?? 0)} tone="blue" caption={view.data ? `${view.data.days} jour${view.data.days > 1 ? 's' : ''} analysé${view.data.days > 1 ? 's' : ''}` : undefined} />
        <Stat label="Articles à commander" value={view.loading ? '…' : (totals?.to_order ?? 0)} tone="amber" />
        <Stat label="Unités suggérées" value={view.loading ? '…' : qtyOf(totals?.suggested_units ?? '0')} tone="green" />
        {canCost && (
          <Stat label="Coût d’achat estimé" value={view.loading ? '…' : <Money value={totals?.estimated_cost ?? '0'} />} tone="violet" />
        )}
      </div>

      {notice && (
        <p className="flex items-center justify-between gap-2 border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-800 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-200">
          <span>{notice}</span>
          <button type="button" className="underline" onClick={() => setNotice('')}>
            Fermer
          </button>
        </p>
      )}

      {view.loading && items.length === 0 ? (
        <Skeleton rows={6} />
      ) : view.error && items.length === 0 ? (
        <ErrorState message={view.error} onRetry={view.refetch} />
      ) : rows.length === 0 ? (
        <Empty
          title="Aucune vente sur cette période"
          hint="Ajustez la période, le fournisseur ou la recherche, ou ajoutez un produit non vendu avec « Ajouter un produit »."
        />
      ) : (
        <div className="max-h-[calc(100vh-23rem)] min-h-[240px] overflow-auto border border-slate-300 bg-white dark:border-white/10 dark:bg-slate-900">
          <table className="w-full min-w-[980px] border-collapse text-left text-xs">
            <thead>
              <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                <th className="sticky top-0 z-10 w-8 border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 text-center dark:bg-teal-900">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    aria-label="Tout sélectionner"
                    className="h-3.5 w-3.5 accent-teal-700"
                  />
                </th>
                {['Code', 'Produit', 'Vendu', 'Moy. / jour', 'Stock', 'Couverture', 'À commander', ...(canCost ? ['Prix achat', 'Total estimé'] : [])].map(
                  (label) => (
                    <th
                      key={label}
                      className="sticky top-0 z-10 border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900"
                    >
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                const selected = isSelected(item)
                const quantity = effectiveQty(item)
                const parsedQuantity = parsedQuantityOf(item)
                const lineTotal = (parsedQuantity ?? 0) * Number(item.unit_cost)
                const quantityInvalid = selected && quantity.trim() !== '' && (parsedQuantity === null || parsedQuantity <= 0)
                const isManual = manualIds.has(item.variant)
                return (
                  <tr
                    key={item.variant}
                    onClick={() => toggle(item)}
                    className={cx(
                      'cursor-pointer border-b border-slate-200 odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60 dark:hover:bg-teal-950/40',
                      selected && 'bg-teal-50/80 dark:bg-teal-950/50',
                    )}
                  >
                    <td className="border-l border-slate-100 px-2 py-1 text-center dark:border-white/5">
                      <input
                        type="checkbox"
                        checked={selected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggle(item)}
                        aria-label={`Sélectionner ${item.name}`}
                        className="h-3.5 w-3.5 accent-teal-700"
                      />
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1 font-mono text-[11px] text-slate-500 dark:border-white/5 dark:text-slate-400">
                      {item.sku}
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1 dark:border-white/5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-800 dark:text-slate-100">
                            {item.name}
                            {isManual && (
                              <span className="ml-1.5 border border-teal-700/40 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-300">
                                Ajouté
                              </span>
                            )}
                          </p>
                          <p className="text-[10px] text-slate-500">
                            {[item.category, isManual ? 'Hors ventes de la période' : item.last_supplier ? `Dernier : ${item.last_supplier.name}` : 'Sans fournisseur historique']
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          {Number(item.requested) > 0 && (
                            <p className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                              Rupture POS : {qtyOf(item.requested)}
                              {item.request_note ? ` — ${item.request_note}` : ''}
                            </p>
                          )}
                        </div>
                        {isManual && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              removeManualRow(item.variant)
                            }}
                            title="Retirer ce produit de la réquisition"
                            aria-label={`Retirer ${item.name}`}
                            className="shrink-0 border border-slate-300 px-1 py-0.5 text-[10px] font-semibold text-slate-500 hover:border-rose-400 hover:text-rose-600 dark:border-white/15 dark:text-slate-400"
                          >
                            Retirer
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1 text-right font-mono dark:border-white/5">{qtyOf(item.sold)}</td>
                    <td className="border-l border-slate-100 px-2 py-1 text-right font-mono dark:border-white/5">{qtyOf(item.avg_per_day)}</td>
                    <td className="border-l border-slate-100 px-2 py-1 text-right font-mono dark:border-white/5">{qtyOf(item.stock)}</td>
                    <td className="border-l border-slate-100 px-2 py-1 text-right dark:border-white/5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          applyCoverage(item)
                        }}
                        title="Cliquer pour reporter la quantité à commander"
                        className={cx(
                          'w-full cursor-pointer text-right font-mono underline decoration-dotted underline-offset-2 hover:text-teal-900 dark:hover:text-teal-200',
                          coverageClass(item.coverage_days),
                        )}
                      >
                        {item.coverage_days === null ? '—' : `${qtyOf(item.coverage_days)} j`}
                      </button>
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1 text-right dark:border-white/5" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={quantity}
                        onChange={(e) => setQtyEdits({ ...qtyEdits, [item.variant]: e.target.value })}
                        title={quantityInvalid ? 'Quantité invalide (format Excel, 3 décimales max)' : undefined}
                        className={cx(
                          'h-7 w-16 border bg-white px-1.5 text-right font-mono text-xs text-slate-800 focus:border-teal-700 focus:outline-none dark:bg-slate-950 dark:text-slate-100',
                          quantityInvalid
                            ? 'border-rose-500 dark:border-rose-400'
                            : 'border-slate-300 dark:border-white/15',
                        )}
                      />
                    </td>
                    {canCost && (
                      <td className="border-l border-slate-100 px-2 py-1 text-right font-mono text-slate-600 dark:border-white/5 dark:text-slate-300">
                        <Money value={item.unit_cost} layout="inline" />
                      </td>
                    )}
                    {canCost && (
                      <td className="border-l border-slate-100 px-2 py-1 text-right font-mono font-semibold text-slate-800 dark:border-white/5 dark:text-slate-100">
                        <Money value={lineTotal} layout="inline" />
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {view.data && (
        <p className="text-[11px] text-slate-500">
          Suggestions calculées pour {perimetre?.branch_name} sur {view.data.days} jour{view.data.days > 1 ? 's' : ''} du{' '}
          {view.data.date_from} au {view.data.date_to}, horizon {view.data.horizon_days} jours. Dernière vente :{' '}
          {items[0]?.last_sale_at ? dateTimeLabel(items[0].last_sale_at) : '—'}. Modifiez les quantités ligne par ligne
          avant de générer le bon.
        </p>
      )}

      {rows.length > 0 && mayWrite && !canCost && (
        <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          La génération d’un bon de commande exige la permission « product.cost » (prix d’achat et coûts).
        </p>
      )}

      {rows.length > 0 && mayWrite && canCost && (
        <div className="sticky bottom-0 z-20 -mx-1 border-t border-slate-300 bg-paper/95 px-3 py-2 shadow-[0_-2px_8px_rgba(15,23,42,0.06)] backdrop-blur dark:border-white/10 dark:bg-slate-950/95">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-72">
              <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Fournisseur du bon</label>
              <SupplierPicker suppliers={suppliers} value={orderSupplier} onChange={setOrderSupplier} />
            </div>
            <div className="min-w-[180px] flex-1">
              <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Conditions (facultatif)</label>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Délai de livraison, règlement, remarque…"
                className="h-8 py-1 text-xs"
              />
            </div>
            <div className="text-right text-[11px] leading-4">
              <p className="text-slate-500">
                {selectedRows.length} ligne{selectedRows.length > 1 ? 's' : ''} · {qtyOf(selectedUnits)} u
              </p>
              <p className="font-mono font-bold text-slate-900 dark:text-slate-50"><Money value={selectedCost} layout="inline" /></p>
            </div>
            <Button
              size="sm"
              disabled={busy || selectedRows.length === 0 || !orderSupplier || !branch}
              onClick={() => void generate()}
              icon={<Icon path={icons.print} className="h-4 w-4" />}
            >
              {busy ? 'Génération…' : 'Générer le bon de commande'}
            </Button>
          </div>
          {actionError && (
            <p className="mt-1 text-xs font-semibold text-rose-700 dark:text-rose-300">{actionError}</p>
          )}
          {selectedRows.length === 0 && (
            <p className="mt-1 text-[11px] text-slate-500">Cochez au moins une ligne avec une quantité supérieure à zéro.</p>
          )}
        </div>
      )}

      {printing && doc && (
        <InvoicePrintOverlay
          intro="Bon de commande — aperçu avant impression."
          onClose={() => {
            setPrinting(false)
            setDoc(null)
          }}
        >
          <PurchaseOrderDocument doc={doc} />
        </InvoicePrintOverlay>
      )}

      <AddProductModal
        open={addOpen}
        existing={new Set(rows.map((row) => row.variant))}
        canCost={canCost}
        onClose={() => setAddOpen(false)}
        onPick={addManualRow}
      />
    </div>
  )
}

/** Sélecteur fournisseur cherchable : tapez les premières lettres du nom ou du code. */
function SupplierPicker({
  suppliers,
  value,
  onChange,
}: {
  suppliers: Supplier[]
  value: string
  onChange: (value: string) => void
}) {
  const selected = suppliers.find((supplier) => String(supplier.id) === value)
  const labelOfSupplier = (supplier: Supplier) => `${supplier.name}${supplier.code ? ` · ${supplier.code}` : ''}`
  const [text, setText] = useState(selected ? labelOfSupplier(selected) : '')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()

  useEffect(() => {
    if (!open) setText(selected ? labelOfSupplier(selected) : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, open])

  const typed = text.trim().toLowerCase()
  const selectedLabel = selected ? labelOfSupplier(selected).toLowerCase() : ''
  const matches = suppliers.filter(
    (supplier) =>
      !typed ||
      typed === selectedLabel ||
      supplier.name.toLowerCase().includes(typed) ||
      (supplier.code || '').toLowerCase().includes(typed),
  )
  const visibleMatches = matches.slice(0, 80)

  const choose = (supplier: Supplier) => {
    onChange(String(supplier.id))
    setText(labelOfSupplier(supplier))
    setOpen(false)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setHighlight((index) => Math.min(Math.max(visibleMatches.length - 1, 0), index + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlight((index) => Math.max(0, index - 1))
    } else if (event.key === 'Enter' && open) {
      const picked = visibleMatches[highlight]
      if (picked) {
        event.preventDefault()
        event.stopPropagation()
        choose(picked)
      }
    } else if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div className="relative">
      <Input
        value={text}
        onChange={(event) => {
          const next = event.target.value
          setText(next)
          setOpen(true)
          setHighlight(0)
          if (selected && next !== labelOfSupplier(selected)) onChange('')
        }}
        onFocus={(event) => {
          setOpen(true)
          setHighlight(0)
          event.currentTarget.select()
        }}
        onBlur={() => {
          window.setTimeout(() => setOpen(false), 120)
        }}
        onKeyDown={onKeyDown}
        placeholder="Choisir un fournisseur (tapez pour filtrer)…"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-controls={listboxId}
        aria-activedescendant={open && visibleMatches[highlight] ? `${listboxId}-${visibleMatches[highlight].id}` : undefined}
        autoComplete="off"
        className="h-8 py-1 text-xs"
      />
      {open && (
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          className="absolute bottom-full left-0 z-40 mb-1 max-h-56 w-[22rem] max-w-[80vw] overflow-auto border border-slate-300 bg-white shadow-lg dark:border-white/15 dark:bg-slate-900"
        >
          {visibleMatches.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-slate-500">Aucun fournisseur ne correspond.</p>
          ) : (
            visibleMatches.map((supplier, index) => (
              <button
                key={supplier.id}
                id={`${listboxId}-${supplier.id}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={String(supplier.id) === value}
                onMouseDown={(event) => {
                  event.preventDefault()
                  choose(supplier)
                }}
                onMouseEnter={() => setHighlight(index)}
                className={cx(
                  'flex w-full items-center justify-between gap-2 px-2 py-1 text-left text-xs',
                  index === highlight
                    ? 'bg-teal-700 text-white'
                    : String(supplier.id) === value
                      ? 'bg-teal-50 text-teal-900 dark:bg-teal-950/50 dark:text-teal-200'
                      : 'text-slate-700 dark:text-slate-200',
                )}
              >
                <span className="truncate font-semibold">{supplier.name}</span>
                <span className={cx('shrink-0 font-mono text-[10px]', index === highlight ? 'text-teal-100' : 'text-slate-400')}>
                  {supplier.code}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

/** Ajout d'un produit non vendu sur la période : recherche par nom, code ou code-barres, puis quantité. */
function AddProductModal({
  open,
  existing,
  canCost,
  onClose,
  onPick,
}: {
  open: boolean
  existing: Set<number>
  canCost: boolean
  onClose: () => void
  onPick: (variant: ProductVariant, product: Product, quantity: number) => void
}) {
  const view = useAsync(() => productsApi.list({ status: 'active', ordering: 'name' }), [open], open)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<{ variant: ProductVariant; product: Product } | null>(null)
  const [quantity, setQuantity] = useState('1')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) {
      setQuery('')
      setPicked(null)
      setQuantity('1')
      setError('')
    }
  }, [open])

  const search = query.trim().toLowerCase()
  const options = useMemo(() => {
    const rows: { variant: ProductVariant; product: Product; label: string }[] = []
    for (const product of view.data ?? []) {
      for (const variant of product.variants) {
        if (variant.status === 'archived') continue
        const variantName = (variant.name || '').trim()
        const generic = variantName.toLowerCase() === 'standard' || variantName.toLowerCase() === 'par défaut' || variantName.toLowerCase() === 'defaut'
        const label = variantName && !generic ? `${product.name} · ${variantName}` : product.name
        rows.push({ variant, product, label })
      }
    }
    rows.sort((a, b) => a.label.localeCompare(b.label, 'fr'))
    if (!search) return rows.slice(0, 60)
    return rows
      .filter(
        (row) =>
          row.label.toLowerCase().includes(search) ||
          row.variant.sku.toLowerCase().includes(search) ||
          (row.variant.barcode || '').toLowerCase().includes(search),
      )
      .slice(0, 80)
  }, [view.data, search])

  function submit() {
    if (!picked) {
      setError('Choisissez d’abord un produit dans la liste.')
      return
    }
    const canonical = parseDecimalInput(quantity.trim(), 3)
    if (canonical === null || !(Number(canonical) > 0)) {
      setError('Quantité invalide : nombre strictement positif, format Excel, 3 décimales max (ex. 2 ou 0.500).')
      return
    }
    onPick(picked.variant, picked.product, Number(canonical))
  }

  const pickedLabel =
    picked && picked.variant.name && picked.variant.name.trim().toLowerCase() !== 'standard' && picked.variant.name.trim().toLowerCase() !== 'par défaut'
      ? `${picked.product.name} · ${picked.variant.name}`
      : picked?.product.name

  return (
    <Modal
      open={open}
      title="Ajouter un produit à la réquisition"
      subtitle="Produit non vendu sur la période : tapez son nom, choisissez-le puis indiquez la quantité à commander."
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          {picked && (
            <span className="mr-auto truncate text-[11px] text-slate-500">
              Sélection : <strong className="text-slate-700 dark:text-slate-200">{pickedLabel}</strong>
            </span>
          )}
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button onClick={submit} disabled={!picked} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
            Ajouter à la réquisition
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Icon path={icons.search} className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setPicked(null)
                setError('')
              }}
              placeholder="Nom du produit, SKU ou code-barres…"
              data-enter-ignore
              autoFocus
              className="h-8 py-1 pl-8 text-xs"
            />
          </div>
          <div>
            <label className="mb-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Quantité</label>
            <Input
              type="text"
              inputMode="decimal"
              value={quantity}
              onChange={(event) => {
                setQuantity(event.target.value)
                setError('')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submit()
                }
              }}
              className="h-8 w-24 px-2 py-1 text-right font-mono text-xs"
            />
          </div>
        </div>
        {error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{error}</p>}
        {view.loading && options.length === 0 ? (
          <Skeleton rows={4} />
        ) : view.error ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : options.length === 0 ? (
          <p className="border border-slate-200 px-3 py-4 text-center text-xs text-slate-500 dark:border-white/10">
            Aucun produit actif ne correspond à cette recherche.
          </p>
        ) : (
          <div className="max-h-[42vh] overflow-auto border border-slate-300 bg-white dark:border-white/10 dark:bg-slate-900">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10">
                <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                  <th className="border-b border-teal-950/40 px-2 py-1.5">Produit</th>
                  <th className="border-b border-l border-teal-950/40 px-2 py-1.5">SKU</th>
                  <th className="border-b border-l border-teal-950/40 px-2 py-1.5 text-right">Stock</th>
                  {canCost && <th className="border-b border-l border-teal-950/40 px-2 py-1.5 text-right">Prix achat</th>}
                </tr>
              </thead>
              <tbody>
                {options.map(({ variant, product, label }) => {
                  const active = picked?.variant.id === variant.id
                  return (
                    <tr
                      key={variant.id}
                      onClick={() => {
                        setPicked({ variant, product })
                        setError('')
                      }}
                      className={cx(
                        'cursor-pointer border-b border-slate-200 odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60 dark:hover:bg-teal-950/40',
                        active && 'bg-teal-50/80 dark:bg-teal-950/50',
                      )}
                    >
                      <td className="px-2 py-1 font-semibold text-slate-800 dark:text-slate-100">
                        {label}
                        {existing.has(variant.id) && <span className="ml-1.5 text-[10px] font-normal text-teal-700 dark:text-teal-300">(déjà dans la liste)</span>}
                      </td>
                      <td className="border-l border-slate-100 px-2 py-1 font-mono text-[11px] text-slate-500 dark:border-white/5">{variant.sku}</td>
                      <td className="border-l border-slate-100 px-2 py-1 text-right font-mono dark:border-white/5">{variant.stock === null ? '—' : qtyOf(variant.stock)}</td>
                      {canCost && (
                        <td className="border-l border-slate-100 px-2 py-1 text-right font-mono dark:border-white/5">
                          <Money value={variant.cost} layout="inline" />
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  )
}

