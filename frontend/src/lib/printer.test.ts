import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  decodeEscPos,
  downloadEscPos,
  escPosSupported,
  flushPrintQueue,
  printEscPos,
  printEscPosDirect,
  queuedPrintCount,
} from './printer'

function stubSerial(serial: unknown) {
  Object.defineProperty(navigator, 'serial', { configurable: true, value: serial })
}

afterEach(() => {
  Object.defineProperty(navigator, 'serial', { configurable: true, value: undefined })
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('printer · ESC/POS', () => {
  it('décode les octets base64 sans altérer les valeurs > 127', () => {
    expect(Array.from(decodeEscPos('AQID/w=='))).toEqual([1, 2, 3, 255])
  })

  it('signale l’absence de port série', () => {
    expect(escPosSupported()).toBe(false)
  })

  it('télécharge un fichier .bin quand aucun port série n’est disponible', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:escpos')
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const outcome = await printEscPos('AQID', 'V-0001')

    expect(outcome).toEqual({ kind: 'downloaded', fileName: 'V-0001.bin' })
    expect(click).toHaveBeenCalledTimes(1)
    expect(downloadEscPos('AQID', 'x.bin')).toBe('x.bin')
  })

  it('écrit les octets sur le port série quand il existe', async () => {
    const written: number[][] = []
    const port = {
      open: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      writable: {
        getWriter: () => ({
          write: vi.fn(async (bytes: Uint8Array) => {
            written.push(Array.from(bytes))
          }),
          releaseLock: vi.fn(),
        }),
      },
    }
    stubSerial({
      getPorts: vi.fn(async () => [port]),
      requestPort: vi.fn(async () => port),
    })
    expect(escPosSupported()).toBe(true)

    const outcome = await printEscPos('AQID', 'V-0002')

    expect(outcome).toEqual({ kind: 'printed' })
    expect(port.open).toHaveBeenCalledWith({ baudRate: 9600 })
    expect(written).toEqual([[1, 2, 3]])
    expect(port.close).toHaveBeenCalled()
  })

  it('annule sans télécharger quand le choix du port est fermé', async () => {
    stubSerial({
      getPorts: vi.fn(async () => []),
      requestPort: vi.fn(async () => {
        throw new DOMException('No port selected', 'NotFoundError')
      }),
    })
    expect(await printEscPos('AQID', 'V-0003')).toEqual({ kind: 'cancelled' })
  })

  it('met en file le ticket quand l’imprimante est éteinte puis le réimprime au retour', async () => {
    stubSerial({ getPorts: vi.fn(async () => []), requestPort: vi.fn() })
    expect(await printEscPosDirect('AQID', 'V-0004')).toBe('queued')
    expect(queuedPrintCount()).toBe(1)

    const written: number[][] = []
    const port = {
      open: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      writable: {
        getWriter: () => ({
          write: vi.fn(async (bytes: Uint8Array) => {
            written.push(Array.from(bytes))
          }),
          releaseLock: vi.fn(),
        }),
      },
    }
    stubSerial({ getPorts: vi.fn(async () => [port]), requestPort: vi.fn() })
    expect(await flushPrintQueue()).toEqual({ printed: 1, remaining: 0 })
    expect(written).toEqual([[1, 2, 3]])
    expect(queuedPrintCount()).toBe(0)
  })

  it('n’utilise pas d’aperçu navigateur quand Web Serial est absent', async () => {
    expect(await printEscPosDirect('AQID', 'V-0005')).toBe('unsupported')
  })
})
