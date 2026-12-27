/**
 * Entrées de marchandise : l'écran du gérant qui reçoit une livraison du fournisseur.
 *
 * Ce n'est pas un bon de commande « à réceptionner plus tard » : la marchandise est déjà là, payée,
 * et l'écran doit, en un seul geste, augmenter le stock, ranger la fiche produit au coût réel payé,
 * appliquer le prix de vente décidé par la marge, créer le lot avec sa date de péremption et laisser
 * une trace d'audit (qui, quand, quelle facture). Le serveur fait tous les calculs ; ce qui est
 * affiché ici est une simulation du même calcul, pour que le gérant valide en connaissance de cause.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorState,
  Field,
  Icon,
  Input,
  Modal,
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
import { ApiError, apiFailure } from '../api/client'
import { products, purchases } from '../api/resources'
import type { BranchBrief, ProductVariant, PurchaseOrder } from '../api/types'
import type { PurchaseEntryInput } from '../api/resources'
import { useAsync, useMutation } from '../api/useAsync'
import { CURRENCY, dateLabel, dateTimeLabel, money, moneyOf, monthYearLabel, num, parseDecimalInput, personLabel, plural, qtyOf } from '../lib/format'
import { mediaUrl } from '../lib/media'
import { defaultBaseUnit, unitsForProfile } from '../lib/units'

/** Brouillon d'entrée conservé sur le poste : la liste survit à une sortie de page jusqu'à l'enregistrement. */
const DRAFT_KEY = 'netpharma.entries.draft'

/** Ce que l'écran retient de l'article choisi pour remplir sa ligne. */
type EntryArticle = {
  id: number
  sku: string
  product_name: string
  variant_name: string
  cost: number
  image: string
}

type EntryLine = {
  variant: number
  sku: string
  name: string
  product_name: string
  variant_name: string
  catalog_cost: number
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

function articleOfVariant(variant: ProductVariant): EntryArticle {
  return {
    id: variant.id,
    sku: variant.sku,
    product_name: variant.product_name,
    variant_name: variant.name,
    cost: Number(variant.cost) || 0,
    image: (variant.image_urls ?? [])[0] ?? '',
  }
}

function articleOfLine(line: EntryLine): EntryArticle {
  return {
    id: line.variant,
    sku: line.sku,
    product_name: line.product_name,
    variant_name: line.variant_name,
    cost: line.catalog_cost,
    image: line.image,
  }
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

type LineDraft = Pick<
  EntryLine,
  'quantity' | 'unit_cost' | 'discount_percent' | 'margin_type' | 'margin_value' | 'sale_price' | 'expiry_date' | 'lot_code'
>

const emptyLine = (): LineDraft => ({
  quantity: '',
  unit_cost: '',
  discount_percent: '',
  margin_type: 'percent',
  margin_value: '',
  sale_price: '',
  expiry_date: '',
  lot_code: '',
})

const draftOfLine = (line: EntryLine): LineDraft => ({
  quantity: line.quantity,
  unit_cost: line.unit_cost,
  discount_percent: line.discount_percent,
  margin_type: line.margin_type,
  margin_value: line.margin_value,
  sale_price: line.sale_price,
  expiry_date: line.expiry_date,
  lot_code: line.lot_code,
})

type StoredDraft = {
  v: 1
  branchId: number
  supplierId: string
  invoiceNumber: string
  invoiceDate: string
  note: string
  query: string
  lines: EntryLine[]
  picked: EntryArticle | null
  draft: LineDraft
  editingVariant: number | null
}

function readStoredDraft(): StoredDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<StoredDraft> | null
    if (!value || value.v !== 1 || !Array.isArray(value.lines)) return null
    const lines = value.lines.filter(
      (line): line is EntryLine =>
        line != null &&
        typeof line.variant === 'number' &&
        typeof line.sku === 'string' &&
        typeof line.product_name === 'string' &&
        typeof line.variant_name === 'string',
    )
    return {
      v: 1,
      branchId: typeof value.branchId === 'number' ? value.branchId : 0,
      supplierId: typeof value.supplierId === 'string' ? value.supplierId : '',
      invoiceNumber: typeof value.invoiceNumber === 'string' ? value.invoiceNumber : '',
      invoiceDate: typeof value.invoiceDate === 'string' ? value.invoiceDate : '',
      note: typeof value.note === 'string' ? value.note : '',
      query: typeof value.query === 'string' ? value.query : '',
      lines,
      picked: value.picked != null && typeof value.picked.id === 'number' ? value.picked : null,
      draft: { ...emptyLine(), ...(value.draft != null && typeof value.draft === 'object' ? value.draft : {}) },
      editingVariant: typeof value.editingVariant === 'number' ? value.editingVariant : null,
    }
  } catch {
    return null
  }
}

function writeStoredDraft(value: StoredDraft) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(value))
  } catch {
    /* stockage local plein ou désactivé : la saisie reste à l'écran */
  }
}

function clearStoredDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY)
  } catch {
    /* rien à effacer */
  }
}

export default function Entries() {
  const { user, branch, can } = useApp()
  const isPharmacy = branch?.business_type === 'pharmacy'
  const mayPurchase = can('purchase.manage')
  const mayReceive = can('stock.adjust')
  const mayProducts = can('product.view')
  const mayCreateProduct = mayPurchase && can('product.manage')
  const mayReadOrders = can('report.view')

  const sources: BranchBrief[] = user?.branches ?? []
  const [restored] = useState(readStoredDraft)
  const restoredBranch =
    restored && sources.some((item) => item.id === restored.branchId) ? restored.branchId : null
  const [branchId, setBranchId] = useState(restoredBranch ?? branch?.id ?? sources[0]?.id ?? 0)
  const destination = sources.find((item) => item.id === branchId) ?? branch ?? sources[0] ?? null

  const [supplierId, setSupplierId] = useState(restored?.supplierId ?? '')
  const [newSupplier, setNewSupplier] = useState<{ name: string; code: string } | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState(restored?.invoiceNumber ?? '')
  const [invoiceDate, setInvoiceDate] = useState(restored?.invoiceDate || isoToday())
  const [note, setNote] = useState(restored?.note ?? '')

  const [query, setQuery] = useState(restored?.query ?? '')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<EntryArticle | null>(restored?.picked ?? null)
  const [draft, setDraft] = useState<LineDraft>(restored?.draft ?? emptyLine())

  const [lines, setLines] = useState<EntryLine[]>(restored?.lines ?? [])
  const [editingVariant, setEditingVariant] = useState<number | null>(restored?.editingVariant ?? null)
  const [localError, setLocalError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [done, setDone] = useState<{ reference: string; items: number; cost: string; benefit: string; received: boolean } | null>(null)
  const [productModal, setProductModal] = useState(false)
  const [newProduct, setNewProduct] = useState({
    name: '',
    sku: '',
    category: '',
    cost_price: '',
    sale_price: '',
    base_unit: defaultBaseUnit(isPharmacy),
  })
  const [productErrors, setProductErrors] = useState<Record<string, string>>({})
  const [productSummary, setProductSummary] = useState('')
  const [productNotice, setProductNotice] = useState('')

  const quantityRef = useRef<HTMLInputElement>(null)
  const articleRef = useRef<HTMLDivElement>(null)
  const [focusTick, setFocusTick] = useState(0)

  useEffect(() => {
    if (focusTick === 0) return
    const timer = window.setTimeout(() => {
      articleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      quantityRef.current?.focus()
      quantityRef.current?.select()
    }, 40)
    return () => window.clearTimeout(timer)
  }, [focusTick])

  // Le brouillon reste sur le poste tant que l'entrée n'est pas enregistrée : sortir de la page
  // pour vérifier un prix ou ouvrir une fiche ne fait plus perdre la liste en cours.
  const draftHasContent =
    lines.length > 0 || picked !== null || invoiceNumber.trim() !== '' || note.trim() !== '' || query.trim() !== ''

  useEffect(() => {
    if (!draftHasContent) {
      clearStoredDraft()
      return
    }
    writeStoredDraft({
      v: 1,
      branchId,
      supplierId,
      invoiceNumber,
      invoiceDate,
      note,
      query,
      lines,
      picked,
      draft,
      editingVariant,
    })
  }, [draftHasContent, branchId, supplierId, invoiceNumber, invoiceDate, note, query, lines, picked, draft, editingVariant])

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  const suppliersView = useAsync(
    async (signal) =>
      (
        await purchases.suppliersPage({ status: 'active', ordering: 'name', page_size: 500 }, { signal })
      ).results,
    [],
    true,
  )
  // Le sélecteur ne charge que lorsqu'on tape : une seule page de 8 résultats, sans parcourir
  // tout le catalogue. Changer de frappe annule la requête précédente au lieu de l'empiler.
  const variantsView = useAsync(
    async (signal) =>
      (
        await products.variantsPage(
          {
            company: destination?.company,
            status: 'active',
            search: search || undefined,
            ordering: 'sku',
            page_size: 8,
          },
          { signal },
        )
      ).results,
    [destination?.company, search, picked === null],
    mayProducts && destination !== null && search !== '' && picked === null,
  )
  const ordersView = useAsync(
    async (signal) =>
      (await purchases.ordersPage({ ordering: '-created_at', page_size: 50 }, { signal })).results.map(
        normalizeOrder,
      ),
    [],
    mayReadOrders,
  )
  const categoriesView = useAsync(
    async () => products.categories({ ordering: 'name', page_size: 500 }),
    [],
    mayCreateProduct && destination !== null,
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
        received: mayReceive,
      })
      setLines([])
      setNote('')
      setInvoiceNumber('')
      setPicked(null)
      setSearch('')
      setQuery('')
      setDraft(emptyLine())
      setEditingVariant(null)
      setProductNotice('')
      setLocalError('')
      clearStoredDraft()
      ordersView.refetch()
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })

  const supplierRows = suppliersView.data ?? []
  const variantRows = variantsView.data ?? []
  const receiptRows = (ordersView.data ?? []).filter((order) => order.receipts.length > 0)
  const searchingVariants = query.trim() !== '' && (query.trim() !== search || variantsView.loading)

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

  /**
   * Choisit un article. S'il est déjà dans la liste, on revient sur sa ligne : la quantité et
   * les autres champs se corrigent sur place, sans doublon ni message de refus.
   */
  function pickArticle(article: EntryArticle) {
    setPicked(article)
    // Le texte choisi dans le champ ne doit pas relancer une recherche catalogue 300 ms plus tard.
    setSearch('')
    setQuery(`${article.sku} · ${article.product_name}`)
    setLocalError('')
    setProductNotice('')
    const existing = lines.find((item) => item.variant === article.id)
    if (existing) {
      setEditingVariant(existing.variant)
      setDraft(draftOfLine(existing))
      setFocusTick((t) => t + 1)
      return
    }
    setEditingVariant(null)
    // Le prix d'achat part du coût catalogue : le gérant n'a à corriger que ce qui a changé chez le fournisseur.
    setDraft({ ...emptyLine(), unit_cost: String(article.cost) })
  }

  function chooseVariant(variant: ProductVariant) {
    pickArticle(articleOfVariant(variant))
  }

  function startEdit(line: EntryLine) {
    pickArticle(articleOfLine(line))
  }

  function cancelEdit() {
    setEditingVariant(null)
    setPicked(null)
    setSearch('')
    setQuery('')
    setDraft(emptyLine())
    setLocalError('')
  }

  async function createProductInline() {
    setProductErrors({})
    setProductSummary('')
    const errors: Record<string, string> = {}
    if (newProduct.name.trim().length < 2) errors.name = 'La désignation est trop courte.'
    const sku = newProduct.sku.trim()
    if (sku !== '' && (sku.length < 3 || sku.length > 64)) {
      errors.sku = 'Un SKU contient entre 3 et 64 caractères.'
    }
    const prices: Record<string, string> = {}
    for (const [field, value, label] of [
      ['cost_price', newProduct.cost_price, 'Coût d’achat'],
      ['sale_price', newProduct.sale_price, 'Prix de vente'],
    ] as const) {
      const trimmed = value.trim()
      const parsed = trimmed === '' ? null : parseDecimalInput(trimmed, 2, false)
      if (parsed === null) {
        errors[field] = `${label} : saisissez un montant positif ou nul (2 décimales max, ex. 740 ou 740,50).`
      } else {
        prices[field] = parsed
      }
    }
    if (Object.keys(errors).length > 0) {
      setProductErrors(errors)
      return
    }
    try {
      await createProduct.runOrThrow({
        name: newProduct.name.trim(),
        sku,
        category: newProduct.category,
        base_unit: newProduct.base_unit || defaultBaseUnit(isPharmacy),
        cost_price: prices.cost_price,
        sale_price: prices.sale_price,
      })
      setProductModal(false)
    } catch {
      // Le message détaillé (`apiFailure`) et les erreurs par champ sont posés dans la mutation.
    }
  }

  const createProduct = useMutation(
    async (input: { name: string; sku: string; category: string; base_unit: string; cost_price: string; sale_price: string }) => {
      try {
        const saved = await products.create({
          company: destination?.company,
          name: input.name,
          sku: input.sku,
          category: input.category === '' ? null : Number(input.category),
          type: 'simple',
          base_unit: input.base_unit,
          track_stock: true,
          cost_price: input.cost_price,
          sale_price: input.sale_price,
          min_stock: '0',
        })
        const variant = saved.variants.find((item) => item.is_default) ?? saved.variants[0]
        if (!variant) throw new ApiError(400, 'product', 'Le produit a été créé sans variante active.')
        pickArticle(articleOfVariant(variant))
        setProductNotice(`${saved.name} créé et sélectionné : saisissez la quantité reçue.`)
        return saved
      } catch (cause) {
        setProductErrors(cause instanceof ApiError ? cause.fieldErrors : {})
        setProductSummary(apiFailure(cause))
        throw cause
      }
    },
  )

  function openProductModal() {
    const guess = query.trim()
    setNewProduct({
      name: picked === null ? guess : '',
      sku: '',
      category: '',
      cost_price: draft.unit_cost.trim(),
      sale_price: '',
      base_unit: defaultBaseUnit(isPharmacy),
    })
    setProductErrors({})
    setProductSummary('')
    createProduct.reset()
    setProductModal(true)
  }

  function editNewProduct(patch: Partial<typeof newProduct>, key: string) {
    setNewProduct((prev) => ({ ...prev, ...patch }))
    setProductErrors((prev) => ({ ...prev, [key]: '' }))
    setProductSummary('')
    createProduct.reset()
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
    setLocalError('')
    const existing = lines.some((item) => item.variant === picked.id)
    if (existing) {
      // Même article déjà dans la liste : la ligne existante est mise à jour sur place.
      setLines((prev) => prev.map((item) => (item.variant === picked.id ? { ...item, ...draft } : item)))
    } else {
      setLines((prev) => [
        ...prev,
        {
          variant: picked.id,
          sku: picked.sku,
          name: `${picked.product_name} · ${picked.variant_name}`,
          product_name: picked.product_name,
          variant_name: picked.variant_name,
          catalog_cost: picked.cost,
          image: picked.image,
          ...draft,
        },
      ])
    }
    setEditingVariant(null)
    setPicked(null)
    setSearch('')
    setQuery('')
    setDraft(emptyLine())
  }

  function removeLine(variant: number) {
    setLines((prev) => prev.filter((item) => item.variant !== variant))
    if (editingVariant === variant) cancelEdit()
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
        receive: mayReceive,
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
        <Card
          title="Nouvelle entrée"
          subtitle="Facture fournisseur, articles reçus, marge choisie. La saisie est conservée jusqu’à l’enregistrement."
        >
          <div className="space-y-4 px-5 py-4">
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

            <div ref={articleRef} className="rounded-2xl border border-slate-200 p-4 dark:border-white/10">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">1. L’article reçu</p>
                {productNotice && (
                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{productNotice}</p>
                )}
              </div>
              <div className="space-y-3">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="relative min-w-[240px] flex-1">
                    <Input
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value)
                        setPicked(null)
                        setEditingVariant(null)
                        setProductNotice('')
                      }}
                      placeholder="Tapez un nom, un SKU ou un code-barres…"
                    />
                    {query.trim() !== '' && !picked && (
                      <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-white/10 dark:bg-slate-900">
                        {searchingVariants && (
                          <li className="px-3 py-2 text-xs text-slate-500">Recherche en cours…</li>
                        )}
                        {!searchingVariants && variantRows.length === 0 && (
                          <li className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-slate-500">
                            <span>Aucun article ne correspond.</span>
                            {mayCreateProduct && (
                              <button
                                type="button"
                                onClick={openProductModal}
                                className="font-semibold text-brand-700 hover:underline dark:text-brand-300"
                              >
                                Créer « {query.trim()} »
                              </button>
                            )}
                          </li>
                        )}
                        {!searchingVariants && variantRows.map((item) => {
                          const lineIndex = lines.findIndex((line) => line.variant === item.id)
                          return (
                            <li key={item.id}>
                              <button
                                type="button"
                                onClick={() => chooseVariant(item)}
                                title={
                                  lineIndex >= 0
                                    ? `Déjà en ligne ${lineIndex + 1} : choisir revient sur cette ligne`
                                    : undefined
                                }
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
                                {lineIndex >= 0 && <Badge tone="blue">ligne {lineIndex + 1}</Badge>}
                                <span className="text-xs text-slate-500">{moneyOf(item.cost)}</span>
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                  {mayCreateProduct && (
                    <Button
                      variant="outline"
                      onClick={openProductModal}
                      icon={<Icon path={icons.plus} className="h-4 w-4" />}
                    >
                      Nouveau produit
                    </Button>
                  )}
                </div>

                {picked && editingVariant !== null && (
                  <p className="rounded-xl border border-brand-200 bg-brand-50/60 px-3 py-2 text-xs font-semibold text-brand-800 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-200">
                    Modification de la ligne {lines.findIndex((line) => line.variant === editingVariant) + 1} —{' '}
                    {picked.product_name} · {picked.variant_name}. Ajustez la quantité ou les autres champs puis validez
                    la ligne.
                  </p>
                )}

                {picked && (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Field label="Quantité reçue" required>
                      <Input
                        ref={quantityRef}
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
                            data-enter-ignore
                            value={draft.margin_type}
                            onChange={(e) => setDraft({ ...draft, margin_type: e.target.value as 'percent' | 'amount' })}
                            aria-label="Type de marge"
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
                  <Button
                    variant="outline"
                    onClick={addLine}
                    disabled={!mayPurchase}
                    icon={<Icon path={editingVariant !== null ? icons.check : icons.plus} className="h-4 w-4" />}
                  >
                    {editingVariant !== null ? 'Mettre à jour la ligne' : 'Ajouter à l’entrée'}
                  </Button>
                  {editingVariant !== null && (
                    <Button variant="ghost" onClick={cancelEdit}>
                      Annuler la modification
                    </Button>
                  )}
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
                  columns={columnsFor({
                    remove: removeLine,
                    edit: startEdit,
                    editable: mayPurchase,
                    editing: editingVariant,
                  })}
                  rowKey={(line) => line.variant}
                  rowClassName={(line) =>
                    line.variant === editingVariant ? 'bg-teal-50/80 dark:bg-teal-950/50' : undefined
                  }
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
                {done.received ? 'Entrée' : 'Bon de commande'} {done.reference} enregistré : {plural(done.items, 'article')},{' '}
                {moneyOf(done.cost)} de marchandise, {moneyOf(done.benefit)} de gain prévisionnel.{' '}
                {done.received
                  ? 'Le stock et les prix des fiches sont à jour.'
                  : 'Le stock n’a pas encore été modifié : l’administrateur doit valider la réception.'}
              </p>
            )}
            {save.error && (
              <p className="shake whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                {save.error}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={submit}
                disabled={save.pending || lines.length === 0 || supplierId === ''}
                icon={<Icon path={icons.check} className="h-4 w-4" />}
              >
                {save.pending ? 'Enregistrement…' : mayReceive ? 'Enregistrer l’entrée' : 'Enregistrer le bon de commande'}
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

      <Card title="Entrées validées" subtitle="Les 50 dernières réceptions, pièces numérotées et immuables une fois enregistrées.">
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

      <Modal
        open={productModal}
        title="Nouveau produit"
        subtitle="Créé dans le catalogue et sélectionné ici, sans quitter l’entrée de stock."
        onClose={() => {
          if (!createProduct.pending) setProductModal(false)
        }}
        footer={
          <>
            <Button variant="ghost" onClick={() => setProductModal(false)} disabled={createProduct.pending}>
              Annuler
            </Button>
            <Button
              onClick={() => void createProductInline()}
              disabled={createProduct.pending}
              icon={<Icon path={icons.check} className="h-4 w-4" />}
            >
              {createProduct.pending ? 'Création…' : 'Créer et sélectionner'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Désignation" required error={productErrors.name}>
            <Input
              value={newProduct.name}
              onChange={(e) => editNewProduct({ name: e.target.value }, 'name')}
              placeholder="Ex. V2"
              autoFocus
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="SKU" error={productErrors.sku} hint="Facultatif — 3 caractères minimum. Généré s’il est vide.">
              <Input
                value={newProduct.sku}
                onChange={(e) => editNewProduct({ sku: e.target.value }, 'sku')}
                placeholder="V2"
                className="font-mono uppercase"
              />
            </Field>
            <Field label="Catégorie" error={productErrors.category}>
              <Select
                value={newProduct.category}
                onChange={(e) => editNewProduct({ category: e.target.value }, 'category')}
              >
                <option value="">— aucune —</option>
                {(categoriesView.data ?? [])
                  .filter((category) => category.status === 'active')
                  .map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.full_path || category.name}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
          <Field label="Unité de base" error={productErrors.base_unit}>
            <Select
              value={newProduct.base_unit}
              onChange={(e) => editNewProduct({ base_unit: e.target.value }, 'base_unit')}
            >
              {unitsForProfile(isPharmacy, newProduct.base_unit).map((u) => (
                <option key={u.value} value={u.value}>
                  {u.label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Coût d’achat unitaire" required error={productErrors.cost_price}>
              <Input
                value={newProduct.cost_price}
                onChange={(e) => editNewProduct({ cost_price: e.target.value }, 'cost_price')}
                placeholder="740"
                inputMode="decimal"
              />
            </Field>
            <Field label="Prix de vente" required error={productErrors.sale_price}>
              <Input
                value={newProduct.sale_price}
                onChange={(e) => editNewProduct({ sale_price: e.target.value }, 'sale_price')}
                placeholder="1000"
                inputMode="decimal"
              />
            </Field>
          </div>
          {productSummary && (
            <p className="whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {productSummary}
            </p>
          )}
        </div>
      </Modal>
    </div>
  )
}

function columnsFor({
  remove,
  edit,
  editable,
  editing,
}: {
  remove: (variant: number) => void
  edit: (line: EntryLine) => void
  editable: boolean
  editing: number | null
}): Column<EntryLine>[] {
  return [
    {
      key: 'article',
      label: 'Article',
      cell: (line) => (
        <div className="flex items-center gap-2">
          {line.image ? (
            <img src={line.image} alt="" className="h-6 w-6 shrink-0 rounded-md object-cover" />
          ) : (
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-slate-100 text-[9px] font-bold text-slate-500 dark:bg-white/10">
              {line.sku.slice(0, 2)}
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-800 dark:text-slate-100">{line.name}</p>
            <p className="truncate text-[10px] text-slate-500">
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
            <p className="text-[10px] text-emerald-600">net {money(landedCost(line))} (−{num(line.discount_percent)} %)</p>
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
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => edit(line)}
              className={cx(
                'transition',
                editing === line.variant
                  ? 'text-brand-700 dark:text-brand-300'
                  : 'text-slate-400 hover:text-brand-700 dark:hover:text-brand-300',
              )}
              title="Modifier cette ligne (quantité, prix…)"
            >
              <Icon path={icons.edit} className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => remove(line.variant)}
              className="text-slate-400 transition hover:text-rose-600"
              title="Retirer cette ligne"
            >
              <Icon path={icons.trash} className="h-4 w-4" />
            </button>
          </div>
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
          <p className="text-[10px] text-slate-500">
            {receipt ? dateTimeLabel(receipt.received_at) : dateLabel(order.order_date)} ·{' '}
            {receipt ? personLabel(receipt.received_by, receipt.received_by_role_slugs) || 'compte supprimé' : 'pas encore reçue'}
          </p>
          {author === '' ? null : <p className="text-[10px] text-slate-400">saisi par {author}</p>}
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
        <p className="text-[10px] text-slate-500">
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
