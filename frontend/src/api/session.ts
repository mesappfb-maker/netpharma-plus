export type BranchBrief = {
  id: number
  name: string
  code: string
  company: number
  company_name: string
  company_logo?: string
  is_main: boolean
  business_type: string
  enabled_modules: string[]
  currency_code?: string
  currency_symbol?: string
}

export type SessionUser = {
  id: number
  email: string | null
  username?: string
  login_identifier: string
  full_name: string
  phone: string
  avatar_url: string
  language: string
  theme: string
  is_super_admin: boolean
  must_change_password: boolean
  permissions: string[]
  roles: string[]
  branches: BranchBrief[]
  default_branch: number | null
  available_companies: { id: number; name: string }[]
}

export type Tokens = { access: string; refresh: string }

const ACCESS_KEY = 'mc.access'
const REFRESH_KEY = 'mc.refresh'
const USER_KEY = 'mc.user'
const BRANCH_KEY = 'mc.branch'

/**
 * Un jeton conservé dans localStorage survit à la fermeture de la caisse : rouvrir l'application
 * ne redemandait donc pas le mot de passe, même après un passage en caisse. sessionStorage ne
 * vit que le temps de la fenêtre : présent = simple rechargement (on garde la session), absent =
 * nouveau lancement (on efface la session persistée avant même de construire AuthSession).
 */
const LAUNCH_KEY = 'mc.launched'

function clearPersistedSession(): void {
  try {
    for (const key of [ACCESS_KEY, REFRESH_KEY, USER_KEY, BRANCH_KEY]) localStorage.removeItem(key)
  } catch {
    /* stockage indisponible : rien à effacer */
  }
}

try {
  if (sessionStorage.getItem(LAUNCH_KEY) === null) {
    sessionStorage.setItem(LAUNCH_KEY, '1')
    clearPersistedSession()
  }
} catch {
  // Sans sessionStorage (navigation privée verrouillée), on choisit la sécurité : mot de passe.
  clearPersistedSession()
}

type Listener = () => void

const read = <T,>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

class AuthSession {
  access: string | null = read<string>(ACCESS_KEY)
  refresh: string | null = read<string>(REFRESH_KEY)
  user: SessionUser | null = read<SessionUser>(USER_KEY)
  branchId: number | null = read<number>(BRANCH_KEY)
  private listeners = new Set<Listener>()

  get isAuthenticated(): boolean {
    return Boolean(this.access && this.user)
  }

  /** Branche active (celle de l'en-tête X-Branch-Id), avec sa devise. */
  get activeBranch(): BranchBrief | null {
    if (!this.user) return null
    return this.user.branches.find((b) => b.id === this.branchId) ?? this.user.branches[0] ?? null
  }

  get currencySymbol(): string {
    return this.activeBranch?.currency_symbol || 'FC'
  }

  get role(): 'super' | 'manager' | 'cashier' {
    if (!this.user) return 'cashier'
    if (this.user.is_super_admin) return 'super'
    const codes = this.user.permissions
    if (codes.includes('report.view') || codes.includes('stock.adjust') || codes.includes('settings.manage')) {
      return 'manager'
    }
    return 'cashier'
  }

  can(...codes: string[]): boolean {
    if (!this.user) return false
    return this.user.is_super_admin || codes.some((code) => this.user?.permissions.includes(code))
  }

  grant(tokens: Tokens, user: SessionUser, branch?: BranchBrief | null): void {
    this.access = tokens.access
    this.refresh = tokens.refresh
    this.user = user
    if (branch) this.branchId = branch.id
    else if (user.default_branch) this.branchId = user.default_branch
    localStorage.setItem(ACCESS_KEY, JSON.stringify(this.access))
    localStorage.setItem(REFRESH_KEY, JSON.stringify(this.refresh))
    localStorage.setItem(USER_KEY, JSON.stringify(this.user))
    localStorage.setItem(BRANCH_KEY, JSON.stringify(this.branchId))
    this.emit()
  }

  setBranch(branchId: number | null): void {
    this.branchId = branchId
    localStorage.setItem(BRANCH_KEY, JSON.stringify(branchId))
    this.emit()
  }

  setUser(user: SessionUser): void {
    this.user = user
    localStorage.setItem(USER_KEY, JSON.stringify(user))
    this.emit()
  }

  setTokens(tokens: Tokens): void {
    // Parcimonie : une simple rotation du jeton d'accès ne re-rend pas l'application,
    // mais le passage déconnecté ↔ authentifié doit prévenir les abonnés immédiatement.
    const wasAuthenticated = this.isAuthenticated
    this.access = tokens.access
    localStorage.setItem(ACCESS_KEY, JSON.stringify(tokens.access))
    if (tokens.refresh) {
      this.refresh = tokens.refresh
      localStorage.setItem(REFRESH_KEY, JSON.stringify(tokens.refresh))
    }
    if (this.isAuthenticated !== wasAuthenticated) this.emit()
  }

  clear(): void {
    this.access = null
    this.refresh = null
    this.user = null
    this.branchId = null
    for (const key of [ACCESS_KEY, REFRESH_KEY, USER_KEY, BRANCH_KEY]) localStorage.removeItem(key)
    this.emit()
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

export const session = new AuthSession()
