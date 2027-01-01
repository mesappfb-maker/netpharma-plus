import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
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
  Skeleton,
  Table,
  Toggle,
  icons,
  cx,
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { CsvImport } from '../components/CsvImport'
import { ProductHistoryView } from '../components/ProductHistory'
import { ProductDocumentsPanel } from '../components/ProductDocuments'
import { BarcodeLabelsModal } from '../components/BarcodeLabels'
import { auth, products } from '../api/resources'
import { ApiError, apiFailure, type Query } from '../api/client'
import { useAsync, useMutation } from '../api/useAsync'
import type { BulkMarginResult, Category, EquivalentItem, Product, ProductVariant } from '../api/types'
import { num, parseDecimalInput, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'
import { mediaUrl } from '../lib/media'
import { PRODUCT_TYPES, defaultBaseUnit, typeLabel, unitLabel, unitsForProfile } from '../lib/units'

const PER_PAGE = 100

type SortKey = 'name' | 'sale_price' | 'variant_count'
type StockLevel = 'all' | 'low' | 'out'
type StatusFilter = 'all' | 'active' | 'inactive' | 'archived'
type DetailTab = 'fiche' | 'documents' | 'historique'

function verificationLabel(value: string): string {
  if (value === 'verifie') return 'Vérifié'
  if (value === 'a-confirmer') return 'À confirmer'
  if (value === 'non-verifie') return 'Non vérifié'
  return 'À compléter'
}

function verificationTone(value: string): 'green' | 'amber' | 'slate' {
  if (value === 'verifie') return 'green'
  if (value === 'a-confirmer') return 'amber'
  return 'slate'
}

/** Nettoie une saisie de prix : chiffres et séparateurs uniquement, jamais de lettre ni de symbole. */
function sanitizePriceText(raw: string): string {
  return raw.replace(/[^0-9., \u00a0\u202f'’]/g, '').slice(0, 24)
}

function excelNumber(value: string | number | null, maxFractionDigits = 2): string {
  if (value === null || value === '') return '—'
  return num(value).toLocaleString('en-US', { maximumFractionDigits: maxFractionDigits })
}

function marginLabel(value: string | null): string {
  if (value === null || value === '') return '—'
  return `${excelNumber(value)} %`
}

export default function Products() {
  const { branch, can } = useApp()
  const isPharmacy = branch?.business_type === 'pharmacy'
  const canManage = can('product.manage')
  const canPrice = can('product.price')
  // Sans `product.cost`, ni coût ni marge ne s'affichent (et le filtre marge n'est pas envoyé).
  const canCost = can('product.cost')
  const canImport = can('product.import')

  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [cat, setCat] = useState('all')
  const [unit, setUnit] = useState('all')
  const [status, setStatus] = useState<StatusFilter>('active')
  const [level, setLevel] = useState<StockLevel>('all')
  const [marginMin, setMarginMin] = useState('')
  const [marginMax, setMarginMax] = useState('')
  const [marginMinQuery, setMarginMinQuery] = useState('')
  const [marginMaxQuery, setMarginMaxQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('name')
  const [asc, setAsc] = useState(true)
  const [page, setPage] = useState(1)

  const [formFor, setFormFor] = useState<{ product: Product | null } | null>(null)
  const [detail, setDetail] = useState<Product | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('fiche')
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [variantForm, setVariantForm] = useState<{ product: Product; variant: ProductVariant | null } | null>(null)
  const [variantArchive, setVariantArchive] = useState<{ product: Product; variant: ProductVariant } | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<Product | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [labelsOpen, setLabelsOpen] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [selectAllFilter, setSelectAllFilter] = useState(false)
  const [marginOpen, setMarginOpen] = useState(false)
  const [renaming, setRenaming] = useState<{ id: number; value: string } | null>(null)

  const [scanCode, setScanCode] = useState('')
  const [scanBusy, setScanBusy] = useState(false)
  const [scanResult, setScanResult] = useState<ProductVariant | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim())
      setPage(1)
    }, 350)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    const timer = setTimeout(() => {
      if (!canCost) {
        setMarginMinQuery('')
        setMarginMaxQuery('')
        return
      }
      const minParsed = marginMin.trim() === '' ? '' : parseDecimalInput(marginMin.trim(), 2, true)
      const maxParsed = marginMax.trim() === '' ? '' : parseDecimalInput(marginMax.trim(), 2, true)
      const invalid =
        minParsed === null ||
        maxParsed === null ||
        (minParsed !== '' && maxParsed !== '' && Number(minParsed) > Number(maxParsed))
      setMarginMinQuery(invalid ? '' : (minParsed ?? ''))
      setMarginMaxQuery(invalid ? '' : (maxParsed ?? ''))
      setPage(1)
    }, 350)
    return () => clearTimeout(timer)
  }, [marginMin, marginMax, canCost])

  // Un filtre change la portée d'une action en lot : l'ancienne sélection n'a plus de sens.
  useEffect(() => {
    setSelected(new Set())
    setSelectAllFilter(false)
    setRenaming(null)
  }, [search, cat, unit, status, level, marginMinQuery, marginMaxQuery, sort, asc])

  const active = Boolean(branch) && can('product.view')

  const categories = useAsync(() => products.categories({ ordering: 'name' }), [], active)
  const view = useAsync(
    () =>
      products.page({
        search: search || undefined,
        category: cat === 'all' ? undefined : Number(cat),
        base_unit: unit === 'all' ? undefined : unit,
        status: status === 'all' ? undefined : status,
        margin_min: canCost && marginMinQuery ? marginMinQuery : undefined,
        margin_max: canCost && marginMaxQuery ? marginMaxQuery : undefined,
        ordering: `${asc ? '' : '-'}${sort}`,
        low_stock_branch: level === 'low' ? branch?.id : undefined,
        out_of_stock_branch: level === 'out' ? branch?.id : undefined,
        page,
        page_size: PER_PAGE,
      }),
    [search, cat, unit, status, marginMinQuery, marginMaxQuery, sort, asc, level, branch?.id, page, canCost],
    active,
  )

  const archive = useMutation((id: number) => products.remove(id))
  const archiveVariant = useMutation((input: { id: number }) => products.updateVariant(input.id, { status: 'archived' }))
  const unitSave = useMutation(async (input: { id: number; base_unit: string }) => {
    await products.update(input.id, { base_unit: input.base_unit })
    view.refetch()
  })
  const renameSave = useMutation(async (input: { id: number; name: string }) => {
    await products.update(input.id, { name: input.name })
    view.refetch()
  })
  const [priceEdit, setPriceEdit] = useState<{
    id: number
    field: 'sale_price' | 'cost_price'
    value: string
  } | null>(null)
  const priceSave = useMutation(async (input: { id: number; field: 'sale_price' | 'cost_price'; price: string }) => {
    await products.update(input.id, input.field === 'sale_price' ? { sale_price: input.price } : { cost_price: input.price })
    view.refetch()
  })

  const [priceLocalError, setPriceLocalError] = useState('')
  function changePriceInput(fromRow: boolean, raw: string, next: { id: number; field: 'sale_price' | 'cost_price' }) {
    const clean = sanitizePriceText(raw)
    if (fromRow) setPriceEdit({ ...next, value: clean })
    if (clean !== raw) {
      setPriceLocalError(
        `Saisie refusée : chiffres uniquement (ex. ${next.field === 'sale_price' ? '5200 ou 5,200.50' : '2000 ou 2,000.50'}).`,
      )
    } else if (fromRow) {
      setPriceLocalError('')
    }
    return clean
  }
  async function commitPrice() {
    if (!priceEdit || priceSave.pending) return
    const parsed = parseDecimalInput(priceEdit.value.trim(), 2)
    if (parsed === null) {
      setPriceLocalError(
        priceEdit.field === 'sale_price'
          ? 'Prix de vente invalide : saisissez un montant au format Excel (ex. 5200 ou 5,200.50).'
          : 'Prix d’achat invalide : saisissez un montant au format Excel (ex. 2000 ou 2,000.50).',
      )
      return
    }
    setPriceLocalError('')
    if (await priceSave.run({ id: priceEdit.id, field: priceEdit.field, price: parsed })) {
      setPriceEdit(null)
    }
  }

  /** Changer l'unité de base ne touche pas le stock déjà compté : c'est une façon de lire la même quantité. */
  function changeUnit(product: Product, next: string) {
    if (next === product.base_unit) return
    void unitSave.run({ id: product.id, base_unit: next })
  }

  function startRename(product: Product) {
    renameSave.reset()
    setRenaming({ id: product.id, value: product.name })
  }

  async function commitRename() {
    if (!renaming || renameSave.pending) return
    const clean = renaming.value.trim().replace(/\s+/g, ' ')
    const current = rows.find((p) => p.id === renaming.id)?.name ?? ''
    if (!clean || clean.toUpperCase() === current.toUpperCase()) {
      setRenaming(null)
      return
    }
    if (await renameSave.run({ id: renaming.id, name: clean })) {
      setRenaming(null)
      setDetail(null)
    }
  }

  function toggleRow(id: number) {
    if (selectAllFilter) {
      setSelectAllFilter(false)
      setSelected(new Set(rows.map((r) => r.id).filter((rowId) => rowId !== id)))
      return
    }
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const rows = view.data?.results ?? []
  const total = view.data?.count ?? 0
  const pages = Math.max(1, Math.ceil(total / PER_PAGE))
  const current = Math.min(page, pages)
  const detailRow = detail ? (rows.find((p) => p.id === detail.id) ?? detail) : null
  const pageAllSelected = rows.length > 0 && (selectAllFilter || rows.every((r) => selected.has(r.id)))

  function togglePage() {
    if (pageAllSelected) {
      setSelectAllFilter(false)
      setSelected((current) => {
        if (selectAllFilter) return new Set()
        const next = new Set(current)
        for (const row of rows) next.delete(row.id)
        return next
      })
      return
    }
    setSelectAllFilter(false)
    setSelected((current) => {
      const next = new Set(current)
      for (const row of rows) next.add(row.id)
      return next
    })
  }

  async function runScan() {
    const code = scanCode.trim()
    if (!code || scanBusy) return
    setScanBusy(true)
    setScanError(null)
    setScanResult(null)
    const found = await products.scan(code)
    setScanResult(found)
    if (!found) setScanError(`Aucune variante trouvée pour « ${code} » (code-barres ou SKU).`)
    setScanBusy(false)
  }

  async function downloadFiche(id: number) {
    setPdfError(null)
    setPdfBusy(true)
    try {
      await products.fiche(id)
    } catch (error) {
      setPdfError(error instanceof ApiError ? error.message : 'Téléchargement de la fiche impossible.')
    } finally {
      setPdfBusy(false)
    }
  }

  async function confirmArchive() {
    if (!archiveTarget) return
    if (await archive.run(archiveTarget.id)) {
      setArchiveTarget(null)
      setDetail(null)
      // Dernière fiche de la page : on recule d'une page plutôt que de demander une page inexistante.
      if (rows.length <= 1 && page > 1) setPage(page - 1)
      else view.refetch()
    }
  }

  async function confirmArchiveVariant() {
    if (!variantArchive) return
    if (await archiveVariant.run({ id: variantArchive.variant.id })) {
      setVariantArchive(null)
      view.refetch()
    }
  }

  const TH =
    'sticky top-0 z-10 whitespace-nowrap border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900'

  function head(key: SortKey, label: string, align = 'text-left') {
    const active = sort === key
    return (
      <th scope="col" aria-sort={active ? (asc ? 'ascending' : 'descending') : 'none'} className={cx(TH, align)}>
        <button
          type="button"
          onClick={() => (sort === key ? setAsc((v) => !v) : (setSort(key), setAsc(true), setPage(1)))}
          className={cx(
            'inline-flex items-center gap-1 uppercase tracking-[0.07em] transition-colors hover:text-white',
            active && 'text-white',
          )}
        >
          {label}
          {active && (
            <span aria-hidden="true" className="text-[8px]">
              {asc ? '▲' : '▼'}
            </span>
          )}
        </button>
      </th>
    )
  }

  function stockBadge(variant: ProductVariant) {
    if (variant.stock === null) return 'slate' as const
    const value = num(variant.stock)
    if (value <= 0) return 'red' as const
    if (value <= num(variant.min_stock)) return 'amber' as const
    return 'green' as const
  }

  if (!branch) {
    return (
      <Card title="Catalogue produits" subtitle="Le catalogue dépend de l’entreprise de la branche active.">
        <Empty title="Aucune branche active" hint="Sélectionnez une branche dans l’entête pour charger le catalogue." />
      </Card>
    )
  }

  if (!active) {
    return (
      <Card title="Catalogue produits">
        <Empty title="Accès au catalogue refusé" hint="Cette action demande la permission « product.view »." />
      </Card>
    )
  }

  const marginMinParsed = canCost && marginMin.trim() !== '' ? parseDecimalInput(marginMin.trim(), 2, true) : ''
  const marginMaxParsed = canCost && marginMax.trim() !== '' ? parseDecimalInput(marginMax.trim(), 2, true) : ''
  const marginFilterInvalid =
    canCost &&
    (marginMinParsed === null ||
      marginMaxParsed === null ||
      (marginMinParsed !== '' && marginMaxParsed !== '' && Number(marginMinParsed) > Number(marginMaxParsed)))

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nom, marque ou SKU…"
            className="pl-10"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-44">
            <Input
              value={scanCode}
              onChange={(e) => setScanCode(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runScan()}
              placeholder="Code-barres / SKU"
              className="font-mono"
              data-enter-ignore
            />
          </div>
          <Button
            variant="outline"
            onClick={() => void runScan()}
            disabled={scanBusy || !scanCode.trim()}
            icon={<Icon path={icons.scan} className="h-4 w-4" />}
          >
            Scanner
          </Button>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {canManage && canPrice && canCost && (
            <Button
              variant="outline"
              onClick={() => setMarginOpen(true)}
              icon={<Icon path={icons.promo} className="h-4 w-4" />}
              title="Fixer ou augmenter la marge sur une sélection ou sur tout le filtre"
            >
              Marge en lot…
            </Button>
          )}
          <Button variant="outline" onClick={() => setLabelsOpen(true)} icon={<Icon path={icons.print} className="h-4 w-4" />}>
            Étiquettes
          </Button>
          {canImport && (
            <Button variant="outline" onClick={() => setImportOpen(true)} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
              Importer Excel / CSV
            </Button>
          )}
          {canManage && (
            <Button onClick={() => setFormFor({ product: null })} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
              Nouveau produit
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-56">
          <Select value={cat} onChange={(e) => { setCat(e.target.value); setPage(1) }}>
            <option value="all">Toutes catégories</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={String(c.id)}>{c.full_path || c.name}</option>
            ))}
          </Select>
        </div>
        <div className="w-48">
          <Select value={unit} onChange={(e) => { setUnit(e.target.value); setPage(1) }}>
            <option value="all">Toutes unités de base</option>
            {unitsForProfile(isPharmacy, unit === 'all' ? undefined : unit).map((u) => (
              <option key={u.value} value={u.value}>{u.label}</option>
            ))}
          </Select>
        </div>
        <div className="w-36">
          <Select value={status} onChange={(e) => { setStatus(e.target.value as StatusFilter); setPage(1) }}>
            <option value="active">Actifs</option>
            <option value="archived">Archivés</option>
            <option value="inactive">Inactifs</option>
            <option value="all">Tous statuts</option>
          </Select>
        </div>
        <div className="w-48">
          <Select value={level} onChange={(e) => { setLevel(e.target.value as StockLevel); setPage(1) }}>
            <option value="all">Tout niveau de stock</option>
            <option value="low">Stock faible ({branch.code})</option>
            <option value="out">Rupture ({branch.code})</option>
          </Select>
        </div>
        {canCost && (
        <div
          className={cx(
            'flex items-center gap-1.5 rounded-xl border bg-white px-2.5 py-1 dark:bg-slate-900',
            marginFilterInvalid
              ? 'border-rose-500 dark:border-rose-400'
              : 'border-slate-300 dark:border-white/15',
          )}
          title="Filtrer sur la marge actuelle (% du coût), format Excel (ex. 35 ou 35.5). Mettez la même valeur au min et au max pour viser une marge exacte, ex. 35 et 35."
        >
          <span className="whitespace-nowrap text-xs font-semibold text-slate-600 dark:text-slate-300">Marge %</span>
          <Input
            type="text"
            inputMode="decimal"
            data-enter-ignore
            aria-label="Marge actuelle minimale (%)"
            placeholder="Min"
            value={marginMin}
            onChange={(e) => setMarginMin(e.target.value)}
            className="h-7 w-16 rounded-md! px-1.5! py-0! text-center font-mono text-xs tabular-nums"
          />
          <span className="text-xs text-slate-400">–</span>
          <Input
            type="text"
            inputMode="decimal"
            data-enter-ignore
            aria-label="Marge actuelle maximale (%)"
            placeholder="Max"
            value={marginMax}
            onChange={(e) => setMarginMax(e.target.value)}
            className="h-7 w-16 rounded-md! px-1.5! py-0! text-center font-mono text-xs tabular-nums"
          />
          {(marginMin || marginMax) && (
            <button
              type="button"
              title="Effacer la plage de marge"
              aria-label="Effacer la plage de marge"
              onClick={() => { setMarginMin(''); setMarginMax('') }}
              className="px-1 text-xs font-bold text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              ×
            </button>
          )}
          {marginFilterInvalid && (
            <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-300">Plage invalide</span>
          )}
          {canManage && canPrice && !marginFilterInvalid && (marginMinQuery || marginMaxQuery) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setMarginOpen(true)}
              className="ml-1 h-7 px-2.5 text-[11px]"
              title="Modifier la marge des produits de cette plage"
            >
              Appliquer…
            </Button>
          )}
        </div>
        )}
      </div>

      {scanError && (
        <div className="shake rounded-2xl bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {scanError}
        </div>
      )}
      {scanResult && (
        <Card
          title={`Variante scannée — ${scanResult.sku}`}
          subtitle={`${scanResult.product_name} · ${scanResult.name}`}
          action={
            <Button variant="ghost" size="sm" onClick={() => setScanResult(null)}>
              Masquer
            </Button>
          }
        >
          <div className="grid gap-3 px-5 py-4 sm:grid-cols-4">
            <Info label="Code-barres" value={scanResult.barcode || '—'} />
            <Info label="Prix de vente" value={<Money value={scanResult.price} />} />
            <Info label={`Stock ${branch.code}`} value={scanResult.stock === null ? '—' : qtyOf(scanResult.stock)} />
            <Info label="Stock total" value={qtyOf(scanResult.total_stock)} />
          </div>
        </Card>
      )}

      <Card
        className="flex min-h-0 flex-1 flex-col [&>header]:shrink-0"
        title={view.data ? plural(total, 'référence') : 'Catalogue produits'}
        subtitle="Un produit porte au moins une variante ; chaque variante a un SKU et un code-barres uniques par entreprise."
        action={<Badge tone="slate">{branch.name} · {branch.code}</Badge>}
      >
        {view.loading ? (
          <Skeleton rows={6} />
        ) : view.error && rows.length === 0 ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : rows.length === 0 ? (
          <Empty
            title="Aucun produit ne correspond"
            hint={view.error ?? 'Élargissez les filtres ou créez une nouvelle référence.'}
            action={
              <Button
                size="sm"
                onClick={() => {
                  setQuery('')
                  setCat('all')
                  setUnit('all')
                  setStatus('active')
                  setLevel('all')
                  setMarginMin('')
                  setMarginMax('')
                }}
              >
                Réinitialiser les filtres
              </Button>
            }
          />
        ) : (
          <>
            {(selected.size > 0 || selectAllFilter) && (
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-100 bg-teal-50/70 px-4 py-2 text-xs dark:border-white/5 dark:bg-teal-950/30">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  {selectAllFilter
                    ? `Tout le filtre : ${plural(total, 'produit')}`
                    : `${plural(selected.size, 'produit')} sélectionné${selected.size > 1 ? 's' : ''}`}
                </span>
                {!selectAllFilter && total > selected.size && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSelectAllFilter(true)
                      setSelected(new Set())
                    }}
                  >
                    Sélectionner tout le filtre ({total})
                  </Button>
                )}
                {canManage && canPrice && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setMarginOpen(true)}
                    icon={<Icon path={icons.promo} className="h-3.5 w-3.5" />}
                  >
                    Appliquer une marge…
                  </Button>
                )}
                <button
                  type="button"
                  className="ml-auto text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                  onClick={() => {
                    setSelected(new Set())
                    setSelectAllFilter(false)
                  }}
                >
                  Vider la sélection
                </button>
              </div>
            )}
            {renameSave.error && (
              <p
                role="alert"
                className="shrink-0 border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300"
              >
                Nom non enregistré : {renameSave.error}
              </p>
            )}
            {priceLocalError && (
              <p
                role="alert"
                className="shrink-0 border-b border-rose-100 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300"
              >
                {priceLocalError}
              </p>
            )}
            <div className="min-h-0 flex-1 overflow-auto border-t border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
              <table className="w-full min-w-[980px] border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                    <th scope="col" className={cx(TH, 'w-8 text-center')}>
                      <input
                        type="checkbox"
                        aria-label="Sélectionner les produits de cette page"
                        className="h-3.5 w-3.5 accent-teal-700"
                        checked={pageAllSelected}
                        onChange={togglePage}
                      />
                    </th>
                    {head('name', 'Produit')}
                    <th scope="col" className={TH}>Catégorie</th>
                    <th scope="col" className={TH}>Unité de base</th>
                    {head('variant_count', 'Variantes', 'text-right')}
                    {head('sale_price', 'Prix de vente', 'text-right')}
                    {canCost && (
                      <th scope="col" className={cx(TH, 'text-right')} title="Prix d’achat de la variante active par défaut">Prix d’achat</th>
                    )}
                    {canCost && (
                      <th scope="col" className={cx(TH, 'text-right')} title="Marge actuelle calculée sur le coût et le prix de vente en caisse">Marge</th>
                    )}
                    <th scope="col" className={cx(TH, 'text-right')}>Stock variante ({branch.code})</th>
                    <th scope="col" className={cx(TH, 'text-right')}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr
                      key={p.id}
                      className="border-b border-slate-200 odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60 dark:hover:bg-teal-950/40"
                    >
                      <td className="border-l border-slate-100 px-1 py-1 text-center align-middle dark:border-white/5">
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${p.name}`}
                          className="h-3.5 w-3.5 accent-teal-700"
                          checked={selectAllFilter || selected.has(p.id)}
                          onChange={() => toggleRow(p.id)}
                        />
                      </td>
                      <td className="max-w-[340px] border-l border-slate-100 px-2 py-1 dark:border-white/5">
                        <div className="flex items-center gap-2">
                          <Avatar product={p} />
                          <div className="min-w-0 flex-1">
                            {renaming?.id === p.id ? (
                              <div className="flex items-center gap-1">
                                <Input
                                  autoFocus
                                  value={renaming.value}
                                  disabled={renameSave.pending}
                                  aria-label={`Nouveau nom de ${p.name}`}
                                  onChange={(e) => setRenaming({ id: p.id, value: e.target.value })}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault()
                                      void commitRename()
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault()
                                      setRenaming(null)
                                    }
                                  }}
                                  className="h-7 min-w-0 flex-1 rounded-md! px-2! py-0! text-xs font-semibold uppercase"
                                  data-enter-ignore
                                />
                                <IconBtn
                                  title="Enregistrer le nouveau nom (Entrée)"
                                  icon={icons.check}
                                  onClick={() => void commitRename()}
                                />
                                <IconBtn title="Annuler (Échap)" icon={icons.minus} onClick={() => setRenaming(null)} />
                              </div>
                            ) : (
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => { setDetailTab('fiche'); setDetail(p) }}
                                  className="block min-w-0 max-w-full truncate text-left font-semibold text-slate-800 hover:text-teal-800 dark:text-slate-100 dark:hover:text-teal-200"
                                >
                                  {p.name}
                                </button>
                                {canManage && (
                                  <button
                                    type="button"
                                    title="Renommer le produit"
                                    aria-label={`Renommer ${p.name}`}
                                    onClick={() => startRename(p)}
                                    className="shrink-0 p-0.5 text-slate-400 transition hover:text-teal-700 dark:hover:text-teal-300"
                                  >
                                    <Icon path={icons.edit} className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            )}
                            <p className="truncate text-[10px] text-slate-500">
                              {p.brand || 'sans marque'} · {typeLabel(p.type)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="border-l border-slate-100 px-2 py-1 text-slate-600 dark:border-white/5 dark:text-slate-300">{p.category_name || 'Non classée'}</td>
                      <td className="border-l border-slate-100 px-2 py-1 dark:border-white/5">
                        {/* L'unité se règle ici, sans rouvrir la fiche : c'est elle qui dit si le comptoir pèse ou compte. */}
                        <Select
                          value={p.base_unit}
                          disabled={!canManage}
                          title={canManage ? 'Unité de base vendue et comptée en stock' : 'Modifier demande la permission produit'}
                          onChange={(e) => void changeUnit(p, e.target.value)}
                          className="h-7 w-28! rounded-md! px-1.5! py-0! text-[11px]"
                        >
                          {unitsForProfile(isPharmacy, p.base_unit).map((u) => (
                            <option key={u.value} value={u.value}>{u.label}</option>
                          ))}
                        </Select>
                      </td>
                      <td className="border-l border-slate-100 px-2 py-1 text-right font-mono tabular-nums dark:border-white/5">
                        <Badge tone="slate">{p.variant_count}</Badge>
                      </td>
                      <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-right font-mono font-semibold tabular-nums text-slate-800 dark:border-white/5 dark:text-slate-100">
                        {priceEdit?.id === p.id && priceEdit.field === 'sale_price' ? (
                          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                            <Input
                              autoFocus
                              aria-label={`Prix de vente de ${p.name}`}
                              value={priceEdit.value}
                              disabled={priceSave.pending}
                              onChange={(e) => changePriceInput(true, e.target.value, { id: p.id, field: 'sale_price' })}
                              onFocus={(e) => e.currentTarget.select()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') { e.preventDefault(); void commitPrice() }
                                else if (e.key === 'Escape') { e.preventDefault(); setPriceEdit(null); setPriceLocalError('') }
                              }}
                              className="h-7 w-24 min-w-0 rounded-md! px-2! py-0! text-right text-xs font-semibold"
                              inputMode="decimal"
                              data-enter-ignore
                            />
                            <IconBtn title="Enregistrer le prix de vente (Entrée)" icon={icons.check} onClick={() => void commitPrice()} />
                            <IconBtn title="Annuler (Échap)" icon={icons.minus} onClick={() => { setPriceEdit(null); setPriceLocalError('') }} />
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-1">
                            <Money value={p.reference_price} />
                            {canPrice && (
                              <button
                                type="button"
                                title="Modifier le prix de vente"
                                aria-label={`Modifier le prix de vente de ${p.name}`}
                                onClick={(e) => { e.stopPropagation(); priceSave.reset(); setPriceLocalError(''); setPriceEdit({ id: p.id, field: 'sale_price', value: String(num(p.reference_price)) }) }}
                                className="rounded px-1 text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-white/10"
                              >
                                ✎
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      {canCost && (
                        <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-right font-mono tabular-nums text-slate-600 dark:border-white/5 dark:text-slate-300">
                          {priceEdit?.id === p.id && priceEdit.field === 'cost_price' ? (
                            <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                              <Input
                                autoFocus
                                aria-label={`Prix d’achat de ${p.name}`}
                                value={priceEdit.value}
                                disabled={priceSave.pending}
                                onChange={(e) => changePriceInput(true, e.target.value, { id: p.id, field: 'cost_price' })}
                                onFocus={(e) => e.currentTarget.select()}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') { e.preventDefault(); void commitPrice() }
                                  else if (e.key === 'Escape') { e.preventDefault(); setPriceEdit(null); setPriceLocalError('') }
                                }}
                                className="h-7 w-24 min-w-0 rounded-md! px-2! py-0! text-right text-xs font-semibold"
                                inputMode="decimal"
                                data-enter-ignore
                              />
                              <IconBtn title="Enregistrer le prix d’achat (Entrée)" icon={icons.check} onClick={() => void commitPrice()} />
                              <IconBtn title="Annuler (Échap)" icon={icons.minus} onClick={() => { setPriceEdit(null); setPriceLocalError('') }} />
                            </div>
                          ) : p.reference_cost !== null ? (
                            <div className="flex items-center justify-end gap-1">
                              <Money value={p.reference_cost} />
                              {canPrice && (
                                <button
                                  type="button"
                                  title="Modifier le prix d’achat"
                                  aria-label={`Modifier le prix d’achat de ${p.name}`}
                                  onClick={(e) => { e.stopPropagation(); priceSave.reset(); setPriceLocalError(''); setPriceEdit({ id: p.id, field: 'cost_price', value: String(num(p.reference_cost)) }) }}
                                  className="rounded px-1 text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-white/10"
                                >
                                  ✎
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      )}
                      {canCost && (
                        <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-right font-mono font-semibold tabular-nums dark:border-white/5">
                          {p.margin !== null ? (
                            <span
                              className={num(p.margin) < 0 ? 'text-rose-600 dark:text-rose-400' : num(p.margin) === 0 ? 'text-slate-500' : 'text-teal-700 dark:text-teal-300'}
                            >
                              {marginLabel(p.margin)}
                            </span>
                          ) : (
                            <span className="font-normal text-slate-400" title="Marge indisponible (coût absent ou non autorisé)">—</span>
                          )}
                        </td>
                      )}
                      <td className="border-l border-slate-100 px-2 py-1 dark:border-white/5">
                        <div className="flex flex-wrap justify-end gap-1">
                          {p.variants.slice(0, 3).map((v) => (
                            <span key={v.id} title={`${v.name} · SKU ${v.sku}`} className="font-mono tabular-nums">
                              <Badge tone={stockBadge(v)}>{v.stock === null ? '—' : qtyOf(v.stock)}</Badge>
                            </span>
                          ))}
                          {p.variants.length > 3 && <Badge tone="slate">+{p.variants.length - 3}</Badge>}
                          {p.variants.length === 0 && <span className="text-[10px] text-slate-400">aucune variante active</span>}
                        </div>
                      </td>
                      <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1 text-right dark:border-white/5">
                        <div className="flex justify-end gap-0.5">
                          <IconBtn title="Voir les variantes" icon={icons.box} onClick={() => { setDetailTab('fiche'); setDetail(p) }} />
                          {canManage && p.status === 'active' && (
                            <IconBtn title="Archiver" icon={icons.trash} danger onClick={() => setArchiveTarget(p)} />
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-2 text-xs dark:border-white/5">
              <span className="text-slate-500">
                Page {current} sur {pages} · {plural(total, 'référence')}
                {view.error && ` · ${view.error}`}
                {unitSave.error && ` · Unité non enregistrée : ${unitSave.error}`}
                {priceSave.error && ` · Prix non enregistré : ${priceSave.error}`}
                {priceLocalError && ` · ${priceLocalError}`}
              </span>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="secondary" disabled={current <= 1} onClick={() => setPage(current - 1)}>
                  ← Précédent
                </Button>
                <span className="px-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {current} / {pages}
                </span>
                <Button size="sm" variant="secondary" disabled={current >= pages} onClick={() => setPage(current + 1)}>
                  Suivant →
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {formFor && (
        <ProductForm
          key={formFor.product?.id ?? 'create'}
          product={formFor.product}
          canCost={canCost}
          company={branch.company}
          categories={categories.data ?? []}
          onClose={() => setFormFor(null)}
          onSaved={() => {
            // La fiche détail était ouverte sous le formulaire : elle afficherait l'ancien nom
            // et l'ancien prix. On la referme pour rendre la liste rafraîchie, sans état périmé.
            setFormFor(null)
            setDetail(null)
            view.refetch()
          }}
        />
      )}

      <Modal
        open={detailRow !== null}
        title={detailRow?.name ?? ''}
        width={detailTab === 'historique' ? 'max-w-5xl' : detailTab === 'documents' ? 'max-w-4xl' : 'max-w-3xl'}
        onClose={() => {
          setDetail(null)
          setPdfError(null)
        }}
        footer={
          <>
            {detailTab === 'fiche' && detailRow && (
              <Button
                size="sm"
                variant="outline"
                disabled={pdfBusy}
                onClick={() => void downloadFiche(detailRow.id)}
                icon={<Icon path={icons.download} className="h-4 w-4" />}
              >
                {pdfBusy ? 'Préparation…' : 'Fiche produit PDF'}
              </Button>
            )}
            {detailTab === 'fiche' && canManage && detailRow && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setVariantForm({ product: detailRow, variant: null })}
                icon={<Icon path={icons.plus} className="h-4 w-4" />}
              >
                Nouvelle variante
              </Button>
            )}
            {detailTab === 'fiche' && canManage && detailRow && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  // Deux modales superposées au même z-index : le formulaire restait caché
                  // derrière la fiche. On ferme la fiche avant d'ouvrir l'édition.
                  setDetail(null)
                  setFormFor({ product: detailRow })
                }}
              >
                Modifier le produit
              </Button>
            )}
            <Button variant="ghost" onClick={() => setDetail(null)}>
              Fermer
            </Button>
          </>
        }
      >
        {detailRow && (
          <div className="space-y-4">
            <div className="flex items-center gap-1 border-b border-line dark:border-white/10">
              {(
                [
                  { key: 'fiche', label: 'Fiche' },
                  {
                    key: 'documents',
                    label: detailRow.document_count > 0 ? `Documents (${detailRow.document_count})` : 'Documents',
                  },
                  { key: 'historique', label: 'Historique' },
                ] as { key: DetailTab; label: string }[]
              ).map(({ key, label }) => (
                <button
                  key={key}
                  onClick={() => setDetailTab(key)}
                  className={cx(
                    'border-b-2 px-3 py-2 text-xs font-bold uppercase tracking-wide transition',
                    detailTab === key
                      ? 'border-brand-700 text-brand-700 dark:border-brand-300 dark:text-brand-300'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {pdfError && (
              <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                {pdfError}
              </p>
            )}
            {detailTab === 'historique' ? (
              <ProductHistoryView key={detailRow.id} productId={detailRow.id} />
            ) : detailTab === 'documents' ? (
              <ProductDocumentsPanel
                key={detailRow.id}
                product={detailRow}
                canManage={canManage}
                onChanged={() => view.refetch()}
              />
            ) : (
            <>
            <div className="grid gap-3 sm:grid-cols-4">
              <Info label="Catégorie" value={detailRow.category_name || 'Non classée'} />
              <Info label="Prix de vente" value={<Money value={detailRow.reference_price} />} />
              {canCost && (
                <Info label="Coût d’achat" value={detailRow.reference_cost !== null ? <Money value={detailRow.reference_cost} /> : '—'} />
              )}
              <Info label="Seuil d’alerte" value={qtyOf(detailRow.min_stock)} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <Badge tone={detailRow.status === 'active' ? 'green' : detailRow.status === 'archived' ? 'red' : 'amber'}>
                {detailRow.status}
              </Badge>
              <Badge tone={verificationTone(detailRow.verification_status)}>
                {verificationLabel(detailRow.verification_status)}
              </Badge>
              {detailRow.reference_id && <Badge tone="blue">{detailRow.reference_id}</Badge>}
              <Badge tone={detailRow.document_count > 0 ? 'green' : 'amber'}>
                {detailRow.document_count > 0 ? `${detailRow.document_count} document${detailRow.document_count > 1 ? 's' : ''}` : 'Dossier à compléter'}
              </Badge>
              {num(detailRow.reference_price) === 0 && <Badge tone="amber">Prix à définir</Badge>}
              {canPrice && num(detailRow.reference_price) === 0 && (
                <Button size="sm" variant="secondary" onClick={() => setFormFor({ product: detailRow })}>Définir le prix de vente</Button>
              )}
              <span>{detailRow.track_stock ? 'Stock suivi' : 'Stock non suivi'}</span>
              <span>Vendu au {unitLabel(detailRow.base_unit).toLowerCase()} · {typeLabel(detailRow.type)}</span>
              {detailRow.tags.map((tag) => (
                <Badge key={tag} tone="blue">{tag}</Badge>
              ))}
            </div>

            <div className="rounded-xl border border-slate-200 p-4 dark:border-white/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Identification pharmaceutique</p>
                <button
                  onClick={() => setDetailTab('documents')}
                  className="text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Ouvrir le dossier documentaire →
                </button>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <Info label="DCI" value={detailRow.dci || 'À compléter'} />
                <Info label="Dosage" value={detailRow.dosage || 'À compléter'} />
                <Info label="Forme" value={detailRow.form || 'À compléter'} />
                <Info label="Conditionnement" value={detailRow.packaging || 'À compléter'} />
                <Info label="Marque" value={detailRow.brand || 'À compléter'} />
                <Info label="AMM" value={detailRow.amm_number || 'À compléter'} />
                <Info
                  label="Mode de vente"
                  value={detailRow.sale_mode === 'whole' ? 'Gros' : detailRow.sale_mode === 'detail' ? 'Détail' : 'À compléter'}
                />
                <Info label="Taille du colis" value={detailRow.package_size ? String(detailRow.package_size) : 'À compléter'} />
                <Info label="Statut de vérification" value={verificationLabel(detailRow.verification_status)} />
              </div>
              {(detailRow.reference_source || detailRow.reference_item || detailRow.reference_page || detailRow.amm_document) && (
                <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
                  <span className="font-semibold">Traçabilité source :</span>{' '}
                  {[
                    detailRow.reference_source,
                    detailRow.reference_item,
                    detailRow.reference_page ? `page ${detailRow.reference_page}` : '',
                    detailRow.amm_document ? `document AMM : ${detailRow.amm_document}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {detailRow.catalog_note && (
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                  <span className="font-semibold">Note de source :</span> {detailRow.catalog_note}
                </p>
              )}
              <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                Aucune posologie, indication ou contre-indication n’est rédigée automatiquement : joignez les
                documents validés dans l’onglet Documents.
              </p>
            </div>

            <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Variantes</p>
            <VariantTable
              variants={detailRow.variants}
              branchCode={branch.code}
              toneFor={stockBadge}
              canManage={canManage}
              showCost={canCost}
              onEdit={(variant) => setVariantForm({ product: detailRow, variant })}
              onArchive={(variant) => setVariantArchive({ product: detailRow, variant })}
            />
            {detailRow.variants.length === 0 && (
              <Empty title="Aucune variante active" hint="Un produit sans variante ne peut pas être vendu en caisse." />
            )}
            <ProductRelations key={detailRow.id} productId={detailRow.id} canManage={canManage} />
            </>
            )}
          </div>
        )}
      </Modal>

      {variantForm && (
        <VariantForm
          key={variantForm.variant?.id ?? 'new'}
          product={variantForm.product}
          variant={variantForm.variant}
          canCost={canCost}
          onClose={() => setVariantForm(null)}
          onSaved={() => {
            setVariantForm(null)
            view.refetch()
          }}
        />
      )}

      <ConfirmDialog
        open={archiveTarget !== null}
        danger
        title="Archiver ce produit ?"
        message={`« ${archiveTarget?.name} » sera masquée du catalogue et indisponible en caisse. L’historique des ventes et les mouvements de stock restent intacts — aucune suppression physique.${archive.error ? ` — ${archive.error}` : ''}`}
        confirmLabel="Archiver"
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => void confirmArchive()}
      />

      <ConfirmDialog
        open={variantArchive !== null}
        danger
        title="Archiver cette variante ?"
        message={`« ${variantArchive?.variant.name} (${variantArchive?.variant.sku}) » disparaît du catalogue sans supprimer son historique de stock.${archiveVariant.error ? ` — ${archiveVariant.error}` : ''}`}
        confirmLabel="Archiver"
        onCancel={() => setVariantArchive(null)}
        onConfirm={() => void confirmArchiveVariant()}
      />

      <CsvImport
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          view.refetch()
          categories.refetch()
        }}
        title="Importer des produits (Excel ou CSV)"
        hint="Le modèle P-Connect est accepté tel quel : feuille « Référentiel », colonnes Code, Libellé, Dosage, Forme… Colonnes enrichies acceptées : DCI, Conditionnement, Marque, AMM, Vérification. Les désignations sont rangées en majuscules et un doublon de nom normalisé est écarté."
        templateName="modele-catalogue-netpharma.xlsx"
        templateUrl="/modele-catalogue-netpharma.xlsx"
        columns={[
          { name: 'Code', help: 'Code unique P-Connect (P0001). Laissé vide, il est généré automatiquement.' },
          { name: 'Libellé', required: true, help: 'Nom du produit, enregistré en majuscules. Le dosage et la forme sont ajoutés au libellé s’ils manquent.' },
          { name: 'Dosage', help: 'Ex. 500 mg, 1 g/125 mg.' },
          { name: 'Forme', help: 'Forme galénique : comprimé, sirop, injectable…' },
          { name: 'DCI', help: 'Dénomination commune internationale (colonne facultative).' },
          { name: 'Conditionnement', help: 'Ex. Boîte de 20, flacon de 60 ml (colonne facultative).' },
          { name: 'Marque', help: 'Marque ou laboratoire (colonne facultative).' },
          { name: 'AMM', help: 'Numéro d’autorisation de mise sur le marché (colonne facultative).' },
          { name: 'Vérification', help: 'vérifié, à confirmer ou non vérifié (vide = non vérifié).' },
          { name: 'Catégorie', help: 'Rayon du catalogue (Antibiotiques, Antalgiques…).' },
          { name: 'PA', help: 'Prix d’achat en FC (vide = 0, à renseigner avant la vente).' },
          { name: 'PV', help: 'Prix de vente en FC (vide = 0, à renseigner avant la vente).' },
          { name: 'TVA', help: 'Taux de TVA (facultatif).' },
          { name: 'Lot', help: 'Numéro de lot (facultatif).' },
          { name: 'Péremption', help: 'Date de péremption (facultatif).' },
          { name: 'Stock mini', help: 'Seuil d’alerte de stock bas.' },
        ]}
        sample={[
          'P0001',
          'PARACÉTAMOL 500 MG COMPRIMÉ',
          '500 mg',
          'Comprimé',
          'Paracétamol',
          'Boîte de 20',
          'Shalina',
          '',
          'à confirmer',
          'Douleur & Fièvre',
          '900',
          '1500',
          '0',
          '',
          '',
          '12',
        ]}
        importFile={(file, options) => products.importCsv(file, options)}
        successNote="Catalogue importé en majuscules. Relancer le même fichier met à jour les prix et les fiches enrichies sans créer de doublon (SKU, code-barres ou nom normalisé). Vérifiez les prix provisoires avant la première vente."
      />

      <BarcodeLabelsModal open={labelsOpen} onClose={() => setLabelsOpen(false)} />

      {marginOpen && (
        <BulkMarginModal
          ids={selectAllFilter || selected.size === 0 ? undefined : Array.from(selected)}
          baseQuery={{
            search: search || undefined,
            category: cat === 'all' ? undefined : Number(cat),
            base_unit: unit === 'all' ? undefined : unit,
            status: status === 'all' ? undefined : status,
            ordering: `${asc ? '' : '-'}${sort}`,
            low_stock_branch: level === 'low' ? branch.id : undefined,
            out_of_stock_branch: level === 'out' ? branch.id : undefined,
          }}
          pageFiltersLabel={[
            search ? `recherche « ${search} »` : null,
            cat !== 'all' ? `catégorie « ${(categories.data ?? []).find((c) => String(c.id) === cat)?.name ?? cat} »` : null,
            unit !== 'all' ? `unité « ${unitLabel(unit)} »` : null,
            status !== 'active' ? `statut « ${status === 'all' ? 'tous' : status} »` : null,
            level !== 'all' ? (level === 'low' ? 'stock faible' : 'rupture de stock') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          initialMarginMin={marginMinQuery}
          initialMarginMax={marginMaxQuery}
          onClose={() => {
            setMarginOpen(false)
            setSelected(new Set())
            setSelectAllFilter(false)
          }}
          onApplied={() => view.refetch()}
        />
      )}
    </div>
  )
}

function VariantTable({
  variants,
  branchCode,
  toneFor,
  canManage,
  showCost,
  onEdit,
  onArchive,
}: {
  variants: ProductVariant[]
  branchCode: string
  toneFor: (variant: ProductVariant) => 'slate' | 'green' | 'amber' | 'red'
  canManage: boolean
  showCost: boolean
  onEdit: (variant: ProductVariant) => void
  onArchive: (variant: ProductVariant) => void
}) {
  const columns: Column<ProductVariant>[] = [
    {
      key: 'sku',
      label: 'SKU',
      cell: (v) => (
        <div>
          <p className="font-mono text-xs">{v.sku}</p>
          <p className="text-[11px] text-slate-500">{v.barcode || 'sans code-barres'}</p>
        </div>
      ),
    },
    {
      key: 'name',
      label: 'Désignation',
      cell: (v) => (
        <span>
          {v.name}
          {v.is_default && <Badge tone="violet" className="ml-2">défaut</Badge>}
        </span>
      ),
    },
    { key: 'price', label: 'Prix de vente', align: 'right', cell: (v) => <Money value={v.price} /> },
    ...(showCost ? [{ key: 'cost', label: 'Coût', align: 'right' as const, cell: (v: ProductVariant) => <Money value={v.cost} /> }] : []),
    { key: 'min', label: 'Min.', align: 'right', cell: (v) => qtyOf(v.min_stock) },
    {
      key: 'stock',
      label: `Stock ${branchCode}`,
      align: 'right',
      cell: (v) => <Badge tone={toneFor(v)}>{v.stock === null ? '—' : qtyOf(v.stock)}</Badge>,
    },
    { key: 'total', label: 'Total', align: 'right', cell: (v) => qtyOf(v.total_stock) },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      cell: (v) =>
        canManage ? (
          <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" onClick={() => onEdit(v)}>
              Modifier
            </Button>
            {v.status === 'active' && !v.is_default && (
              <Button size="sm" variant="ghost" onClick={() => onArchive(v)}>
                Archiver
              </Button>
            )}
          </div>
        ) : null,
    },
  ]

  return <Table columns={columns} rows={variants} rowKey={(v) => v.id} />
}

type MatrixVariantInput = { name: string; sku: string }

class PhotoAttachError extends Error {
  readonly original: unknown

  constructor(original: unknown) {
    super('photo')
    this.original = original
  }
}

function skuTokenRoot(label: string): string {
  const ascii = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
  return ascii || 'VAR'
}

/** Jeton alphanumérique unique parmi `used` : allonge d'abord la troncation, sinon ajoute un suffixe. */
function allocateSkuToken(label: string, used: Set<string>): string {
  const root = skuTokenRoot(label)
  for (let len = Math.min(3, root.length); len <= root.length; len += 1) {
    const candidate = root.slice(0, len)
    if (!used.has(candidate)) {
      used.add(candidate)
      return candidate
    }
  }
  let suffix = 2
  while (used.has(`${root.slice(0, 3)}${suffix}`)) suffix += 1
  const candidate = `${root.slice(0, 3)}${suffix}`
  used.add(candidate)
  return candidate
}

function buildMatrixVariants(input: {
  base: string
  productName: string
  sizes: string[]
  colors: string[]
  isPharmacy: boolean
}): MatrixVariantInput[] {
  const { base, productName, sizes, colors, isPharmacy } = input
  const used = new Set<string>()
  const sizeTokens = new Map<string, string>()
  const colorTokens = new Map<string, string>()
  for (const s of sizes) sizeTokens.set(s, allocateSkuToken(s, used))
  for (const c of colors) colorTokens.set(c, allocateSkuToken(c, used))
  const rows: MatrixVariantInput[] = []
  for (const c of colors) {
    for (const s of sizes) {
      const cToken = colorTokens.get(c) ?? ''
      const sToken = sizeTokens.get(s) ?? ''
      const name = isPharmacy ? `${productName} · ${s} · ${c}` : `${productName} · ${c} · ${s}`
      const sku = isPharmacy ? `${base}-${sToken}-${cToken}` : `${base}-${cToken}-${sToken}`
      rows.push({ name, sku })
    }
  }
  return rows
}

function ProductForm({
  product,
  canCost,
  company,
  categories,
  onClose,
  onSaved,
}: {
  product: Product | null
  canCost: boolean
  company: number
  categories: Category[]
  onClose: () => void
  onSaved: () => void
}) {
  const { branch, can } = useApp()
  const isPharmacy = branch?.business_type === 'pharmacy'
  const canPrice = can('product.price')
  const canEditCost = canPrice && canCost
  const [name, setName] = useState(product?.name ?? '')
  const [brand, setBrand] = useState(product?.brand ?? '')
  const [dci, setDci] = useState(product?.dci ?? '')
  const [dosage, setDosage] = useState(product?.dosage ?? '')
  const [form, setForm] = useState(product?.form ?? '')
  const [packaging, setPackaging] = useState(product?.packaging ?? '')
  const [ammNumber, setAmmNumber] = useState(product?.amm_number ?? '')
  const [verificationStatus, setVerificationStatus] = useState<string>(
    product?.verification_status || 'non-verifie',
  )
  const [category, setCategory] = useState(product?.category ? String(product.category) : 'none')
  const [type, setType] = useState(product?.type || 'simple')
  const [baseUnit, setBaseUnit] = useState(product?.base_unit || defaultBaseUnit(isPharmacy))
  const [salePrice, setSalePrice] = useState(product ? (product.default_price || product.reference_price || product.sale_price || '') : '')
  const [costPrice, setCostPrice] = useState(product ? (product.reference_cost || product.cost_price || '') : '')
  const [minStock, setMinStock] = useState(product?.min_stock ?? '')
  const [trackStock, setTrackStock] = useState(product ? product.track_stock : true)
  const initialSku = product?.variants?.find((v) => v.is_default)?.sku ?? ''
  const [skuBase, setSkuBase] = useState(initialSku)
  const [matrix, setMatrix] = useState(false)
  const [sizes, setSizes] = useState(() => (isPharmacy ? '' : 'S, M, L, XL'))
  const [colors, setColors] = useState(() => (isPharmacy ? '' : 'Blanc, Sable'))
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({})
  const [summary, setSummary] = useState('')
  const [photoRetry, setPhotoRetry] = useState(false)
  const [draft, setDraft] = useState<{ file: File; url: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const createdProductIdRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (draft) URL.revokeObjectURL(draft.url)
    }
  }, [draft])

  /** Vérifie le format PNG/JPEG et la limite de 2 Mo avant de garder le fichier pour l'envoi. */
  function pickImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const extOk = /\.(png|jpe?g)$/i.test(file.name)
    const typeOk = file.type === 'image/png' || file.type === 'image/jpeg'
    if (!extOk || !typeOk) {
      setLocalErrors((prev) => ({ ...prev, image: 'Format non accepté : choisissez une image PNG ou JPEG.' }))
      return
    }
    if (file.size === 0 || file.size > 2 * 1024 * 1024) {
      setLocalErrors((prev) => ({
        ...prev,
        image: file.size === 0 ? 'Le fichier choisi est vide.' : 'Vignette trop volumineuse : 2 Mo maximum (PNG ou JPEG).',
      }))
      return
    }
    setDraft({ file, url: URL.createObjectURL(file) })
    clearLocalErrors('image')
  }

  const sizeList = sizes.split(',').map((s) => s.trim()).filter(Boolean)
  const colorList = colors.split(',').map((s) => s.trim()).filter(Boolean)
  const baseSku = skuBase.trim().toUpperCase()
  const isCreate = product === null
  // Aperçu dérivé en direct des mêmes listes que l'envoi : jamais besoin de cliquer pour synchroniser.
  const previewRows: MatrixVariantInput[] =
    isCreate && matrix && baseSku.length >= 3 && baseSku.length <= 64
      ? buildMatrixVariants({ base: baseSku, productName: name.trim() || 'Produit', sizes: sizeList, colors: colorList, isPharmacy })
      : []

  const save = useMutation(async (input: { body: Record<string, unknown>; image: File | null }) => {
    let targetId = createdProductIdRef.current
    if (targetId === null) {
      const saved = product
        ? await products.update(product.id, input.body)
        : await products.create({ ...input.body, company })
      targetId = saved.id
      // Mémorisé dès l'enregistrement de la fiche : un échec de photo ne recréera jamais un doublon.
      createdProductIdRef.current = saved.id
    }
    if (input.image && targetId !== null) {
      try {
        await products.uploadImage(targetId, input.image)
      } catch (photoError) {
        throw new PhotoAttachError(photoError)
      }
    }
    return targetId
  })

  function clearLocalErrors(...keys: string[]) {
    setLocalErrors((prev) => {
      const next = { ...prev }
      for (const key of keys) delete next[key]
      return next
    })
    if (summary) setSummary('')
    save.reset()
  }

  function reportFailure(cause: unknown) {
    if (cause instanceof PhotoAttachError) {
      setPhotoRetry(true)
      const fieldErrors = cause.original instanceof ApiError ? cause.original.fieldErrors : {}
      setLocalErrors(fieldErrors.image ? { image: fieldErrors.image } : {})
      setSummary(
        `La fiche produit est enregistrée, mais la photo n’a pas pu être jointe.\n${apiFailure(cause.original)}`,
      )
      return
    }
    setLocalErrors(cause instanceof ApiError ? { ...cause.fieldErrors } : {})
    setSummary(apiFailure(cause))
  }

  function closeModal() {
    const alreadySaved = createdProductIdRef.current !== null || photoRetry
    createdProductIdRef.current = null
    setPhotoRetry(false)
    if (alreadySaved) onSaved()
    else onClose()
  }

  async function submit() {
    setSummary('')
    save.reset()

    // La fiche est déjà enregistrée (photo refusée au premier essai) : on ne renvoie que la photo.
    if (createdProductIdRef.current !== null) {
      if (!draft) {
        closeModal()
        return
      }
      try {
        await save.runOrThrow({ body: {}, image: draft.file })
        createdProductIdRef.current = null
        setPhotoRetry(false)
        onSaved()
      } catch (cause) {
        reportFailure(cause)
      }
      return
    }

    const errors: Record<string, string> = {}
    if (name.trim().length < 2) errors.name = 'Le nom du produit est trop court (2 caractères minimum).'
    if (baseSku !== '' && (baseSku.length < 3 || baseSku.length > 64)) {
      errors.skuBase = 'Le SKU doit contenir entre 3 et 64 caractères.'
    }

    let minStockValue = '0'
    if (minStock.trim() !== '') {
      const parsed = parseDecimalInput(minStock.trim(), 3)
      if (parsed === null) {
        errors.min_stock =
          'Stock minimum invalide : saisissez une quantité positive ou nulle avec au plus 3 décimales (format Excel, ex. 0 ou 12.5).'
      } else {
        minStockValue = parsed
      }
    }

    let salePriceValue: string | null = null
    let costPriceValue: string | null = null
    if (canPrice) {
      if (salePrice.trim() === '') {
        errors.sale_price = 'Prix de vente requis.'
      } else {
        salePriceValue = parseDecimalInput(salePrice.trim(), 2)
        if (salePriceValue === null) {
          errors.sale_price =
            'Prix de vente invalide : saisissez un montant positif ou nul avec au plus 2 décimales (format Excel, ex. 1,500 ou 1500.50).'
        }
      }
    }
    if (canEditCost && costPrice.trim() !== '') {
      costPriceValue = parseDecimalInput(costPrice.trim(), 2)
      if (costPriceValue === null) {
        errors.cost_price =
          'Coût d’achat invalide : saisissez un montant positif ou nul avec au plus 2 décimales (format Excel, ex. 1,000 ou 1000.50).'
      }
    }

    let matrixRows: MatrixVariantInput[] = []
    if (isCreate && matrix) {
      if (baseSku.length < 3 || baseSku.length > 64) {
        errors.skuBase = 'Base de SKU requise (3 à 64 caractères) pour nommer les variantes.'
      }
      if (sizeList.length === 0 || colorList.length === 0) {
        errors.matrix_variants = isPharmacy
          ? 'Indiquez au moins une présentation et un conditionnement, séparés par des virgules.'
          : 'Indiquez au moins une taille et une couleur, séparées par des virgules.'
      } else {
        const totalCount = sizeList.length * colorList.length
        if (totalCount > 500) {
          errors.matrix_variants = `La matrice produit ${totalCount} variantes : une création par matrice est limitée à 500 variantes à la fois. Réduisez les listes.`
        } else if (!errors.skuBase) {
          matrixRows = buildMatrixVariants({
            base: baseSku,
            productName: name.trim(),
            sizes: sizeList,
            colors: colorList,
            isPharmacy,
          })
          const longName = matrixRows.find((row) => row.name.length > 128)
          const badSku = matrixRows.find(
            (row) => row.name.trim() === '' || row.sku.length < 3 || row.sku.length > 64,
          )
          if (longName) {
            errors.matrix_variants = `Le nom de variante « ${longName.name.slice(0, 40)}… » dépasse 128 caractères : raccourcissez la désignation ou les valeurs de la matrice.`
          } else if (badSku) {
            errors.matrix_variants = `Le code article « ${badSku.sku} » est invalide (3 à 64 caractères attendus).`
          } else if (matrixRows.length < 1) {
            errors.matrix_variants = 'La matrice doit produire au moins une variante.'
          }
        }
      }
    }

    setLocalErrors(errors)
    if (Object.keys(errors).length > 0) return

    const body: Record<string, unknown> = {
      name: name.trim(),
      brand: brand.trim(),
      dci: dci.trim(),
      dosage: dosage.trim(),
      form: form.trim(),
      packaging: packaging.trim(),
      amm_number: ammNumber.trim(),
      verification_status: verificationStatus,
      category: category === 'none' ? null : Number(category),
      type,
      base_unit: baseUnit,
      track_stock: trackStock,
      min_stock: minStockValue,
    }
    if (canPrice && salePriceValue !== null) body.sale_price = salePriceValue
    if (canEditCost && costPriceValue !== null) body.cost_price = costPriceValue
    if (product) {
      // En modification la matrice n'est jamais envoyée ; `sku` seulement si l'utilisateur l'a modifié.
      if (baseSku !== '' && baseSku !== initialSku.trim().toUpperCase()) body.sku = baseSku
    } else {
      // En mode matrice la fiche ignore `sku` : on l'envoie vide pour ne pas déclencher de contrôle d'unicité parasite.
      body.sku = matrix ? '' : baseSku
      body.matrix_variants = matrix ? matrixRows : []
    }

    try {
      await save.runOrThrow({ body, image: draft?.file ?? null })
      createdProductIdRef.current = null
      setPhotoRetry(false)
      onSaved()
    } catch (cause) {
      reportFailure(cause)
    }
  }

  return (
    <Modal
      open
      title={product ? `Modifier — ${product.name}` : 'Nouveau produit'}
      width="max-w-2xl"
      onClose={() => {
        if (!save.pending) closeModal()
      }}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={closeModal} disabled={save.pending}>
            {photoRetry ? 'Fermer la fiche enregistrée' : 'Annuler'}
          </Button>
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={save.pending || (photoRetry && !draft)}
            icon={<Icon path={photoRetry ? icons.upload : icons.check} className="h-4 w-4" />}
          >
            {save.pending
              ? 'Enregistrement…'
              : photoRetry
                ? 'Réessayer l’envoi de la photo'
                : 'Enregistrer le produit'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {photoRetry && (
          <div className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
            <p className="font-semibold">La fiche produit est enregistrée, mais la photo n’a pas pu être jointe.</p>
            <p>
              Les autres champs sont verrouillés pour ne pas créer de doublon. Changez l’image dans
              « Vignette du produit » puis cliquez sur « Réessayer l’envoi de la photo », ou fermez la fenêtre :
              la fiche est déjà dans votre catalogue.
            </p>
          </div>
        )}

        <fieldset disabled={photoRetry} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Désignation" required error={localErrors.name} hint="Enregistrée et affichée en majuscules.">
              <Input value={name} onChange={(e) => { setName(e.target.value); clearLocalErrors('name') }} />
            </Field>
            <Field label="Marque" error={localErrors.brand}>
              <Input value={brand} onChange={(e) => { setBrand(e.target.value); clearLocalErrors('brand') }} />
            </Field>
            <Field label="Catégorie" error={localErrors.category}>
              <Select value={category} onChange={(e) => { setCategory(e.target.value); clearLocalErrors('category') }}>
                <option value="none">Non classée</option>
                {categories.map((c) => (
                  <option key={c.id} value={String(c.id)}>{c.full_path || c.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Type de produit" error={localErrors.type}>
              <Select value={type} onChange={(e) => { setType(e.target.value); clearLocalErrors('type') }}>
                {PRODUCT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Unité de base" error={localErrors.base_unit}>
              <Select value={baseUnit} onChange={(e) => { setBaseUnit(e.target.value); clearLocalErrors('base_unit') }}>
                {unitsForProfile(isPharmacy, baseUnit).map((u) => (
                  <option key={u.value} value={u.value}>{u.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Stock minimum d’alerte" error={localErrors.min_stock}>
              <Input value={minStock} onChange={(e) => { setMinStock(e.target.value); clearLocalErrors('min_stock') }} inputMode="decimal" placeholder="0" />
            </Field>
            <Field
              label="Prix de vente"
              required={canPrice}
              error={localErrors.sale_price}
              hint={canPrice ? undefined : 'Réservé aux profils autorisés à modifier les prix'}
            >
              <Input
                value={salePrice}
                disabled={!canPrice}
                onChange={(e) => {
                  const raw = e.target.value
                  const clean = sanitizePriceText(raw)
                  setSalePrice(clean)
                  if (clean !== raw) {
                    setLocalErrors((prev) => ({ ...prev, sale_price: 'Saisie refusée : chiffres uniquement.' }))
                  } else {
                    clearLocalErrors('sale_price')
                  }
                }}
                inputMode="decimal"
                placeholder="0"
              />
            </Field>
            {canCost && (
              <Field
                label="Coût d’achat"
                error={localErrors.cost_price}
                hint={canPrice ? undefined : 'Réservé aux profils autorisés à modifier les prix'}
              >
                <Input
                  value={costPrice}
                  disabled={!canEditCost}
                  onChange={(e) => {
                    const raw = e.target.value
                    const clean = sanitizePriceText(raw)
                    setCostPrice(clean)
                    if (clean !== raw) {
                      setLocalErrors((prev) => ({ ...prev, cost_price: 'Saisie refusée : chiffres uniquement.' }))
                    } else {
                      clearLocalErrors('cost_price')
                    }
                  }}
                  inputMode="decimal"
                  placeholder="0"
                />
              </Field>
            )}
          </div>

          <Field
            label={matrix && isCreate ? 'Base de SKU' : 'SKU'}
            hint={
              matrix && isCreate
                ? 'Préfixe des SKU de la matrice (3 à 64 caractères, obligatoire).'
                : isCreate
                  ? 'SKU de la variante par défaut (3 à 64 caractères). Laissé vide à la création, il est généré automatiquement.'
                  : 'SKU de la variante par défaut (3 à 64 caractères). Laissé vide, le SKU actuel est conservé.'
            }
            error={localErrors.sku ?? localErrors.skuBase}
          >
            <Input
              value={skuBase}
              onChange={(e) => { setSkuBase(e.target.value); clearLocalErrors('skuBase', 'sku') }}
              className="font-mono uppercase"
              placeholder={isPharmacy ? 'PARA-500' : 'CHE-0720'}
            />
          </Field>

          <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-white/10">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Identification pharmaceutique</p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Facultatif : renseignez les champs connus. Aucune posologie ni indication n’est rédigée
                automatiquement ; les champs vides restent marqués « À compléter ».
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="DCI" hint="Dénomination commune internationale." error={localErrors.dci}>
                <Input value={dci} onChange={(e) => { setDci(e.target.value); clearLocalErrors('dci') }} placeholder="Paracétamol" />
              </Field>
              <Field label="Dosage" error={localErrors.dosage}>
                <Input value={dosage} onChange={(e) => { setDosage(e.target.value); clearLocalErrors('dosage') }} placeholder="500 mg" />
              </Field>
              <Field label="Forme galénique" error={localErrors.form}>
                <Input value={form} onChange={(e) => { setForm(e.target.value); clearLocalErrors('form') }} placeholder="Comprimé" />
              </Field>
              <Field label="Conditionnement" error={localErrors.packaging}>
                <Input value={packaging} onChange={(e) => { setPackaging(e.target.value); clearLocalErrors('packaging') }} placeholder="Boîte de 20" />
              </Field>
              <Field label="Numéro d’AMM" error={localErrors.amm_number}>
                <Input value={ammNumber} onChange={(e) => { setAmmNumber(e.target.value); clearLocalErrors('amm_number') }} />
              </Field>
              <Field label="Statut de vérification" error={localErrors.verification_status}>
                <Select value={verificationStatus} onChange={(e) => { setVerificationStatus(e.target.value); clearLocalErrors('verification_status') }}>
                  <option value="non-verifie">Non vérifié</option>
                  <option value="a-confirmer">À confirmer</option>
                  <option value="verifie">Vérifié</option>
                </Select>
              </Field>
            </div>
          </div>

          {product && <ProductRelations productId={product.id} />}
        </fieldset>

        <Field
          label="Vignette du produit"
          hint="Photo choisie sur ce poste, enregistrée avec la fiche. PNG ou JPEG, 2 Mo maximum."
          error={localErrors.image}
        >
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              icon={<Icon path={icons.upload} className="h-4 w-4" />}
              disabled={save.pending}
              onClick={() => fileRef.current?.click()}
            >
              {draft ? 'Changer l’image…' : 'Parcourir…'}
            </Button>
            {draft || product?.image_urls[0] ? (
              <img
                src={draft?.url ?? mediaUrl(product?.image_urls[0])}
                alt="Aperçu de la vignette"
                className="h-14 w-14 shrink-0 border border-slate-200 bg-white object-cover dark:border-white/10"
              />
            ) : (
              <span className="grid h-14 w-14 shrink-0 place-items-center border border-dashed border-slate-300 text-slate-400 dark:border-white/15">
                <Icon path={icons.image} className="h-5 w-5" />
              </span>
            )}
            <p className="text-xs text-slate-500">
              {draft
                ? `${draft.file.name} — ${photoRetry ? 'prête à être renvoyée' : 'importé à l’enregistrement'}`
                : 'Aucune image choisie.'}
            </p>
          </div>
        </Field>
        <input
          ref={fileRef}
          type="file"
          accept=".png,.jpg,.jpeg,image/png,image/jpeg"
          className="hidden"
          onChange={(e) => pickImage(e)}
        />

        <fieldset disabled={photoRetry} className="space-y-4">
          <div className="flex items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 dark:border-white/10">
            <div>
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Suivi de stock</p>
              <p className="text-xs text-slate-500">Détermine si des mouvements de stock sont attendus pour ce produit.</p>
            </div>
            <Toggle checked={trackStock} onChange={setTrackStock} />
          </div>

          {isCreate && (
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 dark:border-white/10">
                <div>
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Génération de variantes</p>
                  <p className="text-xs text-slate-500">
                    {isPharmacy
                      ? 'Croise les présentations et les conditionnements, puis crée une variante de stock pour chaque combinaison.'
                      : 'Croise les tailles et les couleurs, puis crée une fiche de stock pour chaque combinaison.'}
                  </p>
                </div>
                <Toggle checked={matrix} onChange={(v) => { setMatrix(v); clearLocalErrors('matrix_variants') }} />
              </div>

              {matrix && (
                <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={isPharmacy ? 'Présentation (ex. 500 mg)' : 'Tailles'} hint="Valeurs séparées par des virgules" error={localErrors.sizes}>
                      <Input
                        value={sizes}
                        onChange={(e) => { setSizes(e.target.value); clearLocalErrors('matrix_variants', 'sizes') }}
                        placeholder={isPharmacy ? '250 mg, 500 mg' : undefined}
                      />
                    </Field>
                    <Field label={isPharmacy ? 'Conditionnement (ex. Boîte de 30)' : 'Couleurs'} hint="Valeurs séparées par des virgules" error={localErrors.colors}>
                      <Input
                        value={colors}
                        onChange={(e) => { setColors(e.target.value); clearLocalErrors('matrix_variants', 'colors') }}
                        placeholder={isPharmacy ? 'Boîte de 20, Boîte de 30' : undefined}
                      />
                    </Field>
                  </div>
                  {previewRows.length > 0 && (
                    <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
                      {previewRows.map((v) => (
                        <div key={v.sku} className="flex items-center justify-between gap-3 border-b border-slate-100 px-3 py-2 text-xs last:border-0 dark:border-white/5">
                          <span className="text-slate-700 dark:text-slate-200">{v.name}</span>
                          <span className="font-mono text-slate-500">{v.sku}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {localErrors.matrix_variants && (
                    <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{localErrors.matrix_variants}</p>
                  )}
                  <p className="text-[11px] text-slate-500">
                    {baseSku.length < 3 || baseSku.length > 64
                      ? 'Renseignez une base de SKU de 3 à 64 caractères pour prévisualiser les variantes.'
                      : previewRows.length > 0
                        ? `${plural(previewRows.length, 'variante sera créée', 'variantes seront créées')} à l’enregistrement, prix et coût repris du produit.`
                        : `${plural(sizeList.length * colorList.length, 'variante sera produite', 'variantes seront produites')} par la matrice.`}
                  </p>
                </div>
              )}
            </div>
          )}
        </fieldset>

        {summary && (
          <p className="shake whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {summary}
          </p>
        )}
      </div>
    </Modal>
  )
}

/** Panneau de la fiche produit : les produits à proposer au comptoir quand celui-ci manque. */
type PendingRelation = { kind: 'open' } | { kind: 'link'; id: number } | { kind: 'unlink'; id: number }

function ProductRelations({ productId, canManage = true }: { productId: number; canManage?: boolean }) {
  const [rows, setRows] = useState<EquivalentItem[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [password, setPassword] = useState('')
  const [authOpen, setAuthOpen] = useState(false)
  const [authInput, setAuthInput] = useState('')
  const [authError, setAuthError] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [pending, setPending] = useState<PendingRelation | null>(null)
  // Le catalogue n'est chargé qu'à l'ouverture de la liste déroulante : la fiche s'ouvre vite.
  const catalog = useAsync(() => products.posSelect(), [pickerOpen], pickerOpen)

  useEffect(() => {
    let cancelled = false
    products
      .equivalents(productId)
      .then((payload) => {
        if (!cancelled) setRows(payload.results.filter((row) => row.match === 'manual'))
      })
      .catch((cause) => {
        if (!cancelled) {
          setLoadError(
            cause instanceof ApiError
              ? cause.details?.[0]?.message || cause.message
              : 'Chargement des produits en relation impossible.',
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [productId])

  const allOptions = useMemo(() => {
    const seen = new Map<number, { id: number; name: string; sku: string; barcode: string }>()
    for (const row of catalog.data?.results ?? []) {
      if (row.product === productId || seen.has(row.product)) continue
      seen.set(row.product, { id: row.product, name: row.product_name, sku: row.sku, barcode: row.barcode })
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  }, [catalog.data, productId])

  const options = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const matched = q
      ? allOptions.filter(
          (option) =>
            option.name.toLowerCase().includes(q) || option.sku.toLowerCase().includes(q) || option.barcode.includes(q),
        )
      : allOptions
    return matched.slice(0, 30)
  }, [allOptions, filter])

  function apply(payload: { results: EquivalentItem[] }) {
    setRows(payload.results.filter((row) => row.match === 'manual'))
  }

  async function link(candidateId: number, secret: string) {
    if (busyId !== null) return
    setBusyId(candidateId)
    setError('')
    try {
      apply(await products.linkEquivalent(productId, candidateId, secret))
    } catch (cause) {
      const message =
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Association impossible.'
      if (message.includes('Autorisation du pharmacien')) {
        setAuthorized(false)
        setPassword('')
      }
      setError(message)
    } finally {
      setBusyId(null)
    }
  }

  async function unlink(relatedId: number, secret: string) {
    if (busyId !== null) return
    setBusyId(relatedId)
    setError('')
    try {
      apply(await products.unlinkEquivalent(productId, relatedId, secret))
    } catch (cause) {
      const message =
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Retrait impossible.'
      if (message.includes('Autorisation du pharmacien')) {
        setAuthorized(false)
        setPassword('')
      }
      setError(message)
    } finally {
      setBusyId(null)
    }
  }

  async function runPending(action: PendingRelation, secret: string) {
    if (action.kind === 'open') {
      setPickerOpen(true)
      return
    }
    if (action.kind === 'link') await link(action.id, secret)
    else await unlink(action.id, secret)
  }

  function requestAuth(action: PendingRelation) {
    if (authorized && password) {
      void runPending(action, password)
      return
    }
    setPending(action)
    setAuthInput('')
    setAuthError('')
    setAuthOpen(true)
  }

  async function submitAuth() {
    if (!authInput || authBusy) return
    setAuthBusy(true)
    setAuthError('')
    try {
      await auth.confirmPassword(authInput)
      setAuthorized(true)
      setPassword(authInput)
      setAuthInput('')
      setAuthOpen(false)
      const action = pending
      setPending(null)
      if (action) await runPending(action, authInput)
    } catch (cause) {
      setAuthError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Mot de passe incorrect.',
      )
    } finally {
      setAuthBusy(false)
    }
  }

  function cancelAuth() {
    setAuthOpen(false)
    setPending(null)
    setAuthInput('')
    setAuthError('')
  }

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-white/10">
      <div>
        <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Produits en relation</p>
        <p className="mt-0.5 text-[11px] text-slate-500">
          En caisse, quand ce produit est en rupture, la fenêtre contextuelle propose ces produits — et l’inverse
          est vrai aussi. Les fiches partageant la même DCI sont rapprochées automatiquement.
        </p>
      </div>

      {loadError ? (
        <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{loadError}</p>
      ) : rows === null ? (
        <p className="text-xs text-slate-400">Chargement…</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-slate-500">Aucun produit associé pour l’instant.</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5"
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                  {row.product_name}
                </p>
                <p className="truncate text-[11px] text-slate-500">
                  {[row.form, row.dosage, row.dci].filter(Boolean).join(' · ') || row.sku}
                </p>
              </div>
              {canManage && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busyId !== null}
                  onClick={() => requestAuth({ kind: 'unlink', id: row.product })}
                >
                  {busyId === row.product ? 'Retrait…' : 'Retirer'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && authOpen && (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50/70 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
            <Icon path={icons.lock} className="h-3.5 w-3.5" />
            Autorisation du pharmacien
          </p>
          <p className="text-[11px] leading-relaxed text-amber-900/80 dark:text-amber-200/80">
            Ajouter ou retirer un produit en relation demande le mot de passe du compte connecté.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="password"
              autoFocus
              value={authInput}
              onChange={(e) => setAuthInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void submitAuth()
                } else if (e.key === 'Escape') {
                  cancelAuth()
                }
              }}
              placeholder="Mot de passe du pharmacien"
              aria-label="Mot de passe du pharmacien"
              className="min-w-[200px] flex-1"
              data-enter-ignore
            />
            <Button size="sm" disabled={authBusy || !authInput} onClick={() => void submitAuth()}>
              {authBusy ? 'Vérification…' : 'Autoriser'}
            </Button>
            <Button size="sm" variant="ghost" onClick={cancelAuth}>
              Annuler
            </Button>
          </div>
          {authError && (
            <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
              {authError}
            </p>
          )}
        </div>
      )}

      {canManage && (
      <div>
        <Button
          size="sm"
          variant="outline"
          icon={<Icon path={pickerOpen ? icons.minus : icons.plus} className="h-4 w-4" />}
          onClick={() => (pickerOpen ? setPickerOpen(false) : requestAuth({ kind: 'open' }))}
        >
          {pickerOpen ? 'Masquer la liste des produits' : 'Associer un produit…'}
        </Button>
        {pickerOpen && (
          <div className="mt-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
            <Input
              autoFocus
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Rechercher un produit, un SKU ou un code-barres…"
              aria-label="Rechercher un produit à associer"
              data-enter-ignore
            />
            {catalog.loading && !catalog.data ? (
              <p className="text-xs text-slate-400">Chargement du catalogue…</p>
            ) : catalog.error ? (
              <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{catalog.error}</p>
            ) : options.length === 0 ? (
              <p className="text-xs text-slate-500">Aucun autre produit ne correspond.</p>
            ) : (
              <ul className="max-h-52 divide-y divide-slate-100 overflow-y-auto border border-slate-100 dark:divide-white/5 dark:border-white/10">
                {options.map((option) => {
                  const linked = rows?.some((row) => row.product === option.id) ?? false
                  return (
                    <li key={option.id}>
                      <button
                        type="button"
                        disabled={busyId !== null || linked}
                        onClick={() => requestAuth({ kind: 'link', id: option.id })}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition hover:bg-teal-50 disabled:cursor-default disabled:opacity-50 dark:hover:bg-teal-500/10"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                            {option.name}
                          </span>
                          <span className="block truncate font-mono text-[10px] text-slate-400">
                            {option.sku}
                            {option.barcode ? ` · ${option.barcode}` : ''}
                          </span>
                        </span>
                        <span className="shrink-0 text-[11px] font-semibold text-teal-800 dark:text-teal-300">
                          {busyId === option.id ? 'Association…' : linked ? 'Déjà associé' : 'Associer'}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            <p className="text-[10px] text-slate-400">
              La relation vaut dans les deux sens : chaque produit associé proposera l’autre en cas de rupture.
              Toute association ou tout retrait est protégé par le mot de passe du pharmacien.
              {options.length === 30 ? ' Affinez la recherche pour voir les autres produits.' : ''}
            </p>
          </div>
        )}
      </div>
      )}
      {error && (
        <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}
    </div>
  )
}

function VariantForm({
  product,
  variant,
  canCost,
  onClose,
  onSaved,
}: {
  product: Product
  variant: ProductVariant | null
  canCost: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(variant?.name ?? '')
  const [sku, setSku] = useState(variant?.sku ?? '')
  const [barcode, setBarcode] = useState(variant?.barcode ?? '')
  const [price, setPrice] = useState(variant?.price ?? product.sale_price ?? '')
  const [cost, setCost] = useState(canCost ? (variant?.cost ?? product.cost_price ?? '') : '')
  const [minStock, setMinStock] = useState(variant?.min_stock ?? product.min_stock ?? '')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [summary, setSummary] = useState('')

  const save = useMutation(async (body: Record<string, unknown>) => {
    if (variant) return await products.updateVariant(variant.id, body)
    return await products.createVariant({ ...body, product: product.id })
  })

  function clearFieldErrors(...keys: string[]) {
    setFieldErrors((prev) => {
      const next = { ...prev }
      for (const key of keys) delete next[key]
      return next
    })
    if (summary) setSummary('')
    save.reset()
  }

  async function submit() {
    const errors: Record<string, string> = {}
    if (name.trim().length < 2) errors.name = 'Désignation requise.'
    if (sku.trim().length < 3 || sku.trim().length > 64) errors.sku = 'Un SKU doit contenir entre 3 et 64 caractères.'
    const trimmedBarcode = barcode.trim()
    if (trimmedBarcode !== '' && (trimmedBarcode.length < 4 || trimmedBarcode.length > 64)) {
      errors.barcode = 'Le code-barres doit contenir entre 4 et 64 caractères.'
    }

    let priceValue: string | null = null
    let costValue: string | null = null
    let minStockValue: string | null = null
    if (price.trim() !== '') {
      priceValue = parseDecimalInput(price.trim(), 2)
      if (priceValue === null) {
        errors.price = 'Prix invalide : saisissez un montant positif ou nul avec au plus 2 décimales (format Excel, ex. 1,000 ou 1000.50).'
      }
    }
    if (canCost && cost.trim() !== '') {
      costValue = parseDecimalInput(cost.trim(), 2)
      if (costValue === null) {
        errors.cost = 'Coût invalide : saisissez un montant positif ou nul avec au plus 2 décimales (format Excel, ex. 500 ou 500.50).'
      }
    }
    if (minStock.trim() !== '') {
      minStockValue = parseDecimalInput(minStock.trim(), 3)
      if (minStockValue === null) {
        errors.min_stock = 'Stock minimum invalide : saisissez une quantité positive ou nulle avec au plus 3 décimales.'
      }
    }

    setFieldErrors(errors)
    setSummary('')
    if (Object.keys(errors).length > 0) return

    const body: Record<string, unknown> = {
      name: name.trim(),
      sku: sku.trim().toUpperCase(),
      ...(priceValue !== null ? { price: priceValue } : {}),
      ...(canCost && costValue !== null ? { cost: costValue } : {}),
      ...(minStockValue !== null ? { min_stock: minStockValue } : {}),
      ...(trimmedBarcode ? { barcode: trimmedBarcode } : {}),
    }
    try {
      await save.runOrThrow(body)
      onSaved()
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? { ...cause.fieldErrors } : {})
      setSummary(apiFailure(cause))
    }
  }

  return (
    <Modal
      open
      title={variant ? `Variante — ${variant.sku}` : `Nouvelle variante — ${product.name}`}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>Annuler</Button>
          <Button type="button" onClick={() => void submit()} disabled={save.pending} icon={<Icon path={icons.check} className="h-4 w-4" />}>
            {save.pending ? 'Enregistrement…' : 'Enregistrer'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Désignation" required error={fieldErrors.name}>
          <Input value={name} onChange={(e) => { setName(e.target.value); clearFieldErrors('name') }} placeholder="Rouge / L" />
        </Field>
        <Field label="SKU" required error={fieldErrors.sku} hint="Unique par entreprise.">
          <Input value={sku} onChange={(e) => { setSku(e.target.value); clearFieldErrors('sku') }} className="font-mono uppercase" />
        </Field>
        <Field label="Code-barres" error={fieldErrors.barcode} hint="4 à 64 caractères, unique par entreprise.">
          <Input value={barcode} onChange={(e) => { setBarcode(e.target.value); clearFieldErrors('barcode') }} className="font-mono" />
        </Field>
        <Field label="Stock minimum" error={fieldErrors.min_stock}>
          <Input value={minStock} onChange={(e) => { setMinStock(e.target.value); clearFieldErrors('min_stock') }} inputMode="decimal" />
        </Field>
        <Field label="Prix de vente" error={fieldErrors.price || fieldErrors.sale_price}>
          <Input value={price} onChange={(e) => {
            const raw = e.target.value
            const clean = sanitizePriceText(raw)
            setPrice(clean)
            if (clean !== raw) setFieldErrors((prev) => ({ ...prev, price: 'Saisie refusée : chiffres uniquement.' }))
            else clearFieldErrors('price', 'sale_price')
          }} inputMode="decimal" />
        </Field>
        {canCost && (
          <Field label="Prix d’achat" error={fieldErrors.cost || fieldErrors.cost_price}>
            <Input value={cost} onChange={(e) => {
              const raw = e.target.value
              const clean = sanitizePriceText(raw)
              setCost(clean)
              if (clean !== raw) setFieldErrors((prev) => ({ ...prev, cost: 'Saisie refusée : chiffres uniquement.' }))
              else clearFieldErrors('cost', 'cost_price')
            }} inputMode="decimal" />
          </Field>
        )}
        {summary && (
          <p className="shake whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 sm:col-span-2 dark:bg-rose-500/15 dark:text-rose-300">
            {summary}
          </p>
        )}
      </div>
    </Modal>
  )
}

function Avatar({ product }: { product: Product }) {
  const url = mediaUrl(product.image_urls[0])
  if (url) {
    return <img src={url} alt="" className="h-7 w-7 shrink-0 rounded-md bg-slate-100 object-cover dark:bg-white/10" />
  }
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-slate-100 text-[10px] font-bold text-slate-500 dark:bg-white/10">
      {product.name.slice(0, 2).toUpperCase()}
    </span>
  )
}

function BulkMarginModal({
  ids,
  baseQuery,
  pageFiltersLabel,
  initialMarginMin,
  initialMarginMax,
  onClose,
  onApplied,
}: {
  ids?: number[]
  baseQuery: Query
  pageFiltersLabel: string
  initialMarginMin: string
  initialMarginMax: string
  onClose: () => void
  onApplied: () => void
}) {
  const [targetMode, setTargetMode] = useState<'selection' | 'filter'>(
    ids && ids.length > 0 ? 'selection' : 'filter',
  )
  const [marginMin, setMarginMin] = useState(initialMarginMin)
  const [marginMax, setMarginMax] = useState(initialMarginMax)
  const [mode, setMode] = useState<'set' | 'add'>('set')
  const [value, setValue] = useState('')
  const [preview, setPreview] = useState<BulkMarginResult | null>(null)
  const [previewKey, setPreviewKey] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<BulkMarginResult | null>(null)
  const seqRef = useRef(0)

  const selectionCount = ids?.length ?? 0
  const minClean = marginMin.trim() === '' ? '' : parseDecimalInput(marginMin.trim(), 2, true)
  const maxClean = marginMax.trim() === '' ? '' : parseDecimalInput(marginMax.trim(), 2, true)
  const minNum = minClean === null || minClean === '' ? null : Number(minClean)
  const maxNum = maxClean === null || maxClean === '' ? null : Number(maxClean)
  const rangeInvalid =
    minClean === null ||
    maxClean === null ||
    (minNum !== null && maxNum !== null && minNum > maxNum)

  const rawValue = value.trim() === '' ? '' : parseDecimalInput(value.trim(), 2, true)
  const valueNumber = rawValue === null || rawValue === '' ? Number.NaN : Number(rawValue)
  const valueValid =
    Number.isFinite(valueNumber) &&
    (mode === 'set' ? valueNumber >= 0 && valueNumber <= 10000 : valueNumber !== 0 && Math.abs(valueNumber) <= 10000)
  const canPreview =
    !result &&
    valueValid &&
    !rangeInvalid &&
    (targetMode === 'selection' ? selectionCount > 0 : true)

  const previewBody = useMemo(
    () => ({
      mode,
      value: rawValue ?? '',
      dry_run: true,
      ...(targetMode === 'selection' && ids ? { ids } : {}),
    }),
    [mode, rawValue, targetMode, ids],
  )
  const previewQuery = useMemo<Query>(
    () =>
      targetMode === 'filter'
        ? { ...baseQuery, margin_min: minClean || undefined, margin_max: maxClean || undefined }
        : {},
    [targetMode, baseQuery, minClean, maxClean],
  )
  const requestKey = JSON.stringify([previewBody, previewQuery])

  useEffect(() => {
    if (!canPreview) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const seq = ++seqRef.current
      setPreviewLoading(true)
      setPreviewError('')
      products
        .bulkMargin(previewBody, previewQuery, { signal: controller.signal })
        .then((payload) => {
          if (seq !== seqRef.current) return
          setPreview(payload)
          setPreviewKey(requestKey)
          setPreviewLoading(false)
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted || seq !== seqRef.current) return
          setPreviewError(
            cause instanceof ApiError
              ? cause.details?.[0]?.message || cause.message
              : 'Aperçu impossible pour le moment.',
          )
          setPreview(null)
          setPreviewLoading(false)
        })
    }, 350)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [canPreview, previewBody, previewQuery, requestKey])

  const previewReady = Boolean(preview && previewKey === requestKey && !previewLoading && canPreview)
  const wideFilter = targetMode === 'filter' && !minClean && !maxClean

  async function apply() {
    if (!previewReady || !preview || preview.updated === 0 || busy) return
    setBusy(true)
    setError('')
    try {
      const payload = await products.bulkMargin(
        { ...previewBody, dry_run: false, confirm_scope: true },
        previewQuery,
      )
      setResult(payload)
      onApplied()
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.details?.[0]?.message || cause.message
          : 'Application de la marge impossible.',
      )
    } finally {
      setBusy(false)
    }
  }

  function resetForAnotherRange() {
    setResult(null)
    setPreview(null)
    setPreviewKey('')
    setPreviewError('')
    setError('')
    setValue('')
  }

  return (
    <Modal
      open
      title="Appliquer une marge en lot"
      subtitle="Le prix de vente est recalculé sur le coût de référence (coût moyen d’achat) de chaque produit et variante active."
      width="max-w-3xl"
      onClose={onClose}
      footer={
        result ? (
          <>
            <Button variant="outline" onClick={resetForAnotherRange}>
              Appliquer sur une autre plage
            </Button>
            <Button onClick={onClose}>Fermer</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Annuler
            </Button>
            <Button
              onClick={() => void apply()}
              disabled={busy || !previewReady || !preview || preview.updated === 0}
            >
              {busy
                ? 'Application…'
                : previewReady && preview
                  ? preview.updated > 0
                    ? `Appliquer à ${plural(preview.updated, 'produit')}`
                    : 'Aucun prix à modifier'
                  : 'Vérifiez l’aperçu pour appliquer'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {result ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 dark:border-teal-500/30 dark:bg-teal-500/10">
              <p className="text-sm font-bold text-teal-900 dark:text-teal-100">
                {plural(result.updated, 'produit')} mis à jour
              </p>
              <p className="mt-1 text-xs text-teal-800 dark:text-teal-200">
                {result.mode === 'set'
                  ? `Marge fixée à ${marginLabel(result.value)} du coût.`
                  : `Marge ajustée de ${Number(result.value) > 0 ? '+' : ''}${excelNumber(result.value)} points.`}
              </p>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
              <span>{plural(result.matched, 'produit visé')}</span>
              {result.unchanged > 0 && <span>{plural(result.unchanged, 'produit')} déjà au bon prix</span>}
              {result.skipped > 0 && <span className="font-semibold text-amber-700 dark:text-amber-300">{plural(result.skipped, 'produit ignoré')}</span>}
            </div>
            {(result.skipped_details?.length ?? 0) > 0 && (
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-2 text-xs dark:border-white/10">
                {result.skipped_details.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2">
                    <span className="truncate text-slate-700 dark:text-slate-200">{item.name}</span>
                    <span className="shrink-0 text-amber-700 dark:text-amber-300">{item.reason}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-slate-500">
              Vous pouvez enchaîner directement avec une autre plage (par exemple 50 % à 50 % pour passer à 45 %).
            </p>
          </div>
        ) : (
          <>
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-300">1. Quels produits modifier ?</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={selectionCount === 0}
                  onClick={() => setTargetMode('selection')}
                  className={cx(
                    'rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                    targetMode === 'selection'
                      ? 'border-teal-700 bg-teal-50 text-teal-900 dark:border-teal-400 dark:bg-teal-500/10 dark:text-teal-100'
                      : 'border-slate-300 text-slate-600 hover:border-slate-400 dark:border-white/15 dark:text-slate-300',
                  )}
                  aria-pressed={targetMode === 'selection'}
                >
                  <span className="block text-xs font-semibold">Sélection manuelle</span>
                  <span className="block text-[11px] opacity-80">
                    {selectionCount > 0 ? `${plural(selectionCount, 'produit')} coché${selectionCount > 1 ? 's' : ''} dans la liste` : 'Aucun produit coché dans la liste'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setTargetMode('filter')}
                  className={cx(
                    'rounded-xl border px-3 py-2 text-left transition',
                    targetMode === 'filter'
                      ? 'border-teal-700 bg-teal-50 text-teal-900 dark:border-teal-400 dark:bg-teal-500/10 dark:text-teal-100'
                      : 'border-slate-300 text-slate-600 hover:border-slate-400 dark:border-white/15 dark:text-slate-300',
                  )}
                  aria-pressed={targetMode === 'filter'}
                >
                  <span className="block text-xs font-semibold">Filtre par marge actuelle</span>
                  <span className="block text-[11px] opacity-80">Une plage de marge, ou une marge exacte (ex. 35 %)</span>
                </button>
              </div>

              {targetMode === 'filter' && (
                <div className="mt-2 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-3 dark:border-white/10 dark:bg-white/[0.03]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11px] font-semibold text-slate-500 dark:text-slate-300">Marge actuelle exacte :</span>
                    {[25, 30, 35, 40, 45, 50].map((preset) => {
                      const activeChip = minClean === String(preset) && maxClean === String(preset)
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => { setMarginMin(String(preset)); setMarginMax(String(preset)) }}
                          className={cx(
                            'rounded-lg border px-2 py-1 font-mono text-xs font-semibold transition',
                            activeChip
                              ? 'border-teal-700 bg-teal-700 text-white dark:border-teal-400 dark:bg-teal-500'
                              : 'border-slate-300 bg-white text-slate-700 hover:border-teal-600 hover:text-teal-800 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200',
                          )}
                        >
                          {preset} %
                        </button>
                      )
                    })}
                    {(marginMin || marginMax) && (
                      <button
                        type="button"
                        onClick={() => { setMarginMin(''); setMarginMax('') }}
                        className="ml-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                      >
                        Effacer la plage
                      </button>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1.4fr] sm:items-end">
                    <Field label="Marge actuelle min (%)">
                      <Input
                        type="text"
                        inputMode="decimal"
                        data-enter-ignore
                        value={marginMin}
                        onChange={(e) => setMarginMin(e.target.value)}
                        placeholder="Ex. 35"
                        className="font-mono tabular-nums"
                      />
                    </Field>
                    <Field label="Marge actuelle max (%)">
                      <Input
                        type="text"
                        inputMode="decimal"
                        data-enter-ignore
                        value={marginMax}
                        onChange={(e) => setMarginMax(e.target.value)}
                        placeholder="Ex. 35"
                        className="font-mono tabular-nums"
                      />
                    </Field>
                    <p className="pb-2 text-[11px] leading-snug text-slate-500">
                      Même valeur en min et max = marge exacte (35 et 35 → uniquement les 35 %).
                    </p>
                  </div>
                  {rangeInvalid && (
                    <p role="alert" className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                      Plage invalide : saisissez des nombres et un minimum inférieur ou égal au maximum.
                    </p>
                  )}
                  {wideFilter && (
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
                      Aucune plage de marge : tous les produits correspondant aux autres filtres seront visés
                      {pageFiltersLabel ? ` (${pageFiltersLabel})` : ' (tout le catalogue de l’entreprise)'}.
                    </p>
                  )}
                  {!wideFilter && pageFiltersLabel && (
                    <p className="text-[11px] text-slate-500">
                      Dans les filtres déjà actifs de la liste : {pageFiltersLabel}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-[1.4fr_1fr] sm:items-start">
              <Field label="2. Type de modification">
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      { key: 'set', label: 'Fixer la marge', hint: '35 % → 40 % pour tous' },
                      { key: 'add', label: 'Ajouter / retirer des points', hint: '+10 : 35→45 · −5 : 50→45' },
                    ] as const
                  ).map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      onClick={() => setMode(option.key)}
                      className={cx(
                        'rounded-xl border px-3 py-2 text-left transition',
                        mode === option.key
                          ? 'border-teal-700 bg-teal-50 text-teal-900 dark:border-teal-400 dark:bg-teal-500/10 dark:text-teal-100'
                          : 'border-slate-300 text-slate-600 hover:border-slate-400 dark:border-white/15 dark:text-slate-300',
                      )}
                      aria-pressed={mode === option.key}
                    >
                      <span className="block text-xs font-semibold">{option.label}</span>
                      <span className="block text-[11px] opacity-75">{option.hint}</span>
                    </button>
                  ))}
                </div>
              </Field>
              <Field
                label={mode === 'set' ? 'Nouvelle marge (%)' : 'Points à ajouter (ou négatif pour retirer)'}
              >
                <div className="relative">
                  <Input
                    inputMode="decimal"
                    data-enter-ignore
                    autoFocus
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && previewReady && preview && preview.updated > 0) {
                        e.preventDefault()
                        void apply()
                      }
                    }}
                    placeholder={mode === 'set' ? '40' : '-5'}
                    className="pr-10 font-mono tabular-nums"
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-400">
                    {mode === 'set' ? '%' : 'pts'}
                  </span>
                </div>
                {value.trim() !== '' && !valueValid && (
                  <span className="mt-1 block text-xs font-medium text-rose-600 dark:text-rose-400">
                    {mode === 'set' ? 'Indiquez une marge entre 0 et 10,000 % (format Excel, ex. 40 ou 12.5).' : 'Indiquez un nombre de points non nul (format Excel, ex. 10 ou -5).'}
                  </span>
                )}
              </Field>
            </div>

            <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-white/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">3. Aperçu avant application</p>
                {previewLoading ? (
                  <span className="text-[11px] font-semibold text-teal-700 dark:text-teal-300">Calcul de l’aperçu…</span>
                ) : previewReady && preview ? (
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    {plural(preview.matched, 'produit visé')} · <strong className="text-teal-700 dark:text-teal-300">{plural(preview.updated, 'à modifier', 'à modifier')}</strong>
                    {preview.unchanged > 0 && ` · ${preview.unchanged} déjà au bon prix`}
                    {preview.skipped > 0 && ` · ${preview.skipped} ignoré(s)`}
                  </span>
                ) : null}
              </div>

              {!valueValid && !previewError ? (
                <p className="rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/5 dark:text-slate-400">
                  {mode === 'set'
                    ? 'Indiquez la nouvelle marge (ex. 40 pour passer les 35 % à 40 %) : l’aperçu s’affiche automatiquement, aucun prix n’est touché.'
                    : 'Indiquez les points à ajouter ou retirer (ex. -5 pour passer de 50 % à 45 %) : l’aperçu s’affiche automatiquement.'}
                </p>
              ) : rangeInvalid ? (
                <p className="text-xs text-slate-500">Corrigez la plage de marge pour afficher l’aperçu.</p>
              ) : previewError ? (
                <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                  {previewError}
                </p>
              ) : previewReady && preview ? (
                <>
                  {preview.sample.length > 0 ? (
                    <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-white/10">
                      <div className="max-h-52 overflow-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="bg-slate-100 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              <th className="sticky top-0 bg-slate-100 px-2.5 py-1.5 dark:bg-slate-800">Produit</th>
                              <th className="sticky top-0 bg-slate-100 px-2 py-1.5 text-right dark:bg-slate-800">Coût</th>
                              <th className="sticky top-0 bg-slate-100 px-2 py-1.5 text-right dark:bg-slate-800">Marge act.</th>
                              <th className="sticky top-0 bg-slate-100 px-2 py-1.5 text-right dark:bg-slate-800">Prix act.</th>
                              <th className="sticky top-0 bg-slate-100 px-2 py-1.5 text-right dark:bg-slate-800">Nouveau prix</th>
                              <th className="sticky top-0 bg-slate-100 px-2.5 py-1.5 text-right dark:bg-slate-800">Nouv. marge</th>
                            </tr>
                          </thead>
                          <tbody>
                            {preview.sample.map((item) => (
                              <tr key={item.id} className="border-t border-slate-100 dark:border-white/5">
                                <td className="max-w-[220px] truncate px-2.5 py-1 font-medium text-slate-800 dark:text-slate-100" title={item.name}>
                                  {item.name}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1 text-right font-mono tabular-nums text-slate-500">
                                  {item.cost !== null ? <Money value={item.cost} /> : '—'}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                  {marginLabel(item.old_margin)}
                                </td>
                                <td className="whitespace-nowrap px-2 py-1 text-right font-mono tabular-nums text-slate-500 line-through decoration-slate-300">
                                  <Money value={item.old_price} />
                                </td>
                                <td className="whitespace-nowrap px-2 py-1 text-right font-mono font-semibold tabular-nums text-teal-800 dark:text-teal-200">
                                  <Money value={item.new_price} />
                                </td>
                                <td className="whitespace-nowrap px-2.5 py-1 text-right font-mono font-semibold tabular-nums text-teal-700 dark:text-teal-300">
                                  {marginLabel(item.new_margin)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {preview.updated > preview.sample.length && (
                        <p className="border-t border-slate-100 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-500 dark:border-white/5 dark:bg-white/5">
                          … et {plural(preview.updated - preview.sample.length, 'autre produit modifié')}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-white/5 dark:text-slate-300">
                      {preview.matched === 0
                        ? 'Aucun produit ne correspond à cette plage de marge.'
                        : 'Tous les produits visés sont déjà au bon prix ou sans coût d’achat : rien à modifier.'}
                    </p>
                  )}
                  {preview.skipped > 0 && preview.skipped_details.length > 0 && (
                    <details className="text-xs text-slate-500">
                      <summary className="cursor-pointer font-semibold text-amber-700 dark:text-amber-300">
                        {plural(preview.skipped, 'produit ignoré')} (sans coût ou prix absent) — voir les premiers
                      </summary>
                      <ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-white/10">
                        {preview.skipped_details.map((item) => (
                          <li key={item.id} className="flex justify-between gap-2">
                            <span className="truncate">{item.name}</span>
                            <span className="shrink-0 text-amber-700 dark:text-amber-300">{item.reason}</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </>
              ) : (
                <p className="rounded-xl bg-slate-50 px-3 py-3 text-xs text-slate-500 dark:bg-white/5 dark:text-slate-400">
                  {previewLoading ? 'Recherche des produits correspondants…' : 'L’aperçu va s’afficher automatiquement.'}
                </p>
              )}
            </div>

            {error && (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
              >
                {error}
              </p>
            )}
            <p className="text-[11px] leading-relaxed text-slate-500">
              Les produits sans coût d’achat sont ignorés et signalés. Les variantes actives suivent le même
              calcul sur leur propre coût. Rien n’est enregistré tant que vous n’avez pas vérifié l’aperçu et cliqué sur Appliquer.
            </p>
          </>
        )}
      </div>
    </Modal>
  )
}

function IconBtn({ icon, title, onClick, danger }: { icon: string; title: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      title={title}
      onClick={onClick}
      className={cx(
        'grid h-7 w-7 place-items-center rounded-md transition',
        danger
          ? 'text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15'
          : 'text-slate-400 hover:bg-brand-50 hover:text-brand-700 dark:hover:bg-brand-500/15',
      )}
    >
      <Icon path={icon} className="h-3.5 w-3.5" />
    </button>
  )
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
      <p className="text-[11px] uppercase tracking-wide text-slate-400">{label}</p>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{value}</p>
    </div>
  )
}
