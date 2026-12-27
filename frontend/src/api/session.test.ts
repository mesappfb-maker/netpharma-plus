import { beforeEach, describe, expect, it } from 'vitest'
import { session } from './session'
import type { BranchBrief, SessionUser } from './session'

const branch: BranchBrief = {
  id: 3,
  name: 'Boutique centrale',
  code: 'BC',
  company: 1,
  company_name: 'Pharmacie',
  is_main: true,
  business_type: 'pharmacy',
  enabled_modules: [],
  currency_code: 'CDF',
  currency_symbol: 'FC',
}

function user(overrides: Partial<SessionUser> = {}): SessionUser {
  return {
    id: 1,
    email: 'awa@example.test',
    login_identifier: 'awa',
    full_name: 'Awa',
    phone: '',
    avatar_url: '',
    language: 'fr',
    theme: 'light',
    is_super_admin: false,
    must_change_password: false,
    permissions: ['sale.create', 'sale.discount'],
    roles: ['cashier'],
    branches: [branch],
    default_branch: 3,
    available_companies: [],
    ...overrides,
  }
}

beforeEach(() => {
  session.clear()
  localStorage.clear()
})

describe('session', () => {
  it('accorde les droits par permission et laisse passer le propriétaire', () => {
    expect(session.can('sale.create')).toBe(false)
    session.grant({ access: 'a', refresh: 'r' }, user())
    expect(session.isAuthenticated).toBe(true)
    expect(session.can('sale.create')).toBe(true)
    expect(session.can('settings.manage')).toBe(false)
    expect(session.role).toBe('cashier')
  })

  it('déduit le rôle gérant des permissions sensibles', () => {
    session.grant({ access: 'a', refresh: 'r' }, user({ permissions: ['report.view'], roles: ['manager'] }))
    expect(session.role).toBe('manager')
  })

  it('publie la branche active, sa devise et la persiste', () => {
    session.grant({ access: 'a', refresh: 'r' }, user())
    expect(session.activeBranch?.id).toBe(3)
    expect(session.currencySymbol).toBe('FC')
    expect(JSON.parse(localStorage.getItem('mc.branch') ?? 'null')).toBe(3)
    session.setBranch(null)
    // Sans branche enregistrée, la première branche du compte reste active.
    expect(session.activeBranch?.id).toBe(3)
  })

  it('prévient les abonnés et tout oublie à la déconnexion', () => {
    let calls = 0
    const unsubscribe = session.subscribe(() => {
      calls += 1
    })
    session.grant({ access: 'a', refresh: 'r' }, user())
    expect(calls).toBe(1)
    session.clear()
    expect(calls).toBe(2)
    expect(session.isAuthenticated).toBe(false)
    expect(localStorage.getItem('mc.access')).toBeNull()
    expect(session.can('sale.create')).toBe(false)
    unsubscribe()
    session.clear()
    expect(calls).toBe(2)
  })

  it('mémorise un jeton rotaté sans effacer le précédent si le refresh manque', () => {
    session.grant({ access: 'a', refresh: 'r1' }, user())
    session.setTokens({ access: 'a2', refresh: '' })
    expect(session.access).toBe('a2')
    expect(session.refresh).toBe('r1')
  })

  it('notifie setTokens uniquement quand l’état d’authentification change', () => {
    session.setUser(user())
    expect(session.isAuthenticated).toBe(false)

    let calls = 0
    const unsubscribe = session.subscribe(() => {
      calls += 1
    })
    try {
      session.setTokens({ access: 'a1', refresh: 'r1' })
      expect(session.isAuthenticated).toBe(true)
      expect(calls).toBe(1)

      // Rotation ordinaire pendant que l'utilisateur reste connecté : pas de notification.
      session.setTokens({ access: 'a2', refresh: 'r2' })
      expect(calls).toBe(1)

      // Perte du jeton d'accès avec utilisateur encore présent : changement d'authentification.
      session.setTokens({ access: '', refresh: 'r3' })
      expect(session.isAuthenticated).toBe(false)
      expect(calls).toBe(2)
    } finally {
      unsubscribe()
    }
  })
})
