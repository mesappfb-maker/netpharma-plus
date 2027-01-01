import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { Badge, Icon, icons, cx, Button, Modal, ServerRemedy } from './ui'
import { AlertsBell } from './AlertsBell'
import { PasswordModal } from './PasswordModal'
import { ListZoom } from './ListZoom'
import { ScreenGuard } from './ScreenGuard'
import { CurrencySwitcher } from './CurrencySwitcher'
import { DisplayCurrencyProvider } from '../lib/displayCurrency'
import { useAlerts } from '../lib/useAlerts'
import { auth } from '../api/resources'
import {
  ensureServer,
  MAX_ATTEMPTS,
  network,
  queue,
  recoverJournal,
  startSyncWatchdog,
  sync,
  type Net,
  type ServerIdentity,
} from '../api/client'
import { outbox, type QueuedRequest } from '../api/offline'
import { session, type BranchBrief, type SessionUser } from '../api/session'
import { roleLabels, setCurrency } from '../lib/format'
import { useOnlineOrdersStore, useOnlineOrdersSync } from '../lib/onlineOrdersStore'
import { installEnterNavigation } from '../lib/enterNavigation'
import { mediaUrl } from '../lib/media'
import { purgeApiCache } from '../pwa'

type AppState = {
  user: SessionUser | null
  branch: BranchBrief | null
  setBranch: (b: BranchBrief) => void
  theme: 'light' | 'dark'
  toggleTheme: () => void
  net: Net
  /** Serveur effectivement joint (identité, édition, port) — découvert au démarrage et au retour du réseau. */
  server: ServerIdentity | null
  pendingSync: QueuedRequest[]
  /** Écritures refusées par le serveur, sorties du jeu de la synchro automatique. */
  quarantined: number
  can: (...codes: string[]) => boolean
  logout: () => void
  /** Met à jour le profil en mémoire et dans la session (ex. mot de passe temporaire levé). */
  setUserPatch: (patch: Partial<SessionUser>) => void
}

const Ctx = createContext<AppState | null>(null)

export const useApp = () => {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useApp doit être utilisé dans AppProvider')
  return ctx
}

/**
 * Une entrée de menu est visible si l'une des permissions de `codes` est accordée (OU) ET si
 * toutes celles de `allCodes` le sont aussi (ET) — nécessaire pour les rapports financiers qui
 * exigent à la fois `report.financial` et `product.cost`.
 */
type NavItem = { to: string; label: string; icon: string; codes: string[]; allCodes?: string[] }

const canSeeNav = (can: (...codes: string[]) => boolean, item: NavItem) =>
  can(...item.codes) && (item.allCodes ?? []).every((code) => can(code))

/**
 * Deux entrées restent directes — le tableau de bord et la caisse — puis tout le reste est rangé
 * en sections dépliables : treize lignes d'un coup ne se lisent pas sur un poste étroit.
 */
const DIRECT: NavItem[] = [
  { to: '/app/pilotage', label: 'Pilotage', icon: icons.phone, codes: [] },
  { to: '/app/dashboard', label: 'Tableau de bord', icon: icons.dashboard, codes: [] },
  { to: '/app/notifications', label: 'Notifications', icon: icons.bell, codes: [] },
  { to: '/app/pos', label: 'Caisse (POS)', icon: icons.pos, codes: ['sale.create'] },
]

const GROUPS: { label: string; icon: string; items: NavItem[] }[] = [
  {
    label: 'Ventes & clients',
    icon: icons.receipt,
    items: [
      { to: '/app/ventes', label: 'Ventes & retours', icon: icons.receipt, codes: ['sale.view'] },
      { to: '/app/commandes-en-ligne', label: 'Commandes en ligne', icon: icons.phone, codes: ['sale.view'] },
      { to: '/app/promotions', label: 'Promotions', icon: icons.promo, codes: ['promotion.manage'] },
      { to: '/app/clients', label: 'Clients & crédit', icon: icons.users, codes: ['customer.view'] },
    ],
  },
  {
    label: 'Achats & stock',
    icon: icons.truck,
    items: [
      { to: '/app/achats', label: 'Fournisseurs & achats', icon: icons.truck, codes: ['supplier.manage', 'purchase.manage'] },
      { to: '/app/requisition', label: 'Réquisition des produits', icon: icons.list, codes: ['purchase.manage', 'report.view'] },
      { to: '/app/entrees', label: 'Entrées de stock', icon: icons.download, codes: ['purchase.manage'] },
      { to: '/app/stocks', label: 'Stocks & transferts', icon: icons.stock, codes: ['stock.view'] },
      { to: '/app/inventaire', label: 'Inventaire tournant', icon: icons.scan, codes: ['stock.count', 'stock.quantity'] },
    ],
  },
  {
    label: 'Catalogue',
    icon: icons.box,
    items: [
      { to: '/app/produits', label: 'Produits', icon: icons.box, codes: ['product.view'] },
      { to: '/app/catalogue-reference', label: 'Catalogue de référence', icon: icons.list, codes: ['product.view'] },
      { to: '/app/categories', label: 'Rayons du catalogue', icon: icons.grid, codes: ['product.view'] },
    ],
  },
  {
    label: 'Fond de caisse & dépenses',
    icon: icons.cash,
    items: [
      { to: '/app/caisse', label: 'Séances & fond de caisse', icon: icons.cash, codes: ['cash.view'] },
      { to: '/app/depenses', label: 'Nouvelle dépense', icon: icons.expense, codes: ['expense.manage'] },
    ],
  },
  {
    label: 'Pilotage',
    icon: icons.report,
    items: [
      { to: '/app/rapports', label: 'Rapports', icon: icons.report, codes: ['report.view'] },
      { to: '/app/rapport-journalier', label: 'Rapport journalier', icon: icons.list, codes: ['report.financial'], allCodes: ['product.cost'] },
      { to: '/app/rapport-mensuel', label: 'Rapport mensuel', icon: icons.list, codes: ['report.financial'], allCodes: ['product.cost'] },
      { to: '/app/parametres', label: 'Paramètres', icon: icons.settings, codes: ['settings.manage'] },
    ],
  },
]

/** Liste à plat : le titre de l'écran et le menu mobile cherchent un chemin, peu importe la section. */
const NAV: NavItem[] = [...DIRECT, ...GROUPS.flatMap((group) => group.items)]

const NET_LABEL: Record<Net, { text: string; tone: 'green' | 'amber' | 'red' | 'blue' }> = {
  online: { text: 'En ligne', tone: 'green' },
  syncing: { text: 'Enregistrement…', tone: 'blue' },
  offline: { text: 'Hors-ligne', tone: 'amber' },
  error: { text: 'Caisse indisponible', tone: 'red' },
}

/** Un incident d'écran se raconte avec le nom du menu, jamais avec « /app/entrees ». */
const screenTitle = (path: string) => NAV.find((item) => item.to === path)?.label ?? 'Caisse'

/** Date du bandeau calculée hors du rendu pour ne pas violer la pureté du composant. */
const HEADER_DATE_LABEL = new Date().toLocaleDateString('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

const initials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')

export function AppProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<'light' | 'dark'>(session.user?.theme === 'dark' ? 'dark' : 'light')
  const [user, setUser] = useState<SessionUser | null>(session.user)
  const [branch, setBranchState] = useState<BranchBrief | null>(
    session.user?.branches.find((b) => b.id === session.branchId) ?? session.user?.branches[0] ?? null,
  )
  const [net, setNet] = useState<Net>(network.state)
  const [pendingSync, setPending] = useState<QueuedRequest[]>([])
  const [server, setServer] = useState<ServerIdentity | null>(null)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }, [theme])

  useEffect(() => {
    setCurrency(branch?.currency_symbol)
  }, [branch])

  useEffect(
    () =>
      session.subscribe(() => {
        const next = session.user
        setUser(next)
        setBranchState(next?.branches.find((b) => b.id === session.branchId) ?? next?.branches[0] ?? null)
      }),
    [],
  )

  useEffect(() => network.subscribe(setNet), [])

  useEffect(() => {
    void (async () => {
      // On branche d'abord la caisse sur le serveur qui répond vraiment : le lanceur local a pu
      // prendre le 8001 cette nuit, et une écriture partie vers le port d'un logiciel tiers serait
      // perdue sans le moindre message d'erreur.
      setServer(await ensureServer())
      await outbox.init()
      await recoverJournal()
      if (outbox.pending > 0) await sync()
    })()
    startSyncWatchdog()
    return outbox.subscribe(setPending)
  }, [])

  useEffect(() => {
    if (net !== 'online') return
    void ensureServer().then(setServer)
  }, [net])

  const value = useMemo<AppState>(
    () => ({
      user,
      branch,
      setBranch: (next: BranchBrief) => {
        setBranchState(next)
        session.setBranch(next.id)
        void auth.switchBranch(next.id).catch(() => undefined)
      },
      theme,
      toggleTheme: () => {
        const next = theme === 'light' ? 'dark' : 'light'
        setTheme(next)
        if (session.user) session.setUser({ ...session.user, theme: next })
        void auth.updateProfile({ theme: next }).catch(() => undefined)
      },
      net,
      server,
      pendingSync,
      quarantined: pendingSync.filter((row) => row.attempts >= MAX_ATTEMPTS).length,
      can: (...codes: string[]) => !codes.length || session.can(...codes),
      logout: () => {
        const refresh = session.refresh
        session.clear()
        purgeApiCache()
        void auth.logout(refresh).catch(() => undefined)
      },
      setUserPatch: (patch) => {
        if (!user) return
        const next = { ...user, ...patch }
        session.setUser(next)
        setUser(next)
      },
    }),
    [user, branch, theme, net, server, pendingSync],
  )
  return (
    <Ctx.Provider value={value}>
      <DisplayCurrencyProvider>{children}</DisplayCurrencyProvider>
    </Ctx.Provider>
  )
}

/** Une ligne de menu : le badge de la file d'attente reste accroché à Paramètres. */
function NavRow({ item, quarantined, child }: { item: NavItem; quarantined: number; child?: boolean }) {
  const { orders: onlineOrders } = useOnlineOrdersStore()
  const newOnlineOrders =
    item.to === '/app/commandes-en-ligne' ? onlineOrders.filter((order) => order.status === 'nouvelle').length : 0
  return (
    <NavLink
      to={item.to}
      className={({ isActive }) =>
        cx(
          'flex items-center gap-3 px-3 text-sm font-medium transition',
          child ? 'py-2 pl-11 text-[13px]' : 'py-2.5',
          child && 'border-l-2 border-slate-200/70 dark:border-white/10',
          isActive
            ? 'bg-brand-700 text-white'
            : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10',
        )
      }
    >
      <Icon path={item.icon} className="h-[18px] w-[18px]" />
      {item.label}
      {item.to === '/app/parametres' && quarantined > 0 && (
        <span className="ml-auto bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{quarantined}</span>
      )}
      {newOnlineOrders > 0 && (
        <span className="ml-auto bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{newOnlineOrders}</span>
      )}
    </NavLink>
  )
}

/** Section dépliable : le titre reste cliquable pour ne jamais cacher un écran derrière deux clics. */
function NavGroup({
  group,
  open,
  onToggle,
  quarantined,
}: {
  group: { label: string; icon: string; items: NavItem[] }
  open: boolean
  onToggle: () => void
  quarantined: number
}) {
  const location = useLocation()
  const active = group.items.some((item) => item.to === location.pathname)
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cx(
          'flex w-full items-center gap-3 px-3 py-2.5 text-sm font-semibold transition',
          active
            ? 'text-brand-700 dark:text-brand-200'
            : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10',
        )}
      >
        <Icon path={group.icon} className="h-[18px] w-[18px]" />
        {group.label}
        <Icon
          path={icons.chevron}
          className={cx('ml-auto h-4 w-4 text-slate-400 transition-transform', open && 'rotate-90')}
        />
      </button>
      {open && (
        <div className="space-y-0.5">
          {group.items.map((item) => (
            <NavRow key={item.to} item={item} quarantined={quarantined} child />
          ))}
        </div>
      )}
    </div>
  )
}

function Sidebar() {
  const { branch, can, quarantined } = useApp()
  const location = useLocation()
  const groups = GROUPS.map((group) => ({ ...group, items: group.items.filter((n) => canSeeNav(can, n)) })).filter(
    (group) => group.items.length > 0,
  )
  // La section de l'écran affiché suit la navigation ; une seule section ouverte à la fois, sinon
  // le menu redevient la longue liste que le gérant veut éviter.
  const screenGroup = groups.find((group) => group.items.some((n) => location.pathname.startsWith(n.to)))?.label ?? null
  const [open, setOpen] = useState<string | null>(screenGroup)
  useEffect(() => setOpen(screenGroup), [screenGroup])

  return (
    <aside className="hidden w-[248px] shrink-0 flex-col border-r border-line bg-white px-3 py-4 lg:flex dark:border-white/10 dark:bg-slate-950">
      <div className="mb-6 flex items-center gap-3 px-2">
        {branch?.company_logo ? (
          <img src={mediaUrl(branch.company_logo)} alt="" className="h-10 w-10 border border-line bg-white object-cover dark:border-white/10" />
        ) : (
          <img src="/icons/icon-192.png" alt="" className="h-10 w-10" />
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold leading-tight text-slate-900 dark:text-white">{branch?.company_name ?? 'NetPharma+'}</p>
          <p className="text-[11px] tracking-wide text-slate-500">Gestion de la pharmacie</p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto">
        {DIRECT.filter((n) => canSeeNav(can, n)).map((item) => (
          <NavRow key={item.to} item={item} quarantined={quarantined} />
        ))}
        {groups.map((group) => (
          <NavGroup
            key={group.label}
            group={group}
            open={open === group.label}
            onToggle={() => setOpen(open === group.label ? null : group.label)}
            quarantined={quarantined}
          />
        ))}
      </nav>

      <div className="mt-4 border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Branche active</p>
        <p className="mt-1 text-sm font-bold text-slate-800 dark:text-slate-100">{branch?.name ?? 'Aucune branche'}</p>
        <p className="text-xs text-slate-500">
          {branch ? `${branch.code} · ${branch.company_name}` : 'Sélectionnez une branche'}
        </p>
        {branch && (
          <Badge tone="slate" className="mt-2 capitalize">
            {branch.business_type}
          </Badge>
        )}
      </div>
    </aside>
  )
}

function Topbar({
  sidebarOpen,
  onToggleSidebar,
  onShowShortcuts,
}: {
  sidebarOpen: boolean
  onToggleSidebar: () => void
  onShowShortcuts: () => void
}) {
  const { branch, setBranch, user, theme, toggleTheme, net, server, pendingSync, quarantined, can, logout } = useApp()
  // Synchronise les commandes en ligne pour toute l'application : badge du menu, cloche et
  // sonnerie fonctionnent même quand l'écran Commandes en ligne n'est pas ouvert.
  useOnlineOrdersSync(branch?.id ?? null, can('sale.view'))
  const navigate = useNavigate()
  const location = useLocation()
  const [accountOpen, setAccountOpen] = useState(false)
  const title = NAV.find((n) => location.pathname.startsWith(n.to))?.label ?? 'NetPharma+'
  const [openBranches, setOpenBranches] = useState(false)
  const branches = user?.branches ?? []
  // La cloche n'affiche que des états vérifiés : la file sort du même tableau que le bandeau du bas,
  // la caisse non ouverte vient du serveur, et les seuils de stock de l'écran Stocks.
  const alerts = useAlerts({
    branchId: branch?.id ?? null,
    userId: user?.id ?? null,
    net,
    server,
    queued: Math.max(pendingSync.length - quarantined, 0),
    refused: quarantined,
    may: { shift: can('cash.shift'), till: can('cash.manage'), close: can('cash.close'), stock: can('stock.view') },
  })

  return (
    <>
    <header className="sticky top-0 z-30 flex flex-wrap items-center gap-2 border-b border-line bg-white px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5 dark:border-white/10 dark:bg-slate-950">
      <button
        type="button"
        onClick={onToggleSidebar}
        title={`${sidebarOpen ? 'Masquer' : 'Afficher'} le menu latéral (Ctrl+B)`}
        aria-label={sidebarOpen ? 'Masquer le menu latéral' : 'Afficher le menu latéral'}
        aria-pressed={!sidebarOpen}
        className="hidden border border-slate-300 p-1.5 text-slate-500 transition hover:text-slate-800 lg:inline-flex dark:border-white/10 dark:text-slate-300"
      >
        <Icon path={icons.list} className="h-4 w-4" />
      </button>
      <div className="mr-auto min-w-0">
        <h1 className="truncate text-[17px] font-semibold tracking-tight text-slate-900 dark:text-white">{title}</h1>
        <p className="hidden text-[11px] uppercase tracking-[0.08em] text-slate-500 sm:block">
          {HEADER_DATE_LABEL}
        </p>
      </div>

      <CurrencySwitcher canManageRate={can('settings.manage')} />

      <div className="relative min-w-0">
        <button
          onClick={() => setOpenBranches((v) => !v)}
          className="flex max-w-[46vw] items-center gap-2 border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-700 transition hover:border-brand-500 sm:max-w-none sm:px-3 dark:border-white/10 dark:bg-white/5 dark:text-slate-200"
        >
          <span className="truncate">{branch?.name ?? 'Choisir une branche'}</span>
          <span className="shrink-0 text-xs font-medium text-slate-400">{branch?.code}</span>
        </button>
        {openBranches && (
          <div className="absolute right-0 mt-2 w-64 overflow-hidden border border-line bg-white p-1 shadow-xl dark:border-white/10 dark:bg-slate-900">
            {branches.length === 0 && (
              <p className="px-3 py-2 text-xs text-slate-500">Aucune branche sur ce compte.</p>
            )}
            {branches.map((b) => (
              <button
                key={b.id}
                onClick={() => {
                  setBranch(b)
                  setOpenBranches(false)
                }}
                className={cx(
                  'flex w-full items-center justify-between px-3 py-2 text-left text-sm transition hover:bg-slate-100 dark:hover:bg-white/10',
                  b.id === branch?.id && 'bg-brand-50 dark:bg-brand-500/15',
                )}
              >
                <span className="font-medium text-slate-700 dark:text-slate-200">{b.name}</span>
                <span className="text-xs text-slate-400">{b.code}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="group relative flex items-center gap-2">
        <span
          title={
            net === 'online'
              ? server?.edition === 'local'
                ? 'Caisse sur ce poste — connexion active'
                : 'Caisse reconnectée'
              : 'État de la connexion'
          }
          className="border border-slate-300 px-2 py-1.5 dark:border-white/10"
        >
          <Icon path={icons.wifi} className={cx('h-4 w-4', net === 'online' ? 'text-emerald-500' : 'text-amber-500')} />
        </span>
        {pendingSync.length > 0 && (
          <Badge tone="amber" className="mr-1">
            {pendingSync.length} en file
          </Badge>
        )}
        {/* Le texte ne prend de la place dans l'en-tête que lorsqu'on pose la souris dessus. */}
        <span className="pointer-events-none absolute left-0 top-full z-40 mt-1 hidden whitespace-nowrap border border-line bg-white px-3 py-2 text-xs font-semibold shadow-lg group-hover:block group-focus-within:block dark:border-white/10 dark:bg-slate-900 dark:text-slate-100">
          {net === 'online' && server?.edition === 'local' ? 'Moteur local prêt' : NET_LABEL[net].text}
        </span>
      </div>

      <AlertsBell
        alerts={alerts.alerts}
        blocking={alerts.blocking}
        onOpen={alerts.refresh}
        onRead={alerts.markNotificationRead}
        restarting={alerts.restarting}
        restartMessage={alerts.restartMessage}
        restart={() => void alerts.restart()}
      />

      <button
        type="button"
        onClick={onShowShortcuts}
        className="border border-slate-300 px-1.5 py-1.5 font-mono text-[11px] font-semibold text-slate-500 transition hover:text-slate-800 dark:border-white/10 dark:text-slate-300"
        title="Raccourcis clavier (F1)"
        aria-label="Afficher les raccourcis clavier"
      >
        F1
      </button>

      <button
        onClick={toggleTheme}
        className="border border-slate-300 p-1.5 text-slate-500 transition hover:text-slate-800 dark:border-white/10 dark:text-slate-300"
        title={theme === 'light' ? 'Passer en thème sombre' : 'Passer en thème clair'}
      >
        <Icon path={theme === 'light' ? icons.moon : icons.sun} className="h-4 w-4" />
      </button>

      <div className="flex items-center gap-2 border border-slate-300 px-2 py-1 dark:border-white/10">
        <button
          type="button"
          onClick={() => setAccountOpen(true)}
          className="flex items-center gap-2 text-left transition hover:opacity-80"
          title="Mon compte — changer mon mot de passe"
        >
          <span className="grid h-7 w-7 place-items-center bg-slate-800 text-xs font-bold text-white dark:bg-slate-700">
            {initials(user?.full_name ?? '')}
          </span>
          <span className="hidden text-left sm:block">
            <span className="block text-xs font-bold text-slate-700 dark:text-slate-200">{user?.full_name}</span>
            <span className="block text-[10px] text-slate-400">
              {user?.is_super_admin ? 'Propriétaire' : roleLabels(user?.roles ?? []) || 'Utilisateur'}
              {user?.must_change_password ? ' · mot de passe temporaire' : ''}
            </span>
          </span>
        </button>
        <button
          onClick={() => {
            logout()
            navigate('/login')
          }}
          className="ml-1 p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
          title="Se déconnecter"
        >
          <Icon path={icons.logout} className="h-4 w-4" />
        </button>
      </div>
    </header>
    <PasswordModal open={accountOpen} onClose={() => setAccountOpen(false)} />
    </>
  )
}
export function MobileNav() {
  const { can } = useApp()
  return (
    <nav
      aria-label="Navigation principale"
      className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-2 py-2 [scrollbar-width:none] sm:px-3 lg:hidden dark:border-white/10 dark:bg-slate-950/70 [&::-webkit-scrollbar]:hidden"
    >
      {NAV.filter((n) => canSeeNav(can, n)).map((n) => (
        <NavLink
          key={n.to}
          to={n.to}
          className={({ isActive }) =>
            cx(
              'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-2 text-xs font-semibold',
              isActive ? 'bg-brand-700 text-white' : 'text-slate-600 dark:text-slate-300',
            )
          }
        >
          <Icon path={n.icon} className="h-4 w-4" />
          {n.label}
        </NavLink>
      ))}
    </nav>
  )
}

const TONE: Record<string, string> = {
  info: 'bg-brand-500/12 text-brand-900 dark:text-brand-100',
  neutral: 'bg-slate-200/70 text-slate-700 dark:bg-white/8 dark:text-slate-200',
  warn: 'bg-amber-500/16 text-amber-900 dark:text-amber-100',
  bad: 'bg-rose-500/16 text-rose-800 dark:text-rose-100',
  done: 'bg-emerald-500/16 text-emerald-900 dark:text-emerald-100',
}

const clock = (at: number) => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

/**
 * Bandeau de statut : il vit EN BAS de l'écran. Une file qui attend ou un serveur local tombé
 * sont l'état normal d'une caisse, pas une alarme — le rouge est réservé à ce qui bloque vraiment
 * la vente (dans la fenêtre de caisse) ou à un poste qui ne parle pas au bon serveur (ici, en haut).
 */
function SyncBar() {
  const { net, pendingSync, quarantined } = useApp()
  const navigate = useNavigate()
  const last = queue.last
  const justSent = useRef(0)
  const [celebrate, setCelebrate] = useState(0)

  useEffect(() => {
    if (!last || last.at === justSent.current) return
    justSent.current = last.at
    // Une synchro réussie il y a deux heures ne doit pas se rejouer à chaque ouverture de la caisse.
    if (last.sent > 0 && Date.now() - last.at < 30_000) {
      setCelebrate(last.sent)
      const timer = window.setTimeout(() => setCelebrate(0), 12_000)
      return () => window.clearTimeout(timer)
    }
  }, [last])

  if (celebrate > 0) {
    return (
      <StatusBar tone="done" icon={icons.check}>
        Envoi terminé — {celebrate} écriture{celebrate > 1 ? 's' : ''} enregistrée{celebrate > 1 ? 's' : ''} sur ce poste
      </StatusBar>
    )
  }

  if (quarantined > 0) {
    return (
      <StatusBar tone="warn" icon={icons.alert}>
        {quarantined} écriture{quarantined > 1 ? 's' : ''} refusée{quarantined > 1 ? 's' : ''} par la caisse : elles ne
        repartiront pas toutes seules. La cause est écrite dans la file.
        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => navigate('/app/parametres')}>
          Ouvrir la file
        </Button>
      </StatusBar>
    )
  }

  if (net === 'syncing') {
    return (
      <StatusBar tone="info" icon={icons.clock}>
        Enregistrement en cours — {pendingSync.length} écriture{pendingSync.length > 1 ? 's' : ''}
      </StatusBar>
    )
  }

  if (pendingSync.length > 0) {
    return (
      <StatusBar tone={net === 'error' ? 'warn' : 'neutral'} icon={icons.wifi}>
        {net === 'error'
          ? `Le moteur de la caisse ne répond pas — ${pendingSync.length} vente${pendingSync.length > 1 ? 's' : ''} gardée${pendingSync.length > 1 ? 's' : ''} sur ce poste, rien n’est perdu`
          : `${pendingSync.length} vente${pendingSync.length > 1 ? 's' : ''} attendent d’être enregistrées · la caisse continue de vendre`}
        {last ? ` · dernier envoi : ${clock(last.at)}` : ''}
        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => void sync()}>
          Envoyer maintenant
        </Button>
      </StatusBar>
    )
  }

  if (net === 'error') {
    return (
      <StatusBar tone="warn" icon={icons.alert}>
        {queue.needsRelogin
          ? 'Session du poste expirée : reconnectez-vous pour reprendre l’envoi.'
          : 'Le moteur de la caisse ne répond pas sur ce poste. Vos ventes du jour restent enregistrées ici et repartiront seules à son retour — la caisse continue de vendre.'}
        {queue.needsRelogin ? (
          <Button
            size="sm"
            variant="secondary"
            className="ml-auto"
            onClick={() => {
              navigate('/login')
            }}
          >
            Reconnecter le poste
          </Button>
        ) : (
          <span className="ml-auto">
            <ServerRemedy />
          </span>
        )}
      </StatusBar>
    )
  }

  if (net === 'offline') {
    return (
      <StatusBar tone="neutral" icon={icons.wifi}>
        Poste hors-ligne — les ventes sont enregistrées sur ce poste et partiront seules dès son retour.
      </StatusBar>
    )
  }

  return null
}

function StatusBar({
  tone,
  icon,
  children,
}: {
  tone: keyof typeof TONE
  icon: string
  children: ReactNode
}) {
  return (
    <div
      className={cx(
        'flex flex-wrap items-center gap-x-3 gap-y-2 border-t py-2 pl-4 pr-16 text-xs font-semibold',
        TONE[tone],
      )}
    >
      <span className="flex items-center gap-2">
        <Icon path={icon} className="h-4 w-4 shrink-0" />
      </span>
      {children}
    </div>
  )
}

/** Le poste pointe sur un serveur qui répond mais qui n'est pas NetPharma+ : aucune vente ne doit partir là. */
function IncompatibleServerBar({ label }: { label: string }) {
  const navigate = useNavigate()
  return (
    <div className="flex flex-wrap items-center gap-3 bg-rose-600 px-4 py-2 text-xs font-bold text-white">
      <Icon path={icons.alert} className="h-4 w-4 shrink-0" />
      <span>
        Un autre logiciel occupe l’adresse de la caisse ({label}) : les ventes ne peuvent pas y être envoyées.
        Relancez NetPharma+ ; si le message revient, redémarrez le PC.
      </span>
      <Button
        size="sm"
        variant="secondary"
        className="ml-auto"
        onClick={() => navigate('/app/parametres')}
      >
        Ouvrir les paramètres
      </Button>
    </div>
  )
}

const ALT_ROUTES: Record<string, string> = {
  p: '/app/pos',
  d: '/app/dashboard',
  v: '/app/ventes',
  c: '/app/clients',
  a: '/app/achats',
  q: '/app/requisition',
  e: '/app/entrees',
  s: '/app/stocks',
  r: '/app/rapports',
  g: '/app/parametres',
}

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: 'F1', label: 'Afficher ou masquer cette aide' },
  { keys: 'F2 ou Ctrl+K', label: 'Aller à la recherche de l’écran' },
  { keys: 'Tab / Maj+Tab', label: 'Champ ou bouton suivant / précédent' },
  { keys: 'Entrée', label: 'Champ suivant ; valider un dialogue ou une ligne' },
  { keys: 'Flèches', label: 'Parcourir les listes et les produits' },
  { keys: 'Échap', label: 'Fermer une fenêtre' },
  { keys: 'Ctrl+B', label: 'Masquer ou afficher le menu latéral' },
  { keys: 'Alt+P', label: 'Caisse (POS)' },
  { keys: 'Alt+D', label: 'Tableau de bord' },
  { keys: 'Alt+V', label: 'Ventes & retours' },
  { keys: 'Alt+C', label: 'Clients & crédit' },
  { keys: 'Alt+A', label: 'Fournisseurs & achats' },
  { keys: 'Alt+Q', label: 'Réquisition des produits' },
  { keys: 'Alt+E', label: 'Entrées de stock' },
  { keys: 'Alt+S', label: 'Stocks & transferts' },
  { keys: 'Alt+R', label: 'Rapports' },
  { keys: 'Alt+G', label: 'Paramètres' },
  { keys: 'Alt+R (caisse)', label: 'Signaler le produit sélectionné en rupture' },
  { keys: 'Ctrl+E (caisse)', label: 'Rechercher un produit et voir ses produits en relation' },
  { keys: 'F8 (caisse)', label: 'Ouvrir l’encaissement' },
]

function focusSearch() {
  const target =
    document.querySelector<HTMLInputElement>('[data-shortcut-search]') ||
    document.querySelector<HTMLInputElement>('main input[type="search"]')
  if (target) {
    target.focus()
    target.select()
  }
}

export function AppShell() {
  const { branch, user, server } = useApp()
  const location = useLocation()
  const navigate = useNavigate()
  const mainRef = useRef<HTMLElement>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return window.localStorage.getItem('netpharma.sidebar') !== 'closed'
    } catch {
      return true
    }
  })
  const toggleSidebar = () => {
    setSidebarOpen((open) => {
      const next = !open
      try {
        window.localStorage.setItem('netpharma.sidebar', next ? 'open' : 'closed')
      } catch {
        /* stockage local indisponible : le choix vit pour la session */
      }
      return next
    })
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const target = event.target as HTMLElement | null
      const inField =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (event.key === 'F1') {
        event.preventDefault()
        setShortcutsOpen((open) => !open)
        return
      }
      if (
        event.key === 'F2' ||
        ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k')
      ) {
        event.preventDefault()
        focusSearch()
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
        event.preventDefault()
        toggleSidebar()
        return
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !inField) {
        const key = event.key.toLowerCase()
        // En caisse, Alt+R signale une rupture : l'écran de caisse s'en charge.
        if (key === 'r' && window.location.hash.startsWith('#/app/pos')) return
        const route = ALT_ROUTES[key]
        if (!route) return
        const item = NAV.find((entry) => entry.to === route)
        if (!item) return
        event.preventDefault()
        if (canSeeNav((...codes) => session.can(...codes), item)) navigate(item.to)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigate])
  // Changer d'écran doit rendre le haut de la page : sinon le caissier arrive au milieu d'un
  // formulaire parce que l'écran précédent était défilé.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [location.pathname])
  // Entrée passe au champ suivant dans toute la gestion. Login, activation et choix d'une
  // branche restent hors du AppShell : leur Entrée valide le formulaire, comme avant.
  useEffect(() => installEnterNavigation(), [])
  // Un serveur joint qui n'est pas NetPharma+ est le seul cas où l'on écrit en HAUT et en ROUGE :
  // aucune vente ne doit partir là, la caisse doit s'arrêter avant d'encaisser.
  const foreign = server && server.reachable && !server.ours ? server.product || 'réponse inconnue' : null

  return (
    <div className="flex h-full bg-paper text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {sidebarOpen && <Sidebar />}
      <div className="flex min-w-0 flex-1 flex-col">
        {foreign && <IncompatibleServerBar label={foreign} />}
        <Topbar sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} onShowShortcuts={() => setShortcutsOpen(true)} />
        <MobileNav />
        {user?.must_change_password && (
          <div className="flex flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 sm:px-4 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            <Icon path={icons.alert} className="h-4 w-4 shrink-0" />
            <span>Mot de passe temporaire : choisissez-en un personnel pour sécuriser votre compte.</span>
            <button
              type="button"
              onClick={() => setPasswordOpen(true)}
              className="underline decoration-amber-700 underline-offset-2 hover:no-underline dark:decoration-amber-300"
            >
              Changer mon mot de passe
            </button>
          </div>
        )}
        {!branch && (
          <div className="flex items-center gap-2 bg-brand-500/15 px-4 py-2 text-xs font-semibold text-brand-800 dark:text-brand-200">
            <Icon path={icons.alert} className="h-4 w-4" />
            Aucune branche active : sélectionnez-en une pour charger vos données.
          </div>
        )}
        <main ref={mainRef} className="flex-1 overflow-y-auto p-3 sm:p-4 lg:p-6">
          <ScreenGuard screen={location.pathname} title={screenTitle(location.pathname)}>
            <Outlet />
          </ScreenGuard>
        </main>
        <SyncBar />
      </div>
      <ListZoom />
      <PasswordModal open={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <Modal
        open={shortcutsOpen}
        title="Raccourcis clavier"
        subtitle="Tout NetPharma+ se pilote sans souris : Tab pour circuler, Entrée pour valider, flèches pour choisir."
        width="max-w-xl"
        onClose={() => setShortcutsOpen(false)}
      >
        <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.keys} className="flex items-start justify-between gap-3 border-b border-slate-100 py-1.5 text-xs dark:border-white/5">
              <span className="text-slate-600 dark:text-slate-300">{shortcut.label}</span>
              <kbd className="shrink-0 border border-slate-300 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:border-white/15 dark:bg-white/5 dark:text-slate-200">
                {shortcut.keys}
              </kbd>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  )
}
