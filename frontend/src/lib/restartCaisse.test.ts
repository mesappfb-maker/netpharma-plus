import { beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverLocalServer, ensureServer } from '../api/client'
import { isDesktop } from '../desktop/bridge'
import { restartCaisseServer } from './restartCaisse'

vi.mock('../api/client', () => ({
  discoverLocalServer: vi.fn(async () => null),
  ensureServer: vi.fn(),
  sidecarMessage: vi.fn(() => ''),
}))

vi.mock('../desktop/bridge', () => ({
  isDesktop: vi.fn(() => false),
  startLocalServer: vi.fn(async () => ({ port: 8123 })),
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(isDesktop).mockReturnValue(false)
})

describe('restartCaisseServer', () => {
  it('annonce « Caisse prête. » sans jamais afficher le numéro de port', async () => {
    vi.mocked(ensureServer).mockResolvedValue({
      ours: true,
      reachable: true,
      product: 'netpharma',
      label: '',
      version: '',
      edition: '',
      configured: true,
      company: null,
      licenseGate: false,
    })
    const outcome = await restartCaisseServer()
    expect(outcome).toEqual({ ok: true, message: 'Caisse prête.' })
    expect(outcome.message.toLowerCase()).not.toContain('port')
    expect(discoverLocalServer).toHaveBeenCalledTimes(1)
  })
})
