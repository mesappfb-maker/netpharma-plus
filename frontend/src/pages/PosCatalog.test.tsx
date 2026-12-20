import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { PosCatalog, type Item, type PosCatalogProps } from './PosCatalog'

const CATS = [
  { id: 1, name: 'Antalgiques' },
  { id: 2, name: 'Antibiotiques' },
]

const ITEMS: Item[] = Array.from({ length: 1000 }, (_, index) => {
  const amox = index % 4 === 0
  const id = index + 1
  return {
    variant: { id },
    productId: id,
    name: `${amox ? 'AMOXICILLINE' : 'PARACETAMOL'} ${id} 500 MG CPR`,
    sku: `SKU-${String(id).padStart(4, '0')}`,
    barcode: amox ? `6211${String(id).padStart(9, '0')}` : `6212${String(id).padStart(9, '0')}`,
    price: 1000 + index,
    stock: index % 7 === 0 ? 0 : 25,
    stockState: index % 7 === 0 ? 'out' : 'in',
    minStock: 5,
    unit: 'unit',
    category: amox ? 2 : 1,
    image: '',
    type: 'simple',
    trackStock: true,
    isWeighted: false,
  }
})

function renderCatalog(overrides: Partial<PosCatalogProps> = {}) {
  const props: PosCatalogProps = {
    items: ITEMS,
    cats: CATS,
    loaded: true,
    loading: false,
    error: null,
    onRetry: vi.fn(),
    notice: '',
    branchName: 'Branche test',
    showStockQty: true,
    selectedVariantId: null,
    onSelectVariant: vi.fn(),
    onPick: vi.fn(),
    parkedCount: 0,
    proformaCount: 0,
    onScan: vi.fn(),
    onHold: vi.fn(),
    onProforma: vi.fn(),
    onEquivalents: vi.fn(),
    ...overrides,
  }
  return { props, ...render(<PosCatalog {...props} />) }
}

const rowsOf = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-pos-item]'))

describe('catalogue caisse · recherche et rendu', () => {
  it('n’affiche que le premier palier puis charge la suite', async () => {
    const { container } = renderCatalog()
    expect(rowsOf(container)).toHaveLength(120)

    fireEvent.click(screen.getByRole('button', { name: /Afficher la suite/ }))
    await waitFor(() => expect(rowsOf(container)).toHaveLength(240))
  })

  it('filtre par nom et par SKU sans perdre la saisie, puis revient en effaçant', async () => {
    const { container } = renderCatalog()
    const search = screen.getByPlaceholderText('Rechercher un produit, un SKU, un code-barres…')

    fireEvent.change(search, { target: { value: 'amoxicilline' } })
    await waitFor(() => {
      const rows = rowsOf(container)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((row) => row.textContent?.includes('AMOXICILLINE'))).toBe(true)
    })
    expect(search).toHaveValue('amoxicilline')

    fireEvent.change(search, { target: { value: 'SKU-0005' } })
    await waitFor(() => {
      const rows = rowsOf(container)
      expect(rows).toHaveLength(1)
      expect(rows[0].textContent).toContain('AMOXICILLINE 5 500 MG CPR')
    })

    fireEvent.change(search, { target: { value: '' } })
    await waitFor(() => {
      const rows = rowsOf(container)
      expect(rows).toHaveLength(120)
      expect(rows[0].textContent).toContain('AMOXICILLINE 1')
      expect(rows[1].textContent).toContain('PARACETAMOL 2')
    })
  })

  it('applique les filtres de colonnes et le rayon', async () => {
    const { container } = renderCatalog()
    const skuFilter = screen.getByLabelText('Filtrer par code produit')

    fireEvent.change(skuFilter, { target: { value: '0010' } })
    await waitFor(() => {
      const rows = rowsOf(container)
      expect(rows).toHaveLength(1)
      expect(rows[0].textContent).toContain('PARACETAMOL 10')
    })
    fireEvent.change(skuFilter, { target: { value: '' } })

    fireEvent.change(screen.getByLabelText('Rayon'), { target: { value: '2' } })
    await waitFor(() => {
      const rows = rowsOf(container)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((row) => row.textContent?.includes('AMOXICILLINE'))).toBe(true)
    })
  })

  it('filtre la liste des rayons par le champ de recherche du rayon', async () => {
    const { container } = renderCatalog()
    const select = screen.getByLabelText('Rayon') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      'Tous les rayons (1000)',
      'Antalgiques (750)',
      'Antibiotiques (250)',
    ])

    const catSearch = screen.getByLabelText('Rechercher un rayon')
    fireEvent.change(catSearch, { target: { value: 'antibio' } })
    await waitFor(() => {
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
        'Tous les rayons (1000)',
        'Antibiotiques (250)',
      ])
    })

    fireEvent.change(select, { target: { value: '2' } })
    await waitFor(() => {
      const rows = rowsOf(container)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((row) => row.textContent?.includes('AMOXICILLINE'))).toBe(true)
    })

    fireEvent.change(catSearch, { target: { value: 'xyz' } })
    await waitFor(() => {
      const labels = Array.from(select.options).map((o) => o.textContent)
      expect(labels).toEqual(['Tous les rayons (1000)', 'Antibiotiques (250)'])
    })

    fireEvent.change(select, { target: { value: 'all' } })
    await waitFor(() => {
      const labels = Array.from(select.options).map((o) => o.textContent)
      expect(labels).toEqual(['Tous les rayons (1000)', 'Aucun rayon trouvé'])
    })
  })

  it('sélectionne et ajoute un produit au clic, en liste comme en grille', async () => {
    const onPick = vi.fn()
    const onSelectVariant = vi.fn()
    const { container } = renderCatalog({ onPick, onSelectVariant })

    fireEvent.click(rowsOf(container)[0])
    expect(onSelectVariant).toHaveBeenCalledWith(1)
    expect(onPick).toHaveBeenCalledWith(ITEMS[0])

    fireEvent.click(screen.getByTitle('Vue grille — vignettes'))
    await waitFor(() => expect(container.querySelector('table')).toBeNull())
    expect(rowsOf(container)).toHaveLength(120)
    fireEvent.click(rowsOf(container)[1])
    expect(onSelectVariant).toHaveBeenCalledWith(2)
    expect(onPick).toHaveBeenCalledWith(ITEMS[1])
  })

  it('annonce l’absence de résultat et affiche les actions du catalogue', async () => {
    const onEquivalents = vi.fn()
    const onScan = vi.fn()
    const { container } = renderCatalog({ parkedCount: 2, proformaCount: 1, onEquivalents, onScan })

    expect(screen.getByRole('button', { name: 'En attente (2)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Proforma (1)' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Scanner' }))
    expect(onScan).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Équivalents' }))
    expect(onEquivalents).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByPlaceholderText('Rechercher un produit, un SKU, un code-barres…'), {
      target: { value: 'introuvable-xyz' },
    })
    await waitFor(() => expect(screen.getByText('Aucun produit trouvé')).toBeInTheDocument())
    expect(rowsOf(container)).toHaveLength(0)
  })
})
