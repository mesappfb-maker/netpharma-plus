import { useRef, useState } from 'react'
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
  Skeleton,
  icons,
} from '../components/ui'
import { useApp } from '../components/AppShell'
import { ApiError } from '../api/client'
import { stockCounts } from '../api/resources'
import type { StockCountLine } from '../api/types'
import { useAsync } from '../api/useAsync'
import { dateTimeLabel, num, parseDecimalInput, plural, qty } from '../lib/format'

const STATUS_TONE: Record<string, 'amber' | 'green' | 'slate'> = {
  draft: 'amber',
  validated: 'green',
  cancelled: 'slate',
}

const errorText = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : cause instanceof Error ? cause.message : 'Opération impossible.'

/**
 * Inventaire tournant mobile : le caissier ou le magasinier crée une session, scanne ou saisit
 * les codes-barres / SKU des rayons et enregistre les quantités réellement comptées, sans fermer
 * la boutique. Le stock théorique et l'écart restent masqués tant que le compte n'a pas
 * `stock.quantity` ; la validation définitive (écarts en gains/pertes) exige `stock.validate`.
 */
export default function StockCounts() {
  const { branch, can } = useApp()
  const canRead = can('stock.count', 'stock.quantity')
  const canCount = can('stock.count')
  const canValidate = can('stock.validate')

  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [createOpen, setCreateOpen] = useState(false)
  const [newNote, setNewNote] = useState('')

  const [code, setCode] = useState('')
  const [counted, setCounted] = useState('1')
  const codeRef = useRef<HTMLInputElement>(null)

  const [confirmValidate, setConfirmValidate] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [lineToRemove, setLineToRemove] = useState<StockCountLine | null>(null)

  const branchId = branch?.id
  const sessionsView = useAsync(
    () => stockCounts.list({ branch: branchId, ordering: '-created_at' }),
    [branchId, tick],
    canRead && Boolean(branchId),
  )
  const detailView = useAsync(
    () => (selectedId ? stockCounts.get(selectedId) : Promise.resolve(null)),
    [selectedId, tick],
    Boolean(selectedId),
  )
  const sessions = sessionsView.data ?? []
  const session = detailView.data && detailView.data.id === selectedId ? detailView.data : null

  function openSession(id: number) {
    setSelectedId(id)
    setError('')
    setNotice('')
    setCode('')
    setCounted('1')
  }

  function backToList() {
    setSelectedId(null)
    setError('')
    setNotice('')
  }

  async function createSession() {
    if (!branchId) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const created = await stockCounts.create({ branch: branchId, note: newNote.trim() })
      setCreateOpen(false)
      setNewNote('')
      setSelectedId(created.id)
      setTick((value) => value + 1)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function addLine() {
    if (!session) return
    if (!code.trim()) {
      setError('Scannez ou saisissez un code-barres ou un SKU.')
      return
    }
    const canonical = parseDecimalInput(counted.trim(), 3)
    if (canonical === null || Number(canonical) < 0) {
      setError('Quantité comptée invalide : format Excel, 3 décimales max, ex. 12 ou 0.500.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const line = await stockCounts.addLine(session.id, {
        barcode: code.trim(),
        counted_quantity: canonical,
      })
      setCode('')
      setCounted('1')
      setNotice(`Comptage enregistré : ${line.product_name} (${qty(num(line.counted_quantity))}).`)
      setTick((value) => value + 1)
      codeRef.current?.focus()
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function removeLine(line: StockCountLine) {
    if (!session) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await stockCounts.removeLine(session.id, line.variant)
      setNotice('Comptage retiré de l’inventaire.')
      setTick((value) => value + 1)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function validateSession() {
    if (!session) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await stockCounts.validate(session.id)
      setNotice('Inventaire validé : les écarts ont été enregistrés en stock et inscrits au journal d’audit.')
      setTick((value) => value + 1)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  async function cancelSession() {
    if (!session) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await stockCounts.cancel(session.id)
      setNotice('Inventaire abandonné : aucun mouvement de stock n’a été créé.')
      setTick((value) => value + 1)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!canRead) {
    return (
      <Card>
        <Empty
          title="Inventaire réservé"
          hint="Le comptage demande la permission « stock.count » ou la lecture des quantités « stock.quantity »."
        />
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      {!selectedId && (
        <Card
          title="Inventaire tournant"
          subtitle={`${branch?.name ?? 'Branche'} — comptez les rayons sans fermer la boutique ; les écarts ne sont appliqués qu’à la validation.`}
          action={
            canCount ? (
              <Button
                onClick={() => {
                  setCreateOpen(true)
                  setNewNote('')
                  setError('')
                }}
                icon={<Icon path={icons.plus} className="h-4 w-4" />}
              >
                Nouvel inventaire
              </Button>
            ) : undefined
          }
        >
          {error && (
            <p className="mx-5 mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </p>
          )}
          {sessionsView.error ? (
            <ErrorState message={sessionsView.error} onRetry={sessionsView.refetch} />
          ) : sessionsView.loading && sessions.length === 0 ? (
            <Skeleton rows={4} />
          ) : sessions.length === 0 ? (
            <Empty
              title="Aucun inventaire pour cette branche"
              hint="Créez un inventaire pour commencer à compter les produits des rayons."
              action={
                canCount ? (
                  <Button
                    onClick={() => {
                      setCreateOpen(true)
                      setNewNote('')
                      setError('')
                    }}
                    icon={<Icon path={icons.plus} className="h-4 w-4" />}
                  >
                    Nouvel inventaire
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-white/5">
              {sessions.map((row) => (
                <button
                  key={row.id}
                  onClick={() => openSession(row.id)}
                  className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-slate-50 dark:hover:bg-white/5"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-800 dark:text-slate-100">
                        {row.number}
                      </span>
                      <Badge tone={STATUS_TONE[row.status] ?? 'slate'}>{row.status_label}</Badge>
                    </div>
                    <p className="mt-1 truncate text-xs text-slate-500">
                      {row.note || 'Sans note'} · {plural(row.line_count, 'produit compté', 'produits comptés')}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {dateTimeLabel(row.created_at)} · {row.created_by_name || '—'}
                    </p>
                  </div>
                  <Icon path={icons.chevron} className="h-4 w-4 shrink-0 text-slate-400" />
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      {selectedId && (
        <>
          <Button variant="ghost" size="sm" onClick={backToList}>
            ← Retour aux inventaires
          </Button>

          {error && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </p>
          )}
          {notice && (
            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
              {notice}
            </p>
          )}

          {detailView.error ? (
            <Card>
              <ErrorState message={detailView.error} onRetry={detailView.refetch} />
            </Card>
          ) : !session ? (
            <Card>
              <Skeleton rows={6} />
            </Card>
          ) : (
            <Card
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{session.number}</span>
                  <Badge tone={STATUS_TONE[session.status] ?? 'slate'}>{session.status_label}</Badge>
                </span>
              }
              subtitle={
                <span>
                  {session.note || 'Sans note'} · ouvert par {session.created_by_name || '—'} le{' '}
                  {dateTimeLabel(session.created_at)}
                  {session.validated_at && (
                    <>
                      {' '}
                      · validé par {session.validated_by_name || '—'} le {dateTimeLabel(session.validated_at)}
                    </>
                  )}
                </span>
              }
            >
              {session.status === 'draft' && canCount && (
                <div className="space-y-2 px-5 py-4">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px_auto] sm:items-end">
                    <Field label="Code-barres ou SKU" required>
                      <Input
                        ref={codeRef}
                        autoFocus
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder="Scanner ou saisir le code"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !busy) void addLine()
                        }}
                        data-enter-ignore
                      />
                    </Field>
                    <Field label="Quantité comptée" required>
                      <Input
                        inputMode="decimal"
                        value={counted}
                        onChange={(e) => setCounted(e.target.value)}
                        placeholder="1"
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !busy) void addLine()
                        }}
                        data-enter-ignore
                      />
                    </Field>
                    <Button
                      onClick={() => void addLine()}
                      disabled={busy || !code.trim() || !counted.trim()}
                      icon={<Icon path={icons.check} className="h-4 w-4" />}
                    >
                      {busy ? 'Enregistrement…' : 'Compter'}
                    </Button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Scannez ou saisissez le code-barres / SKU, indiquez la quantité réellement comptée puis validez.
                    Un nouveau comptage du même produit remplace le précédent. La boutique peut continuer à vendre
                    pendant le comptage.
                  </p>
                </div>
              )}

              <div className="border-t border-slate-100 dark:border-white/5">
                <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                  <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Produits comptés ({session.lines.length})
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {session.lines.some((line) => line.system_quantity !== null)
                      ? 'Stock théorique et écart affichés'
                      : 'Comptage à l’aveugle : stock théorique masqué'}
                  </p>
                </div>
                {session.lines.length === 0 ? (
                  <Empty
                    title="Aucun produit compté"
                    hint="Ajoutez un premier comptage avec un code-barres ou un SKU."
                  />
                ) : (
                  <ul className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-white/5 dark:border-white/5">
                    {session.lines.map((line) => {
                      const variance = line.variance === null ? null : num(line.variance)
                      const label =
                        line.variant_name && line.variant_name !== line.product_name
                          ? `${line.product_name} · ${line.variant_name}`
                          : line.product_name
                      return (
                        <li key={line.id} className="flex items-start justify-between gap-3 px-5 py-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">
                              {label}
                            </p>
                            <p className="font-mono text-[11px] text-slate-400">
                              {line.sku}
                              {line.barcode ? ` · ${line.barcode}` : ''}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-slate-700 dark:text-slate-200">
                                Compté : {qty(num(line.counted_quantity))}
                              </span>
                              {line.system_quantity !== null && (
                                <span className="text-slate-500">
                                  Théorique : {qty(num(line.system_quantity))}
                                </span>
                              )}
                              {variance !== null && (
                                <Badge tone={variance === 0 ? 'slate' : variance > 0 ? 'green' : 'red'}>
                                  Écart : {variance > 0 ? '+' : ''}
                                  {qty(variance)}
                                </Badge>
                              )}
                            </div>
                            <p className="mt-1 text-[11px] text-slate-400">
                              {line.counted_by_name || '—'} · {dateTimeLabel(line.counted_at)}
                            </p>
                          </div>
                          {session.status === 'draft' && canCount && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setLineToRemove(line)}
                              disabled={busy}
                              title="Retirer ce comptage"
                              aria-label={`Retirer le comptage de ${label}`}
                              icon={<Icon path={icons.trash} className="h-4 w-4" />}
                            />
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>

              {session.status === 'draft' && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-4 dark:border-white/5">
                  <div>
                    {canCount && (
                      <Button
                        variant="secondary"
                        onClick={() => setConfirmCancel(true)}
                        disabled={busy}
                      >
                        Abandonner l’inventaire
                      </Button>
                    )}
                    {!canValidate && (
                      <p className="mt-1 text-[11px] text-slate-500">
                        La validation définitive est réservée à un compte autorisé (stock.validate).
                      </p>
                    )}
                  </div>
                  {canValidate && (
                    <Button
                      onClick={() => setConfirmValidate(true)}
                      disabled={busy || session.lines.length === 0}
                      icon={<Icon path={icons.check} className="h-4 w-4" />}
                    >
                      Valider l’inventaire
                    </Button>
                  )}
                </div>
              )}
              {session.status === 'validated' && (
                <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-white/5">
                  Inventaire validé : les écarts entre le stock théorique et les quantités comptées ont été
                  enregistrés en mouvements de stock.
                </p>
              )}
              {session.status === 'cancelled' && (
                <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500 dark:border-white/5">
                  Inventaire abandonné : aucune quantité de stock n’a été modifiée.
                </p>
              )}
            </Card>
          )}
        </>
      )}

      <Modal
        open={createOpen}
        title="Nouvel inventaire"
        subtitle="Rayon ou zone à compter — la boutique reste ouverte."
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Annuler
            </Button>
            <Button onClick={() => void createSession()} disabled={busy}>
              {busy ? 'Création…' : 'Créer l’inventaire'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Note (facultatif)" hint="Ex. Rayon A – Étagère du haut">
            <Input
              autoFocus
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              maxLength={255}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !busy) void createSession()
              }}
            />
          </Field>
          {error && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {error}
            </p>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmValidate && Boolean(session)}
        title="Valider définitivement l’inventaire ?"
        message={`Le stock réel deviendra la quantité comptée pour ${plural(
          session?.lines.length ?? 0,
          'produit',
          'produits',
        )}. Les écarts seront enregistrés en gains ou pertes d’inventaire et inscrits au journal d’audit.`}
        confirmLabel="Valider définitivement"
        onCancel={() => setConfirmValidate(false)}
        onConfirm={() => {
          setConfirmValidate(false)
          void validateSession()
        }}
      />

      <ConfirmDialog
        open={confirmCancel && Boolean(session)}
        title="Abandonner cet inventaire ?"
        message="Les quantités déjà comptées restent dans l’historique, mais aucune modification de stock ne sera appliquée."
        confirmLabel="Abandonner"
        danger
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() => {
          setConfirmCancel(false)
          void cancelSession()
        }}
      />

      <ConfirmDialog
        open={Boolean(lineToRemove)}
        title="Retirer ce comptage ?"
        message={`Le comptage de ${lineToRemove?.product_name ?? 'ce produit'} sera retiré de cet inventaire.`}
        confirmLabel="Retirer"
        danger
        onCancel={() => setLineToRemove(null)}
        onConfirm={() => {
          const line = lineToRemove
          setLineToRemove(null)
          if (line) void removeLine(line)
        }}
      />
    </div>
  )
}
