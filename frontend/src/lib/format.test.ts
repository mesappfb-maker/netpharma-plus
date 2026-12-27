import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENCY,
  money,
  moneyOf,
  monthYearLabel,
  num,
  parseDecimalInput,
  personLabel,
  plural,
  qty,
  qtyOf,
  roleHint,
  roleLabel,
  roleLabels,
  setCurrency,
} from './format'

afterEach(() => setCurrency('FC'))

describe('format · devise et montants', () => {
  it('formate un montant avec des points pour les milliers et la virgule pour les décimales', () => {
    expect(money(1200)).toBe('1.200 FC')
    expect(money(177787616)).toBe('177.787.616 FC')
    expect(money(177787616.5, { decimals: 2 })).toBe('177.787.616,50 FC')
    expect(money(1234.5, { decimals: 2 })).toBe('1.234,50 FC')
    expect(money(1200, { symbol: false })).toBe('1.200')
    expect(qty(1234567)).toBe('1.234.567')
  })

  it('suit la devise réglée par la branche et retombe sur FC', () => {
    setCurrency('$')
    expect(CURRENCY).toBe('$')
    expect(money(5)).toBe('5 $')
    setCurrency('   ')
    expect(money(5)).toBe('5 FC')
    setCurrency(null)
    expect(CURRENCY).toBe('FC')
  })

  it('convertit les chaînes décimales du serveur sans NaN', () => {
    expect(num('1200.00')).toBe(1200)
    expect(num('1 250,5')).toBe(1250.5)
    expect(num('')).toBe(0)
    expect(num(null)).toBe(0)
    expect(num(undefined)).toBe(0)
    expect(num('abc')).toBe(0)
    expect(num(Number.NaN)).toBe(0)
  })

  it('moneyOf et qtyOf acceptent les montants en chaîne', () => {
    expect(moneyOf('1200.00')).toBe('1.200 FC')
    expect(moneyOf('177787616.00')).toBe('177.787.616 FC')
    expect(qtyOf('2.500')).toBe('2,5')
    expect(qty(3)).toBe('3')
  })
})

describe('format · libellés métier', () => {
  it('traduit les rôles connus et laisse les autres lisibles', () => {
    expect(roleLabel('cashier')).toBe('Caissier')
    expect(roleLabel('stock_keeper')).toBe('Magasinier')
    expect(roleLabel('auditeur_externe')).toBe('auditeur externe')
    expect(roleLabels(['manager', 'cashier'])).toBe('Gérant · Caissier')
    expect(roleHint('manager')).toContain('rapports')
    expect(roleHint('inconnu')).toBe('Droits attribués à ce rôle.')
  })

  it('accorde les pluriels en français', () => {
    expect(plural(0, 'client')).toBe('0 client')
    expect(plural(1, 'client')).toBe('1 client')
    expect(plural(4, 'client')).toBe('4 clients')
    expect(plural(3, 'ligne', 'lignes')).toBe('3 lignes')
  })

  it('présente une personne avec ou sans rôle', () => {
    expect(personLabel('Awa', ['cashier'])).toBe('Awa (Caissier)')
    expect(personLabel('Awa')).toBe('Awa')
    expect(personLabel('', ['cashier'])).toBe('')
  })

  it('affiche une péremption en mois/année sans inventer de jour', () => {
    expect(monthYearLabel('2027-03-15')).toBe('03/2027')
    expect(monthYearLabel('2027-03')).toBe('03/2027')
    expect(monthYearLabel('illisible')).toBe('illisible')
  })
})

describe('format · parseDecimalInput', () => {
  it('accepte la virgule, le point et les nombres déjà canoniques', () => {
    expect(parseDecimalInput('12,50')).toBe('12.50')
    expect(parseDecimalInput('12.50')).toBe('12.50')
    expect(parseDecimalInput('1500.50')).toBe('1500.50')
    expect(parseDecimalInput('0')).toBe('0')
    expect(parseDecimalInput('0,05')).toBe('0.05')
    expect(parseDecimalInput(' 12,5 ')).toBe('12.5')
    expect(parseDecimalInput('0012,50')).toBe('12.50')
  })

  it('accepte les milliers par espace, insécable, fine insécable ou apostrophe en groupes de 3', () => {
    expect(parseDecimalInput('1 500,50')).toBe('1500.50')
    expect(parseDecimalInput('1\u00a0500,50')).toBe('1500.50')
    expect(parseDecimalInput('1\u202f500,50')).toBe('1500.50')
    expect(parseDecimalInput("1'500,50")).toBe('1500.50')
    expect(parseDecimalInput('1 500 000')).toBe('1500000')
    expect(parseDecimalInput('12 345')).toBe('12345')
    expect(parseDecimalInput('123 456,789', 3)).toBe('123456.789')
  })

  it('accepte les formats mixtes point+virgule avec le dernier comme décimal', () => {
    expect(parseDecimalInput('1.500,50')).toBe('1500.50')
    expect(parseDecimalInput('1.500.000,25')).toBe('1500000.25')
    expect(parseDecimalInput('1,500.50')).toBe('1500.50')
    expect(parseDecimalInput('1,500,000.75')).toBe('1500000.75')
  })

  it('rejette le vide, les blancs, les lettres, NaN et Infinity', () => {
    expect(parseDecimalInput('')).toBeNull()
    expect(parseDecimalInput('   ')).toBeNull()
    expect(parseDecimalInput(' \u00a0\u202f ')).toBeNull()
    expect(parseDecimalInput('abc')).toBeNull()
    expect(parseDecimalInput('12abc')).toBeNull()
    expect(parseDecimalInput('NaN')).toBeNull()
    expect(parseDecimalInput('Infinity')).toBeNull()
    expect(parseDecimalInput('-Infinity', 2, true)).toBeNull()
    expect(parseDecimalInput('1e3')).toBeNull()
    expect(parseDecimalInput('12 %')).toBeNull()
  })

  it('rejette les séparateurs décimaux multiples et les milliers incohérents', () => {
    expect(parseDecimalInput('12,3,4')).toBeNull()
    expect(parseDecimalInput('1.2.3')).toBeNull()
    expect(parseDecimalInput('1,000,000')).toBeNull()
    expect(parseDecimalInput('1.500.000')).toBe('1500000')
    expect(parseDecimalInput('177.787.616')).toBe('177787616')
    expect(parseDecimalInput('177.78.616')).toBeNull()
    expect(parseDecimalInput('1 50,00')).toBeNull()
    expect(parseDecimalInput('1  500')).toBeNull()
    expect(parseDecimalInput('1234 567')).toBeNull()
    expect(parseDecimalInput('1 500,5 0')).toBeNull()
    expect(parseDecimalInput('1.23,50')).toBeNull()
    expect(parseDecimalInput(',50')).toBeNull()
    expect(parseDecimalInput('12,')).toBeNull()
    expect(parseDecimalInput('12.')).toBeNull()
  })

  it('respecte maxDecimals', () => {
    expect(parseDecimalInput('1,234', 3)).toBe('1.234')
    expect(parseDecimalInput('1,2345', 3)).toBeNull()
    expect(parseDecimalInput('1.234', 2)).toBeNull()
    expect(parseDecimalInput('1.234', 3)).toBe('1.234')
    expect(parseDecimalInput('12,5', 0)).toBeNull()
    expect(parseDecimalInput('12', 0)).toBe('12')
    expect(parseDecimalInput('1.500,123', 2)).toBeNull()
  })

  it('rejette les négatifs sauf allowNegative=true', () => {
    expect(parseDecimalInput('-12,50')).toBeNull()
    expect(parseDecimalInput('-12.50', 2, false)).toBeNull()
    expect(parseDecimalInput('-12,50', 2, true)).toBe('-12.50')
    expect(parseDecimalInput('-1.500,25', 2, true)).toBe('-1500.25')
    expect(parseDecimalInput('- 12,50', 2, true)).toBeNull()
    expect(parseDecimalInput('+12,50')).toBeNull()
    expect(parseDecimalInput('-', 2, true)).toBeNull()
  })
})


it('moneyOf avec décimales sépare milliers par point et décimales par virgule', () => {
  expect(moneyOf('177787616.00', 2)).toBe('177.787.616,00 FC')
  expect(moneyOf('177787616.50', 2)).toBe('177.787.616,50 FC')
  expect(moneyOf('177787616.00')).toBe('177.787.616 FC')
})
