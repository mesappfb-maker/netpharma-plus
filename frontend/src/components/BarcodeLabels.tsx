import { useMemo, useState } from 'react'
import { Button, Empty, ErrorState, Icon, Input, Modal, Skeleton, icons, cx } from './ui'
import { InvoicePrintOverlay } from './Invoice'
import { BarcodeSvg } from './Barcode'
import { products } from '../api/resources'
import { useAsync } from '../api/useAsync'
import { moneyOf, parseDecimalInput } from '../lib/format'
import { isEncodableCode128 } from '../lib/code128'

const MAX_LABELS = 240
const isGenericVariant = (name: string) => {
  const clean = name.trim().toLowerCase()
  return !clean || clean === 'standard' || clean === 'par défaut' || clean === 'defaut'
}

type LabelVariant = { id: number; label: string; code: string; sku: string; barcode: string; price: string }

/** Étiquettes code-barres Code 128 : sélection des variantes, nombre de copies et aperçu A4 imprimable. */
export function BarcodeLabelsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Catalogue caisse allégé (une requête plate) : charger les fiches complètes bloquait sur un gros catalogue.
  const view = useAsync(() => products.posSelect(), [open], open)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [copies, setCopies] = useState<Record<number, string>>({})
  const [query, setQuery] = useState('')
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')

  const variants = useMemo<LabelVariant[]>(() => {
    const list: LabelVariant[] = []
    for (const row of view.data?.results ?? []) {
      const generic = isGenericVariant(row.variant_name)
      list.push({
        id: row.id,
        label: generic ? row.product_name : `${row.product_name} · ${row.variant_name}`,
        code: (row.barcode || row.sku || '').trim(),
        sku: row.sku,
        barcode: row.barcode,
        price: row.price,
      })
    }
    return list.sort((a, b) => a.label.localeCompare(b.label, 'fr'))
  }, [view.data])

  const search = query.trim().toLowerCase()
  const visible = variants.filter(
    (v) =>
      !search ||
      v.label.toLowerCase().includes(search) ||
      v.sku.toLowerCase().includes(search) ||
      v.code.toLowerCase().includes(search),
  )

  const copyState = (variant: LabelVariant) => {
    const raw = copies[variant.id]
    if (raw === undefined || raw.trim() === '') return { count: 1, invalid: false }
    const canonical = parseDecimalInput(raw.trim(), 0)
    if (canonical === null) return { count: 1, invalid: true }
    const value = Number(canonical)
    if (!Number.isFinite(value) || value < 1 || value > 50) return { count: 1, invalid: true }
    return { count: value, invalid: false }
  }

  const labels = variants
    .filter((v) => selected.has(v.id) && isEncodableCode128(v.code))
    .flatMap((v) => Array.from({ length: copyState(v).count }, () => v))
  const skipped = variants.filter((v) => selected.has(v.id) && !isEncodableCode128(v.code))
  const tooMany = labels.length > MAX_LABELS
  const invalidCopySelected = variants.some((v) => selected.has(v.id) && copyState(v).invalid)

  const toggle = (id: number) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
    setError('')
  }

  const toggleVisible = () => {
    const allVisibleSelected = visible.length > 0 && visible.every((v) => selected.has(v.id))
    const next = new Set(selected)
    for (const v of visible) {
      if (allVisibleSelected) next.delete(v.id)
      else next.add(v.id)
    }
    setSelected(next)
    setError('')
  }

  const allVisibleSelected = visible.length > 0 && visible.every((v) => selected.has(v.id))

  function startPrint() {
    if (invalidCopySelected) {
      setError('Nombre d’étiquettes invalide : saisissez un entier entre 1 et 50.')
      return
    }
    if (labels.length === 0) {
      setError('Cochez au moins une variante avec un code-barres ou un SKU encodable.')
      return
    }
    if (tooMany) {
      setError(`Trop d’étiquettes d’un coup (${labels.length}) : limitez à ${MAX_LABELS} par planche.`)
      return
    }
    setError('')
    setPrinting(true)
  }

  return (
    <>
      <Modal
        open={open}
        title="Étiquettes code-barres"
        width="max-w-4xl"
        onClose={onClose}
        footer={
          <>
            <span className="mr-auto text-[11px] text-slate-500">
              {selected.size} variante{selected.size > 1 ? 's' : ''} sélectionnée{selected.size > 1 ? 's' : ''} · {labels.length} étiquette
              {labels.length > 1 ? 's' : ''} (code 128)
              {skipped.length > 0 && ` · ${skipped.length} sans code-barres/SKU encodable ignorée${skipped.length > 1 ? 's' : ''}`}
            </span>
            <Button variant="ghost" onClick={onClose}>
              Fermer
            </Button>
            <Button
              onClick={startPrint}
              disabled={labels.length === 0 || tooMany || invalidCopySelected}
              icon={<Icon path={icons.print} className="h-4 w-4" />}
            >
              Aperçu et impression
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Icon path={icons.search} className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Produit, SKU ou code-barres…"
                className="h-8 py-1 pl-8 text-xs"
              />
            </div>
            <Button size="sm" variant="secondary" onClick={toggleVisible}>
              {allVisibleSelected ? 'Tout désélectionner' : 'Tout sélectionner'}
            </Button>
          </div>
          {error && (
            <p className="border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
              {error}
            </p>
          )}
          {skipped.length > 0 && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300">
              Sans code à encoder : {skipped.map((v) => v.label).join(', ')}. Renseignez un code-barres ou un SKU sur la variante.
            </p>
          )}
          {view.loading && variants.length === 0 ? (
            <Skeleton rows={5} />
          ) : view.error && variants.length === 0 ? (
            <ErrorState message={view.error} onRetry={view.refetch} />
          ) : visible.length === 0 ? (
            <Empty title="Aucune variante" hint="Aucun produit actif ne correspond à cette recherche." />
          ) : (
            <div className="max-h-[46vh] overflow-auto border border-slate-300 bg-white dark:border-white/10 dark:bg-slate-900">
              <table className="no-list-zoom w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                    <th className="sticky top-0 z-10 w-8 border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 text-center dark:bg-teal-900">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleVisible}
                        aria-label="Tout sélectionner"
                        className="h-3.5 w-3.5 accent-teal-700"
                      />
                    </th>
                    {['Produit', 'SKU', 'Code-barres', 'Prix', 'Copies'].map((label) => (
                      <th key={label} className="sticky top-0 z-10 border-b border-l border-teal-950/40 bg-teal-800 px-2 py-1.5 dark:bg-teal-900">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((variant) => {
                    const checked = selected.has(variant.id)
                    const encodable = isEncodableCode128(variant.code)
                    return (
                      <tr
                        key={variant.id}
                        onClick={() => toggle(variant.id)}
                        className={cx(
                          'cursor-pointer border-b border-slate-200 odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 dark:border-white/5 dark:odd:bg-slate-900 dark:even:bg-slate-900/60',
                          checked && 'bg-teal-50/80 dark:bg-teal-950/50',
                        )}
                      >
                        <td className="border-l border-slate-100 px-2 py-1 text-center dark:border-white/5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggle(variant.id)}
                            aria-label={`Sélectionner ${variant.label}`}
                            className="h-3.5 w-3.5 accent-teal-700"
                          />
                        </td>
                        <td className="border-l border-slate-100 px-2 py-1 font-semibold text-slate-800 dark:border-white/5 dark:text-slate-100">
                          {variant.label}
                        </td>
                        <td className="border-l border-slate-100 px-2 py-1 font-mono text-[11px] text-slate-500 dark:border-white/5 dark:text-slate-400">
                          {variant.sku}
                        </td>
                        <td
                          className={cx(
                            'border-l border-slate-100 px-2 py-1 font-mono text-[11px] dark:border-white/5',
                            encodable ? 'text-slate-700 dark:text-slate-200' : 'text-rose-600',
                          )}
                        >
                          {variant.code || 'aucun'}
                          {variant.barcode ? '' : encodable ? ' (SKU)' : ''}
                        </td>
                        <td className="border-l border-slate-100 px-2 py-1 text-right font-mono dark:border-white/5">
                          {moneyOf(variant.price)}
                        </td>
                        <td className="border-l border-slate-100 px-2 py-1 text-right dark:border-white/5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={copies[variant.id] ?? '1'}
                            onChange={(e) => {
                              setCopies({ ...copies, [variant.id]: e.target.value })
                              setError('')
                            }}
                            title={copyState(variant).invalid ? 'Entier entre 1 et 50' : undefined}
                            className={cx(
                              'h-7 w-14 border bg-white px-1.5 text-right font-mono text-xs text-slate-800 focus:border-teal-700 focus:outline-none dark:bg-slate-950 dark:text-slate-100',
                              copyState(variant).invalid
                                ? 'border-rose-500 dark:border-rose-400'
                                : 'border-slate-300 dark:border-white/15',
                            )}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Modal>

      {printing && (
        <InvoicePrintOverlay intro="Étiquettes code-barres — aperçu avant impression." onClose={() => setPrinting(false)}>
          <div className="mx-auto grid w-full max-w-[760px] grid-cols-3 gap-2 bg-white p-2 print:max-w-none">
            {labels.map((variant, index) => (
              <div
                key={`${variant.id}-${index}`}
                className="flex h-[104px] flex-col justify-between overflow-hidden border border-slate-300 px-2 py-1.5 text-slate-900"
              >
                <div className="flex items-start justify-between gap-1">
                  <div className="min-w-0">
                    <p className="truncate text-[10px] font-semibold leading-tight">{variant.label}</p>
                    <p className="font-mono text-[8px] leading-tight text-slate-500">{variant.sku}</p>
                  </div>
                  <p className="shrink-0 font-mono text-[10px] font-bold">{moneyOf(variant.price)}</p>
                </div>
                <BarcodeSvg value={variant.code} height={34} moduleWidth={1.2} showText={false} />
                <p className="text-center font-mono text-[8px] leading-none">{variant.code}</p>
              </div>
            ))}
          </div>
        </InvoicePrintOverlay>
      )}
    </>
  )
}
