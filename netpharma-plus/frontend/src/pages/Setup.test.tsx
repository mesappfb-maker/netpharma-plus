import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import Setup from './Setup'

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  checkServerIdentity: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    api: { post: mocks.post },
    checkServerIdentity: mocks.checkServerIdentity,
  }
})

vi.mock('../desktop/licensing', () => ({
  activate: vi.fn(),
  isDesktop: vi.fn(() => false),
  licenseStore: { save: vi.fn() },
  machineFingerprint: vi.fn(),
}))

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => mocks.navigate }
})

function fillAccountAndReachDevices() {
  fireEvent.change(screen.getByPlaceholderText('Ex. Pharmacie du Centre'), {
    target: { value: 'Pharmacie Test' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
  fireEvent.change(screen.getByPlaceholderText('Votre adresse e-mail'), {
    target: { value: 'gerant@pharmacie.test' },
  })
  fireEvent.change(screen.getByLabelText(/^Mot de passe/), {
    target: { value: 'Pass#2026-test' },
  })
  fireEvent.change(screen.getByLabelText(/^Confirmation/), {
    target: { value: 'Pass#2026-test' },
  })
  fireEvent.change(screen.getByLabelText(/^PIN de caisse/), {
    target: { value: '432198' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Continuer' }))
}

describe('Assistant Première configuration', () => {
  beforeEach(() => {
    mocks.post.mockReset()
    mocks.checkServerIdentity.mockReset()
    mocks.navigate.mockReset()
    mocks.checkServerIdentity.mockResolvedValue({ reachable: true, configured: false, ours: true })
  })

  it('revient à l’étape du compte pour montrer une erreur de mot de passe refusée par le serveur', async () => {
    mocks.post.mockRejectedValue(
      new ApiError(400, 'invalid_data', 'Données invalides.', [
        { field: 'password', message: 'Ce mot de passe est trop courant.' },
      ]),
    )
    render(<Setup />)
    fillAccountAndReachDevices()

    fireEvent.click(screen.getByRole('button', { name: 'Créer ma pharmacie' }))

    await waitFor(() => expect(screen.getByText('Ce mot de passe est trop courant.')).toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Première configuration' })).toBeInTheDocument()
    expect(screen.getByText('2. Le compte du gérant')).toBeInTheDocument()
  })

  it('affiche un échec réseau au lieu de laisser le bouton sans effet', async () => {
    mocks.post.mockRejectedValue(new Error('Moteur local injoignable'))
    render(<Setup />)
    fillAccountAndReachDevices()

    fireEvent.click(screen.getByRole('button', { name: 'Créer ma pharmacie' }))

    await waitFor(() => expect(screen.getByText('Moteur local injoignable')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Créer ma pharmacie' })).toBeEnabled()
  })

  it('refuse les postes ou la durée non entiers ou hors bornes sans appeler le serveur', () => {
    render(<Setup />)
    fillAccountAndReachDevices()

    fireEvent.change(screen.getByLabelText(/Caisses activables/), { target: { value: '1,5' } })
    fireEvent.change(screen.getByLabelText(/Durée de la licence/), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Créer ma pharmacie' }))

    expect(screen.getByText(/Nombre entier entre 1 et 50/)).toBeInTheDocument()
    expect(screen.getByText(/Nombre entier entre 1 et 60/)).toBeInTheDocument()
    expect(mocks.post).not.toHaveBeenCalled()
  })

  it('envoie des entiers validés pour les postes et la durée de licence', async () => {
    mocks.post.mockResolvedValue({
      company: 'Pharmacie Test',
      branch: 'Principale',
      email: 'gerant@pharmacie.test',
      password: 'Pass#2026-test',
      license_key: 'KEY-1',
      license_expires_at: '2027-12-30T00:00:00Z',
      devices: 10,
    })
    render(<Setup />)
    fillAccountAndReachDevices()

    fireEvent.change(screen.getByLabelText(/Caisses activables/), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText(/Durée de la licence/), { target: { value: '24' } })
    fireEvent.click(screen.getByRole('button', { name: 'Créer ma pharmacie' }))

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        '/setup/',
        expect.objectContaining({ devices: 10, months: 24 }),
        { auth: false },
      ),
    )
  })
})
