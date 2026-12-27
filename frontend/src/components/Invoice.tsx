import { createPortal } from 'react-dom'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { moneyOf, num, qtyOf } from '../lib/format'
import { mediaUrl } from '../lib/media'
import { Button, Icon, Select, icons } from './ui'
import { CompanyIdentity } from './CompanyIdentity'
import type { InvoicePayload } from '../api/types'

export type { InvoicePayload }

export type PrintFormat = 'a4' | 'ticket58' | 'ticket80'

const PRINT_FORMAT_KEY = 'netpharma.print_format'

const PRINT_FORMATS: Record<PrintFormat, { label: string; page: string; margin: string; width?: string }> = {
  a4: { label: 'Facture A4', page: 'A4', margin: '12mm' },
  ticket58: { label: 'Ticket 58 mm', page: '58mm 200mm', margin: '3mm', width: '58mm' },
  ticket80: { label: 'Ticket 80 mm', page: '80mm 200mm', margin: '4mm', width: '80mm' },
}

/**
 * Chromium ignore `@page { size: 58mm auto }` et retombe sur du Letter. La hauteur du
 * rouleau est donc mesurée sur le ticket rendu, puis injectée en millimètres : le PDF et
 * l'aperçu ont la bonne largeur et ne fabriquent pas de page blanche en fin de ticket.
 */
const PX_TO_MM = 25.4 / 96
const TICKET_HEIGHT_FALLBACK_MM = 200
const TICKET_HEIGHT_MIN_MM = 80
const TICKET_HEIGHT_SAFETY_MM = 10

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Espèces',
  card: 'Carte bancaire',
  mobile_money: 'Mobile Money',
  bank: 'Virement / chèque',
  credit: 'Crédit client',
}

const STATUS_LABELS: Record<string, string> = {
  completed: 'Payée',
  partially_returned: 'Partiellement retournée',
  returned: 'Retournée',
  voided: 'Annulée',
}

function InvoiceLines({ payload }: { payload: InvoicePayload }) {
  const showTax = payload.tax_enabled !== false
  return (
    <table className="no-list-zoom w-full border-collapse text-[11px]">
      <thead>
        <tr className="border-b border-slate-900 text-left">
          <th className="pb-2 pr-2 text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">Désignation</th>
          <th className="px-2 pb-2 text-right text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">Qté</th>
          <th className="px-2 pb-2 text-right text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">P.U.</th>
          <th className="px-2 pb-2 text-right text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">Remise</th>
          {showTax && (
            <th className="px-2 pb-2 text-right text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">TVA</th>
          )}
          <th className="pb-2 pl-2 text-right text-[9px] font-semibold uppercase tracking-[0.1em] text-slate-500">Montant</th>
        </tr>
      </thead>
      <tbody>
        {payload.lines.map((line, index) => (
          <tr key={index} className="border-b border-slate-100 align-top">
            <td className="py-2.5 pr-2">
              <p className="font-medium text-slate-900">{line.name}</p>
              <p className="font-mono text-[9px] text-slate-400">{line.sku}</p>
            </td>
            <td className="px-2 py-2.5 text-right font-mono">{qtyOf(line.quantity)}</td>
            <td className="px-2 py-2.5 text-right font-mono">{moneyOf(line.unit_price)}</td>
            <td className="px-2 py-2.5 text-right font-mono text-slate-500">{num(line.discount) ? `-${moneyOf(line.discount)}` : '—'}</td>
            {showTax && (
              <td className="px-2 py-2.5 text-right font-mono text-slate-500">{num(line.tax_rate) ? `${num(line.tax_rate)} %` : '0 %'}</td>
            )}
            <td className="py-2.5 pl-2 text-right font-mono font-medium">{moneyOf(line.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function TotalRow({ label, value, strong = false }: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-6 ${strong ? 'text-sm font-semibold text-slate-900' : 'text-[11px] text-slate-500'}`}>
      <span>{label}</span>
      <span className={`font-mono ${strong ? 'font-semibold' : 'font-medium text-slate-700'}`}>{value}</span>
    </div>
  )
}

/** Facture / reçu complet, imprimable — jamais tronqué : les montants viennent tous du serveur. */
export function InvoiceDocument({ payload }: { payload: InvoicePayload }) {
  const symbol = payload.currency_symbol || payload.currency || 'FC'
  const showTax = payload.tax_enabled !== false
  const statusLabel = STATUS_LABELS[payload.status] ?? payload.status
  const place = [payload.branch_address, payload.branch_city].filter(Boolean).join(', ')
  const headOffice = [payload.company_address, payload.company_city].filter(Boolean).join(', ')

  return (
    <div className="mx-auto w-full max-w-[760px] bg-white px-10 py-9 text-slate-800 print:max-w-none print:p-0">
      <div className="flex items-start justify-between gap-8">
        <CompanyIdentity
          company={payload.company}
          legalName={payload.company_legal_name}
          addressLine={headOffice}
          contactLine={[payload.company_phone && `Tél. ${payload.company_phone}`, payload.company_email].filter(Boolean).join(' · ')}
          taxId={payload.company_tax_id}
          logo={payload.company_logo}
        />
        <div className="shrink-0 text-right">
          <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-slate-400">Facture</p>
          <p className="mt-1 font-mono text-[15px] font-semibold text-slate-900">{payload.number}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            {new Date(payload.date).toLocaleString('fr-FR', {
              day: '2-digit',
              month: 'long',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              timeZone: payload.timezone ?? undefined,
            })}
          </p>
          <p className={`mt-2 inline-block border px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] ${
            payload.status === 'completed'
              ? 'border-emerald-600/40 text-emerald-700'
              : 'border-rose-600/40 text-rose-700'
          }`}>
            {statusLabel}
          </p>
        </div>
      </div>

      <div className="mt-6 border-t-2 border-brand-800" />

      <div className="mt-5 grid grid-cols-3 gap-8 text-[11px] leading-5">
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Établissement</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">{payload.branch}</p>
          {payload.branch_code && <p className="text-slate-500">Code {payload.branch_code}</p>}
          {place && <p className="text-slate-500">{place}</p>}
          {payload.branch_phone && <p className="text-slate-500">Tél. {payload.branch_phone}</p>}
        </div>
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Client</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">{payload.customer || 'Client de passage'}</p>
        </div>
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Servi par</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">{payload.cashier || '—'}</p>
        </div>
      </div>

      <div className="mt-6">
        <InvoiceLines payload={payload} />
      </div>

      <div className="mt-6 flex justify-end">
        <div className="w-full max-w-[300px] space-y-1.5">
          <TotalRow label="Sous-total" value={moneyOf(payload.subtotal)} />
          {num(payload.discount_total) > 0 && <TotalRow label="Remises" value={`-${moneyOf(payload.discount_total)}`} />}
          {payload.discount_approval && (
            <p className="text-right text-[9px] italic text-slate-400">
              remise approuvée par {payload.discount_approval.approver} ({num(payload.discount_approval.percent)} %)
            </p>
          )}
          {num(payload.loyalty_discount) > 0 && (
            <TotalRow label={`Fidélité${payload.points_redeemed ? ` (${payload.points_redeemed} pts)` : ''}`} value={`-${moneyOf(payload.loyalty_discount)}`} />
          )}
          {showTax && payload.total_without_tax !== undefined && (
            <TotalRow label="Hors taxe" value={moneyOf(payload.total_without_tax)} />
          )}
          {showTax && <TotalRow label="TVA" value={moneyOf(payload.tax_total)} />}
          <div className="mt-1 flex items-baseline justify-between gap-6 border-t-2 border-slate-900 pt-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
              {showTax ? 'Total TTC' : 'Total'}
            </span>
            <span className="font-mono text-[16px] font-semibold text-slate-900">{moneyOf(payload.grand_total)}</span>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-8 border-t border-line pt-4 text-[11px]">
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Paiements</p>
          <div className="mt-1.5 space-y-1">
            {payload.payments.filter((payment) => payment.method !== 'credit').map((payment, index) => (
              <div key={index} className="flex items-center justify-between gap-4">
                <span className="text-slate-600">
                  {PAYMENT_LABELS[payment.method] ?? payment.method}
                  {payment.reference && <span className="text-slate-400"> · réf. {payment.reference}</span>}
                </span>
                <span className="font-mono font-medium">{moneyOf(payment.amount)}</span>
              </div>
            ))}
            {num(payload.change_total) > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-slate-600">Monnaie rendue</span>
                <span className="font-mono font-medium">{moneyOf(payload.change_total)}</span>
              </div>
            )}
            {num(payload.credit_amount) > 0 && (
              <div className="flex justify-between gap-4 font-semibold">
                <span>Dû par le client (crédit)</span>
                <span className="font-mono">{moneyOf(payload.credit_amount)}</span>
              </div>
            )}
            <div className="flex justify-between gap-4 border-t border-slate-200 pt-1 font-semibold">
              <span>Total payé</span>
              <span className="font-mono">{moneyOf(payload.paid_total)}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-col justify-between">
          <div>
            {payload.points_earned > 0 && (
              <p className="text-emerald-700">+{payload.points_earned} points de fidélité</p>
            )}
          </div>
          <p className="text-right text-[10px] leading-4 text-slate-400">
            {payload.company} · {payload.branch}
            <br />
            Montants en {symbol}
          </p>
        </div>
      </div>

      <div className="mt-6 border-t border-line pt-3 text-[10px] leading-4 text-slate-500">
        <p className="font-medium text-slate-600">{payload.receipt_footer || 'Merci de votre visite.'}</p>
        <p className="mt-1 text-slate-400">
          Document généré par {payload.company} — conservez cette facture pour tout échange ou retour.
        </p>
      </div>
    </div>
  )
}

/**
 * Ticket de caisse 58/80 mm : une colonne, pas de tableau à six colonnes.
 * Le rendu reste lisible sur un rouleau étroit, sans rogner les montants.
 */
function InvoiceTicket({ payload, width }: { payload: InvoicePayload; width: string }) {
  const symbol = payload.currency_symbol || payload.currency || 'FC'
  const showTax = payload.tax_enabled !== false
  const date = new Date(payload.date).toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: payload.timezone ?? undefined,
  })
  const place = [payload.branch_address, payload.branch_city].filter(Boolean).join(', ')

  return (
    <div className="ticket-sheet mx-auto bg-white p-3 text-slate-900" style={{ width }}>
      <div className="text-center leading-tight">
        {payload.company_logo ? (
          <img src={mediaUrl(payload.company_logo)} alt="" className="mx-auto mb-1 h-10 w-10 object-contain" />
        ) : null}
        <p className="text-sm font-black uppercase tracking-tight">{payload.company}</p>
        {payload.company_legal_name && <p className="text-[10px]">{payload.company_legal_name}</p>}
        <p className="text-[10px]">
          {payload.branch}
          {payload.branch_code ? ` · ${payload.branch_code}` : ''}
        </p>
        {place && <p className="text-[10px]">{place}</p>}
        {payload.branch_phone && <p className="text-[10px]">Tél. {payload.branch_phone}</p>}
        {payload.company_tax_id && <p className="text-[10px]">NIF / ICE / RCCM : {payload.company_tax_id}</p>}
      </div>

      <div className="my-2 border-y border-dashed border-slate-400 py-1 text-center text-[10px]">
        <p className="font-bold uppercase">Ticket {payload.number}</p>
        <p>{date}</p>
        <p>
          Caissier : {payload.cashier || '—'}
          {payload.customer && payload.customer !== 'Client de passage' ? ` · Client : ${payload.customer}` : ''}
        </p>
        <p className="font-semibold uppercase">{STATUS_LABELS[payload.status] ?? payload.status}</p>
      </div>

      <div className="space-y-1.5">
        {payload.lines.map((line, index) => (
          <div key={index} className="border-b border-dotted border-slate-300 pb-1">
            <p className="text-[11px] font-semibold leading-snug">{line.name}</p>
            <div className="flex items-baseline justify-between gap-2 text-[10px]">
              <span>
                {qtyOf(line.quantity)} × {moneyOf(line.unit_price)}
                {num(line.discount) ? ` (−${moneyOf(line.discount)})` : ''}
              </span>
              <span className="font-semibold tabular-nums">{moneyOf(line.total)}</span>
            </div>
            {showTax && num(line.tax_rate) > 0 && (
              <p className="text-right text-[9px] text-slate-500">TVA {num(line.tax_rate)} %</p>
            )}
          </div>
        ))}
      </div>

      <div className="mt-2 space-y-1 border-t border-dashed border-slate-400 pt-1.5 text-[11px]">
        <div className="flex justify-between gap-2">
          <span>Sous-total</span>
          <span className="tabular-nums">{moneyOf(payload.subtotal)}</span>
        </div>
        {num(payload.discount_total) > 0 && (
          <div className="flex justify-between gap-2">
            <span>Remises</span>
            <span className="tabular-nums">−{moneyOf(payload.discount_total)}</span>
          </div>
        )}
        {num(payload.loyalty_discount) > 0 && (
          <div className="flex justify-between gap-2">
            <span>Fidélité</span>
            <span className="tabular-nums">−{moneyOf(payload.loyalty_discount)}</span>
          </div>
        )}
        {showTax && (
          <div className="flex justify-between gap-2">
            <span>TVA</span>
            <span className="tabular-nums">{moneyOf(payload.tax_total)}</span>
          </div>
        )}
        <div className="flex justify-between gap-2 border-t border-slate-400 pt-1 text-sm font-black">
          <span>TOTAL</span>
          <span className="font-mono">{moneyOf(payload.grand_total)}</span>
        </div>
      </div>

      <div className="mt-2 space-y-0.5 text-[10px]">
        {payload.payments.filter((payment) => payment.method !== 'credit').map((payment, index) => {
          const foreign =
            payment.currency && payload.currency && payment.currency !== payload.currency && num(payment.amount_original ?? '0') > 0
          return (
            <div key={index} className="flex justify-between gap-2">
              <span>
                {PAYMENT_LABELS[payment.method] ?? payment.method}
                {foreign ? ` (${moneyOf(payment.amount_original ?? '0')} ${payment.currency})` : ''}
              </span>
              <span className="tabular-nums">{moneyOf(payment.amount)}</span>
            </div>
          )
        })}
        {num(payload.change_total) > 0 &&
          (() => {
            const foreignChange = payload.payments.find(
              (payment) =>
                payment.change_currency &&
                payload.currency &&
                payment.change_currency !== payload.currency &&
                num(payment.change_original ?? '0') > 0,
            )
            if (foreignChange) {
              return (
                <>
                  <div className="flex justify-between gap-2">
                    <span>Monnaie rendue ({foreignChange.change_currency})</span>
                    <span className="tabular-nums">{moneyOf(foreignChange.change_original ?? '0')}</span>
                  </div>
                  <div className="flex justify-between gap-2 text-slate-500">
                    <span>Soit</span>
                    <span className="tabular-nums">{moneyOf(payload.change_total)}</span>
                  </div>
                </>
              )
            }
            return (
              <div className="flex justify-between gap-2">
                <span>Monnaie rendue</span>
                <span className="tabular-nums">{moneyOf(payload.change_total)}</span>
              </div>
            )
          })()}
        {num(payload.credit_amount) > 0 && (
          <div className="flex justify-between gap-2 font-semibold">
            <span>Dû par le client</span>
            <span className="tabular-nums">{moneyOf(payload.credit_amount)}</span>
          </div>
        )}
      </div>

      {payload.points_earned > 0 && (
        <p className="mt-1 text-[10px] font-semibold">+{payload.points_earned} points de fidélité</p>
      )}

      {payload.verify_qr && (
        <div className="mt-2 border-t border-dashed border-slate-400 pt-2 text-center">
          <img src={payload.verify_qr} alt="QR de vérification du ticket" className="mx-auto h-28 w-28" />
          <p className="mt-0.5 text-[9px] font-semibold text-slate-700">Scanner pour vérifier l’authenticité</p>
          {payload.verify_url && (
            <p className="break-all text-[8px] text-slate-500">{payload.verify_url}</p>
          )}
        </div>
      )}

      <div className="mt-2 border-t border-dashed border-slate-400 pt-1 text-center text-[10px]">
        <p>{payload.receipt_footer || 'Merci de votre visite.'}</p>
        <p className="mt-0.5">Montants en {symbol}</p>
        <p className="mt-1 text-[9px] text-slate-500">NetPharma+ · Assistance +243 999 071 754</p>
      </div>
    </div>
  )
}

/**
 * Superposition plein écran pour l'impression : le document est monté sur document.body
 * sous #print-root ; la feuille de style masque #root à l'impression (index.css).
 */
export function InvoicePrintOverlay({
  children,
  payload,
  onClose,
  intro = 'Aperçu avant impression — la facture complète sera imprimée.',
  allowTicket = false,
  defaultFormat = 'a4',
}: {
  children: ReactNode
  /** Requis pour proposer les formats ticket : le document compact est reconstruit à partir du payload. */
  payload?: InvoicePayload
  onClose: () => void
  intro?: string
  allowTicket?: boolean
  defaultFormat?: PrintFormat
}) {
  const [format, setFormat] = useState<PrintFormat>(() => {
    if (!allowTicket) return 'a4'
    const saved = localStorage.getItem(PRINT_FORMAT_KEY)
    if (saved === 'a4' || saved === 'ticket58' || saved === 'ticket80') return saved
    return defaultFormat
  })
  const selected = PRINT_FORMATS[format]
  const ticketMode = allowTicket && payload !== undefined && format !== 'a4'
  const ticketRef = useRef<HTMLDivElement | null>(null)
  const [ticketHeight, setTicketHeight] = useState(TICKET_HEIGHT_FALLBACK_MM)

  // Mesure le ticket réel : la hauteur du rouleau suit son contenu au lieu d'une valeur `auto`
  // que Chromium ignore.
  useEffect(() => {
    if (!ticketMode) return
    const node = ticketRef.current
    if (!node) return
    const measure = () => {
      const marginMm = Number.parseFloat(selected.margin) || 0
      const next = Math.max(
        TICKET_HEIGHT_MIN_MM,
        Math.ceil(node.getBoundingClientRect().height * PX_TO_MM + marginMm * 2 + TICKET_HEIGHT_SAFETY_MM),
      )
      setTicketHeight((current) => (Math.abs(current - next) >= 1 ? next : current))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ticketMode, format, selected.margin, payload])

  const pageSize = ticketMode ? `${selected.width} ${ticketHeight}mm` : selected.page

  const changeFormat = (value: PrintFormat) => {
    setFormat(value)
    localStorage.setItem(PRINT_FORMAT_KEY, value)
  }

  return createPortal(
    <div id="print-root" className="fixed inset-0 z-[200] overflow-auto bg-slate-100 print:static print:overflow-visible print:bg-white">
      {/* @page ne peut pas lire une variable CSS : la règle est injectée avec la largeur choisie. */}
      <style>{`@media print { @page { size: ${pageSize}; margin: ${selected.margin}; } }`}</style>
      <div className="no-print sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 shadow-sm">
        <p className="text-sm font-semibold text-slate-700">{intro}</p>
        <div className="flex flex-wrap items-center gap-2">
          {allowTicket && payload && (
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
              Format
              <Select
                value={format}
                onChange={(event) => changeFormat(event.target.value as PrintFormat)}
                className="h-9 py-1.5 text-xs"
                style={{ width: 'auto' }}
              >
                <option value="a4">{PRINT_FORMATS.a4.label}</option>
                <option value="ticket58">{PRINT_FORMATS.ticket58.label}</option>
                <option value="ticket80">{PRINT_FORMATS.ticket80.label}</option>
              </Select>
            </label>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            Fermer
          </Button>
          <Button size="sm" icon={<Icon path={icons.print} className="h-4 w-4" />} onClick={() => window.print()}>
            Imprimer
          </Button>
        </div>
      </div>
      <div className="p-6 print:p-0">
        {ticketMode && payload ? (
          <div ref={ticketRef}>
            <InvoiceTicket payload={payload} width={selected.width ?? '80mm'} />
          </div>
        ) : (
          children
        )}
      </div>
    </div>,
    document.body,
  )
}
