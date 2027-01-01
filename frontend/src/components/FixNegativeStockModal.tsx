import { useState } from 'react'
import { ApiError } from '../api/client'
import { stock } from '../api/resources'
import type { ReportStockNegative } from '../api/types'
import { parseDecimalInput, qtyOf } from '../lib/format'
import { Button, Field, Input, Modal } from './ui'

/** Correction directe d'un stock négatif depuis l'alerte du rapport : comptage physique (fixer). */
export function FixNegativeStockModal({
  item,
  onClose,
  onDone,
}: {
  item: ReportStockNegative
  onClose: () => void
  onDone: () => void
}) {
  const [quantity, setQuantity] = useState('0')
  const [reason, setReason] = useState('Correction stock négatif')
  const [localError, setLocalError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (busy) return
    const canonical = parseDecimalInput(quantity.trim(), 3)
    if (canonical === null || Number(canonical) < 0) {
      setLocalError('Saisissez une quantité physique valide, positive ou nulle (ex. 0 ou 2).')
      return
    }
    if (reason.trim().length < 2) {
      setLocalError('Indiquez un motif de correction.')
      return
    }
    setBusy(true)
    setLocalError('')
    try {
      await stock.adjust({
        variant: item.variant,
        branch: item.branche_id,
        mode: 'set',
        quantity: canonical,
        reason: reason.trim(),
      })
      onDone()
    } catch (cause) {
      setLocalError(
        cause instanceof ApiError ? cause.details?.[0]?.message || cause.message : 'Correction impossible.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title="Corriger le stock négatif"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button variant="success" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Correction…' : 'Corriger le stock'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="rounded-xl bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:bg-rose-500/10 dark:text-rose-200">
          <p className="font-bold">
            {item.sku} · {item.nom}
            {item.variante ? ` · ${item.variante}` : ''}
          </p>
          <p className="mt-1">
            {item.branche} — stock actuel : <strong>{qtyOf(item.quantite)}</strong> · valeur au coût{' '}
            <strong>{item.valeur_cout} FC</strong>
          </p>
        </div>
        <Field
          label="Quantité physique comptée (fixer le stock)"
          required
          hint="Le stock sera fixé exactement à cette quantité. 0 remet le stock à zéro."
        >
          <Input
            value={quantity}
            onChange={(e) => {
              setQuantity(e.target.value)
              setLocalError('')
            }}
            inputMode="decimal"
            autoFocus
          />
        </Field>
        <Field label="Motif" required hint="Conservé dans le journal d'audit.">
          <Input
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              setLocalError('')
            }}
            maxLength={200}
          />
        </Field>
        {localError && (
          <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {localError}
          </p>
        )}
      </div>
    </Modal>
  )
}
