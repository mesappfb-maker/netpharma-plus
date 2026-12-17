import { useEffect, useState } from 'react'
import { Button, Icon, cx, icons } from './ui'
import { installState, promptInstall, subscribeInstall, type InstallState } from '../pwa'

const DISMISS_KEY = 'netpharma.install_hint_hidden_until'
const DISMISS_DAYS = 14

function dismissed(): boolean {
  try {
    return Number(localStorage.getItem(DISMISS_KEY) ?? 0) > Date.now()
  } catch {
    return false
  }
}

/**
 * Invite d'installation de la PWA : bouton natif quand le navigateur l'autorise
 * (`beforeinstallprompt`, Chrome/Edge Android), sinon la marche à suivre Safari iPhone.
 */
export function InstallApp({
  compact = false,
  dismissible = false,
  canSettings = false,
  onOpenSettings,
}: {
  compact?: boolean
  dismissible?: boolean
  canSettings?: boolean
  onOpenSettings?: () => void
}) {
  const [state, setState] = useState<InstallState>(() => installState())
  const [hidden, setHidden] = useState(() => dismissible && dismissed())
  const [installing, setInstalling] = useState(false)

  useEffect(() => subscribeInstall(() => setState(installState())), [])

  if (state.desktop || state.standalone || hidden) return null

  async function install() {
    setInstalling(true)
    try {
      const outcome = await promptInstall()
      if (outcome !== 'accepted') setHidden(dismissible)
    } finally {
      setInstalling(false)
    }
  }

  function later() {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now() + DISMISS_DAYS * 86_400_000))
    } catch {
      /* stockage indisponible : l'invite reviendra simplement au prochain affichage */
    }
    setHidden(true)
  }

  const guide = state.ios
    ? 'Dans Safari, touchez Partager puis « Sur l’écran d’accueil » : NetPharma+ s’ouvre ensuite en plein écran.'
    : 'Ouvrez le menu du navigateur puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».'

  if (compact) {
    return (
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border border-brand-200 bg-brand-50/70 px-3 py-2 text-xs text-brand-900 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-100">
        <p className="min-w-0 flex-1 leading-snug">
          <span className="font-semibold">Installer sur cet appareil</span>
          {state.canPrompt ? ' — plein écran, accès direct depuis l’écran d’accueil.' : ` — ${guide}`}
        </p>
        <div className="flex items-center gap-2">
          {state.canPrompt && (
            <Button type="button" size="sm" variant="outline" onClick={() => void install()} disabled={installing}>
              <Icon path={icons.download} className="h-4 w-4" />
              {installing ? 'Ouverture…' : 'Installer'}
            </Button>
          )}
          {dismissible && (
            <button type="button" onClick={later} className="text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-200">
              Plus tard
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      className={cx(
        'border border-dashed border-brand-300 bg-brand-50/60 px-4 py-3 text-xs leading-relaxed text-brand-900',
        'dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-100',
      )}
    >
      <p className="flex items-center gap-2 font-semibold">
        <Icon path={icons.phone} className="h-4 w-4 shrink-0" />
        Installer NetPharma+ sur le téléphone
      </p>
      {state.canPrompt ? (
        <>
          <p className="mt-1.5">
            Ajoutez l’application à l’écran d’accueil : elle s’ouvre en plein écran, sans barre d’adresse, et reste
            disponible hors-ligne.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button type="button" size="sm" variant="secondary" onClick={() => void install()} disabled={installing}>
              <Icon path={icons.download} className="h-4 w-4" />
              {installing ? 'Ouverture…' : 'Ajouter à l’écran d’accueil'}
            </Button>
            {dismissible && (
              <button type="button" onClick={later} className="text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-200">
                Plus tard
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="mt-1.5">
          {state.ios ? (
            <>
              Sur iPhone : touchez <span className="font-semibold">Partager</span> puis{' '}
              <span className="font-semibold">Sur l’écran d’accueil</span>.
            </>
          ) : (
            <>
              Android : menu <span className="font-semibold">⋮</span> →{' '}
              <span className="font-semibold">Installer l’application</span> ou{' '}
              <span className="font-semibold">Ajouter à l’écran d’accueil</span>.
            </>
          )}{' '}
          L’adresse HTTPS du téléphone donne une application en plein écran qui fonctionne aussi hors-ligne.
        </p>
      )}
      {canSettings && onOpenSettings && (
        <Button size="sm" variant="secondary" className="mt-2" onClick={onOpenSettings}>
          Configurer l’accès téléphone
        </Button>
      )}
    </div>
  )
}
