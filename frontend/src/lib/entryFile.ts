/**
 * Fiche d'entrée `.npentree` : fichier JSON autonome permettant de préparer une entrée de
 * marchandise sur un autre poste, de l'envoyer, puis de l'importer sur la machine de la pharmacie.
 *
 * Le fichier ne contient aucun identifiant de base : l'import rapproche le fournisseur par son
 * code et chaque article par son SKU. Le `file_id` rend l'import idempotent côté serveur.
 */

export const ENTRY_FILE_FORMAT = 'netpharma.entree'
export const ENTRY_FILE_VERSION = 1
export const ENTRY_FILE_EXTENSION = '.npentree'
export const ENTRY_FILE_MAX_BYTES = 2_000_000

export type EntryFileMarginType = 'percent' | 'amount'

export type EntryFileSupplier = {
  code: string
  name: string
  contact?: string
  phone?: string
  email?: string
  address?: string
}

export type EntryFileLine = {
  sku: string
  product_name: string
  variant_name: string
  quantity: string
  unit_cost: string
  discount_percent?: string
  margin_type: EntryFileMarginType
  margin_value?: string
  sale_price?: string | null
  expiry_date?: string | null
  lot_code?: string
}

export type EntryFileEntry = {
  branch_code: string
  branch_name: string
  supplier: EntryFileSupplier
  order_date: string | null
  invoice_date: string | null
  supplier_invoice_number: string
  notes: string
  lines: EntryFileLine[]
}

export type EntryFile = {
  format: typeof ENTRY_FILE_FORMAT
  version: typeof ENTRY_FILE_VERSION
  file_id: string
  exported_at: string
  app: string
  source: {
    company_name: string
    branch_code: string
    branch_name: string
  }
  entry: EntryFileEntry
}

export type ParseEntryFileResult =
  | { ok: true; file: EntryFile }
  | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function optionalText(value: unknown): string | undefined {
  const text = textOf(value)
  return text === '' ? undefined : text
}

function optionalDate(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = textOf(value)
  return text === '' ? null : text
}

function numberText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return textOf(value)
}

function isPositiveNumber(value: string): boolean {
  if (value === '') return false
  const normalized = value.replace(',', '.')
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return false
  return Number(normalized) > 0
}

function isNonNegativeNumber(value: string): boolean {
  if (value === '') return false
  const normalized = value.replace(',', '.')
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return false
  return Number(normalized) >= 0
}

export function newEntryFileId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `np-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function serializeEntryFile(file: EntryFile): string {
  return JSON.stringify(file, null, 2)
}

export function entryFileName(file: EntryFile): string {
  const code = (file.entry.supplier.code || 'fournisseur')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const date = new Date(file.exported_at)
  const valid = Number.isFinite(date.getTime()) ? date : new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${valid.getFullYear()}${pad(valid.getMonth() + 1)}${pad(valid.getDate())}-${pad(valid.getHours())}${pad(valid.getMinutes())}`
  return `entree-${code || 'fournisseur'}-${stamp}${ENTRY_FILE_EXTENSION}`
}

export function parseEntryFile(raw: string): ParseEntryFileResult {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return { ok: false, error: "Ce fichier n'est pas un fichier .npentree valide." }
  }
  if (!isRecord(data)) {
    return { ok: false, error: "Ce fichier n'est pas un fichier .npentree valide." }
  }
  if (data.format !== ENTRY_FILE_FORMAT) {
    return {
      ok: false,
      error: "Ce fichier n'est pas une fiche d'entrée NetPharma+ (.npentree).",
    }
  }
  if (data.version !== ENTRY_FILE_VERSION) {
    return {
      ok: false,
      error: "Cette version de fiche d'entrée n'est pas prise en charge.",
    }
  }
  const fileId = textOf(data.file_id)
  if (fileId === '' || fileId.length > 48 || !/^[A-Za-z0-9._-]+$/.test(fileId)) {
    return { ok: false, error: 'Identifiant de fiche manquant ou invalide.' }
  }
  const entry = data.entry
  if (!isRecord(entry)) {
    return { ok: false, error: "Le contenu de l'entrée est manquant." }
  }
  const supplier = entry.supplier
  if (!isRecord(supplier)) {
    return { ok: false, error: 'Le fournisseur est manquant dans la fiche.' }
  }
  const supplierCode = textOf(supplier.code)
  const supplierName = textOf(supplier.name)
  if (supplierCode.length < 2 || supplierName.length < 2) {
    return {
      ok: false,
      error: 'Le fournisseur de la fiche est incomplet (code et nom obligatoires).',
    }
  }
  if (!Array.isArray(entry.lines) || entry.lines.length === 0) {
    return { ok: false, error: 'La fiche ne contient aucun article.' }
  }
  if (entry.lines.length > 500) {
    return { ok: false, error: "La fiche contient trop d'articles (500 maximum)." }
  }

  const seen = new Set<string>()
  const lines: EntryFileLine[] = []
  for (const rawLine of entry.lines) {
    if (!isRecord(rawLine)) {
      return { ok: false, error: 'Une ligne de la fiche est illisible.' }
    }
    const sku = textOf(rawLine.sku)
    if (sku === '') {
      return { ok: false, error: 'Un article de la fiche est sans SKU.' }
    }
    const key = sku.toUpperCase()
    if (seen.has(key)) {
      return {
        ok: false,
        error: `L'article « ${sku} » figure plusieurs fois dans la fiche.`,
      }
    }
    seen.add(key)
    const quantity = numberText(rawLine.quantity)
    if (!isPositiveNumber(quantity)) {
      return {
        ok: false,
        error: `Quantité invalide pour l'article « ${sku} ».`,
      }
    }
    const unitCost = numberText(rawLine.unit_cost)
    if (!isNonNegativeNumber(unitCost)) {
      return {
        ok: false,
        error: `Prix d'achat invalide pour l'article « ${sku} ».`,
      }
    }
    const discount = optionalText(rawLine.discount_percent)
    const margin = optionalText(rawLine.margin_value)
    const salePrice = optionalText(rawLine.sale_price)
    const lotCode = optionalText(rawLine.lot_code)
    const marginType = rawLine.margin_type === 'amount' ? 'amount' : 'percent'
    lines.push({
      sku,
      product_name: textOf(rawLine.product_name),
      variant_name: textOf(rawLine.variant_name),
      quantity,
      unit_cost: unitCost,
      ...(discount !== undefined ? { discount_percent: discount } : {}),
      margin_type: marginType,
      ...(margin !== undefined ? { margin_value: margin } : {}),
      ...(salePrice !== undefined ? { sale_price: salePrice } : {}),
      expiry_date: optionalDate(rawLine.expiry_date),
      ...(lotCode !== undefined ? { lot_code: lotCode } : {}),
    })
  }

  const source = isRecord(data.source) ? data.source : {}
  return {
    ok: true,
    file: {
      format: ENTRY_FILE_FORMAT,
      version: ENTRY_FILE_VERSION,
      file_id: fileId,
      exported_at: textOf(data.exported_at),
      app: textOf(data.app) || 'NetPharma+',
      source: {
        company_name: textOf(source.company_name),
        branch_code: textOf(source.branch_code),
        branch_name: textOf(source.branch_name),
      },
      entry: {
        branch_code: textOf(entry.branch_code),
        branch_name: textOf(entry.branch_name),
        supplier: {
          code: supplierCode,
          name: supplierName,
          ...(optionalText(supplier.contact) !== undefined
            ? { contact: optionalText(supplier.contact) }
            : {}),
          ...(optionalText(supplier.phone) !== undefined
            ? { phone: optionalText(supplier.phone) }
            : {}),
          ...(optionalText(supplier.email) !== undefined
            ? { email: optionalText(supplier.email) }
            : {}),
          ...(optionalText(supplier.address) !== undefined
            ? { address: optionalText(supplier.address) }
            : {}),
        },
        order_date: optionalDate(entry.order_date),
        invoice_date: optionalDate(entry.invoice_date),
        supplier_invoice_number: textOf(entry.supplier_invoice_number),
        notes: textOf(entry.notes),
        lines,
      },
    },
  }
}

export function downloadEntryFile(file: EntryFile, filename = entryFileName(file)): string {
  const blob = new Blob([serializeEntryFile(file)], {
    type: 'application/vnd.netpharma.entree+json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
  return filename
}
