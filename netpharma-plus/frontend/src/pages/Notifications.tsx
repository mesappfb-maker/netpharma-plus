/**
 * Notifications internes : le gérant publie un message à l'équipe (toutes branches ou branche
 * active, avec niveau et date d'expiration facultative), chacun marque ses lectures. La cloche de
 * l'en-tête et cet écran partagent le même flux via le bus de notifications.
 */
import { useEffect, useState } from 'react'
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
} from '../components/ui'
import type { Column } from '../components/ui'
import { useApp } from '../components/AppShell'
import { apiFailure } from '../api/client'
import { notifications } from '../api/resources'
import { session } from '../api/session'
import type { NotificationInput, NotificationItem, NotificationLevel } from '../api/types'
import { useAsync, useMutation } from '../api/useAsync'
import { dateTimeLabel } from '../lib/format'
import { emitNotificationsChanged, onNotificationsChanged } from '../lib/notificationsBus'

const LEVEL_OPTIONS: { value: NotificationLevel; label: string }[] = [
  { value: 'info', label: 'Information' },
  { value: 'success', label: 'Bonne nouvelle' },
  { value: 'warning', label: 'Avertissement' },
]

const LEVEL_TONE: Record<NotificationLevel, 'blue' | 'green' | 'amber'> = {
  info: 'blue',
  success: 'green',
  warning: 'amber',
}

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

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

export default function Notifications() {
  const { branch, can } = useApp()
  const canManage = can('notification.manage')
  const [tick, setTick] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const view = useAsync(
    () => notifications.list(canManage ? { all: '1' } : {}),
    [branch?.id, canManage, tick],
    session.isAuthenticated,
  )
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<NotificationItem | null>(null)
  const [deleting, setDeleting] = useState<NotificationItem | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(
    () =>
      onNotificationsChanged(() => {
        setNow(Date.now())
        setTick((value) => value + 1)
      }),
    [],
  )

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const readM = useMutation(async (row: NotificationItem) => {
    try {
      await notifications.read(row.id)
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })
  const readAllM = useMutation<void>(async () => {
    try {
      await notifications.readAll()
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })
  const toggleM = useMutation(async (row: NotificationItem) => {
    try {
      await notifications.update(row.id, { is_active: !row.is_active })
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })
  const deleteM = useMutation(async (row: NotificationItem) => {
    try {
      await notifications.remove(row.id)
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })

  const rows = view.data ?? []
  const unread = rows.filter((row) => !row.is_read).length

  function openCreate() {
    setEditing(null)
    setFormOpen(true)
    setNotice('')
  }

  function openEdit(row: NotificationItem) {
    setEditing(row)
    setFormOpen(true)
    setNotice('')
  }

  async function markRead(row: NotificationItem) {
    const ok = await readM.run(row)
    if (!ok) return
    setNotice('')
    emitNotificationsChanged()
    view.refetch()
  }

  async function markAllRead() {
    const ok = await readAllM.run()
    if (!ok) return
    setNotice('Toutes les notifications sont marquées comme lues.')
    emitNotificationsChanged()
    view.refetch()
  }

  async function toggle(row: NotificationItem) {
    setNotice('')
    const ok = await toggleM.run(row)
    if (!ok) return
    setNotice(row.is_active ? `Notification « ${row.title} » désactivée.` : `Notification « ${row.title} » réactivée.`)
    emitNotificationsChanged()
    view.refetch()
  }

  async function confirmDelete() {
    if (!deleting) return
    setNotice('')
    const ok = await deleteM.run(deleting)
    if (!ok) return
    setNotice(`Notification « ${deleting.title} » supprimée.`)
    setDeleting(null)
    emitNotificationsChanged()
    view.refetch()
  }

  const columns: Column<NotificationItem>[] = [
    {
      key: 'title',
      label: 'Notification',
      cell: (n) => (
        <div className="max-w-xl">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold text-slate-800 dark:text-slate-100">{n.title}</p>
            {!n.is_read && <Badge tone="amber">Non lue</Badge>}
          </div>
          {n.message && <p className="mt-0.5 whitespace-pre-line text-xs text-slate-600 dark:text-slate-300">{n.message}</p>}
          <p className="mt-1 text-[11px] text-slate-500">
            {dateTimeLabel(n.created_at)}
            {n.author_name ? ` · ${n.author_name}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'level',
      label: 'Niveau',
      cell: (n) => <Badge tone={LEVEL_TONE[n.level] ?? 'blue'}>{n.level_label || n.level}</Badge>,
    },
    {
      key: 'scope',
      label: 'Cible',
      cell: (n) => <span className="text-xs">{n.branch_name || 'Toutes les branches'}</span>,
    },
    {
      key: 'expiry',
      label: 'Expire',
      cell: (n) => {
        if (!n.expires_at) return <span className="text-xs text-slate-500">Sans limite</span>
        const expired = Date.parse(n.expires_at) <= now
        return (
          <div>
            <p className="text-xs">{dateTimeLabel(n.expires_at)}</p>
            {expired && <Badge tone="slate">Expirée</Badge>}
          </div>
        )
      },
    },
    {
      key: 'status',
      label: 'Statut',
      cell: (n) => {
        if (!n.is_active) return <Badge tone="slate">Inactive</Badge>
        if (n.expires_at && Date.parse(n.expires_at) <= now) return <Badge tone="slate">Expirée</Badge>
        return n.is_read ? <Badge tone="green">Lue</Badge> : <Badge tone="amber">À lire</Badge>
      },
    },
  ]

  columns.push({
    key: 'actions',
    label: '',
    align: 'right',
    cell: (n) => (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {!n.is_read && (
          <Button size="sm" variant="outline" disabled={readM.pending} onClick={() => void markRead(n)}>
            Marquer lue
          </Button>
        )}
        {canManage && (
          <>
            <Button size="sm" variant="outline" onClick={() => openEdit(n)}>
              Modifier
            </Button>
            <Button size="sm" variant="secondary" disabled={toggleM.pending} onClick={() => void toggle(n)}>
              {n.is_active ? 'Désactiver' : 'Activer'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDeleting(n)}>
              <span className="text-rose-600 dark:text-rose-300">Supprimer</span>
            </Button>
          </>
        )}
      </div>
    ),
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-extrabold text-slate-800 dark:text-slate-100">Notifications</h1>
          <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-slate-500">
            Messages internes à l’équipe : consignes, annonces, rappels. Une notification sans branche
            s’adresse à toutes les branches ; chacune marque ses propres lectures.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {unread > 0 && (
            <Button variant="secondary" disabled={readAllM.pending} onClick={() => void markAllRead()}>
              Tout marquer comme lu ({unread})
            </Button>
          )}
          {canManage && <Button onClick={openCreate}>Nouvelle notification</Button>}
        </div>
      </div>

      {notice && (
        <p className="rounded-xl bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">
          {notice}
        </p>
      )}
      {(readM.error || readAllM.error || toggleM.error || deleteM.error) && (
        <p className="whitespace-pre-line rounded-xl bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
          {readM.error || readAllM.error || toggleM.error || deleteM.error}
        </p>
      )}

      <Card
        title={canManage ? 'Toutes les notifications' : 'Notifications en cours'}
        subtitle={unread > 0 ? `${unread} non lue${unread > 1 ? 's' : ''}` : 'Tout est lu'}
      >
        {view.loading && !view.data ? (
          <Skeleton rows={5} />
        ) : view.error && !view.data ? (
          <ErrorState message={view.error} onRetry={view.refetch} />
        ) : rows.length ? (
          <Table columns={columns} rows={rows} rowKey={(row) => row.id} />
        ) : (
          <Empty
            title="Aucune notification"
            hint={
              canManage
                ? 'Publiez une consigne ou une annonce : elle apparaîtra dans la cloche de l’équipe.'
                : 'Le gérant n’a encore rien publié.'
            }
          />
        )}
      </Card>

      <NotificationFormModal
        key={`${editing?.id ?? 'new'}-${formOpen ? 'open' : 'closed'}`}
        open={formOpen}
        notification={editing}
        branchId={branch?.id ?? null}
        branchName={branch?.name ?? ''}
        onClose={() => setFormOpen(false)}
        onSaved={(message) => {
          setFormOpen(false)
          setNotice(message)
          emitNotificationsChanged()
          view.refetch()
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        title="Supprimer la notification"
        message={`Supprimer « ${deleting?.title ?? ''} » ? Elle disparaîtra de la cloche de toute l’équipe.`}
        confirmLabel="Supprimer"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
  )
}

function NotificationFormModal({
  open,
  notification,
  branchId,
  branchName,
  onClose,
  onSaved,
}: {
  open: boolean
  notification: NotificationItem | null
  branchId: number | null
  branchName: string
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const editing = notification !== null
  const [title, setTitle] = useState(notification?.title ?? '')
  const [message, setMessage] = useState(notification?.message ?? '')
  const [level, setLevel] = useState<NotificationLevel>(notification?.level ?? 'info')
  const [allBranches, setAllBranches] = useState(notification ? notification.branch === null : false)
  const [expiresAt, setExpiresAt] = useState(toLocalInput(notification?.expires_at ?? null))
  const [isActive, setIsActive] = useState(notification?.is_active ?? true)

  const [nowMs, setNowMs] = useState(() => Date.now())
  const expiresOk = !expiresAt || new Date(expiresAt).getTime() > nowMs
  const canSubmit = title.trim().length > 0 && expiresOk

  const saveM = useMutation<void>(async () => {
    const payload: NotificationInput = {
      title: title.trim(),
      message: message.trim(),
      level,
      branch: allBranches ? null : branchId,
      expires_at: fromLocalInput(expiresAt),
      is_active: isActive,
    }
    try {
      if (notification) await notifications.update(notification.id, payload)
      else await notifications.create(payload)
    } catch (cause) {
      throw new Error(apiFailure(cause))
    }
  })

  async function submit() {
    if (!canSubmit) return
    const ok = await saveM.run()
    if (ok) onSaved(editing ? `Notification « ${title.trim()} » modifiée.` : `Notification « ${title.trim()} » publiée.`)
  }

  return (
    <Modal
      open={open}
      title={editing ? 'Modifier la notification' : 'Nouvelle notification'}
      subtitle="Elle apparaît immédiatement dans la cloche des comptes concernés."
      width="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={!canSubmit || saveM.pending} onClick={() => void submit()}>
            {saveM.pending ? 'Enregistrement…' : editing ? 'Enregistrer' : 'Publier'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {saveM.error && (
          <p className="whitespace-pre-line rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800 dark:bg-rose-500/15 dark:text-rose-200">
            {saveM.error}
          </p>
        )}
        <Field label="Titre" required>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            placeholder="Ex. Fermeture exceptionnelle samedi"
          />
        </Field>
        <Field label="Message" hint="Facultatif : le détail de la consigne.">
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={4}
            placeholder="Précisez l’heure, la raison ou la consigne à appliquer."
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-600/20 dark:border-white/12 dark:bg-white/5 dark:text-slate-100"
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Niveau">
            <Select value={level} onChange={(e) => setLevel(e.target.value as NotificationLevel)}>
              {LEVEL_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Destinataires">
            <Select value={allBranches ? 'all' : 'branch'} onChange={(e) => setAllBranches(e.target.value === 'all')}>
              <option value="branch">Branche active{branchName ? ` (${branchName})` : ''}</option>
              <option value="all">Toutes les branches</option>
            </Select>
          </Field>
        </div>
        <Field
          label="Date d’expiration"
          error={expiresAt && !expiresOk ? 'L’expiration doit être dans le futur.' : undefined}
          hint="Facultatif : la notification disparaît d’elle-même à cette date."
        >
          <Input
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => {
              setExpiresAt(e.target.value)
              setNowMs(Date.now())
            }}
          />
        </Field>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Publiée</p>
            <p className="text-[11px] text-slate-500">Désactivez pour la retirer sans la supprimer.</p>
          </div>
          <Toggle checked={isActive} onChange={setIsActive} />
        </div>
      </div>
    </Modal>
  )
}
