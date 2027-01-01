/**
 * Rayons du catalogue : l'écran où le gérant structure ses familles (Boissons / Epicerie / Frais),
 * leur donne une couleur reconnaissable en caisse et voit ce que chaque rayon pèse en stock.
 *
 * La hiérarchie vient du champ `parent` côté serveur ; l'affichage en arbre est fait ici, à partir
 * d'une seule liste, parce que le serveur n'a pas d'endpoint d'arbre. Supprimer un rayon qui a des
 * produits ou des enfants est un archivage : les tickets déjà frappés gardent leur catégorie.
 */
import { useEffect, useMemo, useState } from 'react'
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
  cx,
  icons,
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { ApiError, apiFailure } from '../api/client'
import { products } from '../api/resources'
import type { Category } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { parseDecimalInput, plural, qtyOf } from '../lib/format'
import { Money } from '../components/Money'
import { unitLabel } from '../lib/units'

type Draft = {
  name: string
  code: string
  parent: string
  icon: string
  color: string
  sort_order: string
  allow_negative_stock: boolean
}

const SWATCHES = ['#F97316', '#EF4444', '#EAB308', '#22C55E', '#0EA5E9', '#6366F1', '#A855F7', '#64748B']

const emptyDraft = (parent = ''): Draft => ({
  name: '',
  code: '',
  parent,
  icon: '',
  color: '',
  sort_order: '0',
  allow_negative_stock: false,
})

const draftOf = (category: Category): Draft => ({
  name: category.name,
  code: category.code,
  parent: category.parent === null ? '' : String(category.parent),
  icon: category.icon,
  color: category.color,
  sort_order: String(category.sort_order),
  allow_negative_stock: category.allow_negative_stock,
})

/** Une couleur d'affichage n'est pas une donnée métier : on la valide ici pour ne pas envoyer un texte libre. */
function normalizeColor(value: string): string {
  const clean = value.trim().replace(/^#?/, '#').toUpperCase()
  if (clean === '#') return ''
  return clean
}

type Node = { category: Category; depth: number }

/**
 * Aplatissement de l'arbre : les parents d'abord, leurs enfants juste après, puis les rayons dont
 * la parente a été archivée (ils resteraient invisibles dans un arbre strict).
 */
function flatten(categories: Category[]): Node[] {
  const byId = new Map(categories.map((item) => [item.id, item]))
  const kidsOf = new Map<number | null, Category[]>()
  for (const item of categories) {
    const parentId = item.parent !== null && byId.has(item.parent) ? item.parent : null
    const list = kidsOf.get(parentId) ?? []
    list.push(item)
    kidsOf.set(parentId, list)
  }
  const out: Node[] = []
  const walk = (parentId: number | null, depth: number) => {
    for (const item of kidsOf.get(parentId) ?? []) {
      out.push({ category: item, depth })
      walk(item.id, depth + 1)
    }
  }
  walk(null, 0)
  return out
}

export default function Categories() {
  const { branch, can } = useApp()
  const mayRead = Boolean(branch) && can('product.view')
  const mayWrite = can('product.manage')
  const canCost = can('product.cost')
  const canQuantity = can('stock.quantity')
  const showValue = canCost && canQuantity

  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [formFor, setFormFor] = useState<{ category: Category | null } | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<Category | null>(null)
  const [feedback, setFeedback] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 350)
    return () => clearTimeout(timer)
  }, [query])

  const view = useAsync(
    () => products.categories({ search: search || undefined, ordering: 'sort_order' }),
    [search],
    mayRead,
  )

  const archive = useMutation(async (id: number) => {
    await products.removeCategory(id)
    setArchiveTarget(null)
    setFeedback('Rayon archivé : les produits déjà rangés dedans gardent leur catégorie.')
    view.refetch()
  })

  const rows = useMemo(() => flatten(view.data ?? []), [view.data])
  const totals = useMemo(() => {
    const list = view.data ?? []
    return {
      rayons: list.length,
      produits: list.reduce((sum, item) => sum + item.product_count, 0),
      valeur: list.reduce((sum, item) => sum + Number(item.stock_value ?? 0), 0),
    }
  }, [view.data])

  const columns: Column<Node>[] = [
    {
      key: 'name',
      label: 'Rayon',
      cell: ({ category, depth }) => (
        <div className="flex items-center gap-2" style={{ paddingLeft: depth * 18 }}>
          <span
            className="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/10"
            style={{ backgroundColor: category.color || '#94A3B8' }}
            aria-hidden
          />
          <span className={cx('text-sm', depth === 0 ? 'font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300')}>
            {category.name}
          </span>
          {depth > 0 && <span className="text-[11px] text-slate-400">sous-rayon</span>}
          {category.status !== 'active' && <Badge tone="red">archivé</Badge>}
        </div>
      ),
    },
    { key: 'code', label: 'Code', cell: ({ category }) => category.code || <span className="text-slate-400">—</span> },
    {
      key: 'units',
      label: 'Unité de base',
      cell: ({ category }) => {
        // Ce que le rayon compte réellement en caisse : l'unité se règle produit par produit,
        // l'écran sert à vérifier qu'un rayon pesé ne se vend pas en unités.
        const units = category.base_units ?? []
        if (units.length === 0) return <span className="text-slate-400">—</span>
        return (
          <div className="flex flex-wrap gap-1">
            {units.map((code) => (
              <Badge key={code} tone={units.length > 1 ? 'amber' : 'slate'}>
                {unitLabel(code)}
              </Badge>
            ))}
          </div>
        )
      },
    },
    {
      key: 'products',
      label: 'Produits',
      align: 'right',
      cell: ({ category }) => String(category.product_count),
    },
    {
      key: 'stock',
      label: 'En stock',
      align: 'right',
      cell: ({ category }) =>
        category.stock_quantity === null ? <span className="text-slate-400">—</span> : qtyOf(category.stock_quantity),
    },
    ...(showValue
      ? [
          {
            key: 'value',
            label: 'Valeur d’achat',
            align: 'right',
            cell: ({ category }) => (
              <span className={Number(category.stock_value ?? 0) > 0 ? 'font-semibold text-slate-700 dark:text-slate-200' : 'text-slate-400'}>
                <Money value={category.stock_value} layout="inline" />
              </span>
            ),
          } as Column<Node>,
        ]
      : []),
    { key: 'order', label: 'Ordre', align: 'right', cell: ({ category }) => String(category.sort_order) },
    {
      key: 'actions',
      label: '',
      align: 'right',
      cell: ({ category }) =>
        mayWrite ? (
          <div className="flex justify-end gap-1">
            <button
              type="button"
              title="Modifier"
              onClick={() => setFormFor({ category })}
              className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 transition hover:bg-brand-50 hover:text-brand-700 dark:hover:bg-white/10"
            >
              <Icon path={icons.edit} className="h-4 w-4" />
            </button>
            <button
              type="button"
              title="Archiver"
              onClick={() => setArchiveTarget(category)}
              className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
            >
              <Icon path={icons.trash} className="h-4 w-4" />
            </button>
          </div>
        ) : null,
    },
  ]

  return (
    <div className="space-y-5 p-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Catégories du catalogue</h1>
          <p className="text-sm text-slate-500">
            Les rayons tels qu’ils apparaissent en caisse, avec leur couleur et ce qu’ils représentent en stock.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Input placeholder="Rechercher un rayon…" value={query} onChange={(e) => setQuery(e.target.value)} />
          {mayWrite && (
            <Button onClick={() => setFormFor({ category: null })} icon={<Icon path={icons.plus} className="h-4 w-4" />}>
              Nouveau rayon
            </Button>
          )}
        </div>
      </header>

      {feedback && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">{feedback}</p>}

      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-[11px] uppercase tracking-wide text-slate-400">Rayons</p>
          <p className="text-2xl font-bold">{totals.rayons}</p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] uppercase tracking-wide text-slate-400">Produits rangés</p>
          <p className="text-2xl font-bold">{totals.produits}</p>
        </Card>
        {showValue && (
          <Card className="p-4">
            <p className="text-[11px] uppercase tracking-wide text-slate-400">Valeur du stock catalogue</p>
            <p className="text-2xl font-bold"><Money value={totals.valeur} /></p>
          </Card>
        )}
      </div>

      <Card>
        {view.error ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : view.loading ? (
          <Skeleton rows={6} />
        ) : rows.length === 0 ? (
          <Empty
            title={search ? `Aucun rayon ne correspond à « ${search} »` : 'Aucun rayon'}
            hint="Créez le premier rayon, ou importez un CSV dont la colonne category les crée pour vous."
            action={mayWrite ? <Button onClick={() => setFormFor({ category: null })}>Nouveau rayon</Button> : undefined}
          />
        ) : (
          <Table rows={rows} columns={columns} rowKey={({ category }) => category.id} />
        )}
      </Card>

      {formFor && (
        <CategoryModal
          category={formFor.category}
          categories={view.data ?? []}
          onClose={() => setFormFor(null)}
          onSaved={(message) => {
            setFeedback(message)
            setFormFor(null)
            view.refetch()
          }}
        />
      )}

      <ConfirmDialog
        open={archiveTarget !== null}
        danger
        title="Archiver ce rayon ?"
        message={
          archiveTarget === null
            ? ''
            : `« ${archiveTarget.name} » reste attaché aux ${plural(archiveTarget.product_count, 'produit déjà rangé', 'produits déjà rangés')} et aux tickets passés : rien n’est effacé. Les produits se reassignent depuis leur fiche.`
        }
        confirmLabel="Archiver"
        onCancel={() => setArchiveTarget(null)}
        onConfirm={() => archiveTarget !== null && void archive.run(archiveTarget.id)}
      />
    </div>
  )
}

function CategoryModal({
  category,
  categories,
  onClose,
  onSaved,
}: {
  category: Category | null
  categories: Category[]
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const { branch } = useApp()
  const [draft, setDraft] = useState<Draft>(() => (category === null ? emptyDraft() : draftOf(category)))
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [localError, setLocalError] = useState('')

  const save = useMutation(async (body: Record<string, unknown>) => {
    if (category === null) await products.createCategory(body)
    else await products.updateCategory(category.id, body)
    onSaved(category === null ? `Rayon « ${draft.name} » créé.` : `Rayon « ${draft.name} » mis à jour.`)
  })

  const parents = categories.filter((item) => item.id !== category?.id && item.parent === null)

  function clearFieldError(key: string) {
    setFieldErrors((prev) => ({ ...prev, [key]: '' }))
    setLocalError('')
  }

  async function submit() {
    if (draft.name.trim().length < 2) {
      setLocalError('Le nom du rayon est trop court.')
      return
    }
    const color = normalizeColor(draft.color)
    if (color !== '' && !/^#[0-9A-F]{6}$/.test(color)) {
      setLocalError('Couleur attendue en hexadécimal, par exemple #F97316.')
      return
    }
    const sortRaw = draft.sort_order.trim()
    const sortCanonical = parseDecimalInput(sortRaw === '' ? '0' : sortRaw, 0, true)
    const sortOrder = sortCanonical === null ? Number.NaN : Number(sortCanonical)
    if (
      sortCanonical === null ||
      !Number.isSafeInteger(sortOrder) ||
      sortOrder < -2147483648 ||
      sortOrder > 2147483647
    ) {
      setFieldErrors({ sort_order: 'Ordre invalide : saisissez un nombre entier (ex. 0, 10 ou -1).' })
      setLocalError('')
      return
    }
    setLocalError('')
    setFieldErrors({})
    try {
      await save.runOrThrow({
        company: branch?.company,
        name: draft.name.trim(),
        code: draft.code.trim().toUpperCase(),
        parent: draft.parent === '' ? null : Number(draft.parent),
        icon: draft.icon.trim(),
        color,
        sort_order: sortOrder,
        allow_negative_stock: draft.allow_negative_stock,
      })
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      setLocalError(apiFailure(cause))
    }
  }

  return (
    <Modal
      open
      title={category === null ? 'Nouveau rayon' : `Modifier « ${category.name} »`}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.pending}>
            Annuler
          </Button>
          <Button onClick={submit} disabled={save.pending} icon={<Icon path={icons.check} className="h-4 w-4" />}>
            {save.pending ? 'Enregistrement…' : 'Enregistrer'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nom du rayon" required error={fieldErrors.name}>
            <Input value={draft.name} onChange={(e) => { setDraft({ ...draft, name: e.target.value }); clearFieldError('name') }} placeholder="Boissons" />
          </Field>
          <Field label="Code" hint="Court, pour les écrans étroits de la caisse." error={fieldErrors.code}>
            <Input value={draft.code} onChange={(e) => { setDraft({ ...draft, code: e.target.value }); clearFieldError('code') }} placeholder="BOI" />
          </Field>
          <Field label="Rattaché à" hint="Vide = rayon principal. Un sous-rayon hérite de la famille en caisse." error={fieldErrors.parent}>
            <Select value={draft.parent} onChange={(e) => { setDraft({ ...draft, parent: e.target.value }); clearFieldError('parent') }}>
              <option value="">— rayon principal —</option>
              {parents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Ordre d’affichage" hint="Les plus petits chiffres apparaissent d’abord." error={fieldErrors.sort_order}>
            <Input
              value={draft.sort_order}
              onChange={(e) => {
                setDraft({ ...draft, sort_order: e.target.value })
                clearFieldError('sort_order')
              }}
              inputMode="numeric"
              placeholder="0"
            />
          </Field>
        </div>

        <Field label="Couleur du rayon" hint="Repère visuel en caisse et dans les listes ; vide = gris du thème.">
          <div className="flex flex-wrap items-center gap-2">
            {SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                onClick={() => setDraft({ ...draft, color: draft.color.toUpperCase() === swatch ? '' : swatch })}
                className={cx(
                  'h-8 w-8 rounded-xl ring-1 ring-black/10 transition',
                  draft.color.toUpperCase() === swatch && 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white',
                )}
                style={{ backgroundColor: swatch }}
                title={swatch}
              />
            ))}
            <div className="w-32">
              <Input
                value={draft.color}
                onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                placeholder="#F97316"
              />
            </div>
            <span
              className="h-8 w-8 rounded-xl ring-1 ring-black/10"
              style={{ backgroundColor: normalizeColor(draft.color) || '#94A3B8' }}
              aria-hidden
            />
          </div>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Icône" hint="Nom d’icône ou emoji, affiché devant le rayon.">
            <Input value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value })} placeholder="🥤" />
          </Field>
          <Field label="Stock négatif" hint="Autorise la vente avant réception dans ce rayon.">
            <Toggle checked={draft.allow_negative_stock} onChange={(value) => setDraft({ ...draft, allow_negative_stock: value })} />
          </Field>
        </div>

        {localError && (
          <p className="shake whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {localError}
          </p>
        )}
        <p className="text-[11px] leading-relaxed text-slate-500">
          Un import CSV dont la colonne <code>category</code> porte « Alimentation / Epicerie » crée le rayon principal puis
          son sous-rayon : cette écran sert à relire et corriger ce que l’import a posé.
        </p>
      </div>
    </Modal>
  )
}
