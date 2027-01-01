/**
 * Promotions automatiques : le gérant règle ici les règles commerciales que le serveur applique
 * seul à l'encaissement. La caisse n'envoie jamais de montant de promotion et ne peut pas en
 * inventer : elle affiche seulement une estimation lue sur `/promotions/active/`.
 */
import { useMemo, useState, type ReactNode } from 'react'
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  ErrorState,
  Field,
  Input,
  Modal,
  Select,
  Skeleton,
  Table,
  Toggle,
  cx,
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { apiFailure } from '../api/client'
import { products, promotions } from '../api/resources'
import type { Promotion, PromotionInput, PromotionKind, PromotionScope } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { dateTimeLabel, parseDecimalInput } from '../lib/format'
import { Money } from '../components/Money'

const KIND_OPTIONS: { value: PromotionKind; label: string }[] = [
  { value: 'percent', label: 'Pourcentage (%)' },
  { value: 'amount', label: 'Montant fixe' },
]

const SCOPE_OPTIONS: { value: PromotionScope; label: string; hint: string }[] = [
  { value: 'all', label: 'Tout le panier', hint: 'Un montant fixe s’applique une seule fois sur le panier.' },
  { value: 'category', label: 'Une catégorie', hint: 'Toutes les lignes du rayon choisi.' },
  { value: 'product', label: 'Un produit', hint: 'Toutes les variantes du produit choisi.' },
  { value: 'variant', label: 'Une variante', hint: 'Une seule référence (SKU).' },
]

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Convertit un instant ISO en valeur locale du champ `datetime-local` (AAAA-MM-JJTHH:mm). */
function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function fromLocalInput(value: string): string | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function targetLabel(p: Promotion): string {
  if (p.scope === 'category') return p.category_name || 'Catégorie'
  if (p.scope === 'product') return p.product_name || 'Produit'
  if (p.scope === 'variant') return [p.product_name, p.variant_sku].filter(Boolean).join(' · ') || 'Variante'
  return ''
}

function advantageLabel(p: Promotion): ReactNode {
  if (p.kind === 'percent') return `−${Number(p.value)} %`
  return (
    <>
      −<Money value={p.value} layout="inline" /> {p.scope === 'all' ? 'sur le panier' : 'par unité'}
    </>
  )
}

type WindowState = 'running' | 'scheduled' | 'expired'

function windowState(p: Promotion, now: number): WindowState {
  if (p.starts_at && Date.parse(p.starts_at) > now) return 'scheduled'
  if (p.ends_at && Date.parse(p.ends_at) <= now) return 'expired'
  return 'running'
}

function windowLabel(p: Promotion): string {
  if (!p.starts_at && !p.ends_at) return 'Sans limite de date'
  const start = p.starts_at ? `du ${dateTimeLabel(p.starts_at)}` : 'dès maintenant'
  const end = p.ends_at ? `au ${dateTimeLabel(p.ends_at)}` : 'sans fin'
  return `${start} ${end}`
}

export default function Promotions() {
  const { branch, can } = useApp()
  const canManage = can('promotion.manage')
  const view = useAsync(() => promotions.list(), [branch?.id])
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Promotion | null>(null)
  const [deleting, setDeleting] = useState<Promotion | null>(null)
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(() => Date.now())

  const toggleM = useMutation(async (row: Promotion) => {
    try {
      await promotions.update(row.id, { is_active: !row.is_active })
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })
  const deleteM = useMutation(async (row: Promotion) => {
    try {
      await promotions.remove(row.id)
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })

  const rows = view.data ?? []

  function refresh() {
    setNow(Date.now())
    view.refetch()
  }

  function openCreate() {
    setEditing(null)
    setFormOpen(true)
    setNotice('')
  }

  function openEdit(row: Promotion) {
    setEditing(row)
    setFormOpen(true)
    setNotice('')
  }

  async function toggle(row: Promotion) {
    setNotice('')
    const ok = await toggleM.run(row)
    if (!ok) return
    setNotice(row.is_active ? `Promotion « ${row.name} » désactivée.` : `Promotion « ${row.name} » activée.`)
    refresh()
  }

  async function confirmDelete() {
    if (!deleting) return
    setNotice('')
    const ok = await deleteM.run(deleting)
    if (!ok) return
    setNotice(`Promotion « ${deleting.name} » supprimée.`)
    setDeleting(null)
    refresh()
  }

  const columns: Column<Promotion>[] = [
    {
      key: 'name',
      label: 'Promotion',
      cell: (p) => (
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">{p.name}</p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {p.code ? <span className="mr-2 font-mono font-semibold">{p.code}</span> : null}
            {p.scope_label}
            {p.scope !== 'all' && targetLabel(p) ? ` · ${targetLabel(p)}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'advantage',
      label: 'Avantage',
      cell: (p) => (
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">{advantageLabel(p)}</p>
          {Number(p.min_purchase) > 0 && (
            <p className="mt-0.5 text-[11px] text-slate-500">
              Dès <Money value={p.min_purchase} layout="inline" /> d’achat
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'window',
      label: 'Période',
      cell: (p) => {
        const state = windowState(p, now)
        return (
          <div>
            <p className="text-xs text-slate-600 dark:text-slate-300">{windowLabel(p)}</p>
            {state === 'scheduled' && (
              <span className="mt-1 inline-block text-[11px] font-semibold text-amber-600">Pas encore commencée</span>
            )}
            {state === 'expired' && (
              <span className="mt-1 inline-block text-[11px] font-semibold text-slate-500">Terminée</span>
            )}
          </div>
        )
      },
    },
    {
      key: 'status',
      label: 'Statut',
      cell: (p) => {
        const state = windowState(p, now)
        if (!p.is_active) return <Badge tone="slate">Inactive</Badge>
        if (state === 'scheduled') return <Badge tone="amber">Programmée</Badge>
        if (state === 'expired') return <Badge tone="slate">Terminée</Badge>
        return <Badge tone="green">En cours</Badge>
      },
    },
  ]

  if (canManage) {
    columns.push({
      key: 'actions',
      label: '',
      align: 'right',
      cell: (p) => (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button size="sm" variant="outline" onClick={() => openEdit(p)}>
            Modifier
          </Button>
          <Button size="sm" variant="secondary" disabled={toggleM.pending} onClick={() => void toggle(p)}>
            {p.is_active ? 'Désactiver' : 'Activer'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDeleting(p)} title="Supprimer la promotion">
            <span className="text-rose-600 dark:text-rose-300">Supprimer</span>
          </Button>
        </div>
      ),
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-extrabold text-slate-800 dark:text-slate-100">Promotions</h1>
          <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-slate-500">
            Une seule promotion s’applique par vente : la caisse retient celle qui accorde le plus
            gros avantage au panier. Elle ne compte jamais dans le plafond de remise manuelle du caissier.
          </p>
        </div>
        {canManage && (
          <Button onClick={openCreate}>
            <span className="mr-1.5 inline-flex">{/* icône plus */}</span>
            Nouvelle promotion
          </Button>
        )}
      </div>

      {notice && (
        <p className="rounded-xl bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">
          {notice}
        </p>
      )}
      {(toggleM.error || deleteM.error) && (
        <p className="rounded-xl bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
          {toggleM.error || deleteM.error}
        </p>
      )}

      <Card title="Règles actives et programmées" subtitle="Appliquées automatiquement à l’encaissement">
        {view.loading && !view.data ? (
          <Skeleton rows={5} />
        ) : view.error && !view.data ? (
          <ErrorState message={view.error} onRetry={refresh} />
        ) : rows.length ? (
          <Table columns={columns} rows={rows} rowKey={(row) => row.id} />
        ) : (
          <Empty
            title="Aucune promotion"
            hint={
              canManage
                ? 'Créez par exemple « −10 % sur tout le panier » ou « −500 FC sur les antalgiques ».'
                : 'Le gérant n’a pas encore publié de promotion.'
            }
          />
        )}
      </Card>

      <PromotionFormModal
        key={`${editing?.id ?? 'new'}-${formOpen ? 'open' : 'closed'}`}
        open={formOpen}
        promotion={editing}
        onClose={() => setFormOpen(false)}
        onSaved={(message) => {
          setFormOpen(false)
          setNotice(message)
          refresh()
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        title="Supprimer la promotion"
        message={`Supprimer « ${deleting?.name ?? ''} » ? Les ventes déjà encaissées gardent leur remise, mais la règle disparaît pour les prochains tickets.`}
        confirmLabel="Supprimer"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  )
}

function PromotionFormModal({
  open,
  promotion,
  onClose,
  onSaved,
}: {
  open: boolean
  promotion: Promotion | null
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const editing = promotion !== null
  const [name, setName] = useState(promotion?.name ?? '')
  const [code, setCode] = useState(promotion?.code ?? '')
  const [kind, setKind] = useState<PromotionKind>(promotion?.kind ?? 'percent')
  const [value, setValue] = useState(promotion ? String(Number(promotion.value)) : '')
  const [scope, setScope] = useState<PromotionScope>(promotion?.scope ?? 'all')
  const [category, setCategory] = useState(promotion?.category ? String(promotion.category) : '')
  const [product, setProduct] = useState(promotion?.product ? String(promotion.product) : '')
  const [variant, setVariant] = useState(promotion?.variant ? String(promotion.variant) : '')
  const [minPurchase, setMinPurchase] = useState(promotion ? String(Number(promotion.min_purchase)) : '0')
  const [startsAt, setStartsAt] = useState(toLocalInput(promotion?.starts_at ?? null))
  const [endsAt, setEndsAt] = useState(toLocalInput(promotion?.ends_at ?? null))
  const [isActive, setIsActive] = useState(promotion?.is_active ?? true)

  const needCategories = open && scope === 'category'
  const needProducts = open && (scope === 'product' || scope === 'variant')
  const categoriesView = useAsync(() => products.categories(), [open, scope], needCategories)
  // Catalogue caisse allégé : charger toutes les fiches complètes bloquait sur un gros catalogue.
  const productsView = useAsync(() => products.posSelect(), [open, scope], needProducts)

  const categories = categoriesView.data ?? []
  const productList = useMemo(() => {
    const seen = new Map<number, { id: number; name: string }>()
    for (const row of productsView.data?.results ?? []) {
      if (!seen.has(row.product)) seen.set(row.product, { id: row.product, name: row.product_name })
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'))
  }, [productsView.data])
  const variants = useMemo(
    () =>
      (productsView.data?.results ?? []).map((row) => ({
        id: row.id,
        label: `${row.product_name} · ${row.variant_name} (${row.sku})`,
      })),
    [productsView.data],
  )

  const valueCanonical = parseDecimalInput(value.trim(), 2)
  const valueNumber = valueCanonical === null ? Number.NaN : Number(valueCanonical)
  const minCanonical = parseDecimalInput(minPurchase.trim() || '0', 2)
  const minNumber = minCanonical === null ? Number.NaN : Number(minCanonical)
  const valueOk =
    valueCanonical !== null && Number.isFinite(valueNumber) && valueNumber > 0 && (kind !== 'percent' || valueNumber <= 100)
  const minOk = minCanonical !== null && Number.isFinite(minNumber) && minNumber >= 0
  const targetOk =
    scope === 'all' ||
    (scope === 'category' && category !== '') ||
    (scope === 'product' && product !== '') ||
    (scope === 'variant' && variant !== '')
  const datesOk = !startsAt || !endsAt || new Date(endsAt).getTime() > new Date(startsAt).getTime()
  const canSubmit = name.trim().length > 0 && valueOk && minOk && targetOk && datesOk

  const saveM = useMutation<void>(async () => {
    const payload: PromotionInput = {
      name: name.trim(),
      code: code.trim(),
      kind,
      value: valueCanonical ?? '0',
      scope,
      category: scope === 'category' ? Number(category) : null,
      product: scope === 'product' ? Number(product) : null,
      variant: scope === 'variant' ? Number(variant) : null,
      min_purchase: minCanonical ?? '0',
      starts_at: fromLocalInput(startsAt),
      ends_at: fromLocalInput(endsAt),
      is_active: isActive,
    }
    try {
      if (promotion) await promotions.update(promotion.id, payload)
      else await promotions.create(payload)
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })

  async function submit() {
    if (!canSubmit) return
    const ok = await saveM.run()
    if (ok) onSaved(editing ? `Promotion « ${name.trim()} » modifiée.` : `Promotion « ${name.trim()} » créée.`)
  }

  const scopeHint = SCOPE_OPTIONS.find((item) => item.value === scope)?.hint ?? ''
  const valueHint =
    kind === 'percent'
      ? 'Pourcentage retiré sur chaque ligne éligible (0 à 100).'
      : scope === 'all'
        ? 'Montant retiré une seule fois sur le panier, réparti au prorata des lignes.'
        : 'Montant retiré par unité vendue sur les lignes éligibles.'

  return (
    <Modal
      open={open}
      title={editing ? 'Modifier la promotion' : 'Nouvelle promotion'}
      subtitle="Le calcul est fait par la caisse au moment de l’encaissement."
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={!canSubmit || saveM.pending} onClick={() => void submit()}>
            {saveM.pending ? 'Enregistrement…' : editing ? 'Enregistrer les modifications' : 'Créer la promotion'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {saveM.error && (
          <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
            {saveM.error}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nom de la promotion" required>
            <Input
              value={name}
              maxLength={120}
              placeholder="Ex. Rentrée 10 %"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="Code interne" hint="Facultatif, pour retrouver la règle dans les rapports.">
            <Input value={code} maxLength={32} onChange={(e) => setCode(e.target.value)} />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Type d’avantage" required>
            <Select value={kind} onChange={(e) => setKind(e.target.value as PromotionKind)}>
              {KIND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={kind === 'percent' ? 'Pourcentage' : 'Montant'}
            required
            hint={valueHint}
            error={
              value.trim() !== '' && !valueOk
                ? kind === 'percent'
                  ? 'Pourcentage invalide : nombre entre 0 exclu et 100 (ex. 10 ou 12.5).'
                  : 'Montant invalide : nombre positif, 2 décimales max (format Excel : 500 ou 1,500.50).'
                : undefined
            }
          >
            <Input
              inputMode="decimal"
              value={value}
              placeholder={kind === 'percent' ? '10' : '500'}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Portée" required hint={scopeHint}>
            <Select value={scope} onChange={(e) => setScope(e.target.value as PromotionScope)}>
              {SCOPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          {scope === 'category' && (
            <Field label="Catégorie" required>
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">Choisir un rayon…</option>
                {categories.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {scope === 'product' && (
            <Field label="Produit" required>
              <Select value={product} onChange={(e) => setProduct(e.target.value)}>
                <option value="">Choisir un produit…</option>
                {productList.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {scope === 'variant' && (
            <Field label="Variante" required>
              <Select value={variant} onChange={(e) => setVariant(e.target.value)}>
                <option value="">Choisir une variante…</option>
                {variants.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {scope === 'all' && (
            <Field
              label="Montant minimum d’achat"
              hint="0 = aucun minimum."
              error={!minOk ? 'Montant invalide : nombre positif ou nul (format Excel : 5,000.00).' : undefined}
            >
              <Input
                inputMode="decimal"
                value={minPurchase}
                placeholder="0"
                onChange={(e) => setMinPurchase(e.target.value)}
              />
            </Field>
          )}
        </div>

        {scope !== 'all' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Montant minimum d’achat"
              hint="0 = aucun minimum."
              error={!minOk ? 'Montant invalide : nombre positif ou nul (format Excel : 5,000.00).' : undefined}
            >
              <Input
                inputMode="decimal"
                value={minPurchase}
                placeholder="0"
                onChange={(e) => setMinPurchase(e.target.value)}
              />
            </Field>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Début" hint="Vide = active immédiatement.">
            <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </Field>
          <Field label="Fin" hint="Vide = sans date de fin.">
            <Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
          </Field>
        </div>

        {!datesOk && (
          <p className="text-xs font-semibold text-rose-600">La date de fin doit suivre la date de début.</p>
        )}

        <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2.5 dark:border-white/10">
          <div>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Promotion active</p>
            <p className="text-[11px] text-slate-500">
              Désactivée, la règle reste enregistrée mais n’est plus appliquée en caisse.
            </p>
          </div>
          <Toggle checked={isActive} onChange={setIsActive} />
        </div>

        <div className={cx('rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500 dark:bg-white/5')}>
          {kind === 'percent'
            ? `Le pourcentage s’applique sur le montant des lignes éligibles, dans la limite de ce qui reste après la remise du caissier.`
            : scope === 'all'
              ? 'Le montant est retiré une seule fois du panier et réparti entre les lignes au prorata de leur montant.'
              : 'Le montant est retiré par unité vendue, sans jamais rendre une ligne négative.'}
        </div>
      </div>
    </Modal>
  )
}
