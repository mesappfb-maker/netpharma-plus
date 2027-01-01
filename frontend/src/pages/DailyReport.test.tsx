import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import DailyReport from './DailyReport'
import { DisplayCurrencyProvider, useDisplayCurrency } from '../lib/displayCurrency'
import type { DailyReport as Report } from '../api/types'

const mocks = vi.hoisted(() => ({
  can: vi.fn((code: string) => code === 'report.financial' || code === 'product.cost'),
  daily: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  reports: { daily: mocks.daily },
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    user: { is_super_admin: true, branches: [{ id: 3, name: 'BELLA LAND & F PHARMA', code: 'BLF01' }] },
    can: mocks.can,
  }),
}))

function rapportDuJour(): Report {
  return {
    perimetre: { branches: [3], fuseau: 'Africa/Kinshasa', noms: ['BELLA LAND & F PHARMA'] },
    devise_reference: { code: 'CDF', symbol: 'FC', nom: 'Franc congolais' },
    periode: { debut: '2026-12-26', fin: '2026-12-26', jours: 1 },
    genere_le: '2026-12-26T21:00:00Z',
    stock: {
      valeur_ouverture: '1000000.00',
      valeur_cloture: '900000.00',
      valeur_vente_ouverture: '1500000.00',
      valeur_vente_cloture: '1350000.00',
      marge_potentielle_ouverture: '500000.00',
      marge_potentielle_cloture: '450000.00',
      unites_ouverture: '100.000',
      unites_cloture: '90.000',
      references_ouverture: 10,
      references_cloture: 9,
      achats: '0.00',
      autres_entrees: '0.00',
      entrees: '0.00',
    },
    ventes: {
      total: '148500.00',
      transactions: 3,
      encaisse: '148500.00',
      credit_accorde: '0.00',
      remises: '0.00',
      taxe: '0.00',
      cout_direct: '14850.00',
      par_caissier: [
        { nom: 'Awa', tickets: 3, total: '148500.00', cout: '14850.00', benefice: '133650.00', marge: '90.00' },
      ],
      par_produit: [
        { sku: 'DOL-1000', nom: 'DOLIPRANE 1000', unites: '22.000', total: '148500.00', cout: '14850.00', benefice: '133650.00', marge: '90.00' },
      ],
      tickets: [
        { numero: 'PH2612001', heure: '09:00', caissier: 'Awa', total: '148500.00', cout: '14850.00', benefice: '133650.00' },
      ],
      retours: { montant: '0.00', nombre: 0 },
    },
    depenses: { total: '10000.00', nombre: 1 },
    resultat: {
      chiffre_affaires: '148500.00',
      stock_initial: '1000000.00',
      achats: '0.00',
      autres_entrees: '0.00',
      entrees_de_marchandise: '0.00',
      stock_final: '900000.00',
      cout_marchandises_vendues: '100000.00',
      cout_direct_des_ventes: '14850.00',
      ecart_cout: '85150.00',
      benefice_brut: '48500.00',
      marge_brute: '32.66',
      taux_de_marque: '48.50',
      depenses_exploitation: '10000.00',
      benefice_net: '38500.00',
      marge_nette: '25.93',
      situation: 'benefice',
    },
    analyse: [
      "Chiffre d'affaires de 148500.00 sur 1 jour(s) d'activité.",
      'Bénéfice brut de 48500.00.',
    ],
  }
}

function Bascule() {
  const { displayCurrency, setDisplayCurrency } = useDisplayCurrency()
  return (
    <button onClick={() => setDisplayCurrency(displayCurrency === 'USD' ? 'CDF' : 'USD')}>basculer-devise</button>
  )
}

function Harness() {
  return (
    <DisplayCurrencyProvider autoFetch={false} initialCurrency="CDF" initialRate={2300}>
      <Bascule />
      <DailyReport />
    </DisplayCurrencyProvider>
  )
}

function dateLocaleAujourdhui() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

describe('Rapport journalier — permissions ET, écriture Excel et devise d’affichage', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.can.mockImplementation((code: string) => code === 'report.financial' || code === 'product.cost')
    mocks.daily.mockReset()
    mocks.daily.mockResolvedValue(rapportDuJour())
  })

  it('refuse l’écran sans report.financial et n’appelle pas le serveur', () => {
    mocks.can.mockImplementation((code: string) => code === 'product.cost')
    render(<Harness />)
    expect(screen.getByText('Accès refusé')).toBeInTheDocument()
    expect(document.body.textContent).toContain("chiffre d'affaires global")
    expect(document.body.textContent).toMatch(/prix d.achat/)
    expect(mocks.daily).not.toHaveBeenCalled()
  })

  it('refuse l’écran sans product.cost et n’appelle pas le serveur', () => {
    mocks.can.mockImplementation((code: string) => code === 'report.financial')
    render(<Harness />)
    expect(screen.getByText('Accès refusé')).toBeInTheDocument()
    expect(mocks.daily).not.toHaveBeenCalled()
  })

  it('charge le jour demandé, écrit au format Excel et bascule en $ avec le montant réel en FC', async () => {
    render(<Harness />)

    await waitFor(() => expect(mocks.daily).toHaveBeenCalled())
    expect(mocks.daily).toHaveBeenCalledWith({ date: dateLocaleAujourdhui(), branche: undefined })

    expect(await screen.findByText('Ventes de la caisse')).toBeInTheDocument()
    expect(screen.getAllByText('148,500 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('≈ 64.57 $').length).toBeGreaterThan(0)

    const analyse = screen.getByText('Ce que dit la période').closest('section') as HTMLElement
    const phrasesCdf = within(analyse).getAllByRole('listitem').map((li) => li.textContent)
    expect(phrasesCdf[0]).toBe("Ventes à la caisse le 26 décembre 2026 : 148,500.00 FC (≈ 64.57 $) pour 3 tickets.")
    expect(phrasesCdf[1]).toContain('Bénéfice brut de 48,500.00 FC (≈ 21.09 $)')

    fireEvent.click(screen.getByRole('button', { name: 'basculer-devise' }))

    await waitFor(() => {
      const phrasesUsd = within(analyse).getAllByRole('listitem').map((li) => li.textContent)
      expect(phrasesUsd[0]).toBe("Ventes à la caisse le 26 décembre 2026 : 64.57 $ (148,500.00 FC) pour 3 tickets.")
    })
    expect(screen.getAllByText('64.57 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('148,500 FC').length).toBeGreaterThan(0)

    // La navigation d'un jour à l'autre interroge le serveur sur la date choisie.
    fireEvent.click(screen.getByRole('button', { name: 'Jour précédent' }))
    await waitFor(() => expect(mocks.daily).toHaveBeenCalledTimes(2))
    const deuxieme = mocks.daily.mock.calls[1][0] as { date: string }
    expect(deuxieme.date).not.toBe(dateLocaleAujourdhui())
    expect(deuxieme.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('permet de choisir une plage de dates « Du … Au … » et interroge le serveur avec debut et fin', async () => {
    render(<Harness />)
    await waitFor(() => expect(mocks.daily).toHaveBeenCalled())
    expect(await screen.findByText('Ventes de la caisse')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Du'), { target: { value: '2026-12-10' } })
    fireEvent.change(screen.getByLabelText('Au'), { target: { value: '2026-12-20' } })

    await waitFor(() => {
      expect(mocks.daily).toHaveBeenLastCalledWith({
        debut: '2026-12-10',
        fin: '2026-12-20',
        branche: undefined,
      })
    })
  })

  it('affiche la valorisation au prix de vente avec le détail coût + marge', async () => {
    render(<Harness />)
    expect(await screen.findByText('Stock au début (prix de vente)')).toBeInTheDocument()
    expect(screen.getByText('Stock à la fin (prix de vente)')).toBeInTheDocument()
    expect(screen.getAllByText('1,500,000.00 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('500,000.00 FC').length).toBeGreaterThan(0)
    expect(screen.getByText('Stock au prix de vente')).toBeInTheDocument()
  })
})
