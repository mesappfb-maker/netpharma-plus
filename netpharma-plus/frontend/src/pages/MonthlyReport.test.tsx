import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import MonthlyReport from './MonthlyReport'
import { DisplayCurrencyProvider, useDisplayCurrency } from '../lib/displayCurrency'
import type { MonthlyReport as Report, ReportStockAlert } from '../api/types'

const BRANCH = {
  id: 3,
  name: 'BELLA LAND & F PHARMA',
  code: 'BLF01',
  company: 7,
  company_name: 'Pharmacie test',
  is_main: false,
  business_type: 'pharmacy',
  enabled_modules: ['catalogue', 'stock', 'pos'],
}

const mocks = vi.hoisted(() => ({
  monthly: vi.fn(),
  monthlyFile: vi.fn(),
}))

vi.mock('../api/resources', () => ({
  reports: { monthly: mocks.monthly, monthlyFile: mocks.monthlyFile },
  platform: { currentRate: vi.fn() },
}))

vi.mock('../components/AppShell', () => ({
  useApp: () => ({
    user: { is_super_admin: true, branches: [BRANCH] },
    branch: BRANCH,
    can: () => true,
  }),
}))

const alerte = (sku: string, nom: string, valeur = '0.00'): ReportStockAlert => ({
  sku,
  nom,
  variante: 'Boîte',
  branche: 'Magasin principal',
  quantite: '0.000',
  disponible: '0.000',
  valeur,
})

const RUPTURE = alerte('SIM-001', 'Produit rupture')
const DORMANTS = Array.from({ length: 40 }, (_, i) => alerte(`SIM-D${i + 1}`, `Produit dormant ${i + 1}`))

/** Le mois de décembre 2026 tel qu'il ressort du carnet de BELLA LAND & F PHARMA (moteur figé). */
function rapportDecembre(): Report {
  return {
    perimetre: { branches: [3], fuseau: 'Africa/Kinshasa', noms: ['BELLA LAND & F PHARMA · Magasin principal'] },
    periode: { debut: '2026-12-01', fin: '2026-12-31', jours: 31 },
    genere_le: '2026-12-29T07:30:00Z',
    ventes: {
      total: '197100.00',
      transactions: 3,
      encaisse: '197100.00',
      credit_accorde: '0.00',
      remises: '0.00',
      taxe: '0.00',
      cout_direct: '146000.00',
      moyenne_par_jour: '197100.00',
      jours_actifs: 1,
      jour_record: { date: '2026-12-26', total: '197100.00' },
      par_jour: [{ date: '2026-12-26', total: '197100.00', transactions: 3 }],
      par_rayon: [{ categorie: 'Médicaments', total: '197100.00', unites: '3.000' }],
      par_caissier: [{ nom: 'Ahmed', total: '197100.00', transactions: 3 }],
      par_reglement: [{ mode: 'cash', total: '197100.00', nombre: 3 }],
      par_produit: [{ sku: 'SIM-001', nom: 'Produit test', unites: '3.000', total: '197100.00' }],
      produit_le_plus_vendu: { sku: 'SIM-001', nom: 'Produit test', unites: '3.000', total: '197100.00' },
      produit_le_moins_vendu: { sku: 'SIM-001', nom: 'Produit test', unites: '3.000', total: '197100.00' },
      retours: { montant: '0.00', nombre: 0 },
    },
    achats: {
      marchandises: '4738067.00',
      receptions: 1,
      factures: 1,
      commandes: 1,
      par_fournisseur: [{ fournisseur: 'Fournisseur A', total: '4738067.00', receptions: 1 }],
    },
    inventaire: {
      stock_initial: '939965250.00',
      stock_final: '944606002.46',
      entrees: '4757958.00',
      sorties: '146000.00',
      unites_initiales: '92691.000',
      unites_finale: '92691.000',
      references_initiales: 100,
      references_finales: 100,
      ecarts_inventaire: '19891.00',
      pertes_constatees: '0.00',
      par_nature: [{ nature: 'Entrées', code: 'in', quantite: '100.000', valeur: '4757958.00' }],
      stocks_actuels: { rupture: [RUPTURE], dormants: DORMANTS, faible_rotation: [] },
    },
    depenses: { total: '0.00', nombre: 0, par_famille: [], detail: [] },
    resultat: {
      chiffre_affaires: '197100.00',
      stock_initial: '939965250.00',
      achats: '4738067.00',
      autres_entrees: '19891.00',
      entrees_de_marchandise: '4757958.00',
      stock_final: '944606002.46',
      cout_marchandises_vendues: '117205.30',
      cout_direct_des_ventes: '146000.00',
      ecart_cout: '-28794.70',
      benefice_brut: '79894.70',
      marge_brute: '40.54',
      taux_de_marque: '59.46',
      depenses_exploitation: '0.00',
      benefice_net: '79894.70',
      marge_nette: '40.54',
      situation: 'benefice',
    },
    produits: { forte_marge: [], rupture: [RUPTURE], dormants: DORMANTS, faible_rotation: [] },
    comparaison: {
      periode_precedente: { debut: '2026-11-01', fin: '2026-11-30' },
      ventes: { actuel: '197100.00', precedent: '0.00', evolution: null },
      transactions: { actuel: 3, precedent: 3, evolution: null },
      achats: { actuel: '4738067.00', precedent: '0.00', evolution: null },
      depenses: { actuel: '0.00', precedent: '0.00', evolution: null },
      benefice_brut: { actuel: '79894.70', precedent: '0.00', evolution: null },
      benefice_net: { actuel: '79894.70', precedent: '0.00', evolution: null },
      stock_final: { actuel: '944606002.46', precedent: '939965250.00', evolution: '0.49' },
    },
    // Le moteur figé renvoie ces phrases à l'ancienne écriture : elles ne doivent jamais s'afficher telles quelles.
    analyse: [
      'Chiffre d’affaires de 197.100,00 sur 1 jour(s) d’activité.',
      'Coût des marchandises vendues : 117.205,30 (écart de -28.794,70 avec le coût direct des lignes de vente).',
      'Bénéfice brut de 79.894,70, soit une marge brute de 40,54 %.',
      'Dépenses d’exploitation de 0,00 : le commerce a réalisé un bénéfice net de 79.894,70.',
      'La valeur du stock a augmenté de 0,49 % par rapport à la période précédente.',
      '1 référence(s) sont en rupture de stock.',
      '40 référence(s) dorment : aucune vente depuis 45 jours.',
      'Les écarts d’inventaire portent sur 19.891,00 : à contrôler (casse, vol, saisie).',
      'La meilleure journée reste le 26 décembre 2026 avec 197.100,00.',
    ],
  }
}

const PHRASES_CDF = [
  'Chiffre d’affaires de 197,100.00 FC (≈ 85.70 $) sur 1 jour(s) d’activité.',
  'Coût des marchandises vendues : 117,205.30 FC (≈ 50.96 $) (écart de -28,794.70 FC (≈ -12.52 $) avec le coût direct des lignes de vente).',
  'Bénéfice brut de 79,894.70 FC (≈ 34.74 $), soit une marge brute de 40.54 %.',
  'Dépenses d’exploitation de 0.00 FC (≈ 0.00 $) : le commerce a réalisé un bénéfice net de 79,894.70 FC (≈ 34.74 $).',
  'La valeur du stock a augmenté de 0.49 % par rapport à la période précédente.',
  '1 référence(s) sont en rupture de stock.',
  '40 référence(s) dorment : aucune vente depuis 45 jours.',
  'Les écarts d’inventaire portent sur 19,891.00 FC (≈ 8.65 $) : à contrôler (casse, vol, saisie).',
  'La meilleure journée reste le 26 décembre 2026 avec 197,100.00 FC (≈ 85.70 $).',
]

const PHRASES_USD = [
  'Chiffre d’affaires de 85.70 $ (197,100.00 FC) sur 1 jour(s) d’activité.',
  'Coût des marchandises vendues : 50.96 $ (117,205.30 FC) (écart de -12.52 $ (-28,794.70 FC) avec le coût direct des lignes de vente).',
  'Bénéfice brut de 34.74 $ (79,894.70 FC), soit une marge brute de 40.54 %.',
  'Dépenses d’exploitation de 0.00 $ (0.00 FC) : le commerce a réalisé un bénéfice net de 34.74 $ (79,894.70 FC).',
  'La valeur du stock a augmenté de 0.49 % par rapport à la période précédente.',
  '1 référence(s) sont en rupture de stock.',
  '40 référence(s) dorment : aucune vente depuis 45 jours.',
  'Les écarts d’inventaire portent sur 8.65 $ (19,891.00 FC) : à contrôler (casse, vol, saisie).',
  'La meilleure journée reste le 26 décembre 2026 avec 85.70 $ (197,100.00 FC).',
]

const ANCIENNE_ECRITURE = ['197.100,00', '117.205,30', '40,54', '19.891,00', '28.794,70', '79.894,70', '0,49']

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
      <MonthlyReport />
    </DisplayCurrencyProvider>
  )
}

function phrasesDuMois() {
  const card = screen.getByText('Ce que dit le mois').closest('section') as HTMLElement
  return within(card)
    .getAllByRole('listitem')
    .map((li) => li.textContent)
}

describe('Rapport mensuel — écriture Excel et devise d’affichage', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mocks.monthly.mockReset()
    mocks.monthlyFile.mockReset()
    mocks.monthly.mockResolvedValue(rapportDecembre())
  })

  it('écrit « Ce que dit le mois » au format Excel (virgule de milliers, point décimal) et avec l’équivalent $ en FC', async () => {
    render(<Harness />)

    await waitFor(() => expect(mocks.monthly).toHaveBeenCalled())
    const filtre = mocks.monthly.mock.calls[0][0] as { mois: string; branche?: number }
    expect(filtre.mois).toMatch(/^\d{4}-\d{2}$/)
    expect(filtre.branche).toBeUndefined()

    expect(phrasesDuMois()).toEqual(PHRASES_CDF)

    // Les grands montants et pourcentages de la page suivent la même écriture.
    expect(screen.getAllByText('197,100 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('≈ 85.70 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('79,895 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('40.54 %').length).toBeGreaterThan(0)
    expect(screen.getAllByText('944,606,002.46 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('≈ 410,698.26 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('≈ 408,680.54 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('≈ 2,068.68 $').length).toBeGreaterThan(0)

    const texte = document.body.textContent ?? ''
    for (const ancien of ANCIENNE_ECRITURE) expect(texte).not.toContain(ancien)
  })

  it('bascule toute la page en dollars (montants, analyse et aperçu avant impression)', async () => {
    render(<Harness />)
    expect(await screen.findByText('Ce que dit le mois')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'basculer-devise' }))

    const card = screen.getByText('Ce que dit le mois').closest('section') as HTMLElement
    await waitFor(() =>
      expect(within(card).getAllByRole('listitem').map((li) => li.textContent)).toEqual(PHRASES_USD),
    )

    // KPI en $ avec le montant réellement enregistré en FC en petit dessous.
    expect(screen.getAllByText('85.70 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('197,100 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('410,698.26 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('944,606,002.46 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('40.54 %').length).toBeGreaterThan(0)
    expect(screen.getAllByText('408,680.54 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('939,965,250 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('2,060.03 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('4,738,067 FC').length).toBeGreaterThan(0)
    expect(screen.getAllByText('8.65 $').length).toBeGreaterThan(0)
    expect(screen.getAllByText('19,891 FC').length).toBeGreaterThan(0)

    const texte = document.body.textContent ?? ''
    for (const ancien of ANCIENNE_ECRITURE) expect(texte).not.toContain(ancien)

    // L'aperçu avant impression suit aussi la devise choisie.
    fireEvent.click(screen.getByRole('button', { name: 'Imprimer' }))
    const printRoot = document.getElementById('print-root') as HTMLElement
    expect(printRoot).not.toBeNull()
    expect(await within(printRoot).findByText('Rapport mensuel')).toBeInTheDocument()
    expect(printRoot.textContent).toContain('410,698.26 $ (944,606,002.46 FC)')
    expect(printRoot.textContent).toContain('Chiffre d’affaires de 85.70 $ (197,100.00 FC) sur 1 jour(s) d’activité.')
    const phrasesImpression = within(printRoot)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(phrasesImpression).toEqual(PHRASES_USD)
    for (const ancien of ANCIENNE_ECRITURE) expect(printRoot.textContent).not.toContain(ancien)

    // Retour en FC : la page revient en francs avec l'équivalent $.
    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }))
    fireEvent.click(screen.getByRole('button', { name: 'basculer-devise' }))
    await waitFor(() =>
      expect(within(card).getAllByRole('listitem').map((li) => li.textContent)).toEqual(PHRASES_CDF),
    )
    expect(screen.getAllByText('197,100 FC').length).toBeGreaterThan(0)
  })
})
