import type { ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AppProvider, AppShell, useApp } from './components/AppShell'
import { ScreenGuard } from './components/ScreenGuard'
import Login from './pages/Login'
import ResetPassword from './pages/ResetPassword'
import PinLock from './pages/PinLock'
import BranchSelect from './pages/BranchSelect'
import Dashboard from './pages/Dashboard'
import Pilotage from './pages/Pilotage'
import Pos from './pages/Pos'
import Sales from './pages/Sales'
import Purchasing from './pages/Purchasing'
import Requisition from './pages/Requisition'
import Entries from './pages/Entries'
import Categories from './pages/Categories'
import Products from './pages/Products'
import ReferenceCatalog from './pages/ReferenceCatalog'
import Stock from './pages/Stock'
import StockCounts from './pages/StockCounts'
import Cash from './pages/Cash'
import Customers from './pages/Customers'
import Reports from './pages/Reports'
import MonthlyReport from './pages/MonthlyReport'
import DailyReport from './pages/DailyReport'
import Settings from './pages/Settings'
import Setup from './pages/Setup'
import Promotions from './pages/Promotions'
import OnlineOrders from './pages/OnlineOrders'
import Notifications from './pages/Notifications'
import VerifyTicket from './pages/VerifyTicket'
import PublicStorefront from './pages/PublicStorefront'

function RequireBranch({ children }: { children: ReactNode }) {
  const { branch, user } = useApp()
  if (!user) return <Navigate to="/login" replace />
  if (!branch) return <Navigate to="/branches" replace />
  return <>{children}</>
}

/** Une adresse inconnue ne doit pas faire croire que la session est perdue. */
function UnknownRoute() {
  const { user } = useApp()
  return <Navigate to={user ? '/app' : '/login'} replace />
}

/** Sur téléphone, la journée commence par le Pilotage ; sur le poste, par le tableau de bord. */
function StartScreen() {
  const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches
  return <Navigate to={phone ? '/app/pilotage' : '/app/dashboard'} replace />
}

/** Application de gestion (personnel connecté). */
function StaffApp() {
  return (
    <AppProvider>
      <ScreenGuard screen="app" title="La caisse">
        <Routes>
          {/* Racine : laisser RequireBranch décider. Renvoyer « / » sur le formulaire de connexion
              déconnectait le poste à chaque redémarrage du .exe et laissait la file en attente. */}
          <Route path="/" element={<Navigate to="/app" replace />} />
          <Route path="/login" element={<Login />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/setup" element={<Setup />} />
          <Route path="/verif/:token" element={<VerifyTicket />} />
          <Route path="/pin" element={<PinLock />} />
          <Route path="/branches" element={<BranchSelect />} />
          <Route
            path="/app"
            element={
              <RequireBranch>
                <AppShell />
              </RequireBranch>
            }
          >
            <Route index element={<StartScreen />} />
            <Route path="pilotage" element={<Pilotage />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="notifications" element={<Notifications />} />
            <Route path="pos" element={<Pos />} />
            <Route path="ventes" element={<Sales />} />
            <Route path="commandes-en-ligne" element={<OnlineOrders />} />
            <Route path="promotions" element={<Promotions />} />
            <Route path="produits" element={<Products />} />
            <Route path="catalogue-reference" element={<ReferenceCatalog />} />
            <Route path="categories" element={<Categories />} />
            <Route path="stocks" element={<Stock />} />
            <Route path="inventaire" element={<StockCounts />} />
            <Route path="achats" element={<Purchasing />} />
            <Route path="requisition" element={<Requisition />} />
            <Route path="entrees" element={<Entries />} />
            <Route path="caisse" element={<Cash />} />
            <Route path="depenses" element={<Cash focus="expense" />} />
            <Route path="clients" element={<Customers />} />
            <Route path="rapports" element={<Reports />} />
            <Route path="rapport-mensuel" element={<MonthlyReport />} />
            <Route path="rapport-journalier" element={<DailyReport />} />
            <Route path="parametres" element={<Settings />} />
          </Route>
          <Route path="*" element={<UnknownRoute />} />
        </Routes>
      </ScreenGuard>
    </AppProvider>
  )
}

/**
 * Le site client public vit hors de l'application de gestion : pas de session, pas de licence,
 * pas de chargement du socle caisse. Le lien partagé est `/#/commander/<slug>`.
 */
function AppRouter() {
  const location = useLocation()
  const match = /^\/commander\/([^/]+)\/?$/i.exec(location.pathname)
  if (match) {
    const slug = decodeURIComponent(match[1])
    return (
      <ScreenGuard screen="public-storefront" title="Le site client">
        <PublicStorefront slug={slug} />
      </ScreenGuard>
    )
  }
  return <StaffApp />
}

export default function App() {
  return (
    <HashRouter>
      <AppRouter />
    </HashRouter>
  )
}
