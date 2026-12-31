/**
 * Catalogue de la caisse : recherche, filtres de colonnes, vues grille/liste et rendu fenêtré.
 *
 * L'état de recherche vit ici (et non dans `Pos`) pour qu'une frappe ne re-rende que la liste,
 * jamais le panier ni les modales. Les lignes et les cartes sont mémoïsées, la saisie est différée
 * (`useDeferredValue`) pour que le champ reste instantané même avec plusieurs milliers de produits,
 * et les éléments hors écran sont sautés au rendu (`content-visibility`).
 */

import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Badge, Button, ErrorState, Icon, Input, Select, Skeleton, cx, icons } from '../components/ui'
import { parseDecimalInput, plural, qty } from '../lib/format'
import { Money } from '../components/Money'
import { mediaUrl } from '../lib/media'
import { unitShort } from '../lib/units'

/** Article manipulable par la caisse (catalogue, panier, modales). */
export type Item = {
  variant: { id: number }
  productId: number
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
  /** Type métier du produit : simple, weighted, batch, service, combo. */
  type: string
  trackStock: boolean
  isWeighted: boolean
}

/** Un article proposé en caisse : les produits à stock suivi en rupture (0 ou négatif) sont masqués. */
function visibleInPosCatalog(item: Item): boolean {
  if (!item.trackStock) return true
  if (item.stock !== null) return item.stock > 0
  return item.stockState !== 'out'
}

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

/**
 * Filtre numérique façon tableur : « 5 », « =5 », « >5 », « >=5 », « <5 », « <=5 ».
 * Le nombre suit la grammaire Excel (« 1,234 » = 1234, « 12.5 » ou « 12,5 » = 12.5).
 */
function matchNumberFilter(value: number | null, raw: string): boolean {
  const text = raw.trim()
  if (!text) return true
  if (value === null || !Number.isFinite(value)) return false
  const match = text.match(/^(>=|<=|>|<|=)?\s*(.+)$/)
  if (!match) return true
  const canonical = parseDecimalInput(match[2].trim(), 12, true)
  if (canonical === null) return true
  const target = Number(canonical)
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
  'h-8 w-full min-w-0 rounded border border-teal-600/50 bg-white px-1.5 text-[11px] font-medium text-slate-800 placeholder:text-slate-400 focus:border-teal-300 focus:outline-none dark:bg-slate-800 dark:text-slate-100'

/** Nombre de produits rendus d'abord, puis ajoutés par palier : 10 000 lignes d'un coup figent la caisse. */
const CATALOG_STEP = 120

/** Navigation clavier de proche en proche dans le catalogue (lignes ou vignettes). */
function movePosFocus(current: HTMLElement, delta: number): boolean {
  const scope = current.closest('[data-pos-catalog]')
  if (!scope) return false
  const items = Array.from(scope.querySelectorAll<HTMLElement>('[data-pos-item]'))
  const index = items.indexOf(current)
  const next = items[index + delta]
  if (!next) return false
  next.focus()
  return true
}

/** Casse et accents indifférents : « gelule » trouve « GÉLULE » sans attendre la bonne orthographe. */
function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/** Entrée du catalogue pré-normalisée pour filtrer des milliers de références sans re-lowercaser à chaque frappe. */
type CatalogEntry = {
  item: Item
  nameLower: string
  skuLower: string
  haystack: string
  categoryLabel: string
  categoryLower: string
}

export type PosCatalogProps = {
  items: Item[]
  cats: { id: number; name: string }[]
  loaded: boolean
  loading: boolean
  error: string | null
  onRetry: () => void
  notice: string
  branchName: string
  showStockQty: boolean
  selectedVariantId: number | null
  onSelectVariant: (id: number) => void
  onPick: (item: Item) => void
  parkedCount: number
  proformaCount: number
  onScan: () => void
  onHold: () => void
  onProforma: () => void
  onEquivalents: () => void
}

type CatalogItemProps = {
  entry: CatalogEntry
  index: number
  selected: boolean
  showStockQty: boolean
  onSelectVariant: (id: number) => void
  onPick: (item: Item) => void
  onAdvanceFocus: (event: ReactKeyboardEvent<HTMLElement>, delta: number) => void
}

/** Vignette memoïsée : seule la carte sélectionnée change au survol, pas les autres. */
const CatalogCard = memo(function CatalogCard({
  entry,
  index,
  selected,
  showStockQty,
  onSelectVariant,
  onPick,
  onAdvanceFocus,
}: CatalogItemProps) {
  const p = entry.item
  return (
    <button
      type="button"
      data-pos-item
      data-pos-index={index}
      data-variant-id={p.variant.id}
      onClick={() => {
        onSelectVariant(p.variant.id)
        onPick(p)
      }}
      onFocus={() => onSelectVariant(p.variant.id)}
      onMouseEnter={() => onSelectVariant(p.variant.id)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          onAdvanceFocus(event, event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1)
        }
      }}
      title="Entrée : ajouter au panier · Alt+R : signaler une rupture"
      className={cx(
        'touch-btn flex flex-col items-start gap-1 border bg-white p-3 text-left transition hover:border-teal-600 active:scale-[0.98]',
        'border-slate-200 dark:border-white/10 dark:bg-slate-900',
        '[content-visibility:auto] [contain-intrinsic-size:auto_140px]',
        p.stock === 0 && 'opacity-60',
        p.stockState === 'out' && 'opacity-60',
        selected && 'ring-1 ring-inset ring-teal-600 dark:ring-teal-400',
      )}
    >
      <div className="flex w-full items-start justify-between">
        {p.image ? (
          <img src={mediaUrl(p.image)} alt="" loading="lazy" decoding="async" className="h-9 w-9 rounded-xl object-cover" />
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
      <p className="w-full break-all text-left text-[11px] text-slate-400" title={p.sku}>
        {p.sku}
      </p>
      <div className="mt-1 flex w-full items-end justify-between">
        <span className="text-base font-extrabold text-teal-800 dark:text-teal-300"><Money value={p.price} layout="inline" /></span>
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
  )
})

/** Ligne de tableau memoïsée : ne re-rend que si son rang, sa sélection ou son contenu changent. */
const CatalogRow = memo(function CatalogRow({
  entry,
  index,
  selected,
  showStockQty,
  onSelectVariant,
  onPick,
  onAdvanceFocus,
}: CatalogItemProps) {
  const p = entry.item
  return (
    <tr
      data-pos-item
      data-pos-index={index}
      data-variant-id={p.variant.id}
      tabIndex={0}
      onClick={() => {
        onSelectVariant(p.variant.id)
        onPick(p)
      }}
      onFocus={() => onSelectVariant(p.variant.id)}
      onMouseEnter={() => onSelectVariant(p.variant.id)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          onAdvanceFocus(event, event.key === 'ArrowDown' ? 1 : -1)
          return
        }
        if (event.key === 'Enter' && event.target === event.currentTarget) {
          event.preventDefault()
          onPick(p)
        }
      }}
      title="Cliquer ou Entrée : ajouter au panier · Alt+R : signaler une rupture"
      className={cx(
        'cursor-pointer border-b border-slate-100 transition odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 focus:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/50 dark:hover:bg-teal-500/10 dark:focus:bg-teal-500/10',
        '[content-visibility:auto] [contain-intrinsic-size:auto_30px]',
        p.stock === 0 && 'opacity-55',
        p.stockState === 'out' && 'opacity-55',
        selected && 'ring-1 ring-inset ring-teal-600 dark:ring-teal-400',
      )}
    >
      <td className="overflow-hidden px-2 py-[5px] text-center font-mono text-[10px] text-slate-400">{index + 1}</td>
      <td className="overflow-hidden border-l border-slate-100 px-2 py-[5px] font-mono text-[11px] text-slate-500 dark:border-white/5">
        <span className="block truncate">{p.sku}</span>
      </td>
      <td className="overflow-hidden border-l border-slate-100 px-2 py-[5px] dark:border-white/5">
        <div className="flex min-w-0 items-center gap-1.5">
          {p.image ? (
            <img src={mediaUrl(p.image)} alt="" loading="lazy" decoding="async" className="h-5 w-5 shrink-0 object-cover" />
          ) : null}
          <span className="min-w-0 truncate text-[12px] font-semibold text-slate-800 dark:text-slate-100">{p.name}</span>
          {p.barcode && (
            <span className="hidden shrink-0 font-mono text-[10px] text-slate-400 xl:inline">{p.barcode}</span>
          )}
        </div>
      </td>
      <td className="overflow-hidden border-l border-slate-100 px-2 py-[5px] text-[11px] text-slate-500 dark:border-white/5">
        <span className="block truncate">{entry.categoryLabel}</span>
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
        <Money value={p.price} layout="inline" />
      </td>
      <td className="border-l border-slate-100 px-2 py-[5px] text-center dark:border-white/5">
        <span className="inline-grid h-5 w-5 place-items-center bg-teal-700 text-white">
          <Icon path={icons.plus} className="h-3 w-3" />
        </span>
      </td>
    </tr>
  )
})

export const PosCatalog = memo(function PosCatalog({
  items,
  cats,
  loaded,
  loading,
  error,
  onRetry,
  notice,
  branchName,
  showStockQty,
  selectedVariantId,
  onSelectVariant,
  onPick,
  parkedCount,
  proformaCount,
  onScan,
  onHold,
  onProforma,
  onEquivalents,
}: PosCatalogProps) {
  const [cat, setCat] = useState<number | 'all'>('all')
  const [catQuery, setCatQuery] = useState('')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'grid' | 'list'>('list')
  const [visibleCount, setVisibleCount] = useState(CATALOG_STEP)
  const [colWidths, setColWidths] = useState<Record<ColKey, number>>(loadColWidths)
  const colDrag = useRef<{ key: ColKey; startX: number; startW: number; width: number } | null>(null)
  const [filters, setFilters] = useState<ColFilters>(EMPTY_FILTERS)

  // La frappe reste immédiate dans le champ ; le filtrage et le rendu de la liste suivent en fond.
  const deferredQuery = useDeferredValue(query)
  const deferredFilters = useDeferredValue(filters)

  const availableItems = useMemo(() => items.filter(visibleInPosCatalog), [items])
  const categoryNames = useMemo(() => new Map(cats.map((c) => [c.id, c.name])), [cats])
  const catCounts = useMemo(() => {
    const counts = new Map<number, number>()
    for (const item of availableItems) {
      if (item.category !== null) counts.set(item.category, (counts.get(item.category) ?? 0) + 1)
    }
    return counts
  }, [availableItems])
  const visibleCats = useMemo(() => {
    const needle = catQuery.trim().toLowerCase()
    return cats.filter((c) => {
      if (!(catCounts.get(c.id) ?? 0)) return false
      if (cat !== 'all' && c.id === cat) return true
      return !needle || c.name.toLowerCase().includes(needle)
    })
  }, [cats, catCounts, cat, catQuery])

  const entries = useMemo<CatalogEntry[]>(
    () =>
      availableItems.map((item) => {
        const categoryLabel = item.category === null ? '—' : categoryNames.get(item.category) ?? '—'
        return {
          item,
          nameLower: fold(item.name),
          skuLower: item.sku.toLowerCase(),
          haystack: fold(`${item.name} ${item.barcode}`),
          categoryLabel,
          categoryLower: fold(categoryLabel),
        }
      }),
    [availableItems, categoryNames],
  )

  const list = useMemo(() => {
    const q = fold(deferredQuery.trim())
    return entries
      .filter((entry) => (cat === 'all' ? true : entry.item.category === cat))
      .filter((entry) => (!q ? true : entry.nameLower.includes(q) || entry.skuLower.includes(q) || entry.item.barcode.includes(q)))
  }, [entries, cat, deferredQuery])

  const fSku = fold(deferredFilters.sku.trim())
  const fName = fold(deferredFilters.name.trim())
  const fCat = fold(deferredFilters.category.trim())
  const fStock = deferredFilters.stock
  const fPrice = deferredFilters.price
  const filtersActive = Boolean(fSku || fName || fCat || fStock.trim() || fPrice.trim())

  const tableList = useMemo(() => {
    if (!filtersActive) return list
    return list.filter((entry) => {
      if (fSku && !entry.skuLower.includes(fSku)) return false
      if (fName && !entry.haystack.includes(fName)) return false
      if (fCat && !entry.categoryLower.includes(fCat)) return false
      if (showStockQty && !matchNumberFilter(entry.item.stock, fStock)) return false
      if (!matchNumberFilter(entry.item.price, fPrice)) return false
      return true
    })
  }, [list, fSku, fName, fCat, fStock, fPrice, filtersActive, showStockQty])

  const visibleList = view === 'list' ? tableList : list
  const shown = useMemo(() => visibleList.slice(0, visibleCount), [visibleList, visibleCount])

  // Pendant la frappe, une liste vide passagère ne doit pas afficher « Aucun produit trouvé » :
  // le message n'apparaît qu'une fois la recherche et les filtres stabilisés.
  const isEmpty = visibleList.length === 0
  const emptyKey = `${query}|${filters.sku}|${filters.name}|${filters.category}|${cat}|${view}|${visibleList.length}`
  const [settledEmptyKey, setSettledEmptyKey] = useState('')
  useEffect(() => {
    if (!isEmpty) return
    const timer = window.setTimeout(() => setSettledEmptyKey(emptyKey), 450)
    return () => window.clearTimeout(timer)
  }, [isEmpty, emptyKey])
  const emptySettled = isEmpty && settledEmptyKey === emptyKey

  const loadMore = useCallback(() => setVisibleCount((count) => count + CATALOG_STEP), [])
  /** Toute nouvelle frappe, filtre, rayon ou vue repart du premier palier. */
  const resetWindow = () => setVisibleCount(CATALOG_STEP)

  // Un catalogue remplacé (changement de branche, rechargement) repart aussi du premier palier.
  const [loadedItems, setLoadedItems] = useState(availableItems)
  if (availableItems !== loadedItems) {
    setLoadedItems(availableItems)
    setVisibleCount(CATALOG_STEP)
  }

  // Lus au clavier sans recréer le callback à chaque frappe (qui ferait re-rendre toutes les lignes).
  const windowRef = useRef({ total: 0, visible: visibleCount })
  useEffect(() => {
    windowRef.current = { total: visibleList.length, visible: visibleCount }
  }, [visibleList.length, visibleCount])
  const advanceFocus = useCallback((event: ReactKeyboardEvent<HTMLElement>, delta: number) => {
    if (movePosFocus(event.currentTarget, delta)) return
    const { total, visible } = windowRef.current
    if (delta < 0 || visible >= total) return
    const currentIndex = Number(event.currentTarget.dataset.posIndex ?? '0')
    const targetIndex = currentIndex + delta
    setVisibleCount((count) => Math.max(count + CATALOG_STEP, targetIndex + 1))
    requestAnimationFrame(() => {
      const nodes = document.querySelectorAll<HTMLElement>('[data-pos-catalog] [data-pos-item]')
      nodes[targetIndex]?.focus()
    })
  }, [])

  const colTotal = 36 + 44 + (Object.keys(COL_MIN) as ColKey[]).reduce((s, key) => s + colWidths[key], 0)

  function startColResize(event: ReactPointerEvent<HTMLSpanElement>, key: ColKey) {
    event.preventDefault()
    event.stopPropagation()
    colDrag.current = { key, startX: event.clientX, startW: colWidths[key], width: colWidths[key] }
    event.currentTarget.setPointerCapture(event.pointerId)
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
  }

  function moveColResize(event: ReactPointerEvent<HTMLSpanElement>) {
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

  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-3 min-[1200px]:order-2" data-pos-catalog>
      <div className="sticky top-0 z-20 -mx-1 shrink-0 space-y-2 border-b border-slate-200 bg-paper/95 px-1 pb-2 pt-1 backdrop-blur min-[1200px]:static min-[1200px]:z-auto dark:border-white/10 dark:bg-slate-950/95">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                resetWindow()
              }}
              placeholder="Rechercher produit, SKU, code-barres…"
              className="pl-10"
              data-shortcut-search
              data-enter-ignore
            />
          </div>
          <div className="flex overflow-hidden border border-slate-300 dark:border-white/15" role="group" aria-label="Affichage du catalogue">
            <button
              type="button"
              aria-label="Vue grille — vignettes"
              aria-pressed={view === 'grid'}
              title="Vue grille — vignettes"
              onClick={() => {
                setView('grid')
                resetWindow()
              }}
              className={cx(
                'grid h-11 w-11 place-items-center transition',
                view === 'grid' ? 'bg-teal-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
              )}
            >
              <Icon path={icons.grid} className="h-4 w-4" />
            </button>
            <button
              type="button"
              aria-label="Vue liste compacte — tableau dense"
              aria-pressed={view === 'list'}
              title="Vue liste compacte — tableau dense"
              onClick={() => {
                setView('list')
                resetWindow()
              }}
              className={cx(
                'grid h-11 w-11 place-items-center transition',
                view === 'list' ? 'bg-teal-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-white/10',
              )}
            >
              <Icon path={icons.list} className="h-4 w-4" />
            </button>
          </div>
          <Button variant="outline" icon={<Icon path={icons.scan} className="h-4 w-4" />} onClick={onScan}>
            Scanner
          </Button>
          <Button variant="outline" icon={<Icon path={icons.clock} className="h-4 w-4" />} onClick={onHold}>
            En attente{parkedCount ? ` (${parkedCount})` : ''}
          </Button>
          <Button variant="outline" icon={<Icon path={icons.receipt} className="h-4 w-4" />} onClick={onProforma}>
            Proforma{proformaCount ? ` (${proformaCount})` : ''}
          </Button>
          <Button
            variant="outline"
            icon={<Icon path={icons.box} className="h-4 w-4" />}
            title="Produits en relation : rechercher un produit et voir ses équivalents (Ctrl+E)"
            onClick={onEquivalents}
          >
            Équivalents
          </Button>
        </div>
        {loaded && (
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
              onChange={(e) => {
                setCat(e.target.value === 'all' ? 'all' : Number(e.target.value))
                resetWindow()
              }}
              className="h-9 w-auto! min-w-[200px] py-1! text-xs"
            >
              <option value="all">Tous les rayons ({availableItems.length})</option>
              {!visibleCats.length && (
                <option value="" disabled>
                  Aucun rayon trouvé
                </option>
              )}
              {visibleCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({catCounts.get(c.id) ?? 0})
                </option>
              ))}
            </Select>
            <div className="relative w-40 min-w-[140px] flex-1 sm:max-w-[240px]">
              <Icon path={icons.search} className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <Input
                value={catQuery}
                onChange={(e) => setCatQuery(e.target.value)}
                placeholder="Rechercher un rayon…"
                aria-label="Rechercher un rayon"
                title="Filtrer la liste des rayons par nom"
                className="h-9 py-1 pl-8 text-xs"
                data-enter-ignore
              />
            </div>
            <span
              className="ml-auto hidden text-[10px] font-semibold leading-tight text-slate-400 lg:inline"
              title="Sélectionnez un produit (flèches ou clic) puis Alt+R pour signaler une rupture, Ctrl+E pour ouvrir les produits en relation. F8 ouvre l’encaissement."
            >
              Alt+R rupture · Ctrl+E équivalents · F8 encaisser
            </span>
          </div>
        )}
      </div>

      {error ? (
        <div className="border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
          <ErrorState message={error} onRetry={onRetry} />
        </div>
      ) : loading && !loaded ? (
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
            !emptySettled ? (
              <div
                aria-hidden="true"
                className="min-h-[220px] border border-dashed border-slate-200 dark:border-white/10"
              />
            ) : (
            <div className="border border-dashed border-slate-300 py-16 text-center dark:border-white/15">
              <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Aucun produit trouvé</p>
              <p className="mt-1 text-xs text-slate-500">
                {availableItems.length
                  ? filtersActive && view === 'list'
                    ? 'Aucun produit ne correspond aux filtres de colonnes.'
                    : 'Modifiez la recherche ou changez de catégorie.'
                  : items.length
                    ? `Aucun produit en stock sur ${branchName}.`
                    : `Aucune variante active vendable sur ${branchName}.`}
              </p>
              {filtersActive && view === 'list' && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="mt-3"
                  onClick={() => {
                    setFilters(EMPTY_FILTERS)
                    resetWindow()
                  }}
                >
                  Effacer les filtres
                </Button>
              )}
            </div>
            )
          ) : view === 'grid' ? (
            <div data-list-zoom className="grid auto-rows-max grid-cols-2 gap-3 sm:grid-cols-3 min-[1200px]:min-h-0 min-[1200px]:flex-1 min-[1200px]:content-start min-[1200px]:overflow-y-auto 2xl:grid-cols-4">
              {shown.map((entry, index) => (
                <CatalogCard
                  key={entry.item.variant.id}
                  entry={entry}
                  index={index}
                  selected={selectedVariantId === entry.item.variant.id}
                  showStockQty={showStockQty}
                  onSelectVariant={onSelectVariant}
                  onPick={onPick}
                  onAdvanceFocus={advanceFocus}
                />
              ))}
              {visibleList.length > visibleCount && (
                <div className="col-span-full py-1 text-center">
                  <CatalogMore remaining={visibleList.length - visibleCount} onMore={loadMore} />
                </div>
              )}
            </div>
          ) : (
            <div className="max-h-[calc(100vh-8.5rem)] min-h-[320px] overflow-auto border border-slate-300 bg-white min-[1200px]:max-h-none min-[1200px]:min-h-0 min-[1200px]:flex-1 dark:border-white/10 dark:bg-slate-900">
              <table className="w-full min-w-[760px] table-fixed border-collapse text-left">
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
                        onChange={(e) => {
                          setFilters((f) => ({ ...f, sku: e.target.value }))
                          resetWindow()
                        }}
                        placeholder="SKU…"
                        aria-label="Filtrer par code produit"
                        data-enter-ignore
                        className={filterInput}
                      />
                    </th>
                    <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                      <input
                        value={filters.name}
                        onChange={(e) => {
                          setFilters((f) => ({ ...f, name: e.target.value }))
                          resetWindow()
                        }}
                        placeholder="Nom ou code-barres…"
                        aria-label="Filtrer par produit ou code-barres"
                        data-enter-ignore
                        className={filterInput}
                      />
                    </th>
                    <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                      <input
                        value={filters.category}
                        onChange={(e) => {
                          setFilters((f) => ({ ...f, category: e.target.value }))
                          resetWindow()
                        }}
                        placeholder="Rayon…"
                        aria-label="Filtrer par catégorie"
                        data-enter-ignore
                        className={filterInput}
                      />
                    </th>
                    <th className="border-b border-l border-teal-950/40 bg-teal-800 px-1 py-1 dark:bg-teal-900">
                      {showStockQty ? (
                        <input
                          value={filters.stock}
                          onChange={(e) => {
                            setFilters((f) => ({ ...f, stock: e.target.value }))
                            resetWindow()
                          }}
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
                        onChange={(e) => {
                          setFilters((f) => ({ ...f, price: e.target.value }))
                          resetWindow()
                        }}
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
                  {shown.map((entry, index) => (
                    <CatalogRow
                      key={entry.item.variant.id}
                      entry={entry}
                      index={index}
                      selected={selectedVariantId === entry.item.variant.id}
                      showStockQty={showStockQty}
                      onSelectVariant={onSelectVariant}
                      onPick={onPick}
                      onAdvanceFocus={advanceFocus}
                    />
                  ))}
                  {visibleList.length > visibleCount && (
                    <tr>
                      <td colSpan={7} className="border-b border-slate-100 px-2 py-2 text-center dark:border-white/5">
                        <CatalogMore remaining={visibleList.length - visibleCount} onMore={loadMore} />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  )
})

/** Bouton « afficher la suite » : se déclenche aussi seul quand il entre dans la vue, au défilement. */
function CatalogMore({ remaining, onMore }: { remaining: number; onMore: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onMore()
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [onMore, remaining])
  return (
    <button
      ref={ref}
      type="button"
      onClick={onMore}
      className="px-3 py-1.5 text-xs font-semibold text-teal-800 underline-offset-2 hover:underline dark:text-teal-300"
    >
      Afficher la suite ({plural(remaining, 'produit')} restant{remaining > 1 ? 's' : ''})
    </button>
  )
}

export function StockBadge({ item, showQty }: { item: Item; showQty: boolean }) {
  if (item.type === 'service' || !item.trackStock) return <Badge tone="slate">Service</Badge>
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
