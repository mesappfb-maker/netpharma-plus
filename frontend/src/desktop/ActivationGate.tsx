/** Porte d'entrée du shell : sans licence active, rien d'autre ne s'affiche. */

import { useEffect, useState, type ReactNode } from 'react'
import { Brand } from '../components/Brand'
import { SplashCurtain } from '../components/Splash'
import { Button, Field, Icon, Input, icons } from '../components/ui'
import { checkServerIdentity, ensureServer } from '../api/client'
import { seedAutostart } from './bridge'
import {
  LicenseError,
  OFFLINE_GRACE_DAYS,
  activate,
  graceRemaining,
  heartbeat,
  isDesktop,
  licenseStore,
  machineFingerprint,
  resume,
  type ActivationPayload,
} from './licensing'

type Phase = 'boot' | 'checking' | 'activate' | 'refused' | 'grace_expired' | 'ready'

/**
 * Le site client public (`/#/commander/<slug>`) est une vitrine ouverte aux clients : il ne doit
 * jamais demander la clé de licence du poste, même sur un téléphone qui n'a jamais activé la caisse.
 * Seule cette route publique est exemptée ; le reste de l'application garde son verrou.
 */
function isPublicStorefrontRoute(): boolean {
  if (typeof window === 'undefined') return false
  const route = window.location.hash.replace(/^#/, '')
  return /^\/commander\/[^/]+\/?$/i.test(route)
}

export default function ActivationGate({ children }: { children: ReactNode }) {
  if (isPublicStorefrontRoute()) return <>{children}</>
  if (!isDesktop()) return <WebGate>{children}</WebGate>
  return <DesktopGate>{children}</DesktopGate>
}

/**
 * Entrée navigateur (téléphone du réseau, poste sans caisse) : le serveur local n'ouvre son API
 * qu'à un client portant un jeton de licence. Le navigateur s'active une fois avec la clé, puis
 * garde son jeton et le renouvelle en silence à chaque ouverture. Sur un serveur hébergé sans
 * verrou de licence, ou sur une installation neuve (c'est l'assistant de configuration qui
 * active), l'accès reste direct.
 */
function WebGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<'checking' | 'activate' | 'grace_expired' | 'ready'>('checking')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const identity = await checkServerIdentity().catch(() => null)
      if (cancelled) return
      if (identity?.ours && (!identity.configured || !identity.licenseGate)) {
        setPhase('ready')
        return
      }
      const token = licenseStore.token
      if (!token) {
        setPhase('activate')
        return
      }
      try {
        const payload = await heartbeat(token)
        if (cancelled) return
        licenseStore.save(payload)
        setPhase('ready')
      } catch (error) {
        if (cancelled) return
        if ((error as LicenseError).unreachable) {
          // Serveur injoignable : la grâce hors-ligne ne vaut que tant qu'elle reste due.
          setPhase(graceRemaining(licenseStore.meta) > 0 ? 'ready' : 'grace_expired')
        } else {
          licenseStore.clear()
          setPhase('activate')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [attempt])

  return (
    <SplashCurtain ready={phase !== 'checking'}>
      {phase === 'ready' ? (
        children
      ) : phase === 'activate' ? (
        <Shell>
          <ActivationForm
            browser
            onActivated={(payload) => {
              licenseStore.save(payload)
              setPhase('ready')
            }}
          />
        </Shell>
      ) : phase === 'grace_expired' ? (
        <Shell>
          <GraceExpiredCard
            onRetry={() => setAttempt((n) => n + 1)}
            onNewKey={() => {
              licenseStore.clear()
              setPhase('activate')
            }}
          />
        </Shell>
      ) : null}
    </SplashCurtain>
  )
}

function GraceExpiredCard({ onRetry, onNewKey }: { onRetry: () => void; onNewKey: () => void }) {
  return (
    <Card>
      <Header title="Licence à renouveler" tone="amber" />
      <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
        Cet appareil est hors-ligne depuis plus de {OFFLINE_GRACE_DAYS} jours. Reconnectez-le à Internet pour
        vérifier sa licence, ou saisissez une nouvelle clé.
      </p>
      <div className="mt-5 flex flex-col gap-2">
        <Button size="lg" onClick={onRetry}>
          <Icon path={icons.wifi} className="h-4 w-4" />
          Réessayer maintenant
        </Button>
        <Button variant="outline" size="lg" onClick={onNewKey}>
          Saisir une nouvelle clé
        </Button>
      </div>
    </Card>
  )
}

function DesktopGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('boot')
  const [refusal, setRefusal] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // Le serveur local est porté par ce shell : sans lui, la clé de licence n'a rien à
      // interroger et un poste neuf n'aurait jamais accès à son assistant de configuration.
      void seedAutostart()
      const identity = await ensureServer().catch(() => null)
      if (cancelled) return
      if (identity?.ours && !identity.configured) {
        setPhase('ready')
        return
      }
      const token = licenseStore.token
      if (!token) {
        // Poste déjà licencié mais jeton local perdu (mise à jour depuis MultiCommerce POS,
        // cache WebView2 vidé, réinstallation) : le serveur local retrouve l'activation par
        // l'empreinte de la machine. On ne redemande la clé qu'en dernier recours.
        if (identity?.ours && identity.configured) {
          setPhase('checking')
          try {
            const payload = await resume(await machineFingerprint())
            if (cancelled) return
            licenseStore.save(payload)
            setPhase('ready')
            return
          } catch (error) {
            if (cancelled) return
            setRefusal((error as LicenseError).message)
          }
        }
        setPhase('activate')
        return
      }
      setPhase('checking')
      try {
        const payload = await heartbeat(token)
        if (cancelled) return
        licenseStore.save(payload)
        setPhase('ready')
      } catch (error) {
        if (cancelled) return
        const failure = error as LicenseError
        if (failure.unreachable) {
          setPhase(graceRemaining(licenseStore.meta) > 0 ? 'ready' : 'grace_expired')
        } else {
          licenseStore.clear()
          setRefusal(failure.message)
          setPhase('refused')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [attempt])

  const enCours = phase === 'boot' || phase === 'checking'

  return (
    <SplashCurtain ready={!enCours}>
      {phase === 'ready' ? (
        children
      ) : (
        <Shell>
          {phase === 'grace_expired' && (
            <GraceExpiredCard
              onRetry={() => setAttempt((n) => n + 1)}
              onNewKey={() => {
                licenseStore.clear()
                setPhase('activate')
              }}
            />
          )}

          {(phase === 'activate' || phase === 'refused') && (
            <ActivationForm
              initialError={refusal}
              onActivated={(payload) => {
                licenseStore.save(payload)
                setPhase('ready')
              }}
            />
          )}
        </Shell>
      )}
    </SplashCurtain>
  )
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-full place-items-center bg-slate-100 px-5 py-10 dark:bg-slate-950">
      <div className="w-full max-w-[430px]">
        <div className="mb-6 flex justify-center">
          <Brand size="sm" />
        </div>
        {children}
      </div>
    </div>
  )
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="border border-slate-200 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-900">
      {children}
    </div>
  )
}

function Header({
  title,
  tone = 'brand',
  subtitle = 'Poste de caisse — application Windows',
}: {
  title: string
  tone?: 'brand' | 'amber'
  subtitle?: string
}) {
  return (
    <div className="flex items-center gap-3">
      <span
        className={
          tone === 'amber'
            ? 'grid h-10 w-10 place-items-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300'
            : 'grid h-10 w-10 place-items-center bg-brand-700 text-white'
        }
      >
        <Icon path={tone === 'amber' ? icons.alert : icons.pos} className="h-5 w-5" />
      </span>
      <div>
        <p className="text-base font-bold text-slate-900 dark:text-white">{title}</p>
        <p className="text-xs text-slate-500">{subtitle}</p>
      </div>
    </div>
  )
}

function ActivationForm({
  initialError,
  onActivated,
  browser = false,
}: {
  initialError?: string | null
  onActivated: (payload: ActivationPayload) => void
  browser?: boolean
}) {
  const [key, setKey] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [error, setError] = useState<string | null>(initialError ?? null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (initialError) setError(initialError)
  }, [initialError])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (key.trim().length < 8) {
      setError('Saisissez la clé de licence fournie avec votre abonnement.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const fingerprint = await machineFingerprint()
      const payload = await activate(key.trim(), fingerprint, deviceName.trim())
      onActivated(payload)
    } catch (failure) {
      setError((failure as LicenseError).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <Header
        title="Activation de la licence"
        subtitle={browser ? 'Accès navigateur — réseau de la pharmacie' : undefined}
      />
      <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
        {browser
          ? 'Cet appareil n’est pas encore autorisé sur cette installation. Saisissez la clé de licence du poste.'
          : 'Première utilisation de cette caisse. Saisissez la clé de licence : elle sera liée à ce poste.'}
      </p>

      <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
        <Field label="Clé de licence" required>
          <Input
            value={key}
            onChange={(e) => setKey(e.target.value.toUpperCase())}
            placeholder="NPHA-XXXX-XXXX-XXXX"
            spellCheck={false}
            autoFocus
            className="font-mono tracking-wide"
          />
        </Field>

        <Field
          label={browser ? 'Nom de l’appareil' : 'Nom du poste'}
          hint={
            browser
              ? 'Apparaît dans la console d’administration (ex. « Téléphone caisse »).'
              : 'Apparaît dans la console d’administration (ex. « Caisse 1 »).'
          }
        >
          <Input
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            placeholder={browser ? 'Téléphone caisse' : 'Caisse 1'}
          />
        </Field>

        {error && (
          <p className="flex items-start gap-2 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
            <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
            {error}
          </p>
        )}

        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy ? (
            <>
              <span className="spin h-4 w-4 rounded-full border-2 border-white/40 border-t-white" />
              Activation…
            </>
          ) : browser ? (
            'Autoriser cet appareil'
          ) : (
            'Activer cette caisse'
          )}
        </Button>
      </form>

      <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-white/10 dark:bg-white/5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Hors-ligne</p>
        <p className="mt-1 text-xs text-slate-500">
          Après activation, la caisse fonctionne {OFFLINE_GRACE_DAYS} jours hors-ligne. Chaque connexion à Internet
          renouvelle la fenêtre, et une révocation est appliquée au plus tard à la reconnexion.
        </p>
      </div>
    </Card>
  )
}
