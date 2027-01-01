/**
 * Envoi ESC/POS direct sur une imprimante thermique USB par le port série (Web Serial).
 * Sans port série disponible (navigateur sans Web Serial ou imprimante refusée), les octets
 * ESC/POS sont téléchargés en fichier .bin pour être copiés sur l'imprimante.
 *
 * Pour la caisse : une fois l'imprimante choisie, `printerConfigured()` permet d'imprimer
 * directement après validation de la vente. Si l'imprimante est éteinte ou occupée, le ticket
 * part dans une file locale et sera réessayé sans bloquer le caissier.
 */
export type EscPosOutcome =
  | { kind: 'printed' }
  | { kind: 'downloaded'; fileName: string }
  | { kind: 'cancelled' }

type SerialPortInfo = { usbVendorId?: number; usbProductId?: number }

type SerialPortLike = {
  open(options: { baudRate: number }): Promise<void>
  close(): Promise<void>
  writable: WritableStream<Uint8Array> | null
  getInfo?(): SerialPortInfo
}

type SerialApi = {
  getPorts(): Promise<SerialPortLike[]>
  requestPort(options?: { filters?: { usbVendorId?: number }[] }): Promise<SerialPortLike>
}

const PRINTER_READY_KEY = 'netpharma.printer_ready'
const PRINT_QUEUE_KEY = 'netpharma.print_queue'
const PRINT_QUEUE_MAX = 50

export type QueuedPrintJob = {
  id: string
  base64: string
  fileName: string
  createdAt: number
}

function serialApi(): SerialApi | null {
  if (typeof navigator === 'undefined') return null
  const nav = navigator as Navigator & { serial?: SerialApi }
  return nav.serial ?? null
}

function readQueue(): QueuedPrintJob[] {
  try {
    const raw = localStorage.getItem(PRINT_QUEUE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (row): row is QueuedPrintJob =>
        Boolean(row) &&
        typeof row === 'object' &&
        typeof (row as QueuedPrintJob).base64 === 'string' &&
        typeof (row as QueuedPrintJob).fileName === 'string',
    )
  } catch {
    return []
  }
}

function writeQueue(jobs: QueuedPrintJob[]): void {
  try {
    if (jobs.length === 0) localStorage.removeItem(PRINT_QUEUE_KEY)
    else localStorage.setItem(PRINT_QUEUE_KEY, JSON.stringify(jobs))
  } catch {
    // stockage saturé ou indisponible : l'impression directe reste prioritaire
  }
}

export function printerConfigured(): boolean {
  try {
    return localStorage.getItem(PRINTER_READY_KEY) === '1'
  } catch {
    return false
  }
}

export function markPrinterConfigured(): void {
  try {
    localStorage.setItem(PRINTER_READY_KEY, '1')
  } catch {
    // ignore
  }
}

export function clearPrinterConfiguration(): void {
  try {
    localStorage.removeItem(PRINTER_READY_KEY)
  } catch {
    // ignore
  }
}

export function queuedPrintCount(): number {
  return readQueue().length
}

export function queueEscPos(base64: string, fileName: string): void {
  const job: QueuedPrintJob = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    base64,
    fileName,
    createdAt: Date.now(),
  }
  const jobs = [...readQueue(), job].slice(-PRINT_QUEUE_MAX)
  writeQueue(jobs)
}

export function escPosSupported(): boolean {
  return serialApi() !== null
}

export function decodeEscPos(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function downloadEscPos(base64: string, fileName: string): string {
  const name = fileName.toLowerCase().endsWith('.bin') ? fileName : `${fileName}.bin`
  const url = URL.createObjectURL(new Blob([decodeEscPos(base64)], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
  return name
}

async function writeEscPosToPort(port: SerialPortLike, base64: string, baudRate = 9600): Promise<void> {
  try {
    await port.open({ baudRate })
    const writer = port.writable?.getWriter()
    if (!writer) throw new Error('Port série indisponible')
    try {
      await writer.write(decodeEscPos(base64))
    } finally {
      writer.releaseLock()
    }
    await port.close()
  } catch (cause) {
    try {
      await port.close()
    } catch {
      // port déjà refermé ou jamais ouvert
    }
    throw cause
  }
}

async function firstKnownPort(serial: SerialApi): Promise<SerialPortLike | null> {
  try {
    const known = await serial.getPorts()
    return known[0] ?? null
  } catch {
    return null
  }
}

export async function printEscPos(base64: string, fileName: string, baudRate = 9600): Promise<EscPosOutcome> {
  const serial = serialApi()
  if (!serial) return { kind: 'downloaded', fileName: downloadEscPos(base64, fileName) }

  let port: SerialPortLike
  try {
    const known = await serial.getPorts()
    port = known[0] ?? (await serial.requestPort())
    // Le port a été choisi par l'utilisateur : les prochains tickets partiront directement.
    markPrinterConfigured()
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'NotFoundError') return { kind: 'cancelled' }
    return { kind: 'downloaded', fileName: downloadEscPos(base64, fileName) }
  }

  try {
    await writeEscPosToPort(port, base64, baudRate)
    return { kind: 'printed' }
  } catch {
    return { kind: 'downloaded', fileName: downloadEscPos(base64, fileName) }
  }
}

/**
 * Impression directe sans boîte de dialogue (utilisée juste après la validation d'une vente) :
 * - imprimante connue et joignable → envoyée ;
 * - imprimante éteinte/occupée ou port momentanément indisponible → mise en file locale ;
 * - navigateur sans Web Serial → non pris en charge (la caisse ouvre l'aperçu ticket).
 */
export async function printEscPosDirect(
  base64: string,
  fileName: string,
): Promise<'printed' | 'queued' | 'unsupported'> {
  const serial = serialApi()
  if (!serial) return 'unsupported'
  const port = await firstKnownPort(serial)
  if (!port) {
    queueEscPos(base64, fileName)
    return 'queued'
  }
  try {
    await writeEscPosToPort(port, base64)
    return 'printed'
  } catch {
    queueEscPos(base64, fileName)
    return 'queued'
  }
}

/** Réessaie les tickets en attente dès que l'imprimante redevient disponible. */
export async function flushPrintQueue(limit = 10): Promise<{ printed: number; remaining: number }> {
  const serial = serialApi()
  const jobs = readQueue()
  if (!serial || jobs.length === 0) return { printed: 0, remaining: jobs.length }
  const port = await firstKnownPort(serial)
  if (!port) return { printed: 0, remaining: jobs.length }
  const remaining = [...jobs]
  let printed = 0
  while (remaining.length > 0 && printed < limit) {
    const job = remaining[0]
    try {
      await writeEscPosToPort(port, job.base64)
      remaining.shift()
      printed += 1
    } catch {
      break
    }
  }
  writeQueue(remaining)
  return { printed, remaining: remaining.length }
}
