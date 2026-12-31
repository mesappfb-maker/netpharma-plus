import type { PurchaseOrderDocument as Doc } from '../api/types'
import { moneyOf, qtyOf } from '../lib/format'
import { CompanyIdentity } from './CompanyIdentity'

function longDate(value: string | null, timezone?: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: timezone ?? undefined,
  })
}

/** Bon de commande A4 : en-tête entreprise, fournisseur, lignes, totaux, conditions et signatures. */
export function PurchaseOrderDocument({ doc }: { doc: Doc }) {
  const showCosts = doc.total !== null || doc.subtotal !== null || doc.lines.some((line) => line.unit_cost !== null || line.line_total !== null)
  const headOffice = [doc.company_address, doc.company_city].filter(Boolean).join(', ')
  const place = [doc.branch_address, doc.branch_city].filter(Boolean).join(', ')
  const supplierContact = [doc.supplier_contact, doc.supplier_phone, doc.supplier_email].filter(Boolean).join(' · ')
  return (
    <div className="mx-auto w-full max-w-[760px] bg-white px-10 py-9 text-slate-800 print:max-w-none print:p-0">
      <div className="flex items-start justify-between gap-8">
        <CompanyIdentity
          company={doc.company}
          legalName={doc.company_legal_name}
          addressLine={headOffice}
          contactLine={[doc.company_phone && `Tél. ${doc.company_phone}`, doc.company_email].filter(Boolean).join(' · ')}
          taxId={doc.company_tax_id}
          logo={doc.company_logo}
          accent="teal"
        />
        <div className="shrink-0 text-right">
          <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-slate-400">Bon de commande</p>
          <p className="mt-1 font-mono text-[15px] font-semibold text-slate-900">{doc.reference}</p>
          <p className="mt-1 text-[11px] text-slate-500">
            Émis le {longDate(doc.date, doc.timezone)}
            {doc.expected_date ? ` · livraison prévue le ${longDate(doc.expected_date, doc.timezone)}` : ''}
          </p>
          <p className="mt-2 inline-block border border-teal-700/40 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-teal-800">
            {doc.status_label}
          </p>
        </div>
      </div>

      <div className="mt-6 border-t-2 border-teal-800" />

      <div className="mt-5 grid grid-cols-2 gap-8 text-[11px] leading-5">
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Établissement commandeur</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">
            {doc.branch}
            {doc.branch_code ? ` · ${doc.branch_code}` : ''}
          </p>
          {place && <p className="text-slate-500">{place}</p>}
          {doc.branch_phone && <p className="text-slate-500">Tél. {doc.branch_phone}</p>}
          <p className="text-slate-500">Préparé par {doc.prepared_by || '—'}</p>
        </div>
        <div>
          <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-400">Fournisseur</p>
          <p className="mt-1 text-[12px] font-semibold text-slate-900">
            {doc.supplier}
            {doc.supplier_code ? ` · ${doc.supplier_code}` : ''}
          </p>
          {doc.supplier_address && <p className="text-slate-500">{doc.supplier_address}</p>}
          {supplierContact && <p className="text-slate-500">{supplierContact}</p>}
          {doc.payment_terms && <p className="text-slate-500">Règlement : {doc.payment_terms}</p>}
          {doc.supplier_invoice_number && <p className="text-slate-500">Facture fournisseur : {doc.supplier_invoice_number}</p>}
        </div>
      </div>

      <div className="mt-6">
        <table className="no-list-zoom w-full border-collapse text-[11px]">
          <thead>
            <tr className="bg-teal-800 text-[9px] font-semibold uppercase tracking-[0.1em] text-teal-50">
              <th className="px-2 py-1.5 text-left">Désignation</th>
              <th className="w-24 px-2 py-1.5 text-left">Code</th>
              <th className="w-16 px-2 py-1.5 text-right">Qté</th>
              <th className="w-14 px-2 py-1.5 text-right">Reçu</th>
              {showCosts && (
              <th className="w-28 px-2 py-1.5 text-right">Prix unitaire</th>
              )}
              {showCosts && (
              <th className="w-28 px-2 py-1.5 text-right">Total</th>
              )}
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((line, index) => (
              <tr key={`${line.variant}-${index}`} className="border-b border-slate-200">
                <td className="px-2 py-1.5 font-semibold text-slate-800">{line.name}</td>
                <td className="px-2 py-1.5 font-mono text-[10px] text-slate-500">{line.sku}</td>
                <td className="px-2 py-1.5 text-right font-mono">{qtyOf(line.quantity)}</td>
                <td className="px-2 py-1.5 text-right font-mono text-slate-500">{qtyOf(line.received_quantity)}</td>
                {showCosts && (
                  <td className="px-2 py-1.5 text-right font-mono">{line.unit_cost !== null ? moneyOf(line.unit_cost) : '—'}</td>
                )}
                {showCosts && (
                  <td className="px-2 py-1.5 text-right font-mono font-semibold text-slate-900">{line.line_total !== null ? moneyOf(line.line_total) : '—'}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showCosts && (
      <div className="mt-6 flex justify-end">
        <div className="w-full max-w-[280px] space-y-1 text-[11px]">
          <div className="flex justify-between text-slate-500">
            <span>Sous-total HT</span>
            {showCosts && doc.subtotal !== null && (
              <span className="font-mono text-slate-800">{moneyOf(doc.subtotal)}</span>
            )}
          </div>
          <div className="flex justify-between text-slate-500">
            <span>TVA</span>
            {showCosts && doc.tax_total !== null && (
              <span className="font-mono text-slate-800">{moneyOf(doc.tax_total)}</span>
            )}
          </div>
          <div className="mt-2 flex items-baseline justify-between border-t-2 border-teal-800 pt-3">
            <span className="font-semibold uppercase tracking-wide text-slate-500">Total TTC</span>
            {showCosts && doc.total !== null && (
              <span className="font-mono text-[20px] font-bold text-slate-900">{moneyOf(doc.total)}</span>
            )}
          </div>
        </div>
      </div>

      )}
      {doc.notes && <p className="mt-4 text-[11px] text-slate-600">Conditions : {doc.notes}</p>}

      <p className="mt-5 text-[10px] leading-relaxed text-slate-500">
        Le présent bon de commande engage {doc.company} pour les quantités et prix indiqués ci-dessus. Toute livraison
        partielle ou tout écart de prix doit être signalé à réception ; la marchandise est contrôlée à l’arrivée avant
        validation de l’entrée en stock.
      </p>

      <div className="mt-10 grid grid-cols-2 gap-10 text-[10px] text-slate-500">
        <div>
          <p className="border-t border-slate-400 pt-1">Le fournisseur — bon pour accord</p>
        </div>
        <div>
          <p className="border-t border-slate-400 pt-1">Pour {doc.company} — cachet et signature</p>
        </div>
      </div>
    </div>
  )
}
