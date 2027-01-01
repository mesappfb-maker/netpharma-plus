import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { apiBase } from '../api/client'
import { money, num } from '../lib/format'

type Verification = {
  valid: boolean
  status: string
  status_label: string
  voided: boolean
  voided_at: string | null
  number: string
  date: string
  total: string
  currency: string
  currency_symbol: string
  company: string
  branch: string
  website?: string
  phone?: string
  support_phone?: string
  checked_at: string
}

/**
 * Page publique atteinte en scannant le QR d'un ticket de caisse.
 * Aucune information client n'est exposée : on confirme seulement que le ticket existe,
 * son numéro, son montant, sa date et s'il a été annulé.
 */
export default function VerifyTicket() {
  const { token = '' } = useParams()
  const [data, setData] = useState<Verification | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    const base = apiBase().replace(/\/$/, '')
    const url = `${base}/sales/verify/${encodeURIComponent(token)}/`
    fetch(url, { headers: { Accept: 'application/json' } })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as Partial<Verification> & { detail?: string }
        if (!response.ok) {
          throw new Error(body.detail || 'Ticket introuvable ou code invalide.')
        }
        if (!cancelled) setData(body as Verification)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Vérification impossible.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [token])

  const dateLabel = data
    ? new Date(data.date).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })
    : ''

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-900">
        <p className="text-xs font-bold uppercase tracking-widest text-brand-700 dark:text-brand-300">NetPharma+</p>
        <h1 className="mt-1 text-xl font-black text-slate-900 dark:text-white">Vérification d’un ticket</h1>

        {loading && <p className="mt-6 text-sm text-slate-500">Vérification en cours…</p>}

        {!loading && error && (
          <div className="mt-6 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200">
            <p className="text-base font-black">Ticket non reconnu</p>
            <p className="mt-1 font-normal">{error}</p>
            <p className="mt-3 text-xs font-normal text-rose-600/80 dark:text-rose-200/80">
              Ce ticket n’a pas été émis par une caisse NetPharma+ ou son code est incomplet.
            </p>
          </div>
        )}

        {!loading && data && (
          <div className="mt-6 space-y-4">
            <div
              className={
                data.valid
                  ? 'rounded-xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/10'
                  : 'rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-500/30 dark:bg-amber-500/10'
              }
            >
              <p
                className={
                  data.valid
                    ? 'text-lg font-black text-emerald-800 dark:text-emerald-200'
                    : 'text-lg font-black text-amber-800 dark:text-amber-200'
                }
              >
                {data.valid ? 'Ticket authentique et valide' : `Ticket annulé (${data.status_label})`}
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                {data.valid
                  ? 'Ce ticket figure dans le registre de la pharmacie et n’a pas été annulé.'
                  : 'Ce ticket a bien été émis puis annulé dans le registre de la pharmacie.'}
              </p>
            </div>

            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Numéro</dt>
                <dd className="font-bold text-slate-900 dark:text-white">{data.number}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Date</dt>
                <dd className="text-right font-semibold text-slate-800 dark:text-slate-100">{dateLabel}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Montant</dt>
                <dd className="font-black text-slate-900 dark:text-white">
                  {money(num(data.total), { decimals: 2, symbol: false })} {data.currency || data.currency_symbol}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-500">Établissement</dt>
                <dd className="text-right font-semibold text-slate-800 dark:text-slate-100">
                  {data.company} — {data.branch}
                </dd>
              </div>
              {data.voided_at && (
                <div className="flex justify-between gap-4">
                  <dt className="text-slate-500">Annulé le</dt>
                  <dd className="text-right text-slate-700 dark:text-slate-200">
                    {new Date(data.voided_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                  </dd>
                </div>
              )}
            </dl>

            {(data.website || data.phone || data.support_phone) && (
              <div className="space-y-2 border-t border-dashed border-slate-200 pt-4 dark:border-white/10">
                {data.website && (
                  <a
                    href={data.website}
                    target="_blank"
                    rel="noreferrer"
                    className="block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-bold text-white hover:bg-brand-800"
                  >
                    Visiter le site de la pharmacie
                  </a>
                )}
                {data.phone && (
                  <a
                    href={`tel:${data.phone.replace(/\s+/g, '')}`}
                    className="block w-full rounded-xl border border-slate-300 px-4 py-2 text-center text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
                  >
                    Appeler la pharmacie · {data.phone}
                  </a>
                )}
                {data.support_phone && (
                  <a
                    href={`tel:${data.support_phone.replace(/\s+/g, '')}`}
                    className="block text-center text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                  >
                    Assistance NetPharma+ · {data.support_phone}
                  </a>
                )}
              </div>
            )}

            <p className="border-t border-dashed border-slate-200 pt-3 text-[11px] text-slate-400 dark:border-white/10">
              Contrôle effectué le {new Date(data.checked_at).toLocaleString('fr-FR')}
            </p>
          </div>
        )}
      </section>
    </main>
  )
}
