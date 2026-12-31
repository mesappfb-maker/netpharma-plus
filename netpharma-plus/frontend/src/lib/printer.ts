/**
 * Envoi ESC/POS direct sur une imprimante thermique USB par le port série (Web Serial).
 * Sans port série disponible (navigateur sans Web Serial ou imprimante refusée), les octets
 * ESC/POS sont téléchargés en fichier .bin pour être copiés sur l'imprimante.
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

function serialApi(): SerialApi | null {
  const nav = navigator as Navigator & { serial?: SerialApi }
  return nav.serial ?? null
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

export async function printEscPos(base64: string, fileName: string, baudRate = 9600): Promise<EscPosOutcome> {
  const serial = serialApi()
  if (!serial) return { kind: 'downloaded', fileName: downloadEscPos(base64, fileName) }

  let port: SerialPortLike
  try {
    const known = await serial.getPorts()
    port = known[0] ?? (await serial.requestPort())
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'NotFoundError') return { kind: 'cancelled' }
    return { kind: 'downloaded', fileName: downloadEscPos(base64, fileName) }
  }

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
    return { kind: 'printed' }
  } catch {
    try {
      await port.close()
    } catch {
      // port déjà refermé ou jamais ouvert
    }
    return { kind: 'downloaded', fileName: downloadEscPos(base64, fileName) }
  }
}
