/**
 * Entrées de marchandise : l'écran du gérant qui reçoit une livraison du fournisseur.
 *
 * Ce n'est pas un bon de commande « à réceptionner plus tard » : la marchandise est déjà là, payée,
 * et l'écran doit, en un seul geste, augmenter le stock, ranger la fiche produit au coût réel payé,
 * appliquer le prix de vente décidé par la marge, créer le lot avec sa date de péremption et laisser
 * une trace d'audit (qui, quand, quelle facture). Le serveur fait tous les calculs ; ce qui est
 * affiché ici est une simulation du même calcul, pour que le gérant valide en connaissance de cause.
 */
import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorState,
  Field,
  Icon,
  Input,
  Select,
  Skeleton,
  Stat,
  Table,
  cx,
  icons,
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { MonthYearInput } from '../components/MonthYearInput'
import { ApiError } from '../api/client'
import { products, purchases } from '../api/resources'
import type { BranchBrief, ProductVariant, PurchaseOrder } from '../api/types'
import type { PurchaseEntryInput } from '../api/resources'
import { useAsync, useMutation } from '../api/useAsync'
import { CURRENCY, dateLabel, dateTimeLabel, money, moneyOf, monthYearLabel, num, personLabel, plural, qtyOf } from '../lib/format'
import { mediaUrl } from '../lib/media'

type EntryLine = {
  variant: number
  sku: string
  name: string
  image: string
  quantity: string
  unit_cost: string
  discount_percent: string
  margin_type: 'percent' | 'amount'
  margin_value: string
  sale_price: string
  expiry_date: string
  lot_code: string
}

/** Ce qui sert au calcul : les six nombres de la ligne, saisie ou déjà ajoutée. */
type PriceInputs = Pick<EntryLine, 'quantity' | 'unit_cost' | 'discount_percent' | 'margin_type' | 'margin_value' | 'sale_price'>

/** Les chiffres que le serveur recalcule à l'identique : coût réel, prix de vente, gain. */
function landedCost(line: PriceInputs) {
  const discount = clamp(num(line.discount_percent), 0, 100)
  return round2(num(line.unit_cost) * (100 - discount) / 100)
}

function salePriceOf(line: PriceInputs): number | null {
  const forced = num(line.sale_price)
  if (line.sale_price.trim() !== '' && forced > 0) return round2(forced)
  const margin = num(line.margin_value)
  if (margin <= 0) return null
  const cost = landedCost(line)
  return round2(line.margin_type === 'percent' ? (cost * (100 + margin)) / 100 : cost + margin)
}

function benefitOf(line: PriceInputs) {
  const price = salePriceOf(line)
  if (price === null) return 0
  return round2((price - landedCost(line)) * num(line.quantity))
}

function lineTotalOf(line: PriceInputs) {
  return round2(landedCost(line) * num(line.quantity))
}

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min
  return Math.min(Math.max(value, min), max)
}

const isoToday = () => new Date().toISOString().slice(0, 10)

/**
 * Un bon d'achat se lit toujours avec ses lignes et ses entrées : une réponse qui daterait d'une
 * version précédente (cache de lecture du poste) doit afficher zéro, jamais arrêter l'écran.
 */
function normalizeOrder(order: PurchaseOrder): PurchaseOrder {
  return { ...order, lines: order.lines ?? [], receipts: order.receipts ?? [] }
}

/** La pièce d'un poste ancien n'a pas les traces devenues visibles : on les laisse vides, jamais bloquantes. */
const operatorName = (order: PurchaseOrder) =>
  order.receipts.reduce((name, receipt) => name || receipt.received_by || '', order.created_by_name || '')

const entryReceipt = (order: PurchaseOrder) => {
  const receipt = order.receipts[order.receipts.length - 1]
  if (receipt === undefined) return null
  return {
    ...receipt,
    received_by_role_slugs: receipt.received_by_role_slugs ?? [],
    received_by: receipt.received_by || operatorName(order),
  }
}

const entryAuthor = (order: PurchaseOrder) => {
  const name = order.created_by_name || ''
  return name === '' ? '' : personLabel(name, order.created_by_role_slugs ?? [])
}

const emptyLine = (): Omit<EntryLine, 'variant' | 'sku' | 'name' | 'image'> => ({
  quantity: '',
  unit_cost: '',
  discount_percent: '',
  margin_type: 'percent',
  margin_value: '',
  sale_price: '',
  expiry_date: '',
  lot_code: '',
})

export default function Entries() {
  const { user, branch, can } = useApp()
  const mayPurchase = can('purchase.manage')
  const mayReceive = can('stock.adjust')
  const mayProducts = can('product.view')
  const mayReadOrders = can('report.view')

  const sources: BranchBrief[] = user?.branches ?? []
  const [branchId, setBranchId] = useState(branch?.id ?? sources[0]?.id ?? 0)
  const destination = sources.find((item) => item.id === branchId) ?? branch ?? sources[0] ?? null

  const [supplierId, setSupplierId] = useState('')
  const [newSupplier, setNewSupplier] = useState<{ name: string; code: string } | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(isoToday())
  const [note, setNote] = useState('')

  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<ProductVariant | null>(null)
  const [draft, setDraft] = useState(emptyLine())

  const [lines, setLines] = useState<EntryLine[]>([])
  const [localError, setLocalError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [done, setDone] = useState<{ reference: string; items: number; cost: string; benefit: string } | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  const suppliersView = useAsync(() => purchases.suppliers({ status: 'active', ordering: 'name' }), [], true)
  const variantsView = useAsync(
    () =>
      products.variants({
        company: destination?.company,
        status: 'active',
        search: search || undefined,
        ordering: 'sku',
      }),
    [destination?.company, search],
    mayProducts && destination !== null,
  )
  const ordersView = useAsync(
    async () => (await purchases.orders({ ordering: '-created_at' })).map(normalizeOrder),
    [],
    mayReadOrders,
  )

  const saveSupplier = useMutation(async (body: { name: string; code: string }) => {
    const created = await purchases.createSupplier({ company: destination?.company, ...body })
    setSupplierId(String(created.id))
    setNewSupplier(null)
    suppliersView.refetch()
  })

  /**
   * Un seul appel : le serveur crée le bon et pose l'entrée dans la même requête (`receive: true`),
   * puis renvoie la commande fraîche avec son numéro d'entrée — c'est lui qui tient les totaux, pas
   * la simulation de l'écran.
   */
  const save = useMutation(async (body: PurchaseEntryInput) => {
    try {
      const order = normalizeOrder(await purchases.createOrder(body))
      const receipt = order.receipts[order.receipts.length - 1]
      setDone({
        reference: receipt?.reference ?? order.reference,
        items: body.lines.length,
        cost: order.cost_total,
        benefit: order.benefit_total,
      })
      setLines([])
      setNote('')
      setInvoiceNumber('')
      setPicked(null)
      setQuery('')
      setDraft(emptyLine())
      ordersView.refetch()
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })

  const supplierRows = suppliersView.data ?? []
  const variantRows = (variantsView.data ?? []).slice(0, 8)
  const receiptRows = (ordersView.data ?? []).filter((order) => order.receipts.length > 0)

  const totals = useMemo(
    () =>
      lines.reduce(
        (acc, line) => ({
          cost: round2(acc.cost + lineTotalOf(line)),
          benefit: round2(acc.benefit + benefitOf(line)),
          units: round2(acc.units + num(line.quantity)),
        }),
        { cost: 0, benefit: 0, units: 0 },
      ),
    [lines],
  )

  function chooseVariant(variant: ProductVariant) {
    setPicked(variant)
    // Le prix d'achat part du coût catalogue : le gérant n'a à corriger que ce qui a changé chez le fournisseur.
    setDraft((prev) => ({ ...prev, unit_cost: prev.unit_cost === '' ? String(variant.cost) : prev.unit_cost }))
    setQuery(`${variant.sku} · ${variant.product_name}`)
    setLocalError('')
  }

  function addLine() {
    if (picked === null) {
      setLocalError('Sélectionnez un article dans la liste des résultats.')
      return
    }
    if (!(num(draft.quantity) > 0)) {
      setLocalError('Indiquez la quantité reçue, strictement positive.')
      return
    }
    if (draft.unit_cost.trim() === '' || num(draft.unit_cost) < 0) {
      setLocalError('Le prix d’achat unitaire payé au fournisseur est requis.')
      return
    }
    if (lines.some((item) => item.variant === picked.id)) {
      setLocalError(`${picked.sku} est déjà dans la liste : modifiez la ligne existante plutôt que de la dupliquer.`)
      return
    }
    setLocalError('')
    setLines((prev) => [
      ...prev,
      {
        variant: picked.id,
        sku: picked.sku,
        name: `${picked.product_name} · ${picked.name}`,
        image: (picked.image_urls ?? [])[0] ?? '',
        ...draft,
      },
    ])
    setPicked(null)
    setQuery('')
    setDraft(emptyLine())
  }

  function removeLine(variant: number) {
    setLines((prev) => prev.filter((item) => item.variant !== variant))
  }

  function submit() {
    setDone(null)
    if (destination === null) {
      setLocalError('Choisissez la branche qui reçoit la marchandise.')
      return
    }
    const supplier = supplierRows.find((item) => item.id === Number(supplierId))
    if (supplier === undefined) {
      setLocalError('Choisissez le fournisseur facturier, ou créez-le ici.')
      return
    }
    if (lines.length === 0) {
      setLocalError('Ajoutez au moins un article à l’entrée.')
      return
    }
    setLocalError('')
    void save
      .run({
        branch: destination.id,
        supplier: supplier.id,
        order_date: invoiceDate || undefined,
        invoice_date: invoiceDate || undefined,
        supplier_invoice_number: invoiceNumber.trim(),
        notes: note.trim(),
        receive: true,
        lines: lines.map((line) => ({
          variant: line.variant,
          quantity: line.quantity,
          unit_cost: line.unit_cost,
          ...(line.discount_percent.trim() === '' ? {} : { discount_percent: line.discount_percent }),
          ...(line.expiry_date === '' ? {} : { expiry_date: line.expiry_date }),
          ...(line.lot_code.trim() === '' ? {} : { lot_code: line.lot_code.trim() }),
          margin_type: line.margin_type,
          ...(line.margin_value.trim() === '' ? {} : { margin_value: line.margin_value }),
          ...(line.sale_price.trim() === '' ? {} : { sale_price: line.sale_price }),
        })),
      })
  }

  return (
    <div className="space-y-5 p-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Entrées de marchandise</h1>
          <p className="text-sm text-slate-500">
            Réception d’une livraison fournisseur : le stock, les prix et la valeur du stock sont écrits à la validation.
          </p>
        </div>
        {mayReceive || mayPurchase ? null : (
          <Badge tone="amber">Lecture seule : votre compte ne peut pas enregistrer d’entrée.</Badge>
        )}
      </header>

      {mayPurchase && destination !== null && (
        <Card title="Nouvelle entrée" subtitle="Facture fournisseur, articles reçus, marge choisie.">
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Branche qui reçoit" required error={fieldErrors.branch} hint="La marchandise entre dans le stock de cette branche.">
                <Select value={String(destination.id)} onChange={(e) => setBranchId(Number(e.target.value))} disabled={!mayPurchase}>
                  {sources.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.code}
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="Fournisseur" required error={fieldErrors.supplier}>
                {newSupplier === null ? (
                  <div className="flex gap-2">
                    <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className="flex-1">
                      <option value="">— choisir —</option>
                      {supplierRows.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} ({item.code})
                        </option>
                      ))}
                    </Select>
                    {can('supplier.manage') && (
                      <Button variant="outline" onClick={() => setNewSupplier({ name: '', code: '' })}>
                        Nouveau
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col gap-2">
                    <Input
                      placeholder="Nom du fournisseur"
                      value={newSupplier.name}
                      onChange={(e) => setNewSupplier({ ...newSupplier, name: e.target.value })}
                    />
                    <div className="flex gap-2">
                      <Input
                        placeholder="Code court, ex. GROSS"
                        value={newSupplier.code}
                        onChange={(e) => setNewSupplier({ ...newSupplier, code: e.target.value })}
                      />
                      <Button
                        variant="outline"
                        disabled={saveSupplier.pending || newSupplier.name.trim().length < 2 || newSupplier.code.trim().length < 2}
                        onClick={() => void saveSupplier.run(newSupplier)}
                      >
                        {saveSupplier.pending ? 'Création…' : 'Créer'}
                      </Button>
                      <Button variant="ghost" onClick={() => setNewSupplier(null)}>
                        Annuler
                      </Button>
                    </div>
                    {saveSupplier.error && <p className="text-xs font-semibold text-rose-600">{saveSupplier.error}</p>}
                  </div>
                )}
              </Field>

              <Field label="N° facture fournisseur" hint="Le numéro écrit sur la pièce papier, pour la retrouver.">
                <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="FAC-2026-118" />
              </Field>

              <Field label="Date de la facture">
                <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
              </Field>
            </div>

            <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
              <p className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-200">1. L’article reçu</p>
              <div className="space-y-3">
                <div className="relative">
                  <Input
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value)
                      setPicked(null)
                    }}
                    placeholder="Tapez un nom, un SKU ou un code-barres…"
                  />
                  {query.trim() !== '' && !picked && (
                    <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-white/10 dark:bg-slate-900">
                      {variantsView.loading && (
                        <li className="px-3 py-2 text-xs text-slate-500">Recherche en cours…</li>
                      )}
                      {!variantsView.loading && variantRows.length === 0 && (
                        <li className="px-3 py-2 text-xs text-slate-500">Aucun article ne correspond.</li>
                      )}
                      {variantRows.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => chooseVariant(item)}
                            className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-brand-50 dark:hover:bg-white/5"
                          >
                            {item.image_urls?.[0] ? (
                              <img src={mediaUrl(item.image_urls[0])} alt="" className="h-8 w-8 rounded-lg object-cover" />
                            ) : (
                              <span className="grid h-8 w-8 place-items-center rounded-lg bg-slate-100 text-[10px] font-bold dark:bg-white/10">
                                {item.sku.slice(0, 2)}
                              </span>
                            )}
                            <span className="flex-1">
                              <span className="block font-semibold text-slate-800 dark:text-slate-100">{item.product_name}</span>
                              <span className="block text-xs text-slate-500">
                                {item.sku} · {item.name} · stock {qtyOf(item.total_stock)}
                              </span>
                            </span>
                            <span className="text-xs text-slate-500">{moneyOf(item.cost)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {picked && (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Field label="Quantité reçue" required>
                      <Input
                        value={draft.quantity}
                        onChange={(e) => setDraft({ ...draft, quantity: e.target.value })}
                        placeholder="16"
                        inputMode="decimal"
                      />
                    </Field>
                    <Field label="Prix d’achat unitaire" required hint={`Catalogue : ${moneyOf(picked.cost)}`}>
                      <Input
                        value={draft.unit_cost}
                        onChange={(e) => setDraft({ ...draft, unit_cost: e.target.value })}
                        placeholder={String(picked.cost)}
                        inputMode="decimal"
                      />
                    </Field>
                    <Field label="Remise fournisseur (%)" hint="Déduite du prix d’achat : c’est le coût réel qui entre en stock.">
                      <Input
                        value={draft.discount_percent}
                        onChange={(e) => setDraft({ ...draft, discount_percent: e.target.value })}
                        placeholder="0"
                        inputMode="decimal"
                      />
                    </Field>
                    <Field label="Marge" hint="Le prix de vente en découle, sauf prix forcé ci-dessous.">
                      <div className="flex gap-2">
                        <div className="w-24">
                          <Select
                            value={draft.margin_type}
                            onChange={(e) => setDraft({ ...draft, margin_type: e.target.value as 'percent' | 'amount' })}
                          >
                            <option value="percent">%</option>
                            <option value="amount">{CURRENCY}</option>
                          </Select>
                        </div>
                        <Input
                          value={draft.margin_value}
                          onChange={(e) => setDraft({ ...draft, margin_value: e.target.value })}
                          placeholder="35"
                          inputMode="decimal"
                        />
                      </div>
                    </Field>

                    <Field label="Prix de vente forcé" hint="Vide = prix calculé. 740 FC + 35 % → 999 FC, arrondissez ici à 1 000.">
                      <Input
                        value={draft.sale_price}
                        onChange={(e) => setDraft({ ...draft, sale_price: e.target.value })}
                        placeholder={salePriceOf(draft) === null ? '' : String(salePriceOf(draft))}
                        inputMode="decimal"
                      />
                    </Field>
                    <Field label="Date de péremption" hint="Mois/année sur la boîte — ex. 01/2027. Renseignée, elle crée le lot.">
                      <MonthYearInput value={draft.expiry_date} onChange={(value) => setDraft({ ...draft, expiry_date: value })} />
                    </Field>
                    <Field label="Numéro de lot" hint="Facultatif : celui de la facture, pour les retraits.">
                      <Input value={draft.lot_code} onChange={(e) => setDraft({ ...draft, lot_code: e.target.value })} placeholder="LOT-2027-03" />
                    </Field>

                    <div className="flex items-end gap-3">
                      <div className="text-xs leading-relaxed text-slate-500">
                        <p>
                          Coût réel : <strong className="text-slate-700 dark:text-slate-200">{money(landedCost(draft))}</strong>
                        </p>
                        <p>
                          Prix de vente :{' '}
                          <strong className="text-slate-700 dark:text-slate-200">
                            {(() => {
                              const price = salePriceOf(draft)
                              return price === null ? '—' : money(price)
                            })()}
                          </strong>
                        </p>
                        <p>
                          Gain prévisionnel :{' '}
                          <strong className="text-emerald-600">{money(benefitOf(draft))}</strong>
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="outline" onClick={addLine} disabled={!mayPurchase} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
                    Ajouter à l’entrée
                  </Button>
                  {localError && <p className="text-xs font-semibold text-rose-600">{localError}</p>}
                  {fieldErrors.lines && <p className="text-xs font-semibold text-rose-600">{fieldErrors.lines}</p>}
                </div>
              </div>
            </div>

            {lines.length > 0 && (
              <div className="space-y-3">
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">2. La liste de l’entrée ({plural(lines.length, 'article')})</p>
                <Table
                  rows={lines}
                  columns={columnsFor(removeLine, mayPurchase)}
                  rowKey={(line) => line.variant}
                />
                <div className="grid gap-3 sm:grid-cols-3">
                  <Stat label="Marchandise payée" value={money(totals.cost)} />
                  <Stat label="Gain prévisionnel" value={money(totals.benefit)} tone="green" />
                  <Stat label="Unités entrées" value={qtyOf(String(totals.units))} />
                </div>
              </div>
            )}

            <Field label="Note de réception" hint="Ce qui ne va pas dans la livraison, ce qui reste dû.">
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="2 cartons abîmés refusés" />
            </Field>

            {done && (
              <p className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                Entrée {done.reference} enregistrée : {plural(done.items, 'article')}, {moneyOf(done.cost)} de marchandise,{' '}
                {moneyOf(done.benefit)} de gain prévisionnel. Le stock et les prix des fiches sont à jour.
              </p>
            )}
            {save.error && (
              <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                {save.error}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={submit}
                disabled={save.pending || lines.length === 0 || supplierId === ''}
                icon={<Icon path={icons.check} className="h-4 w-4" />}
              >
                {save.pending ? 'Enregistrement…' : 'Enregistrer l’entrée'}
              </Button>
              {!mayReceive && (
                <p className="text-xs text-amber-600">
                  Écrire dans le stock exige la permission « ajuster le stock » : votre compte peut préparer les bons, l’admin les valide.
                </p>
              )}
            </div>
          </div>
        </Card>
      )}

      <Card title="Entrées validées" subtitle="Chaque ligne est une pièce numérotée, immuable une fois enregistrée.">
        {ordersView.error ? (
          <ErrorState message={ordersView.error} onRetry={ordersView.refetch} />
        ) : ordersView.loading ? (
          <Skeleton rows={5} />
        ) : receiptRows.length === 0 ? (
          <Empty title="Aucune entrée pour l’instant" hint="Les réceptions validées apparaissent ici avec leur numéro ENT." />
        ) : (
          <Table rows={receiptRows} columns={historyColumns} rowKey={(row) => row.id} />
        )}
      </Card>
    </div>
  )
}

function columnsFor(remove: (variant: number) => void, editable: boolean): Column<EntryLine>[] {
  return [
    {
      key: 'article',
      label: 'Article',
      cell: (line) => (
        <div className="flex items-center gap-3">
          {line.image ? (
            <img src={line.image} alt="" className="h-9 w-9 rounded-xl object-cover" />
          ) : (
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100 text-[10px] font-bold text-slate-500 dark:bg-white/10">
              {line.sku.slice(0, 2)}
            </span>
          )}
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{line.name}</p>
            <p className="text-xs text-slate-500">
              {line.sku}
              {line.lot_code.trim() === '' ? '' : ` · lot ${line.lot_code.trim()}`}
              {line.expiry_date === '' ? '' : ` · périme ${monthYearLabel(line.expiry_date)}`}
            </p>
          </div>
        </div>
      ),
    },
    { key: 'quantity', label: 'Qté', align: 'right', cell: (line) => qtyOf(line.quantity) },
    {
      key: 'cost',
      label: 'Achat',
      align: 'right',
      cell: (line) => (
        <div>
          <p>{moneyOf(line.unit_cost)}</p>
          {num(line.discount_percent) > 0 && (
            <p className="text-xs text-emerald-600">net {money(landedCost(line))} (−{num(line.discount_percent)} %)</p>
          )}
        </div>
      ),
    },
    {
      key: 'margin',
      label: 'Marge',
      align: 'right',
      cell: (line) =>
        num(line.margin_value) === 0 && line.sale_price.trim() === '' ? (
          <span className="text-slate-400">—</span>
        ) : (
          <span>
            {line.sale_price.trim() === ''
              ? `${num(line.margin_value)}${line.margin_type === 'percent' ? ' %' : ''}`
              : 'prix forcé'}
          </span>
        ),
    },
    {
      key: 'price',
      label: 'Prix de vente',
      align: 'right',
      cell: (line) => {
        const price = salePriceOf(line)
        return price === null ? <span className="text-slate-400">inchangé</span> : <span className="font-semibold">{money(price)}</span>
      },
    },
    { key: 'total', label: 'Total payé', align: 'right', cell: (line) => money(lineTotalOf(line)) },
    {
      key: 'benefit',
      label: 'Gain',
      align: 'right',
      cell: (line) => <span className={cx('font-semibold', benefitOf(line) > 0 ? 'text-emerald-600' : 'text-slate-400')}>{money(benefitOf(line))}</span>,
    },
    {
      key: 'actions',
      label: '',
      align: 'right',
      cell: (line) =>
        editable ? (
          <button
            type="button"
            onClick={() => remove(line.variant)}
            className="text-slate-400 transition hover:text-rose-600"
            title="Retirer cette ligne"
          >
            <Icon path={icons.trash} className="h-4 w-4" />
          </button>
        ) : null,
    },
  ]
}

const historyColumns: Column<PurchaseOrder>[] = [
  {
    key: 'reference',
    label: 'Entrée',
    cell: (order) => {
      const receipt = entryReceipt(order)
      const author = entryAuthor(order)
      return (
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">{receipt?.reference ?? order.reference}</p>
          <p className="text-xs text-slate-500">
            {receipt ? dateTimeLabel(receipt.received_at) : dateLabel(order.order_date)} ·{' '}
            {receipt ? personLabel(receipt.received_by, receipt.received_by_role_slugs) || 'compte supprimé' : 'pas encore reçue'}
          </p>
          {author === '' ? null : <p className="text-[11px] text-slate-400">saisi par {author}</p>}
        </div>
      )
    },
  },
  {
    key: 'supplier',
    label: 'Fournisseur',
    cell: (order) => (
      <div>
        <p>{order.supplier_name}</p>
        <p className="text-xs text-slate-500">
          {order.supplier_invoice_number === '' ? 'sans n° de facture' : `facture ${order.supplier_invoice_number}`}
          {order.invoice_date ? ` · ${dateLabel(order.invoice_date)}` : ''}
        </p>
      </div>
    ),
  },
  { key: 'branch', label: 'Branche', cell: (order) => order.branch_name },
  { key: 'items', label: 'Articles', align: 'right', cell: (order) => String(order.lines.length) },
  { key: 'cost', label: 'Marchandise', align: 'right', cell: (order) => moneyOf(order.cost_total) },
  {
    key: 'benefit',
    label: 'Gain prévisionnel',
    align: 'right',
    cell: (order) => <span className="font-semibold text-emerald-600">{moneyOf(order.benefit_total)}</span>,
  },
  {
    key: 'status',
    label: 'Statut',
    align: 'right',
    cell: (order) => (
      <Badge tone={order.status === 'received' ? 'green' : 'amber'}>{order.status_label}</Badge>
    ),
  },
]
