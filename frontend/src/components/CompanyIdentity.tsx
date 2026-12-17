import { useEffect, useRef, useState } from 'react'
import { mediaUrl } from '../lib/media'

/** Identité de l'entreprise sur une pièce imprimée : le logo prend la même hauteur que le bloc de texte. */
export function CompanyIdentity({
  company,
  legalName,
  addressLine,
  contactLine,
  taxId,
  logo,
  accent = 'brand',
}: {
  company: string
  legalName?: string | null
  addressLine?: string | null
  contactLine?: string | null
  taxId?: string | null
  logo?: string | null
  accent?: 'brand' | 'teal'
}) {
  const textRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(56)

  useEffect(() => {
    const node = textRef.current
    if (!node) return
    const measure = () => {
      const next = Math.round(node.getBoundingClientRect().height)
      if (next > 0) setHeight(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [company, legalName, addressLine, contactLine, taxId])

  const box = accent === 'teal' ? 'border-teal-800 bg-teal-800' : 'border-brand-800 bg-brand-800'
  return (
    <div className="flex items-start gap-4">
      {logo ? (
        <img
          src={mediaUrl(logo)}
          alt=""
          style={{ height }}
          className="w-auto max-w-[180px] shrink-0 border border-slate-200 object-contain p-0.5"
        />
      ) : (
        <span
          style={{ height, width: height }}
          className={`grid shrink-0 place-items-center border font-mono font-semibold text-white ${box} ${
            height >= 40 ? 'text-lg' : 'text-xs'
          }`}
        >
          {(company || '?').slice(0, 2).toUpperCase()}
        </span>
      )}
      <div ref={textRef} className="min-w-0 leading-5">
        <p className="text-[17px] font-semibold tracking-tight text-slate-900">{company}</p>
        {legalName && <p className="text-[11px] text-slate-500">{legalName}</p>}
        {addressLine && <p className="text-[11px] text-slate-500">{addressLine}</p>}
        {contactLine && <p className="text-[11px] text-slate-500">{contactLine}</p>}
        {taxId && <p className="text-[11px] text-slate-500">NIF / RCCM : {taxId}</p>}
      </div>
    </div>
  )
}
