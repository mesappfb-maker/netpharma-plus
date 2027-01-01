import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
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
  PeriodFilter,
  Select,
  ServerRemedy,
  Skeleton,
  Table,
  cx,
  icons,
} from '../components/ui'
import type { Column, PeriodValue } from '../components/ui'
import { useApp } from '../components/AppShell'
import { InvoicePrintOverlay } from '../components/Invoice'
import { ApiError, apiFailure } from '../api/client'
import { cash } from '../api/resources'
import { session } from '../api/session'
import type { CashMovement, CashRegister, CashReport, CashSession, Expense } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { dateTimeLabel, num, parseDecimalInput, plural } from '../lib/format'
import { Money } from '../components/Money'
import { useDisplayCurrency } from '../lib/displayCurrency'

type PendingAction = {
  title: string
  message: string
  confirmLabel: string
  danger: boolean
  start: () => Promise<boolean>
  done: () => void
}

/** Tiroir de caisse en cours de réglage : `id === null` pour une création. */
type RegisterDraft = {
  id: number | null
  name: string
  code: string
  device: string
  float: string
}

const KIND_LABELS: Record<string, string> = {
  opening: 'Fond de caisse',
  sale_cash: 'Vente espèces',
  change_given: 'Monnaie rendue',
  entry: 'Entrée de caisse',
  expense: 'Dépense',
  exit: 'Sortie de caisse',
  closing: 'Clôture',
}

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Espèces',
  mobile_money: 'Mobile Money',
  bank: 'Virement / chèque',
  card: 'Carte',
}

const MOVEMENT_COLUMNS: Column<CashMovement>[] = [
  {
    key: 'kind',
    label: 'Opération',
    cell: (m) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{m.kind_label || KIND_LABELS[m.kind] || m.kind}</p>
        <p className="text-[11px] text-slate-500">{dateTimeLabel(m.created_at)}</p>
      </div>
    ),
  },
  {
    key: 'reason',
    label: 'Motif',
    cell: (m) => (
      <div>
        <p className="text-xs text-slate-600 dark:text-slate-300">{m.reason || '—'}</p>
        <p className="text-[11px] text-slate-400">{m.created_by_name || 'Système'}</p>
      </div>
    ),
  },
  {
    key: 'amount',
    label: 'Montant',
    align: 'right',
    cell: (m) =>
      m.amount === null ? (
        <span className="text-xs text-slate-400">—</span>
      ) : (
        <span className={cx('font-bold', num(m.amount) < 0 ? 'text-rose-600' : 'text-emerald-600')}>
          {num(m.amount) > 0 ? '+' : ''}
          <Money value={m.amount} layout="inline" />
        </span>
      ),
  },
  {
    key: 'balance',
    label: 'Fond après',
    align: 'right',
    cell: (m) =>
      m.balance_after === null ? (
        <span className="text-xs text-slate-400">—</span>
      ) : (
        <span className="font-semibold text-slate-800 dark:text-slate-100"><Money value={m.balance_after} layout="inline" /></span>
      ),
  },
]

const REGISTER_COLUMNS: Column<CashRegister>[] = [
  {
    key: 'name',
    label: 'Tiroir de caisse',
    cell: (r) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{r.name}</p>
        <p className="text-[11px] text-slate-500">
          {r.code}
          {r.device_label ? ` · ${r.device_label}` : ''}
        </p>
      </div>
    ),
  },
  {
    key: 'float',
    label: 'Fond d’ouverture',
    align: 'right',
    cell: (r) => (
      <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100"><Money value={r.opening_float} layout="inline" /></span>
    ),
  },
  { key: 'status', label: 'État', align: 'center', cell: (r) => <Badge tone={r.status === 'active' ? 'blue' : 'slate'}>{r.status}</Badge> },
  {
    key: 'session',
    label: 'Séance',
    align: 'center',
    cell: (r) => <Badge tone={r.is_open ? 'green' : 'amber'}>{r.is_open ? 'Ouverte' : 'Fermée'}</Badge>,
  },
]

const EXPENSE_COLUMNS: Column<Expense>[] = [
  {
    key: 'label',
    label: 'Dépense',
    cell: (e) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{e.label}</p>
        <p className="text-[11px] text-slate-500">
          {e.category || 'Sans catégorie'} · {dateTimeLabel(e.created_at)}
        </p>
      </div>
    ),
  },
  {
    key: 'method',
    label: 'Payé par',
    align: 'center',
    cell: (e) => <Badge tone={e.session === null ? 'slate' : 'amber'}>{PAYMENT_LABELS[e.payment_method] ?? e.payment_method}</Badge>,
  },
  { key: 'amount', label: 'Montant', align: 'right', cell: (e) => <span className="font-bold text-rose-600">−<Money value={e.amount} layout="inline" /></span> },
  {
    key: 'receipt',
    label: 'Justificatif',
    align: 'center',
    cell: (e) =>
      e.receipt_url ? (
        <ReceiptLink
          url={e.receipt_url}
          className="font-semibold text-teal-700 hover:underline disabled:opacity-60 dark:text-teal-300"
        />
      ) : (
        <span className="text-slate-400">—</span>
      ),
  },
]

const RECEIPT_IMAGE_MAX_BYTES = 2 * 1024 * 1024
const RECEIPT_PDF_MAX_BYTES = 5 * 1024 * 1024
const RECEIPT_ACCEPT = '.png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf'

function receiptFileLabel(url: string, fallbackName: string): string {
  if (fallbackName.trim()) return fallbackName
  const clean = url.split('?')[0].split('#')[0]
  const last = clean.slice(clean.lastIndexOf('/') + 1)
  try {
    return decodeURIComponent(last) || 'Justificatif'
  } catch {
    return last || 'Justificatif'
  }
}

function isImageReceipt(url: string, fileName: string): boolean {
  return /\.(png|jpe?g)$/i.test(fileName) || /\.(png|jpe?g)(?:\?|#|$)/i.test(url)
}

async function openReceiptUrl(url: string): Promise<void> {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  try {
    const blob = await cash.receiptBlob(url)
    const objectUrl = URL.createObjectURL(blob)
    if (tab) {
      tab.location.href = objectUrl
    } else {
      const link = document.createElement('a')
      link.href = objectUrl
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      link.click()
    }
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
  } catch (err) {
    tab?.close()
    throw err
  }
}

function ReceiptLink({ url, className }: { url: string; className: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <button
      type="button"
      disabled={busy}
      title={error || 'Ouvrir le justificatif'}
      onClick={(event) => {
        event.stopPropagation()
        setBusy(true)
        setError('')
        void openReceiptUrl(url)
          .catch((failure) => setError(apiFailure(failure)))
          .finally(() => setBusy(false))
      }}
      className={className}
    >
      {busy ? 'Ouverture…' : error ? 'Indisponible' : 'Voir'}
    </button>
  )
}

function ReceiptImage({ url, alt, className }: { url: string; alt: string; className: string }) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let objectUrl = ''
    setSrc('')
    setFailed(false)
    void cash
      .receiptBlob(url)
      .then((blob) => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])
  if (failed) return <span className="text-[11px] text-slate-500">Aperçu indisponible</span>
  if (!src) return <span className="text-[11px] text-slate-500">Chargement…</span>
  return <img src={src} alt={alt} className={className} />
}

const SESSION_COLUMNS: Column<CashSession>[] = [
  {
    key: 'session',
    label: 'Séance',
    cell: (s) => (
      <div>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{s.register_name}</p>
        <p className="text-[11px] text-slate-500">
          {dateTimeLabel(s.opened_at)} · {s.opened_by_name}
        </p>
      </div>
    ),
  },
  {
    key: 'status',
    label: 'Statut',
    align: 'center',
    cell: (s) => <Badge tone={s.status === 'open' ? 'green' : 'slate'}>{s.status === 'open' ? 'Ouverte' : 'Clôturée'}</Badge>,
  },
  {
    key: 'expected',
    label: 'Fond attendu',
    align: 'right',
    cell: (s) =>
      s.expected_fund === null ? (
        <span className="text-xs text-slate-400">—</span>
      ) : (
        <span className="font-semibold"><Money value={s.expected_fund} layout="inline" /></span>
      ),
  },
  {
    key: 'physical',
    label: 'Compté',
    align: 'right',
    cell: (s) => <span className="text-xs text-slate-500">{s.physical_fund === null ? '—' : <Money value={s.physical_fund} layout="inline" />}</span>,
  },
  {
    key: 'difference',
    label: 'Écart',
    align: 'right',
    cell: (s) =>
      s.difference === null ? (
        <span className="text-xs text-slate-400">{s.status === 'open' ? 'en cours' : '—'}</span>
      ) : (
        <Badge tone={num(s.difference) === 0 ? 'green' : num(s.difference) < 0 ? 'red' : 'amber'}><Money value={s.difference} layout="inline" /></Badge>
      ),
  },
]

export default function Cash({ focus }: { focus?: 'expense' }) {
  const { branch, can, net, pendingSync, user } = useApp()
  const { mainText } = useDisplayCurrency()
  const [version, setVersion] = useState(0)
  const [target, setTarget] = useState<'open' | 'entry' | 'exit' | 'expense' | 'close' | null>(null)
  const [reportId, setReportId] = useState<number | null>(null)
  const [registerId, setRegisterId] = useState('')
  const [openingFund, setOpeningFund] = useState('')
  const [move, setMove] = useState({ amount: '', reason: '' })
  const [physical, setPhysical] = useState('')
  const [closingReason, setClosingReason] = useState('')
  const [expense, setExpense] = useState({ label: '', category: '', amount: '', reason: '', method: 'cash', receipt: '' })
  const [receiptFileName, setReceiptFileName] = useState('')
  const [receiptError, setReceiptError] = useState('')
  const [receiptSummary, setReceiptSummary] = useState('')
  const [importingReceipt, setImportingReceipt] = useState(false)
  const receiptInputRef = useRef<HTMLInputElement>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [action, setAction] = useState<PendingAction | null>(null)
  const [sessionPeriod, setSessionPeriod] = useState<PeriodValue>({ from: '', to: '' })
  const [sessionStatus, setSessionStatus] = useState('all')
  const [expensePeriod, setExpensePeriod] = useState<PeriodValue>({ from: '', to: '' })
  const [expenseCategory, setExpenseCategory] = useState('')
  const [expenseMethod, setExpenseMethod] = useState('all')
  // Le tiroir se règle ici : nom, étiquette de l'écran de caisse et fond remis chaque matin.
  const [registerDraft, setRegisterDraft] = useState<RegisterDraft | null>(null)

  const branchId = branch?.id ?? 0
  const requestedReportId = reportId ?? 0
  const mayView = can('cash.view')
  const mayManage = can('cash.manage')
  const mayClose = can('cash.close')
  // `cash.shift` = la caisse du jour : le caissier ouvre et clôt SA séance, avec le fond du tiroir.
  const mayShift = can('cash.shift')
  const mayExpense = can('expense.manage')
  // Liste des dépenses : réservée aux profils `cash.manage`, `cash.close` ou `report.financial`.
  const mayListExpenses = mayManage || mayClose || can('report.financial')
  // Même règle que le serveur : sans `cash.manage` ni `cash.close`, la caisse est à l'aveugle —
  // ni fond attendu, ni ventes espèces de la séance, ni écart, ni rapport détaillé.
  const mayOversee = mayManage || mayClose
  const blind = !mayOversee
  const live = session.isAuthenticated && mayView && branch !== null

  const till = useAsync(async (): Promise<CashSession | null> => (await cash.current()).session ?? null, [branchId, version], live)
  const open = till.data ?? null
  const openId = open?.id ?? 0

  const registers = useAsync(() => cash.registers({ branch: branchId, status: 'active' }), [branchId, version], live)
  const sessions = useAsync(
    () =>
      cash.sessions({
        branch: branchId,
        status: sessionStatus === 'all' ? undefined : sessionStatus,
        date_from: sessionPeriod.from || undefined,
        date_to: sessionPeriod.to || undefined,
        ordering: '-opened_at',
      }),
    [branchId, version, sessionStatus, sessionPeriod],
    live,
  )
  const movements = useAsync(() => cash.movements({ session: openId, ordering: '-created_at' }), [openId, version], open !== null)
  const expenses = useAsync(
    () =>
      cash.expenses({
        branch: branchId,
        category: expenseCategory.trim() || undefined,
        payment_method: expenseMethod === 'all' ? undefined : expenseMethod,
        date_from: expensePeriod.from || undefined,
        date_to: expensePeriod.to || undefined,
        ordering: '-created_at',
      }),
    [branchId, version, expenseCategory, expenseMethod, expensePeriod],
    live && mayListExpenses,
  )
  const report = useAsync(
    async (): Promise<CashReport> => cash.report(requestedReportId),
    [requestedReportId, version],
    reportId !== null && mayOversee,
  )

  const registerRows = registers.data ?? []
  const freeRegisters = registerRows.filter((r) => !r.is_open)
  // Un caissier clôt la séance qu'il a ouverte lui-même ; le gérant clôt n'importe laquelle.
  const mayOpenOwnDay = mayManage || mayShift
  const mayCloseOwnSession = open !== null && (mayClose || (mayShift && open.opened_by === user?.id))
  const movementRows = movements.data ?? []
  const expenseRows = expenses.data ?? []
  const sessionRows = sessions.data ?? []
  const reportSession = mayOversee ? (report.data?.session ?? open) : open
  const expectedFund = num(reportSession?.expected_fund)
  const parsedPhysical = parseDecimalInput(physical, 2)
  const physicalInvalid = physical.trim() !== '' && parsedPhysical === null
  const counted = parsedPhysical === null ? Number.NaN : Number(parsedPhysical)
  const gapPreview = counted - expectedFund

  const categories = Array.from(new Set(expenseRows.map((e) => e.category).filter(Boolean)))

  const refresh = () => setVersion((v) => v + 1)

  const openMut = useMutation((input: { register: number; opening_fund?: string }) => cash.open(input))
  const entryMut = useMutation((input: { id: number; amount: string; reason: string }) =>
    cash.entry(input.id, { amount: input.amount, reason: input.reason }),
  )
  const exitMut = useMutation((input: { id: number; amount: string; reason: string }) =>
    cash.exit(input.id, { amount: input.amount, reason: input.reason }),
  )
  const closeMut = useMutation((input: { id: number; physical_fund: string; reason?: string }) =>
    cash.close(input.id, { physical_fund: input.physical_fund, reason: input.reason }),
  )
  const expenseMut = useMutation(async (input: Record<string, unknown>) => {
    try {
      return await cash.createExpense(input)
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })
  // Le tiroir se règle par la caisse : le gérant le nomme et écrit le fond du matin.
  const regMut = useMutation(async (draft: RegisterDraft) => {
    const body = {
      name: draft.name.trim(),
      code: draft.code.trim().toUpperCase(),
      device_label: draft.device.trim(),
      opening_float: draft.float.trim() === '' ? '0.00' : draft.float,
    }
    try {
      return draft.id === null
        ? await cash.createRegister({ ...body, branch: branchId })
        : await cash.updateRegister(draft.id, body)
    } catch (cause) {
      setFieldErrors(cause instanceof ApiError ? cause.fieldErrors : {})
      throw cause
    }
  })
  const busy =
    openMut.pending || entryMut.pending || exitMut.pending || closeMut.pending || expenseMut.pending || regMut.pending

  function ask(next: PendingAction) {
    setAction(next)
  }

  function settle(result: boolean, close: () => void) {
    if (result) {
      close()
      refresh()
    }
    setAction(null)
  }

  function resetReceiptStates() {
    setReceiptFileName('')
    setReceiptError('')
    setReceiptSummary('')
    setImportingReceipt(false)
  }

  function startTarget(next: 'open' | 'entry' | 'exit' | 'expense' | 'close') {
    openMut.reset()
    entryMut.reset()
    exitMut.reset()
    closeMut.reset()
    expenseMut.reset()
    setFieldErrors({})
    resetReceiptStates()
    if (next === 'open') {
      const first = freeRegisters.length > 0 ? freeRegisters[0] : null
      setRegisterId(first ? String(first.id) : '')
      // Le fond proposé vient du tiroir : le gérant n'a plus qu'à valider (ou corriger) son appoint.
      setOpeningFund(first && mayManage ? String(num(first.opening_float)) : '')
    }
    if (next === 'entry' || next === 'exit') setMove({ amount: '', reason: '' })
    if (next === 'close') {
      setPhysical('')
      setClosingReason('')
      setReportId(open?.id ?? null)
    }
    if (next === 'expense') setExpense({ label: '', category: '', amount: '', reason: '', method: 'cash', receipt: '' })
    setTarget(next)
  }

  // L'entrée « Dépenses » du menu est un raccourci : elle ouvre directement le formulaire, au lieu
  // de faire chercher le bouton dans la page du fond de caisse.
  useEffect(() => {
    if (focus === 'expense' && mayExpense && branch !== null && target === null) startTarget('expense')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, mayExpense, branch?.id])

  const parsedOpeningFund = parseDecimalInput(openingFund, 2)
  const openingFundInvalid = openingFund.trim() !== '' && parsedOpeningFund === null
  const fund = parsedOpeningFund === null ? Number.NaN : Number(parsedOpeningFund)
  const pickedRegister = registerRows.find((r) => String(r.id) === registerId) ?? null
  /** Fond du tiroir, tel que le gérant l'a réglé : c'est le montant du caissier, sans saisie. */
  const registerFloat = num(pickedRegister?.opening_float ?? '0')
  const fundForOpening = mayManage ? fund : registerFloat
  const openInvalid =
    pickedRegister === null || pickedRegister.is_open || !(fundForOpening >= 0) || (mayManage && parsedOpeningFund === null)

  function submitOpen() {
    if (branch === null || openInvalid || pickedRegister === null) return
    ask({
      title: 'Ouvrir la séance de caisse',
      message: `${pickedRegister.name} (${pickedRegister.code}) démarre avec un fond de ${mainText(fundForOpening)}.${
        mayManage ? ' Ce montant devient le fond attendu de la séance. Confirmer ?' : ' C’est le fond réglé sur ce tiroir par le gérant. Confirmer ?'
      }`,
      confirmLabel: 'Ouvrir',
      danger: false,
      start: () =>
        openMut.run({
          register: pickedRegister.id,
          ...(mayManage ? { opening_fund: parsedOpeningFund ?? '0.00' } : {}),
        }),
      done: () => setTarget(null),
    })
  }

  const parsedMoveAmount = parseDecimalInput(move.amount, 2)
  const moveAmountInvalid = move.amount.trim() !== '' && parsedMoveAmount === null
  const moveAmount = parsedMoveAmount === null ? Number.NaN : Number(parsedMoveAmount)
  const moveInvalid = parsedMoveAmount === null || !(moveAmount > 0) || move.reason.trim() === ''

  function submitMove() {
    if (open === null || (target !== 'entry' && target !== 'exit') || moveInvalid) return
    const isExit = target === 'exit'
    ask({
      title: isExit ? 'Sortie de caisse' : 'Entrée de caisse',
      message: isExit
        ? `Une sortie de ${mainText(moveAmount)} (« ${move.reason.trim()} ») sera débitée de ${open.register_name}, dont le fond attendu est ${mainText(open.expected_fund)}. Le fond ne peut pas passer sous zéro. Confirmer ?`
        : `Une entrée de ${mainText(moveAmount)} (« ${move.reason.trim()} ») sera créditée sur ${open.register_name}. Confirmer ?`,
      confirmLabel: 'Journaliser',
      danger: isExit,
      start: () =>
        (isExit ? exitMut : entryMut).run({ id: open.id, amount: parsedMoveAmount ?? '0.00', reason: move.reason.trim() }),
      done: () => setTarget(null),
    })
  }

  const parsedExpenseAmount = parseDecimalInput(expense.amount, 2)
  const expenseAmountInvalid = expense.amount.trim() !== '' && parsedExpenseAmount === null
  const expenseAmount = parsedExpenseAmount === null ? Number.NaN : Number(parsedExpenseAmount)
  const expenseInvalid =
    expense.label.trim() === '' ||
    parsedExpenseAmount === null ||
    !(expenseAmount > 0) ||
    expense.reason.trim() === '' ||
    (expense.method === 'cash' && open === null)

  function clearReceiptFieldError() {
    setFieldErrors((prev) => ({ ...prev, receipt_url: '' }))
  }

  async function importReceiptFile(file: File) {
    setReceiptError('')
    setReceiptSummary('')
    clearReceiptFieldError()
    const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase() : ''
    const isImage =
      (ext === 'png' || ext === 'jpg' || ext === 'jpeg') && (file.type === 'image/png' || file.type === 'image/jpeg')
    const isPdf = ext === 'pdf' && file.type === 'application/pdf'
    if (!isImage && !isPdf) {
      setReceiptError('Format non pris en charge : choisissez une image PNG ou JPEG, ou un document PDF.')
      return
    }
    if (file.size <= 0) {
      setReceiptError('Le justificatif choisi est vide.')
      return
    }
    if (isImage && file.size > RECEIPT_IMAGE_MAX_BYTES) {
      setReceiptError('Image trop volumineuse : 2 Mo maximum pour une image (5 Mo pour un PDF).')
      return
    }
    if (isPdf && file.size > RECEIPT_PDF_MAX_BYTES) {
      setReceiptError('Document trop volumineux : 5 Mo maximum pour un PDF.')
      return
    }
    setImportingReceipt(true)
    try {
      const uploaded = await cash.uploadReceipt(file)
      setExpense((prev) => ({ ...prev, receipt: uploaded.receipt_url }))
      setReceiptFileName(uploaded.name || file.name)
    } catch (err) {
      setReceiptSummary(apiFailure(err))
    } finally {
      setImportingReceipt(false)
    }
  }

  function submitExpense() {
    if (branch === null || expenseInvalid || importingReceipt) return
    ask({
      title: 'Enregistrer la dépense',
      message: `« ${expense.label.trim()} » de ${mainText(expenseAmount)} payée par ${
        PAYMENT_LABELS[expense.method] ?? expense.method
      }. Les dépenses payées en espèces sortent du tiroir de la séance ouverte. Confirmer ?`,
      confirmLabel: 'Débiter',
      danger: true,
      start: () =>
        expenseMut.run({
          branch: branchId,
          label: expense.label.trim(),
          category: expense.category.trim(),
          amount: parsedExpenseAmount ?? '0.00',
          reason: expense.reason.trim(),
          payment_method: expense.method,
          ...(expense.receipt.trim() ? { receipt_url: expense.receipt.trim() } : {}),
        }),
      done: () => {
        resetReceiptStates()
        setTarget(null)
      },
    })
  }

  const closeInvalid =
    parsedPhysical === null || (!blind && gapPreview !== 0 && closingReason.trim() === '')

  function submitClose() {
    if (open === null || closeInvalid) return
    ask({
      title: 'Clôturer la séance',
      message: blind
        ? `Comptage de ${mainText(counted)} pour ${open.register_name}. Le fond attendu et l’écart sont vérifiés par le gérant : la clôture est définitive. Confirmer ?`
        : `Comptage de ${mainText(counted)} pour un fond attendu de ${mainText(expectedFund)} (écart ${mainText(gapPreview)}). ` +
          'La clôture est définitive. L’écart est enregistré au nom de la séance et visible par le gérant. Confirmer ?',
      confirmLabel: 'Clôturer',
      danger: blind ? false : gapPreview !== 0,
      start: () =>
        closeMut.run({
          id: open.id,
          physical_fund: parsedPhysical ?? '0.00',
          ...(closingReason.trim() ? { reason: closingReason.trim() } : {}),
        }),
      done: () => {
        setTarget(null)
        // Le rapport détaillé est réservé au gérant : le caissier ne relance pas la requête.
        if (mayOversee) setReportId(open.id)
      },
    })
  }

  /**
   * Réglage du tiroir : le gérant le nomme et écrit le fond remis chaque matin.
   * C'est ce montant que le caissier retrouve quand il ouvre sa caisse du jour.
   */
  function startRegister(r: CashRegister | null) {
    regMut.reset()
    setFieldErrors({})
    if (r === null) {
      setRegisterDraft({
        id: null,
        name: '',
        code: `${branch?.code ?? 'C'}-C${registerRows.length + 1}`,
        device: '',
        float: '',
      })
      return
    }
    setRegisterDraft({
      id: r.id,
      name: r.name,
      code: r.code,
      device: r.device_label,
      float: String(num(r.opening_float)),
    })
  }

  const parsedRegisterFloat = registerDraft === null ? null : parseDecimalInput(registerDraft.float, 2)
  const registerFloatInvalid =
    registerDraft !== null && registerDraft.float.trim() !== '' && parsedRegisterFloat === null
  const registerInvalid =
    registerDraft === null ||
    registerDraft.name.trim() === '' ||
    registerDraft.code.trim() === '' ||
    parsedRegisterFloat === null

  function submitRegister() {
    const draft = registerDraft
    if (draft === null || registerInvalid || parsedRegisterFloat === null) return
    const creating = draft.id === null
    ask({
      title: creating ? 'Ajouter un tiroir de caisse' : `Régler « ${draft.name.trim()} »`,
      message: creating
        ? `« ${draft.name.trim()} » (${draft.code.trim().toUpperCase()}) sera ajouté à ${branch?.name}. Le fond remis chaque matin sera de ${
            mainText(Number(parsedRegisterFloat))
          } : un caissier qui ouvre sa journée démarre avec ce montant, sans pouvoir le changer. Confirmer ?`
        : `Le fond remis chaque matin dans ce tiroir passe à ${mainText(Number(parsedRegisterFloat))}. Les séances déjà ouvertes ne changent pas. Confirmer ?`,
      confirmLabel: creating ? 'Créer le tiroir' : 'Enregistrer',
      danger: false,
      start: () => regMut.run({ ...draft, float: parsedRegisterFloat, name: draft.name.trim(), code: draft.code.trim().toUpperCase() }),
      done: () => setRegisterDraft(null),
    })
  }

  if (!mayView) {
    return (
      <Card>
        {/* Le code de permission ne doit jamais s'afficher : ce que le caissier doit comprendre,
            c'est qu'il peut encaisser, et où aller le faire. */}
        <Empty
          title="Fond de caisse réservé au gérant"
          hint="Entrées et sorties d’argent du magasin, pointage et clôture de la journée se pilotent par le gérant. Vous pouvez encaisser vos clients dès maintenant."
          action={
            can('sale.create') ? (
              <Link
                to="/app/pos"
                className="mt-1 inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
              >
                <Icon path={icons.pos} className="h-4 w-4" />
                Ouvrir la caisse pour vendre
              </Link>
            ) : undefined
          }
        />
      </Card>
    )
  }

  if (branch === null) {
    return (
      <Card>
        <Empty title="Aucune branche active" hint="Sélectionnez une branche dans l’en-tête pour charger la caisse." />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      {net !== 'online' && (
        <Card>
          <div className="flex flex-wrap items-start gap-2 px-5 py-3 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">
              {net === 'syncing'
                ? 'Enregistrement en cours. '
                : net === 'error'
                  ? 'Le moteur de la caisse ne répond pas. '
                  : 'Poste hors-ligne. '}
              Vos ventes restent enregistrées sur ce poste. En revanche, ouvrir une caisse, compter un tiroir ou payer
              une dépense se fait en direct : ces gestes échouent tant que le moteur ne répond pas.
              {pendingSync.length > 0 && ` ${pendingSync.length} écriture${pendingSync.length > 1 ? 's' : ''} en file.`}
            </span>
            {net === 'error' && <ServerRemedy />}
          </div>
        </Card>
      )}

      {till.loading ? (
        <Card>
          <Skeleton rows={4} />
        </Card>
      ) : till.error ? (
        <Card>
          <ErrorState message={till.error} onRetry={till.refetch} />
        </Card>
      ) : (
        <Card
          title={open ? `${open.register_name} — séance ouverte` : 'Aucune séance ouverte'}
          subtitle={
            open
              ? `${branch.name} · ouverte le ${dateTimeLabel(open.opened_at)} par ${open.opened_by_name} · ${plural(open.movements_count, 'mouvement')}`
              : `${branch.name} · ouvrez une séance sur un tiroir pour enregistrer les mouvements`
          }
          action={
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                icon={<Icon path={icons.report} className="h-4 w-4" />}
                disabled={open === null || !mayOversee}
                title={
                  !mayOversee
                    ? 'Le rapport détaillé de séance est réservé au gérant : vous clôturez à l’aveugle'
                    : open === null
                      ? 'Aucune séance à rapporter — choisissez une séance clôturée dans l’historique'
                      : 'Rapport officiel de la séance'
                }
                onClick={() => {
                  if (open !== null) setReportId(open.id)
                }}
              >
                Rapport
              </Button>
              {open === null ? (
                <Button
                  size="sm"
                  variant="success"
                  disabled={!mayOpenOwnDay || freeRegisters.length === 0}
                  title={
                    !mayOpenOwnDay
                      ? 'Ouvrir la caisse du jour est réservé au caissier et au gérant : demandez ce droit au gérant'
                      : freeRegisters.length === 0
                        ? 'Aucun tiroir libre dans cette branche'
                        : mayManage
                          ? 'Démarrer une séance'
                          : 'Démarrer votre caisse du jour avec le fond réglé sur le tiroir'
                  }
                  onClick={() => startTarget('open')}
                >
                  Ouvrir la caisse
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!mayManage}
                    title={mayManage ? 'Entrée de fonds sur la séance ouverte' : 'Manier l’argent du fond de caisse est réservé au gérant'}
                    onClick={() => startTarget('entry')}
                  >
                    Entrée
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={!mayManage}
                    title={mayManage ? 'Sortie de fonds sur la séance ouverte' : 'Manier l’argent du fond de caisse est réservé au gérant'}
                    onClick={() => startTarget('exit')}
                  >
                    Sortie
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!mayExpense}
                    title={mayExpense ? 'Dépense imputée à la caisse si payée en espèces' : 'Enregistrer une dépense est réservé au gérant'}
                    onClick={() => startTarget('expense')}
                  >
                    Dépense
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={!mayCloseOwnSession}
                    title={
                      mayClose
                        ? 'Clôture irréversible avec comptage'
                        : mayCloseOwnSession
                          ? 'Clôturer votre caisse du jour avec un comptage'
                          : 'Vous pouvez clôturer seulement la caisse que vous avez ouverte — le gérant clôture toutes les séances'
                    }
                    onClick={() => startTarget('close')}
                  >
                    Clôturer
                  </Button>
                </>
              )}
            </div>
          }
        >
          {open === null ? (
            <div className="px-5 py-4 text-sm text-slate-500">
              {blind || sessionRows.length === 0 || sessionRows[0].expected_fund === null ? (
                'Aucun fond en cours : ouvrez une séance sur un tiroir pour enregistrer les mouvements.'
              ) : (
                <>
                  Aucun fond en cours : la séance précédente a été clôturée avec un fond attendu de{' '}
                  <span className="font-bold text-slate-800 dark:text-slate-100">
                    <Money value={sessionRows[0].expected_fund} layout="inline" />
                  </span>
                  .
                </>
              )}
            </div>
          ) : blind ? (
            <div className="grid gap-3 px-5 py-4 sm:grid-cols-2">
              <Kpi label="Fond initial" value={<Money value={open.opening_fund} />} tone="slate" />
              <div className="rounded-2xl border border-dashed border-slate-300 px-4 py-3 text-xs text-slate-500 dark:border-white/10">
                Clôture à l’aveugle : le fond attendu, les ventes espèces de la séance et l’écart sont calculés et
                contrôlés par le gérant. Comptez votre tiroir et saisissez le total à la clôture.
              </div>
            </div>
          ) : (
            <div className="grid gap-3 px-5 py-4 sm:grid-cols-4">
              <Kpi label="Fond initial" value={<Money value={open.opening_fund} />} tone="slate" />
              <Kpi label="Ventes espèces" value={<Money value={open.cash_sales} />} tone="green" />
              <Kpi label="Dépenses" value={<Money value={open.expenses_total} />} tone="rose" />
              <Kpi label="Fond attendu" value={<Money value={open.expected_fund} />} tone="brand" />
            </div>
          )}
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Card
          title="Mouvements de la séance"
          subtitle={open ? `Journal de ${open.register_name} — lecture seule, tel qu’enregistré` : 'Aucune séance ouverte : journal indisponible'}
        >
          {open === null ? (
            <Empty title="Aucun mouvement" hint="Ouvrez une séance pour alimenter le journal de caisse." />
          ) : movements.loading ? (
            <Skeleton rows={5} />
          ) : movements.error ? (
            <ErrorState message={movements.error} onRetry={movements.refetch} />
          ) : (
            <div className="max-h-[420px] overflow-y-auto">
              <Table
                columns={MOVEMENT_COLUMNS}
                rows={movementRows}
                rowKey={(m) => m.id}
                empty={<Empty title="Aucun mouvement" hint="La séance vient tout juste d’être ouverte." />}
              />
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card
            title="Tiroirs de la branche"
            subtitle={
              mayManage
                ? 'Un tiroir = une séance ouverte à la fois. Cliquez une ligne pour régler son nom et son fond du matin.'
                : 'Tiroirs actifs de la branche — le fond de chacun est réglé par le gérant.'
            }
            action={
              <Button
                size="sm"
                variant="secondary"
                disabled={!mayManage}
                title={
                  mayManage
                    ? 'Ajouter un tiroir de caisse à cette branche'
                    : 'Ajouter un tiroir de caisse est réservé au gérant'
                }
                icon={<Icon path={icons.plus} className="h-4 w-4" />}
                onClick={() => startRegister(null)}
              >
                Tiroir
              </Button>
            }
          >
            {registers.loading ? (
              <Skeleton rows={3} />
            ) : registers.error ? (
              <ErrorState message={registers.error} onRetry={registers.refetch} />
            ) : (
              <Table
                columns={REGISTER_COLUMNS}
                rows={registerRows}
                rowKey={(r) => r.id}
                onRowClick={mayManage ? (r) => startRegister(r) : undefined}
                empty={
                  <Empty
                    title="Aucun tiroir de caisse"
                    hint="Ajoutez ici le tiroir de cette branche : son nom, son code et le fond que le caissier retrouvera chaque matin."
                    action={
                      mayManage ? (
                        <Button
                          size="sm"
                          variant="success"
                          icon={<Icon path={icons.plus} className="h-4 w-4" />}
                          onClick={() => startRegister(null)}
                        >
                          Ajouter un tiroir
                        </Button>
                      ) : undefined
                    }
                  />
                }
              />
            )}
          </Card>

          <Card
            title="Dépenses de la branche"
            subtitle="Imputées au journal de caisse quand le paiement est en espèces"
            action={
              <Button
                size="sm"
                variant="secondary"
                disabled={!mayExpense}
                title={mayExpense ? 'Enregistrer une dépense' : 'Enregistrer une dépense est réservé au gérant'}
                icon={<Icon path={icons.plus} className="h-4 w-4" />}
                onClick={() => startTarget('expense')}
              >
                Dépense
              </Button>
            }
          >
            {!mayListExpenses ? (
              <p className="px-5 py-4 text-xs text-slate-500">
                {mayExpense
                  ? 'Vous pouvez enregistrer une dépense avec le bouton « Dépense », mais la consultation de la liste est réservée aux profils autorisés à gérer ou clôturer la caisse, ou à consulter les rapports financiers.'
                  : 'La consultation des dépenses est réservée aux profils autorisés à gérer ou clôturer la caisse, ou à consulter les rapports financiers.'}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 px-5 pt-4">
                  <PeriodFilter value={expensePeriod} onChange={setExpensePeriod} />
                  <div className="w-44">
                    <Input
                      value={expenseCategory}
                      onChange={(e) => setExpenseCategory(e.target.value)}
                      placeholder="Catégorie (ex. transport)"
                    />
                  </div>
                  <div className="w-40">
                    <Select value={expenseMethod} onChange={(e) => setExpenseMethod(e.target.value)}>
                      <option value="all">Tous les modes</option>
                      <option value="cash">Espèces</option>
                      <option value="mobile_money">Mobile Money</option>
                      <option value="card">Carte</option>
                      <option value="bank">Virement</option>
                    </Select>
                  </div>
                </div>
                {expenses.loading ? (
                  <Skeleton rows={3} />
                ) : expenses.error ? (
                  <ErrorState message={expenses.error} onRetry={expenses.refetch} />
                ) : (
                  <Table
                    columns={EXPENSE_COLUMNS}
                    rows={expenseRows}
                    rowKey={(e) => e.id}
                    empty={<Empty title="Aucune dépense" hint="Les dépenses journalisées apparaîtront ici." />}
                  />
                )}
              </>
            )}
          </Card>
        </div>
      </div>

      <Card
        title="Séances de la branche"
        subtitle={
          mayOversee
            ? 'Fond attendu, comptage et écart enregistrés à la clôture — cliquez une ligne pour le rapport'
            : 'Vos séances de caisse — le fond attendu et l’écart sont contrôlés par le gérant'
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <PeriodFilter value={sessionPeriod} onChange={setSessionPeriod} />
            <div className="w-36">
              <Select value={sessionStatus} onChange={(e) => setSessionStatus(e.target.value)}>
                <option value="all">Tous les statuts</option>
                <option value="open">Ouvertes</option>
                <option value="closed">Clôturées</option>
              </Select>
            </div>
          </div>
        }
      >
        {sessions.loading ? (
          <Skeleton rows={4} />
        ) : sessions.error ? (
          <ErrorState message={sessions.error} onRetry={sessions.refetch} />
        ) : (
          <Table
            columns={SESSION_COLUMNS}
            rows={sessionRows}
            rowKey={(s) => s.id}
            onRowClick={mayOversee ? (s) => setReportId(s.id) : undefined}
            empty={<Empty title="Aucune séance" hint="Aucune ouverture de caisse n’a encore été enregistrée ici." />}
          />
        )}
      </Card>

      <Modal
        open={target === 'open'}
        title="Ouvrir une séance de caisse"
        onClose={() => setTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              Annuler
            </Button>
            <Button variant="success" onClick={submitOpen} disabled={openInvalid || busy}>
              Ouvrir la caisse
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Tiroir"
            required
            error={fieldErrors.register}
            hint="Seuls les tiroirs sans séance ouverte sont proposés."
          >
            <Select value={registerId} onChange={(e) => setRegisterId(e.target.value)}>
              <option value="">— Choisir —</option>
              {freeRegisters.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.name} · {r.code}
                </option>
              ))}
            </Select>
          </Field>
          {mayManage ? (
            <Field
              label="Fond initial"
              required
              error={openingFundInvalid ? 'Montant invalide (format Excel : 50000 ou 50,000.00).' : undefined}
              hint={`Ce tiroir est réglé à ${mainText(registerFloat)} : le caissier qui ouvre sa journée reprend ce montant sans pouvoir le changer.`}
            >
              <Input value={openingFund} onChange={(e) => setOpeningFund(e.target.value)} inputMode="decimal" placeholder="Ex. 50000" />
            </Field>
          ) : (
            <Field
              label="Fond de caisse"
              hint={
                registerFloat > 0
                  ? 'Montant fixé par le gérant sur ce tiroir — un caissier ne peut pas le modifier.'
                  : 'Le gérant n’a pas réglé ce tiroir : la caisse s’ouvre à zéro, et vous encaisserez quand même.'
              }
            >
              <Input value={mainText(registerFloat)} readOnly />
            </Field>
          )}
          {freeRegisters.length === 0 && (
            <p className="sm:col-span-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
              Aucun tiroir libre dans {branch.name} : clôturez la séance en cours ou ajoutez un tiroir.
            </p>
          )}
          {openMut.error && <p className="sm:col-span-2 text-xs font-semibold text-rose-600 dark:text-rose-400">{openMut.error}</p>}
        </div>
      </Modal>

      <Modal
        open={registerDraft !== null}
        title={registerDraft?.id === null ? 'Nouveau tiroir de caisse' : 'Régler un tiroir de caisse'}
        onClose={() => setRegisterDraft(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRegisterDraft(null)}>
              Annuler
            </Button>
            <Button variant="success" onClick={submitRegister} disabled={registerInvalid || busy}>
              {registerDraft?.id === null ? 'Créer le tiroir' : 'Enregistrer'}
            </Button>
          </>
        }
      >
        {registerDraft !== null && (
          <div className="grid gap-3 sm:grid-cols-2">
            <p className="sm:col-span-2 text-xs text-slate-500">
              Chaque tiroir porte un nom, un code unique dans {branch?.name} et le fond que le gérant y remet le matin.
              Le caissier qui ouvre sa journée reprend ce fond sans pouvoir le modifier.
            </p>
            <Field label="Nom du tiroir" required error={fieldErrors.name}>
              <Input
                value={registerDraft.name}
                onChange={(e) => setRegisterDraft({ ...registerDraft, name: e.target.value })}
                placeholder="Ex. Caisse 1 — comptoir"
              />
            </Field>
            <Field
              label="Code"
              required
              error={fieldErrors.code}
              hint="Court et sans espace : il sert à retrouver le tiroir sur les tickets et les rapports."
            >
              <Input
                value={registerDraft.code}
                onChange={(e) => setRegisterDraft({ ...registerDraft, code: e.target.value.toUpperCase() })}
                placeholder="Ex. BLV01-C1"
                className="uppercase"
              />
            </Field>
            <Field label="Écran de caisse" error={fieldErrors.device_label} hint="Facultatif : étiquette de l’écran ou du poste.">
              <Input
                value={registerDraft.device}
                onChange={(e) => setRegisterDraft({ ...registerDraft, device: e.target.value })}
                placeholder="Ex. TP-BLV-01"
              />
            </Field>
            <Field
              label="Fond remis chaque matin"
              required
              error={registerFloatInvalid ? 'Montant invalide (format Excel : 20000 ou 20,000.00).' : undefined}
              hint="À 0, la caisse s’ouvre quand même : le caissier encaisse et le fond attendu part des premières ventes."
            >
              <Input
                value={registerDraft.float}
                onChange={(e) => setRegisterDraft({ ...registerDraft, float: e.target.value })}
                inputMode="decimal"
                placeholder="Ex. 20000"
              />
            </Field>
            {registerDraft.id !== null && registerRows.find((r) => r.id === registerDraft.id)?.is_open && (
              <p className="sm:col-span-2 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 dark:bg-white/5 dark:text-slate-300">
                La séance de ce tiroir est ouverte : le nouveau fond s’appliquera à la prochaine ouverture, sans toucher
                à la caisse en cours.
              </p>
            )}
            {regMut.error && <p className="sm:col-span-2 text-xs font-semibold text-rose-600 dark:text-rose-400">{regMut.error}</p>}
          </div>
        )}
      </Modal>

      <Modal
        open={target === 'entry' || target === 'exit'}
        title={target === 'exit' ? 'Sortie de caisse' : 'Entrée de caisse'}
        onClose={() => setTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              Annuler
            </Button>
            <Button variant={target === 'exit' ? 'danger' : 'success'} onClick={submitMove} disabled={moveInvalid || busy}>
              {target === 'exit' ? 'Sortir des fonds' : 'Créditer la caisse'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Montant"
            required
            error={
              moveAmountInvalid
                ? 'Montant invalide (format Excel : 5000 ou 5,000.00).'
                : move.amount !== '' && !(moveAmount > 0)
                  ? 'Le montant doit être positif.'
                  : undefined
            }
          >
            <Input value={move.amount} onChange={(e) => setMove({ ...move, amount: e.target.value })} inputMode="decimal" placeholder="Ex. 5000" />
          </Field>
          <Field label="Fond attendu" hint="Ce que vous avez actuellement en caisse ; ce montant n’est pas modifiable.">
            <Input value={mainText(open?.expected_fund ?? '0')} readOnly />
          </Field>
          <div className="sm:col-span-2">
            <Field
              label="Motif"
              required
              error={move.reason.trim() === '' && move.amount !== '' ? 'Un mouvement de caisse exige un motif.' : undefined}
              hint={target === 'exit' ? `Aucune sortie ne peut faire passer le fond sous zéro (${mainText(open?.expected_fund ?? '0')} disponible).` : 'Journalisé dans l’audit.'}
            >
              <Input value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} placeholder="Ex. appoint monnaie du gérant" />
            </Field>
          </div>
          {(entryMut.error || exitMut.error) && (
            <p className="sm:col-span-2 text-xs font-semibold text-rose-600 dark:text-rose-400">{entryMut.error ?? exitMut.error}</p>
          )}
        </div>
      </Modal>

      <Modal
        open={target === 'expense'}
        title="Nouvelle dépense"
        onClose={() => {
          if (!importingReceipt) {
            resetReceiptStates()
            setTarget(null)
          }
        }}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={importingReceipt}
              onClick={() => {
                resetReceiptStates()
                setTarget(null)
              }}
            >
              Annuler
            </Button>
            <Button variant="danger" onClick={submitExpense} disabled={expenseInvalid || busy || importingReceipt}>
              Débiter la caisse
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Libellé" required error={fieldErrors.label}>
            <Input value={expense.label} onChange={(e) => setExpense({ ...expense, label: e.target.value })} placeholder="Ex. Carburant groupe électrogène" />
          </Field>
          <Field label="Catégorie" error={fieldErrors.category} hint="Catégorie libre ; celles déjà utilisées sont proposées.">
            <Input value={expense.category} onChange={(e) => setExpense({ ...expense, category: e.target.value })} placeholder="Ex. transport" />
          </Field>
          <Field
            label="Montant"
            required
            error={
              expenseAmountInvalid
                ? 'Montant invalide (format Excel : 6500 ou 6,500.00).'
                : fieldErrors.amount || (expense.amount !== '' && !(expenseAmount > 0) ? 'Le montant doit être positif.' : undefined)
            }
          >
            <Input value={expense.amount} onChange={(e) => setExpense({ ...expense, amount: e.target.value })} inputMode="decimal" placeholder="Ex. 6500" />
          </Field>
          <Field label="Mode de paiement" required error={fieldErrors.payment_method} hint="En espèces, la dépense débite la séance ouverte.">
            <Select value={expense.method} onChange={(e) => setExpense({ ...expense, method: e.target.value })}>
              {Object.entries(PAYMENT_LABELS).map(([value, label]) => (
                <option key={value} value={value} disabled={value === 'cash' && open === null}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Motif" required error={fieldErrors.reason}>
              <Input value={expense.reason} onChange={(e) => setExpense({ ...expense, reason: e.target.value })} placeholder="Ex. groupe électrogène en panne" />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field
              label="Justificatif"
              error={receiptError || fieldErrors.receipt_url}
              hint="Importez une image PNG ou JPEG (2 Mo max) ou un PDF (5 Mo max), ou collez l’adresse d’un document déjà en ligne."
            >
              <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={importingReceipt}
                    onClick={() => receiptInputRef.current?.click()}
                  >
                    {importingReceipt ? 'Import en cours…' : 'Importer un justificatif'}
                  </Button>
                </div>
                <Input
                  value={expense.receipt}
                  disabled={importingReceipt}
                  onChange={(e) => {
                    setExpense((prev) => ({ ...prev, receipt: e.target.value }))
                    setReceiptFileName('')
                    setReceiptError('')
                    setReceiptSummary('')
                    clearReceiptFieldError()
                  }}
                  placeholder="https://…"
                />
              </div>
            </Field>
            <input
              ref={receiptInputRef}
              type="file"
              accept={RECEIPT_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void importReceiptFile(file)
              }}
            />
            {/^(https?:\/\/|\/media\/)/i.test(expense.receipt.trim()) && (
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-white/10 dark:bg-white/5">
                  <span
                    className="max-w-[220px] truncate font-medium text-slate-700 dark:text-slate-200"
                    title={receiptFileName || expense.receipt}
                  >
                    {receiptFileLabel(expense.receipt, receiptFileName)}
                  </span>
                  <ReceiptLink
                    url={expense.receipt.trim()}
                    className="font-semibold text-teal-700 hover:underline disabled:opacity-60 dark:text-teal-300"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setExpense((prev) => ({ ...prev, receipt: '' }))
                      setReceiptFileName('')
                      setReceiptError('')
                      setReceiptSummary('')
                      clearReceiptFieldError()
                    }}
                    className="text-[11px] text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400"
                  >
                    Retirer
                  </button>
                </div>
                {isImageReceipt(expense.receipt.trim(), receiptFileName) && (
                  <ReceiptImage
                    url={expense.receipt.trim()}
                    alt="Aperçu du justificatif"
                    className="h-16 w-auto border border-stone-200 bg-white object-contain p-0.5"
                  />
                )}
              </div>
            )}
            {receiptSummary && (
              <p className="mt-2 whitespace-pre-line rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                {receiptSummary}
              </p>
            )}
          </div>
          {categories.length > 0 && (
            <div className="sm:col-span-2 flex flex-wrap gap-1.5">
              {categories.map((c) => (
                <button
                  key={c}
                  onClick={() => setExpense({ ...expense, category: c })}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 transition hover:border-brand-400 dark:border-white/10 dark:text-slate-300"
                >
                  {c}
                </button>
              ))}
            </div>
          )}
          {expense.method === 'cash' && open === null && (
            <p className="sm:col-span-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
              Aucune caisse ouverte : une dépense payée en espèces demande une caisse ouverte (« Aucune caisse ouverte pour payer cette
              dépense en espèces »). Choisissez un autre mode.
            </p>
          )}
          {expenseMut.error && (
            <p className="sm:col-span-2 whitespace-pre-line text-xs font-semibold text-rose-600 dark:text-rose-400">{expenseMut.error}</p>
          )}
        </div>
      </Modal>

      <Modal
        open={target === 'close'}
        title={blind ? 'Clôture à l’aveugle' : 'Clôture de caisse'}
        width="max-w-xl"
        onClose={() => setTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              Annuler
            </Button>
            <Button
              variant={blind || gapPreview === 0 ? 'success' : 'danger'}
              onClick={submitClose}
              disabled={closeInvalid || busy}
            >
              {blind ? 'Clôturer la caisse' : gapPreview === 0 ? 'Clôturer sans écart' : 'Clôturer et journaliser l’écart'}
            </Button>
          </>
        }
      >
        {blind ? (
          <div className="space-y-4">
            <div className="rounded-2xl bg-slate-50 p-4 text-xs text-slate-600 dark:bg-white/5 dark:text-slate-300">
              <p className="font-bold text-slate-800 dark:text-slate-100">Comptez tout l’argent du tiroir, puis saisissez le total.</p>
              <p className="mt-1">
                Le fond attendu et l’écart ne s’affichent pas ici : ils sont calculés et contrôlés par le gérant à partir
                de votre comptage. La clôture est définitive ; remettez ensuite le tiroir et le total au gérant.
              </p>
            </div>
            <Field
              label="Total compté (physique)"
              required
              error={physicalInvalid ? 'Montant invalide (format Excel : 128500 ou 128,500.00).' : undefined}
            >
              <Input value={physical} onChange={(e) => setPhysical(e.target.value)} inputMode="decimal" className="text-xl font-bold" placeholder="Ex. 128500" />
            </Field>
            <Field label="Observation" hint="Facultatif : une remarque sur le comptage ou le tiroir, visible par le gérant.">
              <Input value={closingReason} onChange={(e) => setClosingReason(e.target.value)} placeholder="Ex. coupures de 10 000 en fin de journée" />
            </Field>
            {closeMut.error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{closeMut.error}</p>}
          </div>
        ) : report.loading ? (
          <Skeleton rows={4} />
        ) : report.error ? (
          <ErrorState message={report.error} onRetry={report.refetch} />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
                <p className="text-[11px] uppercase tracking-wide text-slate-400">Fond attendu</p>
                <p className="mt-1 text-xl font-extrabold text-slate-900 dark:text-white"><Money value={reportSession?.expected_fund} /></p>
                <p className="text-[11px] text-slate-500">
                  {plural(reportSession?.movements_count ?? 0, 'mouvement')} · ventes espèces <Money value={reportSession?.cash_sales ?? '0'} layout="inline" /> ·
                  dépenses <Money value={reportSession?.expenses_total ?? '0'} layout="inline" />
                </p>
              </div>
              <Field
                label="Total compté (physique)"
                required
                error={physicalInvalid ? 'Montant invalide (format Excel : 128500 ou 128,500.00).' : undefined}
              >
                <Input value={physical} onChange={(e) => setPhysical(e.target.value)} inputMode="decimal" className="text-xl font-bold" placeholder="Ex. 128500" />
              </Field>
            </div>

            <div
              className={cx(
                'rounded-2xl px-4 py-3 text-sm font-bold',
                physical.trim() === '' || physicalInvalid
                  ? 'bg-slate-100 text-slate-500 dark:bg-white/5'
                  : gapPreview === 0
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : gapPreview < 0
                      ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                      : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
              )}
            >
              {physical.trim() === ''
                ? 'Saisissez le comptage pour calculer l’écart.'
                : physicalInvalid
                  ? 'Montant invalide : utilisez le format Excel (128,500.00).'
                  : (
                      <>
                        Écart constaté : {gapPreview > 0 ? '+' : ''}
                        <Money value={gapPreview} layout="inline" /> — l’écart officiel est enregistré à la clôture.
                      </>
                    )}
            </div>

            <Field
              label="Motif de l’écart"
              required={gapPreview !== 0}
              error={gapPreview !== 0 && closingReason.trim() === '' ? 'Un motif est obligatoire dès que l’écart n’est pas nul.' : undefined}
              hint="Enregistré dans le journal d’audit (CASH_DISCREPANCY)."
            >
              <Input value={closingReason} onChange={(e) => setClosingReason(e.target.value)} placeholder="Ex. erreur de rendu de monnaie" />
            </Field>

            {report.data?.totals && report.data.totals.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-3">
                {report.data.totals.map((row) => (
                  <div key={row.kind} className="rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-white/10">
                    <p className="text-slate-500">{KIND_LABELS[row.kind] ?? row.kind}</p>
                    <p className="font-bold text-slate-800 dark:text-slate-100"><Money value={row.total} layout="inline" /></p>
                  </div>
                ))}
              </div>
            )}

            {closeMut.error && <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">{closeMut.error}</p>}
          </div>
        )}
      </Modal>

      {reportId !== null && target === null && (
        <InvoicePrintOverlay onClose={() => setReportId(null)} intro="Rapport de séance — la page s’imprime telle quelle.">
          {report.loading ? (
            <Skeleton rows={5} />
          ) : report.error ? (
            <ErrorState message={report.error} onRetry={report.refetch} />
          ) : reportSession ? (
            <div className="mx-auto w-full max-w-[560px] rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-800 print:max-w-none print:border-0 print:p-0">
              <p className="text-base font-bold uppercase tracking-tight text-slate-900">{branch.company_name}</p>
              <p className="text-xs text-slate-500">
                {reportSession.branch_name} · {reportSession.register_name} · {dateTimeLabel(reportSession.opened_at)}
                {reportSession.closed_at ? ` → ${dateTimeLabel(reportSession.closed_at)}` : ' · séance ouverte'}
              </p>
              <hr className="my-3 border-dashed border-slate-300" />
              {([
                ['Fond initial', <Money value={reportSession.opening_fund} layout="inline" />],
                ['Ventes espèces', <Money value={reportSession.cash_sales} layout="inline" />],
                ['Dépenses', <Money value={reportSession.expenses_total} layout="inline" />],
                ['Mouvements', String(reportSession.movements_count)],
                ['Fond attendu', <Money value={reportSession.expected_fund} layout="inline" />],
                ['Total compté', reportSession.physical_fund === null ? '—' : <Money value={reportSession.physical_fund} layout="inline" />],
                ['Écart enregistré', reportSession.difference === null ? '—' : <Money value={reportSession.difference} layout="inline" />],
                ['Motif de clôture', reportSession.closing_reason || '—'],
              ] as [string, ReactNode][]).map(([label, value]) => (
                <div key={label} className="flex justify-between py-0.5 text-xs">
                  <span className="text-slate-500">{label}</span>
                  <span className="font-semibold text-slate-800">{value}</span>
                </div>
              ))}
              {report.data?.totals && report.data.totals.length > 0 && (
                <>
                  <hr className="my-3 border-dashed border-slate-300" />
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Totaux par nature</p>
                  {report.data.totals.map((row) => (
                    <div key={row.kind} className="flex justify-between py-0.5 text-xs">
                      <span className="text-slate-500">{KIND_LABELS[row.kind] ?? row.kind}</span>
                      <span className="font-semibold text-slate-800"><Money value={row.total} layout="inline" /></span>
                    </div>
                  ))}
                </>
              )}
              {report.data?.expenses && report.data.expenses.length > 0 && (
                <>
                  <hr className="my-3 border-dashed border-slate-300" />
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Dépenses de la séance</p>
                  {report.data.expenses.map((e) => (
                    <div key={e.id} className="flex justify-between py-0.5 text-xs">
                      <span className="text-slate-500">{e.label}</span>
                      <span className="font-semibold text-rose-600">−<Money value={e.amount} layout="inline" /></span>
                    </div>
                  ))}
                </>
              )}
            <p className="mt-3 border-t border-slate-200 pt-3 text-[11px] text-slate-400">
              Séance ouverte par {reportSession.opened_by_name} — rapport établi par la caisse le{' '}
              {dateTimeLabel(new Date().toISOString())}.
            </p>
          </div>
        ) : (
          <Empty title="Rapport indisponible" hint="Aucun rapport pour cette séance sur cette branche." />
        )}
        </InvoicePrintOverlay>
      )}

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

function Kpi({ label, value, tone }: { label: string; value: ReactNode; tone: 'slate' | 'green' | 'rose' | 'brand' }) {
  const tones = {
    slate: 'text-slate-700 dark:text-slate-200',
    green: 'text-emerald-600',
    rose: 'text-rose-600',
    brand: 'text-brand-700 dark:text-brand-300',
  }
  return (
    <div className="rounded-2xl border border-slate-200 px-4 py-3 dark:border-white/10">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className={cx('mt-1 text-lg font-extrabold', tones[tone])}>{value}</p>
    </div>
  )
}
