import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Badge,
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
  Toggle,
  cx,
  icons,
} from '../components/ui'
import { useApp } from '../components/AppShell'
import { referenceCatalog } from '../api/resources'
import type {
  ReferenceCatalogImportInput,
  ReferenceCatalogQuery,
} from '../api/resources'
import { useAsync, useMutation } from '../api/useAsync'
import type { ReferenceCatalogItem, ReferenceCatalogReport } from '../api/types'
import { plural } from '../lib/format'

const PAGE_SIZE = 25
const PAGE_REPORT_ROWS = 8

type ImportTarget = ReferenceCatalogImportInput

function countLabel(count: number) {
  return count.toLocaleString('fr-FR')
}

function verificationTone(value: string): 'green' | 'amber' | 'slate' {
  if (value === 'verifie') return 'green'
  if (value === 'a-confirmer') return 'amber'
  return 'slate'
}

function sourceLine(item: ReferenceCatalogItem): string {
  return [item.source_doc, item.source_item, item.source_page ? `p. ${item.source_page}` : '']
    .filter(Boolean)
    .join(' · ')
}

function ReportList<T>({
  title,
  rows,
  total,
  variant,
  render,
}: {
  title: string
  rows: T[]
  total: number
  variant: 'created' | 'updated' | 'skipped' | 'errors'
  render: (row: T) => ReactNode
}) {
  if (rows.length === 0) return null
  const tone =
    variant === 'created'
      ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-500/25 dark:bg-emerald-500/10'
      : variant === 'updated'
        ? 'border-sky-200 bg-sky-50/60 dark:border-sky-500/25 dark:bg-sky-500/10'
        : variant === 'errors'
          ? 'border-rose-200 bg-rose-50/60 dark:border-rose-500/25 dark:bg-rose-500/10'
          : 'border-slate-200 bg-slate-50/60 dark:border-white/10 dark:bg-white/5'
  const shown = rows.slice(0, PAGE_REPORT_ROWS)
  return (
    <div className={cx('rounded-xl border p-3', tone)}>
      <p className="text-xs font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
        {title} ({countLabel(total)})
      </p>
      <ul className="mt-2 space-y-1.5 text-xs text-slate-700 dark:text-slate-200">
        {shown.map((row, index) => (
          <li key={index} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {render(row)}
          </li>
        ))}
      </ul>
      {total > shown.length && (
        <p className="mt-2 text-[11px] text-slate-500">
          {countLabel(total - shown.length)} autre{total - shown.length > 1 ? 's' : ''} ligne
          {total - shown.length > 1 ? 's' : ''} dans le rapport complet (limité à 100 par catégorie).
        </p>
      )}
    </div>
  )
}

function ImportReportView({ report, error }: { report: ReferenceCatalogReport; error: string | null }) {
  const s = report.summary
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-relaxed text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
        {report.dry_run ? (
          <p>
            <span className="font-semibold text-slate-800 dark:text-slate-100">Aperçu sans écriture.</span>{' '}
            Aucun produit, prix, document ni catégorie n’a été créé. Vérifiez le récapitulatif puis confirmez
            l’import définitif : les doublons sont reconnus par référence, code-barres puis nom normalisé.
          </p>
        ) : (
          <p>
            <span className="font-semibold text-slate-800 dark:text-slate-100">Import terminé.</span>{' '}
            Les produits créés restent à 0 FC et sans contenu clinique : renseignez les prix et joignez les
            documents validés dans le dossier de chaque produit.
          </p>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-5">
        {(
          [
            ['Sélection', s.selected],
            ['Créés', s.created],
            ['Mis à jour', s.updated],
            ['Ignorés', s.skipped],
            ['Erreurs', s.errors],
          ] as const
        ).map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border border-slate-200 px-3 py-2.5 dark:border-white/10"
          >
            <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{label}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums text-slate-800 dark:text-slate-100">
              {countLabel(value)}
            </p>
          </div>
        ))}
      </div>

      {s.categories > 0 && (
        <p className="text-xs text-slate-500">
          {plural(s.categories, 'catégorie créée', 'catégories créées')} à l’import.
        </p>
      )}

      {report.warnings.length > 0 && (
        <ul className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
          {report.warnings.map((warning) => (
            <li key={warning}>• {warning}</li>
          ))}
        </ul>
      )}

      {error && (
        <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {error}
        </p>
      )}

      <ReportList
        title="Produits créés"
        rows={report.created}
        total={s.created}
        variant="created"
        render={(row: ReferenceCatalogReport['created'][number]) => (
          <>
            <span className="font-mono text-[11px] text-slate-500">{row.id}</span>
            <span className="font-semibold">{row.name.toUpperCase()}</span>
            {row.barcode && <span className="font-mono text-[11px] text-slate-500">{row.barcode}</span>}
            {row.category && <span className="text-slate-500">{row.category}</span>}
          </>
        )}
      />
      <ReportList
        title="Fiches enrichies ou rattachées"
        rows={report.updated}
        total={s.updated}
        variant="updated"
        render={(row: ReferenceCatalogReport['updated'][number]) => (
          <>
            <span className="font-mono text-[11px] text-slate-500">{row.id}</span>
            <span className="font-semibold">{row.name}</span>
            {row.reference_name && row.reference_name !== row.name && (
              <span className="text-slate-500">({row.reference_name})</span>
            )}
            {row.fields && row.fields.length > 0 && (
              <span className="text-[11px] text-slate-500">— {row.fields.join(', ')}</span>
            )}
          </>
        )}
      />
      <ReportList
        title="Lignes ignorées"
        rows={report.skipped}
        total={s.skipped}
        variant="skipped"
        render={(row: ReferenceCatalogReport['skipped'][number]) => (
          <>
            <span className="font-mono text-[11px] text-slate-500">{row.id}</span>
            <span className="font-semibold">{row.name}</span>
            <span className="text-slate-500">— {row.reason}</span>
          </>
        )}
      />
      <ReportList
        title="Erreurs"
        rows={report.errors}
        total={s.errors}
        variant="errors"
        render={(row: ReferenceCatalogReport['errors'][number]) => (
          <>
            <span className="font-mono text-[11px] text-slate-500">{row.id}</span>
            <span className="font-semibold">{row.name || 'Référence'}</span>
            <span className="text-rose-600 dark:text-rose-300">— {row.message}</span>
          </>
        )}
      />
    </div>
  )
}

export default function ReferenceCatalog() {
  const { branch, can } = useApp()
  const canView = can('product.view')
  const canImport = can('product.import')

  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [verification, setVerification] = useState('')
  const [imported, setImported] = useState('')
  const [hasAmm, setHasAmm] = useState(false)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [report, setReport] = useState<ReferenceCatalogReport | null>(null)
  const [pendingRequest, setPendingRequest] = useState<ImportTarget | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim())
      setPage(1)
    }, 350)
    return () => clearTimeout(timer)
  }, [query])

  const active = Boolean(branch) && canView
  const filters: ReferenceCatalogQuery = {
    search: search || undefined,
    category: category || undefined,
    verification: verification || undefined,
    imported: imported || undefined,
    has_amm: hasAmm || undefined,
  }

  const view = useAsync(
    () => referenceCatalog.list({ ...filters, page, page_size: PAGE_SIZE }),
    [search, category, verification, imported, hasAmm, page, branch?.id, branch?.company],
    active,
  )

  const preview = useMutation(async (body: ImportTarget) => {
    setReport(await referenceCatalog.import(body))
  })
  const commit = useMutation(async (body: ImportTarget) => {
    const result = await referenceCatalog.import(body)
    setReport(result)
    setSelected(new Set())
    view.refetch()
  })

  const meta = view.data?.meta
  const counts = view.data?.counts
  const rows = view.data?.results ?? []
  const pagination = view.data?.pagination
  const busy = preview.pending || commit.pending
  const importError = preview.error || commit.error

  const pageIds = rows.map((row) => row.id)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id))
  const someOnPage = pageIds.some((id) => selected.has(id))

  function toggleRow(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function togglePage() {
    setSelected((current) => {
      const next = new Set(current)
      if (allOnPage) for (const id of pageIds) next.delete(id)
      else for (const id of pageIds) next.add(id)
      return next
    })
  }

  function clearSelection() {
    setSelected(new Set())
  }

  function filterPayload(): ImportTarget {
    const payload: ImportTarget = {}
    if (search) payload.search = search
    if (category) payload.category = category
    if (verification) payload.verification = verification
    if (imported === 'yes' || imported === 'no') payload.imported = imported
    if (hasAmm) payload.has_amm = true
    return payload
  }

  function previewSelection() {
    if (!canImport || selected.size === 0 || busy) return
    const body: ImportTarget = { ...filterPayload(), ids: Array.from(selected), dry_run: true }
    setPendingRequest(body)
    setReport(null)
    void preview.run(body)
  }

  function previewAll() {
    if (!canImport || busy) return
    const body: ImportTarget = { ...filterPayload(), all: true, dry_run: true }
    setPendingRequest(body)
    setReport(null)
    void preview.run(body)
  }

  function commitImport() {
    if (!canImport || !pendingRequest || !report?.dry_run || busy) return
    void commit.run({ ...pendingRequest, dry_run: false })
  }

  function closeReport() {
    setReport(null)
    setPendingRequest(null)
    preview.reset()
    commit.reset()
  }

  function resetFilters() {
    setQuery('')
    setSearch('')
    setCategory('')
    setVerification('')
    setImported('')
    setHasAmm(false)
    setPage(1)
  }

  if (!branch) {
    return (
      <Card title="Catalogue de référence" subtitle="Le catalogue dépend de l’entreprise de la branche active.">
        <Empty title="Aucune branche active" hint="Sélectionnez une branche dans l’entête pour consulter le catalogue." />
      </Card>
    )
  }

  if (!canView) {
    return (
      <Card title="Catalogue de référence">
        <Empty title="Accès au catalogue refusé" hint="Cette action demande la permission « product.view »." />
      </Card>
    )
  }

  const nothingToImport = report !== null && report.summary.created + report.summary.updated === 0

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Références disponibles"
          value={meta ? countLabel(meta.total) : '…'}
          caption={meta ? `${countLabel(meta.source_rows)} lignes source · ${countLabel(meta.duplicates_merged)} doublons fusionnés` : undefined}
          tone="blue"
          icon={<Icon path={icons.box} className="h-5 w-5" />}
        />
        <Stat
          label="Vérifiées"
          value={meta ? countLabel(meta.verified) : '…'}
          caption={meta ? `${countLabel(meta.to_confirm)} restent à confirmer` : undefined}
          tone="green"
          icon={<Icon path={icons.check} className="h-5 w-5" />}
        />
        <Stat
          label="Avec AMM"
          value={meta ? countLabel(meta.with_amm) : '…'}
          caption="Aucun prix ni contenu clinique fourni"
          tone="violet"
          icon={<Icon path={icons.list} className="h-5 w-5" />}
        />
        <Stat
          label="Déjà dans le catalogue"
          value={counts ? countLabel(counts.imported) : '…'}
          caption={counts ? `${countLabel(counts.missing)} références filtrées restent à importer` : undefined}
          tone="amber"
          icon={<Icon path={icons.download} className="h-5 w-5" />}
        />
      </div>

      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
        <p className="font-semibold">Catalogue d’identification pharmaceutique — ni prix, ni posologie</p>
        <p className="mt-1">
          {meta?.notice ??
            'Référentiel d’identification : aucun prix, aucune posologie et aucune indication ne sont fournis. Les champs absents restent à compléter par le pharmacien.'}{' '}
          Les prix sont laissés à <strong>0 FC</strong> lors de l’import : renseignez-les avant la première vente.
          Chaque produit importé peut ensuite recevoir sa notice, son AMM, ses photos ou son certificat dans son
          dossier documentaire.
        </p>
      </div>

      <Card
        title="Catalogue de référence"
        subtitle={`${meta?.source_application ?? 'Source'} · ${meta ? countLabel(meta.source_rows) : '…'} produits d’origine, désignations en majuscules et sans doublon.`}
        action={
          counts ? (
            <Badge tone="slate">
              {countLabel(counts.filtered)} résultat{counts.filtered > 1 ? 's' : ''} affiché{counts.filtered > 1 ? 's' : ''}
            </Badge>
          ) : null
        }
      >
        <div className="space-y-3 border-b border-slate-100 px-4 py-4 dark:border-white/5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1">
              <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nom, DCI, dosage, marque, code-barres, AMM…"
                className="pl-10"
              />
            </div>
            <div className="w-52">
              <Select
                value={category}
                onChange={(event) => {
                  setCategory(event.target.value)
                  setPage(1)
                }}
                aria-label="Catégorie"
              >
                <option value="">Toutes les catégories</option>
                {(meta?.categories ?? []).map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name} ({item.count})
                  </option>
                ))}
              </Select>
            </div>
            <div className="w-44">
              <Select
                value={verification}
                onChange={(event) => {
                  setVerification(event.target.value)
                  setPage(1)
                }}
                aria-label="Vérification"
              >
                <option value="">Toute vérification</option>
                <option value="verifie">Vérifiées</option>
                <option value="a-confirmer">À confirmer</option>
              </Select>
            </div>
            <div className="w-44">
              <Select
                value={imported}
                onChange={(event) => {
                  setImported(event.target.value)
                  setPage(1)
                }}
                aria-label="Statut d’import"
              >
                <option value="">Tous les statuts</option>
                <option value="no">À importer</option>
                <option value="yes">Déjà importées</option>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                <Toggle
                  checked={hasAmm}
                  onChange={(value) => {
                    setHasAmm(value)
                    setPage(1)
                  }}
                />
                Avec AMM uniquement
              </div>
              <button
                onClick={resetFilters}
                className="text-xs font-semibold text-slate-500 hover:text-brand-700 dark:hover:text-brand-300"
              >
                Réinitialiser les filtres
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selected.size > 0 && (
                <Button size="sm" variant="ghost" onClick={clearSelection} disabled={busy}>
                  Vider la sélection ({countLabel(selected.size)})
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={previewSelection}
                disabled={!canImport || selected.size === 0 || busy}
              >
                {preview.pending && pendingRequest?.ids ? 'Analyse…' : `Importer la sélection (${countLabel(selected.size)})`}
              </Button>
              <Button
                size="sm"
                onClick={previewAll}
                disabled={!canImport || busy || !counts || counts.filtered === 0}
                icon={<Icon path={icons.download} className="h-4 w-4" />}
              >
                {preview.pending && !pendingRequest?.ids
                  ? 'Analyse…'
                  : `Importer tout le filtre (${counts ? countLabel(counts.filtered) : '…'})`}
              </Button>
            </div>
          </div>

          {!canImport && (
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:bg-white/5">
              Vous pouvez rechercher et consulter le catalogue de référence. L’import demande la permission
              « product.import ».
            </p>
          )}
          {importError && (
            <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {importError}
            </p>
          )}
          <p className="text-[11px] text-slate-400">
            L’aperçu n’écrit rien : seule la confirmation importe la sélection. Un produit déjà présent est
            reconnu par référence, code-barres ou nom normalisé (dosage, forme et conditionnement contrôlés)
            et n’est jamais dupliqué.
          </p>
        </div>

        {view.loading ? (
          <Skeleton rows={8} />
        ) : view.error && rows.length === 0 ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : rows.length === 0 ? (
          <Empty
            title="Aucune référence ne correspond"
            hint="Élargissez la recherche ou réinitialisez les filtres."
            action={
              <Button size="sm" variant="secondary" onClick={resetFilters}>
                Réinitialiser les filtres
              </Button>
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1180px] text-sm">
                <thead className="border-b border-slate-100 dark:border-white/10">
                  <tr>
                    <th className="w-10 px-4 py-3 text-left">
                      <input
                        type="checkbox"
                        checked={allOnPage}
                        onChange={togglePage}
                        disabled={!canImport}
                        aria-label="Sélectionner toutes les références de cette page"
                        className="h-4 w-4 accent-brand-700 disabled:opacity-40"
                      />
                    </th>
                    <th className="px-3 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Réf.</th>
                    <th className="px-3 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Produit</th>
                    <th className="px-3 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Catégorie</th>
                    <th className="px-3 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Code-barres</th>
                    <th className="px-3 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">Vérification</th>
                    <th className="px-3 py-3 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500">AMM</th>
                    <th className="px-4 py-3 text-right text-[11px] font-bold uppercase tracking-wide text-slate-500">NetPharma+</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                  {rows.map((item) => {
                    const checked = selected.has(item.id)
                    const line = sourceLine(item)
                    return (
                      <tr
                        key={item.id}
                        className={cx(
                          'align-top transition',
                          checked
                            ? 'bg-brand-50/60 dark:bg-brand-500/10'
                            : 'hover:bg-slate-50/80 dark:hover:bg-white/5',
                        )}
                      >
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRow(item.id)}
                            disabled={!canImport}
                            aria-label={`Sélectionner ${item.name}`}
                            className="h-4 w-4 accent-brand-700 disabled:opacity-40"
                          />
                        </td>
                        <td className="px-3 py-3 align-top">
                          <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300">{item.id}</p>
                          <p className="text-[10px] text-slate-400">n° {item.n}</p>
                        </td>
                        <td className="max-w-[360px] px-3 py-3">
                          <p className="font-bold uppercase text-slate-800 dark:text-slate-100">
                            {item.name.toUpperCase()}
                          </p>
                          <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                            {[item.dci, item.dosage, item.form].filter(Boolean).join(' · ') || 'DCI, dosage et forme à compléter'}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {[item.brand, item.packaging].filter(Boolean).join(' · ') || 'Marque et conditionnement à compléter'}
                          </p>
                          {line && <p className="mt-0.5 text-[10px] text-slate-400">Source : {line}</p>}
                          {item.source_note && (
                            <p className="mt-0.5 line-clamp-2 text-[10px] text-slate-400">{item.source_note}</p>
                          )}
                        </td>
                        <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300">{item.category}</td>
                        <td className="px-3 py-3">
                          {item.barcode ? (
                            <>
                              <p className="font-mono text-[11px] text-slate-700 dark:text-slate-200">{item.barcode}</p>
                              {item.alternate_barcodes.length > 0 && (
                                <p
                                  className="mt-0.5 text-[10px] text-slate-400"
                                  title={item.alternate_barcodes.join(', ')}
                                >
                                  +{item.alternate_barcodes.length} autre{item.alternate_barcodes.length > 1 ? 's' : ''}
                                </p>
                              )}
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-400">à compléter</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <Badge tone={verificationTone(item.verification)}>{item.verification_label}</Badge>
                          <p className="mt-1 text-[10px] text-slate-400">
                            {item.sale_mode_label}
                            {item.package_size ? ` · colis ${item.package_size}` : ''}
                          </p>
                        </td>
                        <td className="px-3 py-3">
                          {item.amm ? (
                            <span title={item.amm_doc || item.amm}>
                              <Badge tone="green">AMM</Badge>
                              <p className="mt-1 max-w-[130px] truncate font-mono text-[10px] text-slate-500">{item.amm}</p>
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {item.imported ? (
                            <>
                              <Badge tone="green">Importé{item.product_id ? ` #${item.product_id}` : ''}</Badge>
                              {item.product_status && item.product_status !== 'active' && (
                                <p className="mt-1 text-[10px] text-slate-400">{item.product_status}</p>
                              )}
                            </>
                          ) : (
                            <Badge tone="slate">À importer</Badge>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-xs dark:border-white/5">
              <span className="text-slate-500">
                Page {pagination?.page ?? 1} sur {pagination?.pages ?? 1} · {plural(pagination?.total ?? rows.length, 'référence')}
                {someOnPage && !allOnPage ? ` · ${countLabel(selected.size)} sélectionnée${selected.size > 1 ? 's' : ''}` : ''}
                {view.error ? ` · ${view.error}` : ''}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={(pagination?.page ?? 1) <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  ← Précédent
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={(pagination?.page ?? 1) >= (pagination?.pages ?? 1)}
                  onClick={() => setPage((current) => current + 1)}
                >
                  Suivant →
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <Modal
        open={report !== null}
        title={report?.dry_run ? 'Aperçu de l’import — aucune écriture' : 'Import du catalogue terminé'}
        subtitle={report ? `${countLabel(report.selected)} référence${report.selected > 1 ? 's' : ''} sélectionnée${report.selected > 1 ? 's' : ''}` : undefined}
        width="max-w-3xl"
        onClose={closeReport}
        footer={
          <>
            <Button variant="ghost" onClick={closeReport} disabled={busy}>
              {report?.dry_run ? 'Annuler' : 'Fermer'}
            </Button>
            {report?.dry_run && (
              <Button
                onClick={commitImport}
                disabled={busy || nothingToImport}
                icon={<Icon path={icons.check} className="h-4 w-4" />}
              >
                {commit.pending ? 'Import en cours…' : nothingToImport ? 'Rien à importer' : 'Importer définitivement'}
              </Button>
            )}
          </>
        }
      >
        {report && <ImportReportView report={report} error={commit.error} />}
      </Modal>
    </div>
  )
}
