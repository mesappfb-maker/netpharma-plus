import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENCY,
  money,
  moneyOf,
  monthYearLabel,
  num,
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
  it('formate un montant avec le symbole courant et des espaces insécables', () => {
    expect(money(1200)).toBe('1\u00a0200 FC')
    expect(money(1234.5, { decimals: 2 })).toBe('1\u00a0234,50 FC')
    expect(money(1200, { symbol: false })).toBe('1\u00a0200')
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
    expect(moneyOf('1200.00')).toBe('1\u00a0200 FC')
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
