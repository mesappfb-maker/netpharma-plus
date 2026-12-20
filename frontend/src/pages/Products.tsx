import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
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
import { products } from '../api/resources'
import { ApiError } from '../api/client'
import { useAsync, useMutation } from '../api/useAsync'
import type { Category, EquivalentItem, Product, ProductVariant } from '../api/types'
import { moneyOf, num, plural, qtyOf } from '../lib/format'
import { mediaUrl } from '../lib/media'
import { PRODUCT_TYPES, UNITS, typeLabel, unitLabel } from '../lib/units'

const PER_PAGE = 8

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

export default function Products() {
  const { branch, can } = useApp()
  const canManage = can('product.manage')
  const canImport = can('product.import')

  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [cat, setCat] = useState('all')
  const [unit, setUnit] = useState('all')
  const [status, setStatus] = useState<StatusFilter>('active')
  const [level, setLevel] = useState<StockLevel>('all')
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

  const active = Boolean(branch) && can('product.view')

  const categories = useAsync(() => products.categories({ ordering: 'name' }), [], active)
  const view = useAsync(
    () =>
      products.page({
        search: search || undefined,
        category: cat === 'all' ? undefined : Number(cat),
        base_unit: unit === 'all' ? undefined : unit,
        status: status === 'all' ? undefined : status,
        ordering: `${asc ? '' : '-'}${sort}`,
        low_stock_branch: level === 'low' ? branch?.id : undefined,
        out_of_stock_branch: level === 'out' ? branch?.id : undefined,
        page,
        page_size: PER_PAGE,
      }),
    [search, cat, unit, status, sort, asc, level, branch?.id, page],
    active,
  )

  const archive = useMutation((id: number) => products.remove(id))
  const archiveVariant = useMutation((input: { id: number }) => products.updateVariant(input.id, { status: 'archived' }))
  const unitSave = useMutation(async (input: { id: number; base_unit: string }) => {
    await products.update(input.id, { base_unit: input.base_unit })
    view.refetch()
  })

  /** Changer l'unité de base ne touche pas le stock déjà compté : c'est une façon de lire la même quantité. */
  function changeUnit(product: Product, next: string) {
    if (next === product.base_unit) return
    void unitSave.run({ id: product.id, base_unit: next })
  }

  const rows = view.data?.results ?? []
  const total = view.data?.count ?? 0
  const pages = Math.max(1, Math.ceil(total / PER_PAGE))
  const current = Math.min(page, pages)
  const detailRow = detail ? (rows.find((p) => p.id === detail.id) ?? detail) : null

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

  function head(key: SortKey, label: string, align = 'text-left') {
    return (
      <th className={cx('px-4 py-3 text-[11px] font-bold uppercase tracking-wide text-slate-500', align)}>
        <button
          onClick={() => (sort === key ? setAsc((v) => !v) : (setSort(key), setAsc(true), setPage(1)))}
          className="inline-flex items-center gap-1 hover:text-brand-700"
        >
          {label}
          {sort === key && <span className="text-[9px]">{asc ? '▲' : '▼'}</span>}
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

  return (
    <div className="space-y-4">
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
            {UNITS.map((u) => (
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
            <Info label="Prix de vente" value={moneyOf(scanResult.price)} />
            <Info label={`Stock ${branch.code}`} value={scanResult.stock === null ? '—' : qtyOf(scanResult.stock)} />
            <Info label="Stock total" value={qtyOf(scanResult.total_stock)} />
          </div>
        </Card>
      )}

      <Card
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
                }}
              >
                Réinitialiser les filtres
              </Button>
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-sm">
                <thead className="border-b border-slate-100 dark:border-white/10">
                  <tr>
                    {head('name', 'Produit')}
                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Catégorie</th>
                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Unité de base</th>
                    {head('variant_count', 'Variantes', 'text-right')}
                    {head('sale_price', 'Prix', 'text-right')}
                    <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wide text-slate-500">Coût</th>
                    <th className="px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      Stock variante ({branch.code})
                    </th>
                    <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wide text-slate-500">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                  {rows.map((p) => (
                    <tr key={p.id} className="transition hover:bg-slate-50/80 dark:hover:bg-white/5">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <Avatar product={p} />
                          <div className="min-w-0">
                            <button
                              onClick={() => { setDetailTab('fiche'); setDetail(p) }}
                              className="truncate text-left text-sm font-bold text-slate-800 hover:text-brand-700 dark:text-slate-100"
                            >
                              {p.name}
                            </button>
                            <p className="text-[11px] text-slate-500">
                              {p.brand || 'sans marque'} · {typeLabel(p.type)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{p.category_name || 'Non classée'}</td>
                      <td className="px-4 py-3">
                        {/* L'unité se règle ici, sans rouvrir la fiche : c'est elle qui dit si le comptoir pèse ou compte. */}
                        <Select
                          value={p.base_unit}
                          disabled={!canManage}
                          title={canManage ? 'Unité de base vendue et comptée en stock' : 'Modifier demande la permission produit'}
                          onChange={(e) => void changeUnit(p, e.target.value)}
                          className="w-36 text-xs"
                        >
                          {UNITS.map((u) => (
                            <option key={u.value} value={u.value}>{u.label}</option>
                          ))}
                        </Select>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Badge tone="slate">{p.variant_count}</Badge>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-800 dark:text-slate-100">{moneyOf(p.sale_price)}</td>
                      <td className="px-4 py-3 text-right text-slate-600 dark:text-slate-300">{moneyOf(p.cost_price)}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {p.variants.slice(0, 3).map((v) => (
                            <span key={v.id} title={`${v.name} · SKU ${v.sku}`}>
                              <Badge tone={stockBadge(v)}>{v.stock === null ? '—' : qtyOf(v.stock)}</Badge>
                            </span>
                          ))}
                          {p.variants.length > 3 && <Badge tone="slate">+{p.variants.length - 3}</Badge>}
                          {p.variants.length === 0 && <span className="text-[11px] text-slate-400">aucune variante active</span>}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1">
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

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-xs dark:border-white/5">
              <span className="text-slate-500">
                Page {current} sur {pages} · {plural(total, 'référence')}
                {view.error && ` · ${view.error}`}
                {unitSave.error && ` · Unité non enregistrée : ${unitSave.error}`}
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
              <Info label="Prix de vente" value={moneyOf(detailRow.sale_price)} />
              <Info label="Coût d’achat" value={moneyOf(detailRow.cost_price)} />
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
              {num(detailRow.sale_price) === 0 && <Badge tone="amber">Prix à définir</Badge>}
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
    </div>
  )
}

function VariantTable({
  variants,
  branchCode,
  toneFor,
  canManage,
  onEdit,
  onArchive,
}: {
  variants: ProductVariant[]
  branchCode: string
  toneFor: (variant: ProductVariant) => 'slate' | 'green' | 'amber' | 'red'
  canManage: boolean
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
    { key: 'price', label: 'Prix', align: 'right', cell: (v) => moneyOf(v.price) },
    { key: 'cost', label: 'Coût', align: 'right', cell: (v) => moneyOf(v.cost) },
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

function ProductForm({
  product,
  company,
  categories,
  onClose,
  onSaved,
}: {
  product: Product | null
  company: number
  categories: Category[]
  onClose: () => void
  onSaved: () => void
}) {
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
  const [baseUnit, setBaseUnit] = useState(product?.base_unit || 'unit')
  const [salePrice, setSalePrice] = useState(product?.sale_price ?? '')
  const [costPrice, setCostPrice] = useState(product?.cost_price ?? '')
  const [minStock, setMinStock] = useState(product?.min_stock ?? '')
  const [trackStock, setTrackStock] = useState(product ? product.track_stock : true)
  const [skuBase, setSkuBase] = useState('')
  const [matrix, setMatrix] = useState(false)
  const [sizes, setSizes] = useState('S, M, L, XL')
  const [colors, setColors] = useState('Blanc, Sable')
  const [preview, setPreview] = useState<{ sku: string; name: string }[]>([])
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState<{ file: File; url: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  /** L'aperçu vient d'un fichier encore local : `URL.createObjectURL` ne doit pas être rappelé à chaque rendu. */
  function pickImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (draft) URL.revokeObjectURL(draft.url)
    setDraft({ file, url: URL.createObjectURL(file) })
  }

  const sizeList = sizes.split(',').map((s) => s.trim()).filter(Boolean)
  const colorList = colors.split(',').map((s) => s.trim()).filter(Boolean)

  function generate() {
    const base = skuBase.trim().toUpperCase()
    if (base.length < 3) {
      setLocalErrors({ skuBase: 'Base de SKU requise (3 caractères minimum) pour nommer les variantes.' })
      setPreview([])
      return
    }
    setLocalErrors({})
    const next: { sku: string; name: string }[] = []
    for (const c of colorList) {
      for (const s of sizeList) {
        next.push({ sku: `${base}-${c.slice(0, 3).toUpperCase()}-${s}`, name: `${name} · ${c} · ${s}` })
      }
    }
    setPreview(next)
  }

  const save = useMutation(async (body: Record<string, unknown>) => {
    try {
      const saved = product ? await products.update(product.id, body) : await products.create({ ...body, company })
      if (!product) {
        if (matrix && preview.length > 0) {
          for (const row of preview) {
            await products.createVariant({
              product: saved.id,
              name: row.name,
              sku: row.sku,
              price: saved.sale_price,
              cost: saved.cost_price,
              min_stock: saved.min_stock,
            })
          }
        } else {
          const base = skuBase.trim().toUpperCase()
          const target = saved.variants.find((v) => v.is_default) ?? saved.variants[0]
          if (target && base.length >= 3) await products.updateVariant(target.id, { sku: base })
        }
      }
      // La vignette ne peut partir qu'après la fiche : le serveur la range sous l'identifiant du produit.
      if (draft) await products.uploadImage(saved.id, draft.file)
      return saved
    } catch (error) {
      if (error instanceof ApiError) setLocalErrors(error.fieldErrors)
      throw error
    }
  })

  function submit() {
    const errors: Record<string, string> = {}
    if (name.trim().length < 2) errors.name = 'Le nom du produit est trop court.'
    if (!product && !salePrice.trim()) errors.sale_price = 'Prix de vente requis.'
    if (!product && !costPrice.trim()) errors.cost_price = 'Coût d’achat requis pour la valorisation du stock.'
    for (const [field, value, label] of [
      ['sale_price', salePrice, 'Prix de vente'],
      ['cost_price', costPrice, 'Coût'],
      ['min_stock', minStock, 'Stock minimum'],
    ] as const) {
      const trimmed = value.trim()
      if (trimmed && !Number.isFinite(num(trimmed))) errors[field] = `${label} : valeur numérique invalide.`
    }
    setLocalErrors(errors)
    if (Object.keys(errors).length > 0) return
    void save
      .run({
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
        sale_price: salePrice.trim() || '0',
        cost_price: costPrice.trim() || '0',
        min_stock: minStock.trim() || '0',
      })
      .then((ok) => ok && onSaved())
  }

  const isCreate = product === null

  return (
    <Modal
      open
      title={product ? `Modifier — ${product.name}` : 'Nouveau produit'}
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
          <Button onClick={submit} disabled={save.pending} icon={<Icon path={icons.check} className="h-4 w-4" />}>
            {save.pending ? 'Enregistrement…' : 'Enregistrer le produit'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Désignation" required error={localErrors.name} hint="Enregistrée et affichée en majuscules.">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Marque" error={localErrors.brand}>
            <Input value={brand} onChange={(e) => setBrand(e.target.value)} />
          </Field>
          <Field label="Catégorie">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="none">Non classée</option>
              {categories.map((c) => (
                <option key={c.id} value={String(c.id)}>{c.full_path || c.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Type de produit">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              {PRODUCT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Unité de base">
            <Select value={baseUnit} onChange={(e) => setBaseUnit(e.target.value)}>
              {UNITS.map((u) => (
                <option key={u.value} value={u.value}>{u.label}</option>
              ))}
            </Select>
          </Field>
          <Field label="Stock minimum d’alerte" error={localErrors.min_stock}>
            <Input value={minStock} onChange={(e) => setMinStock(e.target.value)} inputMode="decimal" placeholder="0" />
          </Field>
          <Field label="Prix de vente" required error={localErrors.sale_price}>
            <Input value={salePrice} onChange={(e) => setSalePrice(e.target.value)} inputMode="decimal" placeholder="0" />
          </Field>
          <Field label="Coût d’achat" required error={localErrors.cost_price}>
            <Input value={costPrice} onChange={(e) => setCostPrice(e.target.value)} inputMode="decimal" placeholder="0" />
          </Field>
        </div>

        <div className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-white/10">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Identification pharmaceutique</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Facultatif : renseignez les champs connus. Aucune posologie ni indication n’est rédigée
              automatiquement ; les champs vides restent marqués « À compléter ».
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="DCI" hint="Dénomination commune internationale.">
              <Input value={dci} onChange={(e) => setDci(e.target.value)} placeholder="Paracétamol" />
            </Field>
            <Field label="Dosage">
              <Input value={dosage} onChange={(e) => setDosage(e.target.value)} placeholder="500 mg" />
            </Field>
            <Field label="Forme galénique">
              <Input value={form} onChange={(e) => setForm(e.target.value)} placeholder="Comprimé" />
            </Field>
            <Field label="Conditionnement">
              <Input value={packaging} onChange={(e) => setPackaging(e.target.value)} placeholder="Boîte de 20" />
            </Field>
            <Field label="Numéro d’AMM" error={localErrors.amm_number}>
              <Input value={ammNumber} onChange={(e) => setAmmNumber(e.target.value)} />
            </Field>
            <Field label="Statut de vérification">
              <Select value={verificationStatus} onChange={(e) => setVerificationStatus(e.target.value)}>
                <option value="non-verifie">Non vérifié</option>
                <option value="a-confirmer">À confirmer</option>
                <option value="verifie">Vérifié</option>
              </Select>
            </Field>
          </div>
        </div>

        {product && <ProductRelations productId={product.id} />}

        <Field
          label="Vignette du produit"
          hint="Photo choisie sur ce poste, enregistrée avec la fiche. PNG ou JPEG, 2 Mo maximum."
        >
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileRef}
              type="file"
              accept=".png,.jpg,.jpeg"
              className="hidden"
              onChange={(e) => pickImage(e)}
            />
            <Button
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
              {draft ? `${draft.file.name} — importé à l’enregistrement` : 'Aucune image choisie.'}
            </p>
          </div>
        </Field>

        <div className="flex items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 dark:border-white/10">
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Suivi de stock</p>
            <p className="text-xs text-slate-500">Détermine si des mouvements de stock sont attendus pour ce produit.</p>
          </div>
          <Toggle checked={trackStock} onChange={setTrackStock} />
        </div>

        {isCreate && (
          <>
            <div className="flex items-center justify-between rounded-2xl border border-slate-200 px-4 py-3 dark:border-white/10">
              <div>
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Génération de variantes</p>
                <p className="text-xs text-slate-500">
                  Croise les tailles et les couleurs, puis crée une fiche de stock pour chaque combinaison.
                </p>
              </div>
              <Toggle checked={matrix} onChange={setMatrix} />
            </div>

            <Field label="Base de SKU" hint="Attribuée à la variante par défaut, préfixe des SKU générés." error={localErrors.skuBase}>
              <Input value={skuBase} onChange={(e) => setSkuBase(e.target.value)} className="font-mono" placeholder="CHE-0720" />
            </Field>

            {matrix && (
              <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Tailles" hint="Séparées par des virgules">
                    <Input value={sizes} onChange={(e) => setSizes(e.target.value)} />
                  </Field>
                  <Field label="Couleurs">
                    <Input value={colors} onChange={(e) => setColors(e.target.value)} />
                  </Field>
                </div>
                <Button size="sm" variant="secondary" onClick={generate}>Prévisualiser la matrice</Button>
                {preview.length > 0 && (
                  <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
                    {preview.map((v) => (
                      <div key={v.sku} className="flex items-center justify-between border-b border-slate-100 px-3 py-2 text-xs last:border-0 dark:border-white/5">
                        <span className="text-slate-700 dark:text-slate-200">{v.name}</span>
                        <span className="font-mono text-slate-500">{v.sku}</span>
                      </div>
                    ))}
                  </div>
                )}
                <p className="text-[11px] text-slate-500">
                  {preview.length > 0
                    ? `${plural(preview.length, 'variante sera créée', 'variantes seront créées')} après validation, prix et coût repris du produit.`
                    : `${plural(sizeList.length * colorList.length, 'variante sera produite', 'variantes seront produites')} par la matrice.`}
                </p>
              </div>
            )}
          </>
        )}

        {save.error && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {save.error}
          </p>
        )}
      </div>
    </Modal>
  )
}

/** Panneau de la fiche produit : les produits à proposer au comptoir quand celui-ci manque. */
function ProductRelations({ productId, canManage = true }: { productId: number; canManage?: boolean }) {
  const [rows, setRows] = useState<EquivalentItem[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [filter, setFilter] = useState('')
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

  async function link(candidateId: number) {
    if (busyId !== null) return
    setBusyId(candidateId)
    setError('')
    try {
      apply(await products.linkEquivalent(productId, candidateId))
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Association impossible.',
      )
    } finally {
      setBusyId(null)
    }
  }

  async function unlink(relatedId: number) {
    if (busyId !== null) return
    setBusyId(relatedId)
    setError('')
    try {
      apply(await products.unlinkEquivalent(productId, relatedId))
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Retrait impossible.',
      )
    } finally {
      setBusyId(null)
    }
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
                  onClick={() => void unlink(row.product)}
                >
                  {busyId === row.product ? 'Retrait…' : 'Retirer'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && (
      <div>
        <Button
          size="sm"
          variant="outline"
          icon={<Icon path={pickerOpen ? icons.minus : icons.plus} className="h-4 w-4" />}
          onClick={() => setPickerOpen((open) => !open)}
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
                        onClick={() => void link(option.id)}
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
  onClose,
  onSaved,
}: {
  product: Product
  variant: ProductVariant | null
  onClose: () => void
  onSaved: () => void
}) {
  const [name, setName] = useState(variant?.name ?? '')
  const [sku, setSku] = useState(variant?.sku ?? '')
  const [barcode, setBarcode] = useState(variant?.barcode ?? '')
  const [price, setPrice] = useState(variant?.price ?? product.sale_price)
  const [cost, setCost] = useState(variant?.cost ?? product.cost_price)
  const [minStock, setMinStock] = useState(variant?.min_stock ?? product.min_stock)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const save = useMutation(async (body: Record<string, unknown>) => {
    try {
      if (variant) return await products.updateVariant(variant.id, body)
      return await products.createVariant({ ...body, product: product.id })
    } catch (error) {
      if (error instanceof ApiError) setFieldErrors(error.fieldErrors)
      throw error
    }
  })

  function submit() {
    const errors: Record<string, string> = {}
    if (name.trim().length < 2) errors.name = 'Désignation requise.'
    if (sku.trim().length < 3) errors.sku = 'Un SKU doit contenir au moins 3 caractères.'
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    const trimmedBarcode = barcode.trim()
    void save
      .run({
        name: name.trim(),
        sku: sku.trim().toUpperCase(),
        price: price.trim() || '0',
        cost: cost.trim() || '0',
        min_stock: minStock.trim() || '0',
        ...(trimmedBarcode ? { barcode: trimmedBarcode } : {}),
      })
      .then((ok) => ok && onSaved())
  }

  return (
    <Modal
      open
      title={variant ? `Variante — ${variant.sku}` : `Nouvelle variante — ${product.name}`}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Annuler</Button>
          <Button onClick={submit} disabled={save.pending} icon={<Icon path={icons.check} className="h-4 w-4" />}>
            {save.pending ? 'Enregistrement…' : 'Enregistrer'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Désignation" required error={fieldErrors.name}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Rouge / L" />
        </Field>
        <Field label="SKU" required error={fieldErrors.sku} hint="Unique par entreprise.">
          <Input value={sku} onChange={(e) => setSku(e.target.value)} className="font-mono uppercase" />
        </Field>
        <Field label="Code-barres" error={fieldErrors.barcode} hint="4 à 64 caractères, unique par entreprise.">
          <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} className="font-mono" />
        </Field>
        <Field label="Stock minimum" error={fieldErrors.min_stock}>
          <Input value={minStock} onChange={(e) => setMinStock(e.target.value)} inputMode="decimal" />
        </Field>
        <Field label="Prix" error={fieldErrors.price}>
          <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" />
        </Field>
        <Field label="Coût" error={fieldErrors.cost}>
          <Input value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" />
        </Field>
        {save.error && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 sm:col-span-2 dark:bg-rose-500/15 dark:text-rose-300">
            {save.error}
          </p>
        )}
      </div>
    </Modal>
  )
}

function Avatar({ product }: { product: Product }) {
  const url = mediaUrl(product.image_urls[0])
  if (url) {
    return <img src={url} alt="" className="h-10 w-10 rounded-xl bg-slate-100 object-cover dark:bg-white/10" />
  }
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-slate-100 text-sm font-bold text-slate-500 dark:bg-white/10">
      {product.name.slice(0, 2).toUpperCase()}
    </span>
  )
}

function IconBtn({ icon, title, onClick, danger }: { icon: string; title: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      title={title}
      onClick={onClick}
      className={cx(
        'grid h-9 w-9 place-items-center rounded-xl transition',
        danger
          ? 'text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15'
          : 'text-slate-400 hover:bg-brand-50 hover:text-brand-700 dark:hover:bg-brand-500/15',
      )}
    >
      <Icon path={icon} className="h-4 w-4" />
    </button>
  )
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/5">
      <p className="text-[11px] uppercase tracking-wide text-slate-400">{label}</p>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{value}</p>
    </div>
  )
}
