import { describe, expect, it } from 'vitest'
import {
  ENTRY_FILE_FORMAT,
  ENTRY_FILE_VERSION,
  entryFileName,
  parseEntryFile,
  serializeEntryFile,
  type EntryFile,
} from './entryFile'

function sampleFile(): EntryFile {
  return {
    format: ENTRY_FILE_FORMAT,
    version: ENTRY_FILE_VERSION,
    file_id: 'fiche-test-0001',
    exported_at: '2026-12-31T10:15:00.000Z',
    app: 'NetPharma+',
    source: { company_name: 'Pharmacie test', branch_code: 'BLV01', branch_name: 'Branche test' },
    entry: {
      branch_code: 'BLV01',
      branch_name: 'Branche test',
      supplier: { code: 'FRS-01', name: 'Grossiste Nord', phone: '+243810000000' },
      order_date: '2026-12-30',
      invoice_date: '2026-12-30',
      supplier_invoice_number: 'FAC-2026-118',
      notes: 'Livraison du matin',
      lines: [
        {
          sku: 'PARA-0001',
          product_name: 'Paracétamol 500',
          variant_name: 'Boîte de 20',
          quantity: '12.000',
          unit_cost: '500.00',
          discount_percent: '0',
          margin_type: 'percent',
          margin_value: '35',
          expiry_date: '2027-06-30',
          lot_code: 'LOT-IMP',
        },
      ],
    },
  }
}

describe('fiche d’entrée .npentree', () => {
  it('relit une fiche valide sans perdre les lignes ni les montants', () => {
    const parsed = parseEntryFile(serializeEntryFile(sampleFile()))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.file.file_id).toBe('fiche-test-0001')
    expect(parsed.file.entry.supplier).toMatchObject({ code: 'FRS-01', name: 'Grossiste Nord' })
    expect(parsed.file.entry.lines).toHaveLength(1)
    expect(parsed.file.entry.lines[0]).toMatchObject({
      sku: 'PARA-0001',
      quantity: '12.000',
      unit_cost: '500.00',
      margin_type: 'percent',
      margin_value: '35',
      expiry_date: '2027-06-30',
      lot_code: 'LOT-IMP',
    })
  })

  it('nomme le fichier avec le code fournisseur et la date', () => {
    const name = entryFileName(sampleFile())
    expect(name).toMatch(/^entree-FRS-01-\d{8}-\d{4}\.npentree$/)
  })

  it('refuse un fichier d’un autre format ou d’une autre version', () => {
    const wrongFormat = { ...sampleFile(), format: 'autre.format' }
    expect(parseEntryFile(JSON.stringify(wrongFormat))).toMatchObject({ ok: false })
    const wrongVersion = { ...sampleFile(), version: 2 }
    expect(parseEntryFile(JSON.stringify(wrongVersion))).toMatchObject({ ok: false })
    expect(parseEntryFile('pas du json')).toMatchObject({ ok: false })
  })

  it('refuse une fiche vide, un doublon de SKU ou une quantité invalide', () => {
    const empty = sampleFile()
    empty.entry.lines = []
    expect(parseEntryFile(JSON.stringify(empty))).toMatchObject({ ok: false })

    const duplicate = sampleFile()
    duplicate.entry.lines.push({ ...duplicate.entry.lines[0] })
    expect(parseEntryFile(JSON.stringify(duplicate))).toMatchObject({ ok: false })

    const badQuantity = sampleFile()
    badQuantity.entry.lines[0].quantity = '0'
    expect(parseEntryFile(JSON.stringify(badQuantity))).toMatchObject({ ok: false })
  })
})
