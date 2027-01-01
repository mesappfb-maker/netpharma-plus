import { useEffect, useState, type ReactNode } from 'react'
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
  Stat,
  Table,
  cx,
  icons,
} from '../components/ui'
import type { Column } from '../components/ui'
import { ProgressRow } from '../components/Charts'
import { CsvImport } from '../components/CsvImport'
import { useApp } from '../components/AppShell'
import { ApiError, apiFailure } from '../api/client'
import { customers, sales } from '../api/resources'
import type { CreditMovement, Customer, LoyaltyEntry, Sale, Status } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { dateTimeLabel, num, parseDecimalInput, plural, qty } from '../lib/format'
import { Money } from '../components/Money'
import { useDisplayCurrency } from '../lib/displayCurrency'

// Le statut arrive en anglais du serveur ; le gérant ne doit jamais lire « archived ».
// La valeur brute reste en secours si le serveur un jour en envoie une autre.
const CUSTOMER_STATUS_LABELS: Partial<Record<Status, string>> = {
  active: 'actif',
  inactive: 'inactif',
  archived: 'archivé',
}

type Scope = 'all' | 'debt' | 'clean' | 'points'
type TypeFilter = 'all' | 'individual' | 'company'
type MovementKind = 'credit' | 'repay' | 'loyalty'
type FormValues = {
  name: string
  account_group: string
  sub_group: string
  phone: string
  email: string
  address: string
  area: string
  commune: string
  city: string
  sales_person: string
  id_nat: string
  rccm: string
  tax_id: string
  customer_type: string
  credit_limit: string
  notes: string
}
type PendingAction = {
  title: string
  message: string
  confirmLabel: string
  danger: boolean
  start: () => Promise<boolean>
  done: () => void
}

const EMPTY_FORM: FormValues = {
  name: '',
  account_group: 'ACCOUNTS RECEIVABLE',
  sub_group: 'LOCAL',
  phone: '',
  email: '',
  address: '',
  area: '',
  commune: '',
  city: '',
  sales_person: '',
  id_nat: '',
  rccm: '',
  tax_id: '',
  customer_type: 'individual',
  credit_limit: '0',
  notes: '',
}

const SUB_GROUPS = ['LOCAL', 'EXPORT', 'ÉTRANGER']

const ORDERINGS = [
  { value: 'name', label: 'Nom (A → Z)' },
  { value: '-credit_balance', label: 'Dette la plus élevée' },
  { value: '-total_spent', label: 'Plus gros volumes achetés' },
  { value: '-loyalty_points', label: 'Plus de points fidélité' },
  { value: '-created_at', label: 'Créés récemment' },
]

const ACCRUAL_LABELS: Record<LoyaltyEntry['accrual'], string> = {
  purchase: 'Achat',
  manual: 'Manuel',
  redemption: 'Échange',
}

const CREDIT_COLUMNS: Column<CreditMovement>[] = [
  {
    key: 'direction',
    label: 'Opération',
    cell: (m) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{m.direction_label ?? m.direction}</p>
        <p className="text-[11px] text-slate-500">{dateTimeLabel(m.created_at)}</p>
      </div>
    ),
  },
  { key: 'reason', label: 'Motif', cell: (m) => <span className="text-xs text-slate-500">{m.reason || '—'}</span> },
  {
    key: 'amount',
    label: 'Montant',
    align: 'right',
    cell: (m) => (
      <span className={cx('font-bold', num(m.amount) > 0 ? 'text-rose-600' : 'text-emerald-600')}>
        {num(m.amount) > 0 ? '+' : ''}
        <Money value={m.amount} layout="inline" />
      </span>
    ),
  },
  {
    key: 'balance',
    label: 'Solde après',
    align: 'right',
    cell: (m) => <span className="font-semibold text-slate-800 dark:text-slate-100"><Money value={m.balance_after} layout="inline" /></span>,
  },
]

const LOYALTY_COLUMNS: Column<LoyaltyEntry>[] = [
  {
    key: 'when',
    label: 'Date',
    cell: (e) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{ACCRUAL_LABELS[e.accrual] ?? e.accrual}</p>
        <p className="text-[11px] text-slate-500">{dateTimeLabel(e.created_at)}</p>
      </div>
    ),
  },
  { key: 'reason', label: 'Motif', cell: (e) => <span className="text-xs text-slate-500">{e.reason || '—'}</span> },
  {
    key: 'points',
    label: 'Points',
    align: 'right',
    cell: (e) => (
      <span className={cx('font-bold', e.points > 0 ? 'text-emerald-600' : 'text-rose-600')}>
        {e.points > 0 ? '+' : ''}
        {qty(e.points)}
      </span>
    ),
  },
  {
    key: 'balance',
    label: 'Solde',
    align: 'right',
    cell: (e) => <span className="font-semibold text-slate-800 dark:text-slate-100"><Money value={e.balance_after} layout="inline" /></span>,
  },
]

const SALE_COLUMNS: Column<Sale>[] = [
  {
    key: 'ticket',
    label: 'Ticket',
    cell: (s) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{s.number}</p>
        <p className="text-[11px] text-slate-500">{dateTimeLabel(s.created_at)}</p>
      </div>
    ),
  },
  {
    key: 'status',
    label: 'Statut',
    cell: (s) => (
      <Badge tone={s.status === 'completed' ? 'green' : s.status === 'voided' ? 'red' : 'amber'}>
        {s.status_label || s.status}
      </Badge>
    ),
  },
  { key: 'total', label: 'Total', align: 'right', cell: (s) => <span className="font-bold"><Money value={s.grand_total} layout="inline" /></span> },
  {
    key: 'due',
    label: 'Reste dû',
    align: 'right',
    cell: (s) =>
      num(s.balance_due) > 0 ? (
        <span className="font-bold text-rose-600"><Money value={s.balance_due} layout="inline" /></span>
      ) : (
        <span className="text-xs text-slate-400">—</span>
      ),
  },
]

export default function Customers() {
  const { branch, can } = useApp()
  const { mainText } = useDisplayCurrency()
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [ordering, setOrdering] = useState('name')
  const [version, setVersion] = useState(0)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState('')

  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [movement, setMovement] = useState<MovementKind | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [editing, setEditing] = useState<Customer | null>(null)
  const [form, setForm] = useState<FormValues>(EMPTY_FORM)
  const [formErrors, setFormErrors] = useState<Record<string, string>>({})
  const [formSummary, setFormSummary] = useState('')
  const [credit, setCredit] = useState({ mode: 'debt' as 'debt' | 'adjust', amount: '', reason: '' })
  const [repay, setRepay] = useState({ amount: '', reason: '' })
  const [loyalty, setLoyalty] = useState({ points: '', reason: '' })
  const [action, setAction] = useState<PendingAction | null>(null)

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 350)
    return () => clearTimeout(timer)
  }, [query])

  const branchId = branch?.id ?? 0
  const detailId = selectedId ?? 0
  const mayView = can('customer.view')
  const mayManage = can('customer.manage')
  const mayCredit = can('credit.manage')
  const mayLoyalty = can('loyalty.manage')
  const live = mayView && branch !== null

  const people = useAsync(
    () =>
      customers.list({
        search,
        ordering,
        debtor: scope === 'debt' ? true : scope === 'clean' ? false : undefined,
        has_points: scope === 'points' ? true : undefined,
        customer_type: typeFilter === 'all' ? undefined : typeFilter,
      }),
    [branchId, search, ordering, scope, typeFilter, version],
    live,
  )
  const debtors = useAsync(() => customers.debtors(), [branchId, version], live)
  const detail = useAsync(() => customers.summary(detailId), [detailId, version], live && selectedId !== null)
  const tickets = useAsync(
    () => sales.list({ customer: detailId, ordering: '-created_at' }),
    [detailId, version],
    live && selectedId !== null && can('sale.view'),
  )

  const rows = people.data ?? []
  const debtorRows = debtors.data ?? []
  const customer = detail.data?.customer ?? null
  const availableCredit = detail.data?.available_credit ?? '0'
  const stats = detail.data?.stats ?? null
  const movements = detail.data?.credit_movements ?? []
  const loyaltyEntries = detail.data?.loyalty_entries ?? []
  const ticketRows = tickets.data ?? []

  const totalDebt = debtorRows.reduce((sum, c) => sum + num(c.credit_balance), 0)
  const totalLimit = rows.reduce((sum, c) => sum + num(c.credit_limit), 0)
  const totalPoints = rows.reduce((sum, c) => sum + num(c.loyalty_points), 0)

  const refresh = () => setVersion((v) => v + 1)

  const save = useMutation(async (input: { id: number | null; body: Record<string, unknown> }) => {
    try {
      return input.id === null ? await customers.create(input.body) : await customers.update(input.id, input.body)
    } catch (cause) {
      setFormErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      setFormSummary(apiFailure(cause))
      throw cause
    }
  })
  const creditMut = useMutation((input: { id: number; amount: string; mode: 'debt' | 'adjust'; reason: string; key: string }) =>
    customers.credit(input.id, { amount: input.amount, mode: input.mode, reason: input.reason, idempotency_key: input.key }),
  )
  const repayMut = useMutation((input: { id: number; amount: string; reason: string; key: string }) =>
    customers.repay(input.id, { amount: input.amount, reason: input.reason, idempotency_key: input.key }),
  )
  const loyaltyMut = useMutation((input: { id: number; points: number; reason: string }) =>
    customers.loyalty(input.id, { points: input.points, reason: input.reason }),
  )
  const archiveMut = useMutation((id: number) => customers.remove(id))
  const busy = save.pending || creditMut.pending || repayMut.pending || loyaltyMut.pending || archiveMut.pending

  function ask(next: PendingAction) {
    setFormErrors({})
    setFormSummary('')
    setAction(next)
  }

  function settle(result: boolean, close: () => void) {
    if (result) {
      close()
      refresh()
    }
    setAction(null)
  }

  function openCreate() {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormErrors({})
    setFormSummary('')
    save.reset()
    setFormOpen(true)
  }

  function openEdit(target: Customer) {
    setEditing(target)
    setForm({
      name: target.name,
      account_group: target.account_group || 'ACCOUNTS RECEIVABLE',
      sub_group: target.sub_group || 'LOCAL',
      phone: target.phone,
      email: target.email,
      address: target.address ?? '',
      area: target.area ?? '',
      commune: target.commune ?? '',
      city: target.city,
      sales_person: target.sales_person ?? '',
      id_nat: target.id_nat ?? '',
      rccm: target.rccm ?? '',
      tax_id: target.tax_id ?? '',
      customer_type: target.customer_type,
      credit_limit: target.credit_limit,
      notes: target.notes,
    })
    setFormErrors({})
    setFormSummary('')
    save.reset()
    setFormOpen(true)
  }

  function submitForm() {
    if (branch === null) return
    setFormSummary('')
    const errors: Record<string, string> = {}
    if (!form.name.trim()) errors.name = 'Le nom du client est obligatoire.'
    let creditLimit = '0'
    if (mayCredit) {
      const rawLimit = form.credit_limit.trim()
      const parsed = rawLimit === '' ? '0' : parseDecimalInput(rawLimit, 2)
      if (parsed === null) {
        errors.credit_limit = 'Plafond invalide : saisissez un montant positif ou nul avec au plus 2 décimales (ex. 50000 ou 50 000,50).'
      } else {
        creditLimit = parsed
      }
    }
    setFormErrors(errors)
    if (Object.keys(errors).length > 0) return

    const name = form.name.trim()
    const body: Record<string, unknown> = {
      name,
      account_group: form.account_group.trim() || 'ACCOUNTS RECEIVABLE',
      sub_group: form.sub_group.trim() || 'LOCAL',
      phone: form.phone.trim(),
      email: form.email.trim(),
      address: form.address.trim(),
      area: form.area.trim(),
      commune: form.commune.trim(),
      city: form.city.trim(),
      sales_person: form.sales_person.trim(),
      id_nat: form.id_nat.trim(),
      rccm: form.rccm.trim(),
      tax_id: form.tax_id.trim(),
      customer_type: form.customer_type,
      ...(mayCredit ? { credit_limit: creditLimit } : {}),
      notes: form.notes.trim(),
      company: branch.company,
    }
    ask({
      title: editing === null ? 'Créer le client' : 'Modifier le client',
      message:
        editing === null
          ? `« ${name} » sera créé dans ${branch.company_name} (code généré automatiquement). Confirmer ?`
          : `Les informations de ${editing.name} seront mises à jour ; le solde de créance reste calculé automatiquement. Confirmer ?`,
      confirmLabel: 'Enregistrer',
      danger: false,
      start: () => save.run({ id: editing?.id ?? null, body }),
      done: () => setFormOpen(false),
    })
  }

  function openMovement(kind: MovementKind) {
    creditMut.reset()
    repayMut.reset()
    loyaltyMut.reset()
    if (kind === 'credit') setCredit({ mode: 'debt', amount: '', reason: '' })
    if (kind === 'repay') setRepay({ amount: '', reason: '' })
    if (kind === 'loyalty') setLoyalty({ points: '', reason: '' })
    setMovement(kind)
  }

  const parsedCredit = parseDecimalInput(credit.amount, 2, true)
  const creditAmountInvalid = credit.amount.trim() !== '' && parsedCredit === null
  const creditAmount = parsedCredit === null ? Number.NaN : Number(parsedCredit)
  const creditInvalid =
    parsedCredit === null || (credit.mode === 'debt' ? !(creditAmount > 0) : creditAmount === 0)
  const creditReasonMissing = credit.mode === 'adjust' && !credit.reason.trim()

  function submitCredit() {
    if (customer === null || creditInvalid || creditReasonMissing) return
    ask({
      title: credit.mode === 'debt' ? 'Nouvelle créance' : 'Ajustement du solde',
      message:
        credit.mode === 'debt'
          ? `Une dette de ${mainText(creditAmount)} sera portée au solde de ${customer.name}. Le plafond est contrôlé par la caisse. Confirmer ?`
          : `Le solde de ${customer.name} sera corrigé de ${mainText(creditAmount)} au motif « ${credit.reason.trim()} ». La caisse refuse tout solde négatif ou supérieur au plafond. Confirmer ?`,
      confirmLabel: 'Journaliser',
      danger: credit.mode === 'adjust',
      start: () =>
        creditMut.run({
          id: customer.id,
          amount: parsedCredit ?? '0.00',
          mode: credit.mode,
          reason: credit.reason.trim(),
          key: crypto.randomUUID(),
        }),
      done: () => setMovement(null),
    })
  }

  const debt = num(customer?.credit_balance)
  const parsedRepay = parseDecimalInput(repay.amount, 2)
  const repayAmountInvalid = repay.amount.trim() !== '' && parsedRepay === null
  const repayAmount = parsedRepay === null ? Number.NaN : Number(parsedRepay)
  const repayOver = parsedRepay !== null && repayAmount > debt
  const repayInvalid = parsedRepay === null || !(repayAmount > 0) || !repay.reason.trim() || repayOver

  function submitRepay() {
    if (customer === null || repayInvalid) return
    ask({
      title: 'Remboursement de créance',
      message: `${mainText(repayAmount)} encaissés pour ${customer.name}, motif « ${repay.reason.trim()} ». Le solde après remboursement est recalculé automatiquement. Confirmer ?`,
      confirmLabel: 'Encaisser',
      danger: false,
      start: () =>
        repayMut.run({
          id: customer.id,
          amount: parsedRepay ?? '0.00',
          reason: repay.reason.trim(),
          key: crypto.randomUUID(),
        }),
      done: () => setMovement(null),
    })
  }

  const pointsCanonical = parseDecimalInput(loyalty.points.trim(), 0, true)
  const points = pointsCanonical === null ? Number.NaN : Number(pointsCanonical)
  const loyaltyInvalid =
    pointsCanonical === null || !Number.isInteger(points) || points === 0 || Math.abs(points) > 2147483647

  function submitLoyalty() {
    if (customer === null || loyaltyInvalid) return
    ask({
      title: points > 0 ? 'Créditer des points' : 'Retirer des points',
      message: `${plural(Math.abs(points), points > 0 ? 'point ajouté au' : 'point retiré du', points > 0 ? 'points ajoutés au' : 'points retirés du')} solde de ${customer.name}${
        loyalty.reason.trim() ? ` — ${loyalty.reason.trim()}` : ''
      }. Confirmer ?`,
      confirmLabel: 'Appliquer',
      danger: points < 0,
      start: () => loyaltyMut.run({ id: customer.id, points, reason: loyalty.reason.trim() }),
      done: () => setMovement(null),
    })
  }

  function askArchive(target: Customer) {
    archiveMut.reset()
    ask({
      title: 'Archiver le client',
      message: `« ${target.name} » sera archivé : il disparaît des listes du POS, mais sa créance, ses points et son historique restent au journal. Confirmer l’archivage ?`,
      confirmLabel: 'Archiver',
      danger: true,
      start: () => archiveMut.run(target.id),
      done: () => {
        setMovement(null)
        setSelectedId(null)
      },
    })
  }

  if (!mayView) {
    return (
      <Card>
        <Empty title="Accès refusé" hint="Votre rôle ne donne pas accès aux clients." />
      </Card>
    )
  }

  if (branch === null) {
    return (
      <Card>
        <Empty title="Aucune branche active" hint="Sélectionnez une branche dans l’en-tête pour charger les clients." />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Clients enregistrés"
          value={people.loading ? '…' : qty(rows.length)}
          caption={search || typeFilter !== 'all' || scope !== 'all' ? 'Selon la recherche et les filtres' : 'Entreprise entière'}
        />
        <Stat
          label="Encours des débiteurs"
          value={debtors.loading ? '…' : <Money value={totalDebt} />}
          caption={`${debtorRows.length} client${debtorRows.length > 1 ? 's' : ''} à découvert`}
        />
        <Stat
          label="Plafonds accordés"
          value={<Money value={totalLimit} />}
          caption="Somme des plafonds affichés"
        />
        <Stat
          label="Points fidélité"
          value={qty(totalPoints)}
          caption="Cumul des soldes affichés"
        />
      </div>

      <div className="sticky top-[57px] z-20 -mx-1 space-y-2 border-b border-slate-200 bg-paper/95 px-1 py-2 backdrop-blur dark:border-white/10 dark:bg-slate-950/95">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Icon path={icons.search} className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nom, téléphone, e-mail, code, ville…"
            className="pl-10"
          />
        </div>
        <div className="w-40">
          <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as TypeFilter)} aria-label="Type de client">
            <option value="all">Tous types</option>
            <option value="individual">Particuliers</option>
            <option value="company">Sociétés</option>
          </Select>
        </div>
        <div className="w-48">
          <Select value={ordering} onChange={(e) => setOrdering(e.target.value)} aria-label="Tri">
            {ORDERINGS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <Button
          variant="outline"
          disabled={exportBusy}
          onClick={() => {
            setExportBusy(true)
            setExportError('')
            void customers
              .exportCsv({
                search: search || undefined,
                ordering,
                debtor: scope === 'debt' ? true : scope === 'clean' ? false : undefined,
                has_points: scope === 'points' ? true : undefined,
                customer_type: typeFilter === 'all' ? undefined : typeFilter,
              })
              .catch((cause) => setExportError(cause instanceof ApiError ? cause.message : 'Export impossible.'))
              .finally(() => setExportBusy(false))
          }}
          title="Télécharger la liste filtrée au format CSV (Excel)"
          icon={<Icon path={icons.download} className="h-4 w-4" />}
        >
          {exportBusy ? 'Export…' : 'Exporter'}
        </Button>
        <Button
          variant="outline"
          onClick={() => setImportOpen(true)}
          disabled={!mayManage}
          title={mayManage ? 'Importer une liste de clients' : 'Seuls les gérants et l’administrateur peuvent importer des clients'}
          icon={<Icon path={icons.plus} className="h-4 w-4" />}
        >
          Importer Excel / CSV
        </Button>
        <Button
          onClick={openCreate}
          disabled={!mayManage}
          title={mayManage ? 'Créer un client' : 'Seuls les gérants et l’administrateur peuvent créer des clients'}
          icon={<Icon path={icons.plus} className="h-4 w-4" />}
        >
          Nouveau client
        </Button>
      </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ['all', 'Tous'],
            ['debt', 'Avec dette'],
            ['clean', 'Sans dette'],
            ['points', 'Avec points'],
          ] as [Scope, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setScope(value)}
            className={cx(
              'border px-2.5 py-1 text-[11px] font-bold transition',
              scope === value
                ? 'border-teal-700 bg-teal-700 text-white'
                : 'border-slate-300 bg-white text-slate-600 hover:border-teal-600 dark:border-white/15 dark:bg-white/5 dark:text-slate-300',
            )}
          >
            {label}
          </button>
        ))}
        {exportError && <span className="ml-2 text-xs font-semibold text-rose-600">{exportError}</span>}
      </div>

      {people.loading ? (
        <Card>
          <Skeleton rows={6} />
        </Card>
      ) : people.error ? (
        <Card>
          <ErrorState message={people.error} onRetry={people.refetch} />
        </Card>
      ) : rows.length === 0 ? (
        <Card>
          <Empty
            title="Aucun client"
            hint={search ? `Aucun résultat pour « ${search} » avec ce filtre.` : 'Créez le premier client de cette entreprise.'}
            action={mayManage ? <Button onClick={openCreate} icon={<Icon path={icons.plus} className="h-4 w-4" />}>Nouveau client</Button> : undefined}
          />
        </Card>
      ) : (
        <div className="max-h-[calc(100vh-17rem)] min-h-[240px] overflow-auto border border-slate-300 bg-white dark:border-white/10 dark:bg-slate-900">
          <table className="w-full min-w-[960px] border-collapse text-left">
            <thead className="sticky top-0 z-10">
              <tr className="bg-teal-800 text-[10px] font-semibold uppercase tracking-[0.07em] text-teal-50 dark:bg-teal-900">
                <th className="w-9 border-b border-teal-950/40 px-2 py-1.5 text-center">#</th>
                <th className="w-28 border-b border-l border-teal-950/40 px-2 py-1.5">Code</th>
                <SortHead label="Client" field="name" ordering={ordering} onSort={setOrdering} />
                <th className="w-24 border-b border-l border-teal-950/40 px-2 py-1.5">Type</th>
                <th className="w-32 border-b border-l border-teal-950/40 px-2 py-1.5">Téléphone</th>
                <SortHead label="Crédit dû" field="credit_balance" ordering={ordering} onSort={setOrdering} right />
                <SortHead label="Plafond" field="credit_limit" ordering={ordering} onSort={setOrdering} right />
                <th className="w-24 border-b border-l border-teal-950/40 px-2 py-1.5 text-right">Utilisation</th>
                <SortHead label="Dernier achat" field="last_purchase_at" ordering={ordering} onSort={setOrdering} />
                <th className="w-24 border-b border-l border-teal-950/40 px-2 py-1.5">État</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c, index) => {
                const balance = num(c.credit_balance)
                const limit = num(c.credit_limit)
                const usage = limit > 0 ? Math.round((balance / limit) * 100) : balance > 0 ? 100 : 0
                return (
                  <tr
                    key={c.id}
                    onClick={() => setSelectedId(c.id)}
                    title="Cliquer pour ouvrir la fiche client"
                    className={cx(
                      'cursor-pointer border-b border-slate-200 text-xs odd:bg-white even:bg-slate-50/70 hover:bg-teal-50 dark:border-white/10 dark:odd:bg-slate-900 dark:even:bg-slate-900/60 dark:hover:bg-teal-900/20',
                      balance > 0 && 'text-slate-800 dark:text-slate-100',
                    )}
                  >
                    <td className="px-2 py-1.5 text-center font-mono text-[10px] text-slate-400">{index + 1}</td>
                    <td className="border-l border-slate-100 px-2 py-1.5 font-mono text-[11px] text-slate-600 dark:border-white/5 dark:text-slate-300">
                      {c.code || '—'}
                    </td>
                    <td className="max-w-[260px] border-l border-slate-100 px-2 py-1.5 dark:border-white/5">
                      <p className="truncate font-bold text-slate-800 dark:text-slate-100">{c.name}</p>
                      <p className="truncate text-[10px] text-slate-500">{[c.area, c.city].filter(Boolean).join(' · ') || '—'}</p>
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1.5 dark:border-white/5">
                      <span className="text-[11px] text-slate-600 dark:text-slate-300">
                        {c.customer_type === 'company' ? 'Société' : 'Particulier'}
                      </span>
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1.5 font-mono text-[11px] text-slate-600 dark:border-white/5 dark:text-slate-300">
                      {c.phone || '—'}
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1.5 text-right font-mono dark:border-white/5">
                      {balance > 0 ? (
                        <span className="font-bold text-rose-600 dark:text-rose-400"><Money value={c.credit_balance} layout="inline" /></span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1.5 text-right font-mono text-[11px] text-slate-600 dark:border-white/5 dark:text-slate-300">
                      {limit > 0 ? <Money value={c.credit_limit} layout="inline" /> : '—'}
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1.5 dark:border-white/5">
                      <div className="flex items-center justify-end gap-1.5">
                        <div className="h-1.5 w-14 overflow-hidden bg-slate-200 dark:bg-white/10">
                          <div
                            className={cx('h-full', usage >= 80 ? 'bg-rose-500' : usage >= 50 ? 'bg-amber-500' : 'bg-teal-600')}
                            style={{ width: `${Math.min(100, usage)}%` }}
                          />
                        </div>
                        <span className="w-9 text-right font-mono text-[10px] text-slate-500">{limit > 0 ? `${usage} %` : '—'}</span>
                      </div>
                    </td>
                    <td className="border-l border-slate-100 whitespace-nowrap px-2 py-1.5 text-[11px] text-slate-500 dark:border-white/5">
                      {c.last_purchase_at ? dateTimeLabel(c.last_purchase_at) : '—'}
                    </td>
                    <td className="border-l border-slate-100 px-2 py-1.5 dark:border-white/5">
                      {usage >= 80 && limit > 0 ? (
                        <Badge tone="red">Crédit tendu</Badge>
                      ) : balance > 0 ? (
                        <Badge tone="amber">Dette</Badge>
                      ) : (
                        <Badge tone="green">À jour</Badge>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}


      <Modal
        open={selectedId !== null}
        title={customer?.name ?? 'Fiche client'}
        width="max-w-3xl"
        onClose={() => setSelectedId(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setSelectedId(null)}>
              Fermer
            </Button>
            <Button
              variant="secondary"
              disabled={!mayManage || customer === null}
              title={mayManage ? 'Modifier la fiche' : 'Seuls les gérants et l’administrateur peuvent modifier les clients'}
              onClick={() => {
                if (customer !== null) openEdit(customer)
              }}
            >
              Modifier
            </Button>
            <Button
              variant="secondary"
              disabled={!mayCredit || customer === null}
              title={mayCredit ? 'Créance ou ajustement de solde' : 'Seuls les gérants et l’administrateur peuvent gérer les créances'}
              onClick={() => openMovement('credit')}
            >
              Créance / ajustement
            </Button>
            <Button
              variant="secondary"
              disabled={!mayLoyalty || customer === null}
              title={mayLoyalty ? 'Mouvement de points manuel' : 'Seuls les gérants et l’administrateur peuvent ajuster les points fidélité'}
              onClick={() => openMovement('loyalty')}
            >
              Fidélité
            </Button>
            <Button
              variant="success"
              disabled={!mayCredit || customer === null}
              title={mayCredit ? 'Encaisser un remboursement' : 'Seuls les gérants et l’administrateur peuvent encaisser un remboursement'}
              onClick={() => openMovement('repay')}
            >
              Remboursement
            </Button>
            <Button
              variant="danger"
              disabled={!mayManage || customer === null}
              title={mayManage ? 'Archiver ce client' : 'Seuls les gérants et l’administrateur peuvent archiver des clients'}
              onClick={() => {
                if (customer !== null) askArchive(customer)
              }}
            >
              Archiver
            </Button>
          </>
        }
      >
        {detail.loading ? (
          <Skeleton rows={6} />
        ) : detail.error ? (
          <ErrorState message={detail.error} onRetry={detail.refetch} />
        ) : customer ? (
          <div className="space-y-4">
            {(creditMut.error || repayMut.error || loyaltyMut.error || archiveMut.error) && (
              <p className="border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
                {creditMut.error ?? repayMut.error ?? loyaltyMut.error ?? archiveMut.error}
              </p>
            )}

            <div className="grid gap-3 sm:grid-cols-4">
              <Info label="Téléphone" value={customer.phone || '—'} />
              <Info label="Code client" value={customer.code || '—'} />
              <Info label="Créance en cours" value={<Money value={customer.credit_balance} layout="inline" />} />
              <Info label="Fidélité" value={`${qty(customer.loyalty_points)} pts`} />
            </div>

            <div className="border border-slate-200 p-3.5 dark:border-white/10">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Crédit client</p>
              <div className="mt-2">
                <ProgressRow
                  label={`${mainText(customer.credit_balance)} sur ${mainText(customer.credit_limit)}`}
                  sub={`Disponible : ${mainText(availableCredit)}`}
                  value={num(customer.credit_balance)}
                  max={num(customer.credit_limit)}
                  tone={num(customer.credit_limit) > 0 && num(customer.credit_balance) / num(customer.credit_limit) >= 0.8 ? 'rose' : 'brand'}
                />
              </div>
              <p className="text-[11px] text-slate-500">
                Le plafond et le solde disponible sont calculés automatiquement ; un dépassement est refusé puis journalisé.
              </p>
            </div>

            <div className="border border-slate-200 p-3.5 dark:border-white/10">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Statistiques de vente</p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                {stats === null
                  ? 'Aucune statistique disponible pour ce client.'
                  : `${stats.sale_count} ticket${stats.sale_count > 1 ? 's' : ''} · ${mainText(stats.sale_total)} de chiffre d’affaires`}
              </p>
              <p className="text-[11px] text-slate-500">
                Total dépensé : {mainText(customer.total_spent)} · statut : {CUSTOMER_STATUS_LABELS[customer.status] ?? customer.status}
              </p>
            </div>

            <Card title="Journal de crédit" subtitle="20 derniers mouvements enregistrés">
              <Table
                columns={CREDIT_COLUMNS}
                rows={movements}
                rowKey={(m) => m.id}
                empty={<Empty title="Aucun mouvement de crédit" hint="La créance de ce client est suivie depuis la caisse." />}
              />
            </Card>

            <Card title="Journal fidélité" subtitle="Points crédités, échangés et corrections manuelles">
              <Table
                columns={LOYALTY_COLUMNS}
                rows={loyaltyEntries}
                rowKey={(e) => e.id}
                empty={<Empty title="Aucun point" hint="Les points s’accumulent à chaque vente payée." />}
              />
            </Card>

            <Card title="Historique des ventes" subtitle={can('sale.view') ? 'Ventes réelles filtrées sur ce client' : 'Non consultable avec ce rôle'}>
              {tickets.loading ? (
                <Skeleton rows={3} />
              ) : tickets.error ? (
                <ErrorState message={tickets.error} onRetry={tickets.refetch} />
              ) : can('sale.view') ? (
                <Table
                  columns={SALE_COLUMNS}
                  rows={ticketRows}
                  rowKey={(s) => s.id}
                  empty={<Empty title="Aucune vente" hint="Ce client n’a pas encore acheté sur cette période." />}
                />
              ) : (
                <div className="px-5 py-4 text-sm text-slate-500">
                  Le détail des tickets demande l’accès aux ventes. Les totaux restent visibles ci-dessus
                  ({stats?.sale_count ?? 0} ticket{(stats?.sale_count ?? 0) > 1 ? 's' : ''}).
                </div>
              )}
            </Card>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={movement === 'credit'}
        title={customer ? `Crédit — ${customer.name}` : 'Crédit'}
        onClose={() => setMovement(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMovement(null)}>
              Annuler
            </Button>
            <Button onClick={submitCredit} disabled={creditInvalid || creditReasonMissing || busy} title="L’écriture est enregistrée une seule fois, même en cas de double clic">
              Confirmer
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Type d’opération" required hint="Ajustement = correction motivée du solde existant.">
              <Select value={credit.mode} onChange={(e) => setCredit({ ...credit, mode: e.target.value as 'debt' | 'adjust' })}>
                <option value="debt">Nouvelle créance</option>
                <option value="adjust">Ajustement du solde</option>
              </Select>
            </Field>
            <Field
              label="Montant"
              required
              error={
                creditAmountInvalid
                  ? 'Montant invalide (format Excel : 15000 ou 15,000.00).'
                  : creditInvalid
                    ? credit.mode === 'debt'
                      ? 'Une dette doit être positive.'
                      : 'Un ajustement doit être non nul.'
                    : undefined
              }
              hint={credit.mode === 'adjust' ? 'Valeur négative possible pour réduire la dette.' : 'Vérifié automatiquement contre le plafond du client.'}
            >
              <Input value={credit.amount} onChange={(e) => setCredit({ ...credit, amount: e.target.value })} inputMode="decimal" placeholder="Ex. 15000" />
            </Field>
            <div className="sm:col-span-2">
              <Field
                label="Motif"
                required={credit.mode === 'adjust'}
                error={creditReasonMissing ? 'Un ajustement de crédit exige un motif.' : undefined}
                hint="Journalisé dans l’audit."
              >
                <Input value={credit.reason} onChange={(e) => setCredit({ ...credit, reason: e.target.value })} placeholder="Ex. avance sur commande marchandise" />
              </Field>
            </div>
          </div>
          {creditMut.error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{creditMut.error}</p>}
        </div>
      </Modal>

      <Modal
        open={movement === 'repay'}
        title={customer ? `Remboursement — ${customer.name}` : 'Remboursement'}
        onClose={() => setMovement(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMovement(null)}>
              Annuler
            </Button>
            <Button variant="success" onClick={submitRepay} disabled={repayInvalid || busy}>
              Encaisser
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Dette en cours" hint="Solde calculé par la caisse, non modifiable ici.">
            <Input value={mainText(customer?.credit_balance ?? '0')} readOnly />
          </Field>
          <Field
            label="Montant reçu"
            required
            error={
              repayAmountInvalid
                ? 'Montant invalide (format Excel : 10000 ou 10,000.00).'
                : repayOver
                  ? `Le remboursement ne peut pas dépasser la dette (${mainText(debt)}).`
                  : repay.amount !== '' && parsedRepay !== null && repayAmount <= 0
                    ? 'Le montant doit être positif.'
                    : undefined
            }
          >
            <Input value={repay.amount} onChange={(e) => setRepay({ ...repay, amount: e.target.value })} inputMode="decimal" placeholder="Ex. 10000" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Motif" required error={repay.reason.trim() === '' && repay.amount !== '' ? 'Indiquez le motif de ce remboursement.' : undefined} hint="Le motif reste dans le journal.">
              <Input value={repay.reason} onChange={(e) => setRepay({ ...repay, reason: e.target.value })} placeholder="Ex. règlement espèces au comptoir" />
            </Field>
          </div>
          {repayMut.error && (
            <p className="sm:col-span-2 text-xs font-semibold text-rose-600 dark:text-rose-400">{repayMut.error}</p>
          )}
        </div>
      </Modal>

      <Modal
        open={movement === 'loyalty'}
        title={customer ? `Fidélité — ${customer.name}` : 'Fidélité'}
        onClose={() => setMovement(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMovement(null)}>
              Annuler
            </Button>
            <Button onClick={submitLoyalty} disabled={loyaltyInvalid || busy}>
              Appliquer
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Solde actuel" hint="Repris de la fiche du client.">
            <Input value={`${customer?.loyalty_points ?? 0} pts`} readOnly />
          </Field>
          <Field
            label="Points (±)"
            required
            error={loyaltyInvalid && loyalty.points.trim() !== '' ? 'Nombre entier non nul requis (format Excel, sans décimale, ex. 120 ou -250).' : undefined}
            hint="Négatif pour un échange de points."
          >
            <Input value={loyalty.points} onChange={(e) => setLoyalty({ ...loyalty, points: e.target.value })} inputMode="numeric" placeholder="Ex. 120 ou -250" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Motif" hint="Facultatif, mais recommandé pour l’historique.">
              <Input value={loyalty.reason} onChange={(e) => setLoyalty({ ...loyalty, reason: e.target.value })} placeholder="Ex. geste commercial" />
            </Field>
          </div>
          {loyaltyMut.error && (
            <p className="sm:col-span-2 text-xs font-semibold text-rose-600 dark:text-rose-400">{loyaltyMut.error}</p>
          )}
        </div>
      </Modal>

      <Modal
        open={formOpen}
        title={editing === null ? 'Nouveau client' : `Modifier ${editing.name}`}
        onClose={() => setFormOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>
              Annuler
            </Button>
            <Button onClick={submitForm} disabled={busy || !mayManage}>
              Enregistrer
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:col-span-2">
            Champs principaux
          </p>
          <Field label="Nom du compte (Account Name)" required error={formErrors.name}>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ex. Aminata Koné ou raison sociale" />
          </Field>
          <Field label="Groupe de compte (Account Group)" hint="Comptes clients par défaut.">
            <Input value={form.account_group} onChange={(e) => setForm({ ...form, account_group: e.target.value })} placeholder="ACCOUNTS RECEIVABLE" />
          </Field>
          <Field label="Sous-groupe (Sub Group)" hint="LOCAL en général ; export ou étranger sinon.">
            <Select value={form.sub_group} onChange={(e) => setForm({ ...form, sub_group: e.target.value })}>
              {[...new Set([form.sub_group || 'LOCAL', ...SUB_GROUPS])].map((group) => (
                <option key={group} value={group}>
                  {group}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Commercial (Sales Person)" hint="Rattaché au client, si le suivi des ventes l’exige.">
            <Input value={form.sales_person} onChange={(e) => setForm({ ...form, sales_person: e.target.value })} placeholder="Nom du commercial" />
          </Field>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:col-span-2">
            Coordonnées et localisation
          </p>
          <Field label="Téléphone (Contact Number)" error={formErrors.phone} hint="Un numéro déjà utilisé est refusé.">
            <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="+243 …" inputMode="tel" />
          </Field>
          <Field label="E-mail" error={formErrors.email}>
            <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="client@exemple.ci" />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Adresse (Address)">
              <Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Avenue, numéro, référence" />
            </Field>
          </div>
          <Field label="Quartier / Zone (Area)">
            <Input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="Ex. Gombe" />
          </Field>
          <Field label="Commune">
            <Input value={form.commune} onChange={(e) => setForm({ ...form, commune: e.target.value })} placeholder="Ex. Lingwala" />
          </Field>
          <Field label="Ville (City)" error={formErrors.city}>
            <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} placeholder="Kinshasa" />
          </Field>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:col-span-2">
            Identifiants légaux et fiscaux
          </p>
          <Field label="Id Nat" hint="Numéro d’Identification Nationale.">
            <Input value={form.id_nat} onChange={(e) => setForm({ ...form, id_nat: e.target.value })} className="font-mono" />
          </Field>
          <Field label="RCCM" hint="Registre du Commerce et du Crédit Mobilier.">
            <Input value={form.rccm} onChange={(e) => setForm({ ...form, rccm: e.target.value })} className="font-mono" />
          </Field>
          <Field label="Impot No." hint="Numéro d’impôt / identifiant fiscal.">
            <Input value={form.tax_id} onChange={(e) => setForm({ ...form, tax_id: e.target.value })} className="font-mono" />
          </Field>
          <div className="sm:col-span-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 px-3 py-2.5 text-sm dark:border-white/10">
              <input
                type="checkbox"
                checked={form.customer_type === 'individual'}
                onChange={(e) => setForm({ ...form, customer_type: e.target.checked ? 'individual' : 'company' })}
                className="mt-0.5 h-4 w-4 accent-brand-700"
              />
              <span>
                <span className="font-semibold">Private Account — compte particulier</span>
                <span className="block text-xs text-slate-500">
                  À cocher pour un particulier ; décocher pour une société soumise aux identifiants professionnels.
                </span>
              </span>
            </label>
          </div>
          <Field
            label="Plafond de crédit"
            error={formErrors.credit_limit}
            hint={mayCredit ? '0 = vente à crédit interdite.' : 'Modification réservée aux profils autorisés à gérer le crédit'}
          >
            <Input
              value={form.credit_limit}
              disabled={!mayCredit}
              onChange={(e) => {
                setForm({ ...form, credit_limit: e.target.value })
                setFormErrors((prev) => ({ ...prev, credit_limit: '' }))
              }}
              inputMode="decimal"
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes" error={formErrors.notes}>
              <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Habitudes, références…" />
            </Field>
          </div>
          {(formSummary || save.error) && (
            <p className="whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 sm:col-span-2 dark:bg-rose-500/15 dark:text-rose-300">
              {formSummary || save.error}
            </p>
          )}
        </div>
      </Modal>

      <CsvImport
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={refresh}
        title="Import de la liste clients (Excel ou CSV)"
        hint="Le fichier .xlsx ou .csv reprend les colonnes utiles : un client existant est reconnu par son téléphone, sinon par son nom."
        templateName="modele-clients-netpharma.csv"
        columns={[
          { name: 'name', required: true, help: 'Nom complet du client.' },
          { name: 'phone', help: 'Téléphone unique par entreprise ; sert de clé de reconnaissance.' },
          { name: 'email', help: 'Adresse e-mail, si elle est connue.' },
          { name: 'city', help: 'Ville du client.' },
          { name: 'address', help: 'Adresse complète.' },
          { name: 'customer_type', help: 'particulier (défaut) ou société.' },
          { name: 'credit_limit', help: 'Plafond de crédit ; 0 = pas de crédit.' },
          { name: 'notes', help: 'Informations utiles au comptoir.' },
        ]}
        sample={['Awa Doumbia', '0700112233', 'awa@example.com', 'Kinshasa', 'Avenue de la Paix 12', 'particulier', '50000', 'Cliente fidèle']}
        importFile={(file, options) => customers.importCsv(file, options)}
        successNote="Liste clients importée. Relancer le même fichier met à jour les fiches existantes au lieu de créer des doublons."
      />

      <ConfirmDialog
        open={action !== null}
        title={action?.title ?? ''}
        message={action?.message ?? ''}
        confirmLabel={action?.confirmLabel}
        danger={action?.danger}
        onCancel={() => setAction(null)}
        onConfirm={() => {
          const next = action
          if (next === null || busy) return
          void next.start().then((ok) => settle(ok, next.done))
        }}
      />
    </div>
  )
}

function SortHead({
  label,
  field,
  ordering,
  onSort,
  right,
}: {
  label: string
  field: string
  ordering: string
  onSort: (value: string) => void
  right?: boolean
}) {
  const active = ordering === field || ordering === `-${field}`
  const desc = ordering === `-${field}`
  return (
    <th className={cx('border-b border-l border-teal-950/40 px-2 py-1.5', right && 'text-right')}>
      <button
        type="button"
        onClick={() => onSort(active ? (desc ? field : `-${field}`) : field)}
        className="inline-flex items-center gap-1 uppercase tracking-[0.07em] hover:text-white"
        title={`Trier par ${label.toLowerCase()}`}
      >
        {label}
        <span className={cx('text-[8px]', active ? 'text-teal-100' : 'text-teal-400/60')}>{active ? (desc ? '▼' : '▲') : '↕'}</span>
      </button>
    </th>
  )
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 px-3 py-2 dark:border-white/10">
      <p className="text-[11px] uppercase tracking-wide text-slate-400">{label}</p>
      <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{value}</p>
    </div>
  )
}
