import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENCY,
  money,
  moneyOf,
  monthYearLabel,
  num,
  parseDecimalInput,
  parseFcInput,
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
  it('formate un montant avec des virgules pour les milliers et le point pour les décimales (convention Excel)', () => {
    expect(money(1200)).toBe('1,200 FC')
    expect(money(177787616)).toBe('177,787,616 FC')
    expect(money(26016728)).toBe('26,016,728 FC')
    expect(money(177787616.5, { decimals: 2 })).toBe('177,787,616.50 FC')
    expect(money(8554, { decimals: 2 })).toBe('8,554.00 FC')
    expect(money(1234.5, { decimals: 2 })).toBe('1,234.50 FC')
    expect(money(1200, { symbol: false })).toBe('1,200')
    expect(qty(1234567)).toBe('1,234,567')
    expect(qty(92691)).toBe('92,691')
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
    expect(num('1,234.56')).toBe(1234.56)
    expect(num('1,200')).toBe(1200)
    expect(num('0,500')).toBe(0.5)
    expect(num('')).toBe(0)
    expect(num(null)).toBe(0)
    expect(num(undefined)).toBe(0)
    expect(num('abc')).toBe(0)
    expect(num(Number.NaN)).toBe(0)
  })

  it('moneyOf et qtyOf acceptent les montants en chaîne', () => {
    expect(moneyOf('1200.00')).toBe('1,200 FC')
    expect(moneyOf('177787616.00')).toBe('177,787,616 FC')
    expect(qtyOf('2.500')).toBe('2.5')
    expect(qtyOf('12.000')).toBe('12')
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
    expect(parseDecimalInput('1 500,25')).toBe('1500.25')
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
    expect(parseDecimalInput('1,000,000')).toBe('1000000')
    expect(parseDecimalInput('12,34,567')).toBeNull()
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
    expect(parseDecimalInput('1,234', 3)).toBe('1234')
    expect(parseDecimalInput('1.234', 3)).toBe('1.234')
    expect(parseDecimalInput('1,2345', 3)).toBeNull()
    expect(parseDecimalInput('1.234', 2)).toBeNull()
    expect(parseDecimalInput('12,5', 0)).toBeNull()
    expect(parseDecimalInput('12', 0)).toBe('12')
    expect(parseDecimalInput('1.500,123', 2)).toBeNull()
  })

  it('applique une seule grammaire Excel partout (montants et quantités)', () => {
    expect(parseDecimalInput('13,800')).toBe('13800')
    expect(parseDecimalInput('8,554.00')).toBe('8554.00')
    expect(parseDecimalInput('12,500')).toBe('12500')
    expect(parseDecimalInput('12,500', 3)).toBe('12500')
    expect(parseDecimalInput('12,50')).toBe('12.50')
    expect(parseDecimalInput('12,5')).toBe('12.5')
    expect(parseDecimalInput('1 500,000', 3)).toBeNull()
    expect(parseDecimalInput('0,500', 3)).toBe('0.500')
    expect(parseDecimalInput('0,500')).toBeNull()
    expect(parseDecimalInput('1.234', 3)).toBe('1.234')
    expect(parseDecimalInput('1.234')).toBeNull()
    expect(parseDecimalInput('1,234', 3)).toBe('1234')
    expect(parseDecimalInput('123 456,789', 3)).toBeNull()
    expect(parseDecimalInput('1 500,50')).toBe('1500.50')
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


it('moneyOf avec décimales sépare milliers par virgule et décimales par point', () => {
  expect(moneyOf('177787616.00', 2)).toBe('177,787,616.00 FC')
  expect(moneyOf('177787616.50', 2)).toBe('177,787,616.50 FC')
  expect(moneyOf('177787616.00')).toBe('177,787,616 FC')
})

describe('format · parseFcInput (montants en francs façon Excel)', () => {
  it('lit la virgule de milliers et le point décimal sans fausser le montant', () => {
    expect(parseFcInput('13,800')).toBe('13800')
    expect(parseFcInput('1,000')).toBe('1000')
    expect(parseFcInput('8,554.00')).toBe('8554.00')
    expect(parseFcInput('1,500,000')).toBe('1500000')
    expect(parseFcInput('26,016,728')).toBe('26016728')
  })

  it('garde la virgule décimale quand elle ne forme pas un groupe de milliers', () => {
    expect(parseFcInput('12,50')).toBe('12.50')
    expect(parseFcInput('12,5')).toBe('12.5')
    expect(parseFcInput('13800,00')).toBe('13800.00')
    expect(parseFcInput('1 500')).toBe('1500')
  })

  it('refuse les montants ambigus ou invalides (jamais 13,8 pour 13 800)', () => {
    expect(parseFcInput('13.800')).toBeNull()
    expect(parseFcInput('12,3,4')).toBeNull()
    expect(parseFcInput('abc')).toBeNull()
    expect(parseFcInput('')).toBeNull()
    expect(parseFcInput('-50')).toBeNull()
  })
})

describe('format · ambiguïté virgule/point éliminée', () => {
  it('ne lit jamais 0,500 comme 500 FC', () => {
    expect(parseFcInput('0,500')).toBeNull()
    expect(parseDecimalInput('0,500')).toBeNull()
    expect(parseDecimalInput('0,500', 3)).toBe('0.500')
    expect(parseFcInput('0,50')).toBe('0.50')
    expect(parseFcInput('0,5')).toBe('0.5')
    expect(parseFcInput('00,500')).toBeNull()
    expect(parseFcInput('0,500,000')).toBeNull()
    expect(parseFcInput('0.500,00')).toBeNull()
    expect(parseDecimalInput('00.500,50')).toBeNull()
    expect(parseDecimalInput('0 500')).toBeNull()
  })

  it('applique la convention Excel sans mouvement de virgule silencieux', () => {
    expect(parseFcInput('1,234')).toBe('1234')
    expect(parseDecimalInput('1,234', 3)).toBe('1234')
    expect(parseDecimalInput('1.234', 3)).toBe('1.234')
    expect(parseFcInput('1,234,567.89')).toBe('1234567.89')
    expect(parseFcInput('1,23')).toBe('1.23')
    expect(parseFcInput('1234,56')).toBe('1234.56')
    expect(parseFcInput('1234,567')).toBeNull()
    expect(parseFcInput('1,23,456')).toBeNull()
    expect(parseFcInput('12,3,4')).toBeNull()
  })
})
