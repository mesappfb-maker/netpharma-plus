import { useState } from 'react'
import { Badge, Button, Empty, ErrorState, Field, Icon, Input, Select, Skeleton, icons } from './ui'
import { ApiError } from '../api/client'
import { products } from '../api/resources'
import { useAsync, useMutation } from '../api/useAsync'
import type { Product, ProductDocument } from '../api/types'
import { dateTimeLabel } from '../lib/format'

const MAX_BYTES = 10 * 1024 * 1024

const DOC_TYPES = [
  { value: 'notice', label: 'Notice / prospectus' },
  { value: 'amm', label: 'AMM / autorisation' },
  { value: 'certificate', label: 'Certificat / analyse' },
  { value: 'photo', label: 'Photo / emballage' },
  { value: 'price_list', label: 'Liste de prix fournisseur' },
  { value: 'other', label: 'Autre pièce' },
]

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return error instanceof Error ? error.message : 'Téléchargement impossible.'
}

function validateFile(file: File): string {
  const name = file.name.toLowerCase()
  const okName = ['.pdf', '.png', '.jpg', '.jpeg'].some((ext) => name.endsWith(ext))
  if (!okName) return 'Format non supporté : choisissez un PDF, un PNG ou un JPEG.'
  if (file.size === 0) return 'Fichier vide.'
  if (file.size > MAX_BYTES) return 'Document trop volumineux : 10 Mo maximum.'
  return ''
}

/**
 * Dossier documentaire d'un produit : pièces jointes stockées sur le serveur de la boutique
 * (notice, AMM, certificat, photo…), téléchargeables et supprimables par le gérant.
 * Aucune posologie n'est rédigée ici : la fiche renvoie aux documents validés par le pharmacien.
 */
export function ProductDocumentsPanel({
  product,
  canManage,
  onChanged,
}: {
  product: Product
  canManage: boolean
  onChanged: () => void
}) {
  const docs = useAsync(() => products.documents(product.id), [product.id])
  const [file, setFile] = useState<File | null>(null)
  const [pickKey, setPickKey] = useState(0)
  const [title, setTitle] = useState('')
  const [docType, setDocType] = useState('notice')
  const [sourceReference, setSourceReference] = useState('')
  const [notes, setNotes] = useState('')
  const [localError, setLocalError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<ProductDocument | null>(null)
  const [rowError, setRowError] = useState('')
  const [busyDownload, setBusyDownload] = useState<number | 'fiche' | null>(null)

  const upload = useMutation((input: { file: File; fields: Record<string, string> }) =>
    products.uploadDocument(product.id, input.file, input.fields),
  )
  const remove = useMutation((documentId: number) => products.deleteDocument(documentId))

  function submitUpload() {
    setLocalError('')
    if (!file) {
      setLocalError('Choisissez d’abord un fichier PDF, PNG ou JPEG.')
      return
    }
    const invalid = validateFile(file)
    if (invalid) {
      setLocalError(invalid)
      return
    }
    const fields: Record<string, string> = { doc_type: docType }
    if (title.trim()) fields.title = title.trim()
    if (sourceReference.trim()) fields.source_reference = sourceReference.trim()
    if (notes.trim()) fields.notes = notes.trim()
    void upload.run({ file, fields }).then((ok) => {
      if (!ok) return
      setFile(null)
      setPickKey((value) => value + 1)
      setTitle('')
      setSourceReference('')
      setNotes('')
      docs.refetch()
      onChanged()
    })
  }

  async function downloadFiche() {
    setRowError('')
    setBusyDownload('fiche')
    try {
      await products.fiche(product.id)
    } catch (error) {
      setRowError(errorMessage(error))
    } finally {
      setBusyDownload(null)
    }
  }

  async function downloadDocument(document: ProductDocument) {
    setRowError('')
    setBusyDownload(document.id)
    try {
      await products.downloadDocument(document.id, document.original_name || document.title)
    } catch (error) {
      setRowError(errorMessage(error))
    } finally {
      setBusyDownload(null)
    }
  }

  function confirmDelete() {
    if (!deleteTarget) return
    setRowError('')
    void remove.run(deleteTarget.id).then((ok) => {
      if (!ok) return
      setDeleteTarget(null)
      docs.refetch()
      onChanged()
    })
  }

  const rows = docs.data ?? []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 dark:border-white/10 dark:bg-white/5">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            Dossier documentaire — {product.document_count} pièce{product.document_count > 1 ? 's' : ''}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
            Notice, AMM, certificat, photo ou liste fournisseur : PDF, PNG ou JPEG, 10 Mo maximum par
            fichier. Les documents sont enregistrés sur le poste principal de la boutique et restent
            consultables hors-ligne sur le réseau local. Aucune posologie ni indication n’est rédigée
            automatiquement : joignez uniquement des pièces validées.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void downloadFiche()}
          disabled={busyDownload !== null}
          icon={<Icon path={icons.download} className="h-4 w-4" />}
        >
          {busyDownload === 'fiche' ? 'Préparation…' : 'Fiche produit PDF'}
        </Button>
      </div>

      {rowError && (
        <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          {rowError}
        </p>
      )}

      {canManage && (
        <div className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-white/10">
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Ajouter une pièce au dossier</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Fichier (PDF, PNG, JPEG)" required hint="10 Mo maximum. Le type réel du fichier est vérifié par l’application.">
              <input
                key={pickKey}
                type="file"
                accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                onChange={(event) => {
                  const chosen = event.target.files?.[0] ?? null
                  setFile(chosen)
                  setLocalError(chosen ? validateFile(chosen) : '')
                }}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-white/12 dark:bg-white/5"
              />
            </Field>
            <Field label="Type de pièce">
              <Select value={docType} onChange={(event) => setDocType(event.target.value)}>
                {DOC_TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Titre (facultatif)" hint="Laissez vide pour reprendre le nom du fichier.">
              <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Notice Paracétamol 500 mg" />
            </Field>
            <Field label="Référence source (facultatif)" hint="Ex. notice fabricant 2026, AMM nationale, lot d’analyse.">
              <Input
                value={sourceReference}
                onChange={(event) => setSourceReference(event.target.value)}
                placeholder="Document fabricant / AMM"
              />
            </Field>
          </div>
          <Field label="Notes internes (facultatif)">
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={2}
              placeholder="Précisions de vérification, date de contrôle, pharmacien référent…"
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-brand-600 focus:ring-2 focus:ring-brand-600/20 dark:border-white/12 dark:bg-white/5 dark:text-slate-100"
            />
          </Field>
          {file && !localError && (
            <p className="text-xs text-slate-500">
              Sélection : {file.name} — {sizeLabel(file.size)}
            </p>
          )}
          {(localError || upload.error) && (
            <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
              {localError || upload.error}
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] text-slate-500">
              Un document ajouté ou supprimé est inscrit dans le journal d’audit.
            </p>
            <Button
              size="sm"
              onClick={submitUpload}
              disabled={upload.pending}
              icon={<Icon path={icons.upload} className="h-4 w-4" />}
            >
              {upload.pending ? 'Envoi…' : 'Ajouter au dossier'}
            </Button>
          </div>
        </div>
      )}

      {!canManage && (
        <p className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs text-slate-500 dark:border-white/10">
          Consultation seule : l’ajout et la suppression de pièces demandent la permission « product.manage ».
        </p>
      )}

      {deleteTarget && (
        <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs dark:border-rose-500/30 dark:bg-rose-500/10">
          <p className="font-semibold text-rose-700 dark:text-rose-300">
            Supprimer définitivement « {deleteTarget.title} » du dossier de {product.name} ?
          </p>
          <p className="text-rose-600/90 dark:text-rose-300/80">
            Le fichier est effacé du poste principal ; l’opération est tracée dans le journal d’audit.
          </p>
          {remove.error && <p className="font-semibold text-rose-700 dark:text-rose-300">{remove.error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(null)} disabled={remove.pending}>
              Annuler
            </Button>
            <Button size="sm" variant="danger" onClick={confirmDelete} disabled={remove.pending}>
              {remove.pending ? 'Suppression…' : 'Supprimer la pièce'}
            </Button>
          </div>
        </div>
      )}

      {docs.loading ? (
        <Skeleton rows={3} />
      ) : docs.error ? (
        <ErrorState message={docs.error} onRetry={docs.refetch} />
      ) : rows.length === 0 ? (
        <Empty
          title="Dossier encore vide"
          hint="Joignez la notice, l’AMM ou les photos d’emballage pour compléter la fiche produit."
        />
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-white/5 dark:border-white/10">
          {rows.map((document) => (
            <li key={document.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{document.title}</p>
                    <Badge tone={document.doc_type === 'amm' ? 'green' : document.doc_type === 'notice' ? 'blue' : 'slate'}>
                      {document.doc_type_label}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {document.original_name} · {sizeLabel(document.size)} · Ajouté le {dateTimeLabel(document.created_at)}
                    {document.uploaded_by_name ? ` par ${document.uploaded_by_name}` : ''}
                  </p>
                  {document.source_reference && (
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                      <span className="font-semibold">Référence :</span> {document.source_reference}
                    </p>
                  )}
                  {document.notes && (
                    <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600 dark:text-slate-300">{document.notes}</p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void downloadDocument(document)}
                    disabled={busyDownload !== null}
                    icon={<Icon path={icons.download} className="h-4 w-4" />}
                  >
                    {busyDownload === document.id ? '…' : 'Télécharger'}
                  </Button>
                  {canManage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleteTarget(document)}
                      disabled={remove.pending}
                      icon={<Icon path={icons.trash} className="h-4 w-4" />}
                    >
                      Supprimer
                    </Button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
