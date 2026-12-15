import { useState } from 'react'
import { Badge, Button, Field, Icon, Modal, icons } from './ui'
import { useMutation } from '../api/useAsync'
import { plural } from '../lib/format'
import type { ImportReport } from '../api/types'

export type CsvColumn = {
  name: string
  required?: boolean
  help: string
}

type Props = {
  open: boolean
  title: string
  hint: string
  templateName: string
  /** Modèle .xlsx livré avec l'interface ; sinon le modèle CSV est fabriqué dans le navigateur. */
  templateUrl?: string
  columns: CsvColumn[]
  sample: string[]
  importFile: (file: File, options: { dryRun: boolean }) => Promise<ImportReport>
  onClose: () => void
  onImported: () => void
  successNote?: string
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024

function csvCell(value: string) {
  return /[;"\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function csvLine(values: string[]) {
  return values.map(csvCell).join(';')
}

/**
 * Modale d'import commune aux listes (produits, clients, fournisseurs).
 *
 * Le modèle est téléchargé depuis le poste (classeur Excel fourni, ou CSV en point-virgule
 * avec BOM UTF-8 fabriqué dans le navigateur) : Excel en français l'ouvre directement et le
 * serveur reconnaît le séparateur.
 * L'aperçu ne touche à rien ; seule la seconde validation écrit dans la base.
 */
export function CsvImport({
  open,
  title,
  hint,
  templateName,
  templateUrl,
  columns,
  sample,
  importFile,
  onClose,
  onImported,
  successNote,
}: Props) {
  const [file, setFile] = useState<File | null>(null)
  const [localError, setLocalError] = useState('')
  const [apiError, setApiError] = useState('')
  const [report, setReport] = useState<ImportReport | null>(null)

  const preview = useMutation(async (chosen: File) => {
    setReport(await importFile(chosen, { dryRun: true }))
  })
  const commit = useMutation(async (chosen: File) => {
    const body = await importFile(chosen, { dryRun: false })
    setReport(body)
    onImported()
  })
  const busy = preview.pending || commit.pending
  const imported = report !== null && report.dry_run === false
  const previewed = report !== null && report.dry_run === true

  function validate(chosen: File) {
    const name = chosen.name.toLowerCase()
    if (!name.endsWith('.csv') && !name.endsWith('.xlsx')) {
      return 'Format non supporté : envoyez un classeur Excel (.xlsx) ou un fichier .csv.'
    }
    if (chosen.size === 0) return 'Fichier vide.'
    if (chosen.size > MAX_IMPORT_BYTES) return 'Fichier trop volumineux (max 5 Mo).'
    return ''
  }

  function pick(chosen: File | undefined) {
    setReport(null)
    setApiError('')
    setFile(chosen ?? null)
    setLocalError(chosen ? validate(chosen) : '')
  }

  async function downloadTemplate() {
    setLocalError('')
    if (templateUrl) {
      try {
        const response = await fetch(templateUrl)
        if (!response.ok) throw new Error(String(response.status))
        const url = URL.createObjectURL(await response.blob())
        const link = document.createElement('a')
        link.href = url
        link.download = templateName
        document.body.appendChild(link)
        link.click()
        link.remove()
        URL.revokeObjectURL(url)
      } catch {
        setLocalError('Téléchargement du modèle impossible. Vérifiez que la caisse est démarrée, puis réessayez.')
      }
      return
    }
    const content = `\ufeff${csvLine(columns.map((column) => column.name))}\r\n${csvLine(sample)}\r\n`
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }))
    const link = document.createElement('a')
    link.href = url
    link.download = templateName
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  function runPreview() {
    if (!file) {
      setLocalError('Sélectionnez d’abord un fichier Excel ou CSV.')
      return
    }
    const invalid = validate(file)
    if (invalid) {
      setLocalError(invalid)
      return
    }
    setLocalError('')
    void preview.run(file).then((ok) => {
      if (!ok) setApiError(preview.error ?? 'Analyse refusée.')
    })
  }

  function runImport() {
    if (!file) return
    setLocalError('')
    void commit.run(file).then((ok) => {
      if (!ok) setApiError(commit.error ?? 'Importation refusée.')
    })
  }

  return (
    <Modal
      open={open}
      title={title}
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {imported ? 'Terminer' : 'Fermer'}
          </Button>
          <Button variant="outline" onClick={runPreview} disabled={busy || !file}>
            {preview.pending ? 'Analyse…' : previewed ? 'Recommencer l’aperçu' : 'Valider le fichier'}
          </Button>
          {previewed && (
            <Button onClick={runImport} disabled={busy} icon={<Icon path={icons.download} className="h-4 w-4" />}>
              {commit.pending ? 'Importation…' : 'Importer'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Modèle prêt à remplir</p>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{hint}</p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={downloadTemplate}
              icon={<Icon path={icons.download} className="h-4 w-4" />}
            >
              Télécharger le modèle
            </Button>
          </div>
          <div className="mt-3 grid gap-1.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
            {columns.map((column) => (
              <p key={column.name}>
                <code className="rounded bg-white px-1 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-900 dark:text-slate-200">
                  {column.name}
                </code>
                {column.required ? ' (obligatoire)' : ''} — {column.help}
              </p>
            ))}
          </div>
          <p className="mt-3 text-[11px] text-slate-500">
            {templateUrl
              ? 'Le modèle Excel contient la feuille de saisie à remplir, un exemple et un mode d’emploi. Enregistrez-le en .xlsx, sans changer les noms de colonnes.'
              : 'Le fichier peut être enregistré en .xlsx ou en .csv depuis Excel, LibreOffice ou Google Sheets. Une ligne d’exemple est incluse : remplacez-la par vos données, sans changer les noms de colonnes.'}
          </p>
        </div>

        <Field label="Fichier Excel (.xlsx) ou CSV" required>
          <input
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(event) => pick(event.target.files?.[0])}
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-white/12 dark:bg-white/5"
          />
        </Field>
        {file && <p className="text-xs text-slate-500">Sélection : {file.name}</p>}

        {(localError || apiError) && (
          <p className="shake rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
            {localError || apiError}
          </p>
        )}

        {report && (
          <div className="space-y-3 rounded-2xl bg-slate-50 p-4 dark:bg-white/5">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge tone="green">{plural(report.summary.created, 'création')}</Badge>
              <Badge tone="blue">{plural(report.summary.updated, 'mise à jour', 'mises à jour')}</Badge>
              {report.summary.skipped > 0 && <Badge tone="slate">{plural(report.summary.skipped, 'ignorée', 'ignorées')}</Badge>}
              {report.summary.categories > 0 && <Badge tone="violet">{plural(report.summary.categories, 'catégorie')}</Badge>}
              <Badge tone={report.summary.errors > 0 ? 'red' : 'slate'}>{plural(report.summary.errors, 'erreur')}</Badge>
            </div>

            {report.warnings && report.warnings.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200">
                {report.warnings.map((warning, index) => (
                  <p key={index}>{warning}</p>
                ))}
              </div>
            )}

            {report.errors.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-xl border border-slate-200 bg-white text-xs dark:border-white/10 dark:bg-slate-900">
                {report.errors.map((error, index) => (
                  <p
                    key={`${error.row}-${index}`}
                    className="border-b border-slate-100 px-3 py-2 last:border-0 dark:border-white/5"
                  >
                    Ligne {error.row} · {error.field} : {error.message}
                  </p>
                ))}
              </div>
            )}

            {report.created.length > 0 && (
              <p className="text-xs text-slate-500">
                {imported ? 'Créés : ' : 'À créer : '}
                {report.created.slice(0, 8).map((entry) => entry.name).join(', ')}
                {report.created.length > 8 ? '…' : ''}
              </p>
            )}
            {report.updated.length > 0 && (
              <p className="text-xs text-slate-500">
                {imported ? 'Mis à jour : ' : 'À mettre à jour : '}
                {report.updated.slice(0, 8).map((entry) => entry.name).join(', ')}
                {report.updated.length > 8 ? '…' : ''}
              </p>
            )}

            <p className="text-[11px] leading-relaxed text-slate-500">
              {imported
                ? successNote ??
                  'Importation enregistrée. Relancer le même fichier ne crée pas de doublon : les fiches existantes sont mises à jour.'
                : previewed
                  ? `Aucune écriture pour l’instant. ${report.summary.errors > 0 ? 'Les lignes en erreur seront ignorées à l’importation.' : 'Le fichier est prêt.'}`
                  : ''}
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}
