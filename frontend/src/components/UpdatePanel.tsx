import { useCallback, useEffect, useState } from 'react'
import { ApiError } from '../api/client'
import { maintenance, type UpdateState } from '../api/resources'
import { session } from '../api/session'
import { isDesktop, quitForUpdate } from '../desktop/bridge'
import { dateTimeLabel } from '../lib/format'
import { Badge, Button, Card, Icon, Skeleton, icons } from './ui'

const STATUS: Record<UpdateState['status'], { label: string; tone: 'slate' | 'green' | 'blue' | 'red' }> = {
  idle: { label: 'Non vérifiée', tone: 'slate' },
  uptodate: { label: 'À jour', tone: 'green' },
  available: { label: 'Mise à jour disponible', tone: 'blue' },
  downloading: { label: 'Téléchargement en cours', tone: 'blue' },
  ready: { label: 'Prête à installer', tone: 'green' },
  error: { label: 'Échec', tone: 'red' },
}

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} Go`
  return `${Math.max(bytes / (1024 * 1024), 0.1).toFixed(1).replace('.', ',')} Mo`
}

const messageOf = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : error instanceof Error ? error.message : fallback

/**
 * Mise à jour silencieuse du poste : vérifie le fichier de mise à jour, télécharge l'installeur en
 * fond avec progression, puis demande le redémarrage. Sur la caisse .exe, l'application lance le
 * script qui attend la fermeture des deux processus puis réinstalle et relance ; depuis le
 * téléphone, le script attend que la caisse soit fermée sur le poste principal.
 */
export function UpdatePanel({
  canSettings,
  onOpenSettings,
  onClose,
}: {
  canSettings: boolean
  onOpenSettings: () => void
  onClose: () => void
}) {
  const [state, setState] = useState<UpdateState | null>(null)
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState<'check' | 'download' | 'restart' | null>(null)
  const [restarting, setRestarting] = useState(false)

  const refresh = useCallback(async (quiet = false) => {
    if (!session.isAuthenticated) return null
    try {
      const next = await maintenance.updateState()
      setState(next)
      if (!quiet) setFailure('')
      return next
    } catch (error) {
      if (!quiet) setFailure(messageOf(error, 'État de la mise à jour indisponible.'))
      return null
    }
  }, [])

  useEffect(() => {
    if (!session.isAuthenticated) return
    const timer = window.setTimeout(() => void refresh(), 0)
    return () => window.clearTimeout(timer)
  }, [refresh])

  useEffect(() => {
    if (state?.status !== 'downloading') return
    const timer = window.setInterval(() => void refresh(true), 800)
    return () => window.clearInterval(timer)
  }, [state?.status, refresh])

  async function run(kind: 'check' | 'download' | 'restart') {
    if (!session.isAuthenticated) return
    setBusy(kind)
    setFailure('')
    try {
      if (kind === 'restart') {
        const next = await maintenance.updateAction({ action: 'restart' })
        setState(next)
        setRestarting(true)
        setBusy(null)
        if (isDesktop()) window.setTimeout(() => void quitForUpdate(), 1200)
        return
      }
      let next = await maintenance.updateAction({ action: kind })
      // Une version trouvée part aussitôt en téléchargement : le gérant n'a qu'un geste à faire.
      if (kind === 'check' && next.available && next.status === 'available') {
        next = await maintenance.updateAction({ action: 'download' })
      }
      setState(next)
    } catch (error) {
      setFailure(messageOf(error, 'La mise à jour a échoué.'))
      await refresh(true)
    } finally {
      setBusy(null)
    }
  }

  async function reloadAfterRestart() {
    const next = await refresh(true)
    if (next && next.status !== 'ready') setRestarting(false)
  }

  const status = state ? STATUS[state.status] : null
  const available = state?.available ?? null
  const percent = state?.progress.percent ?? 0
  const errorText = failure || state?.error || ''

  return (
    <Card
      title="Mise à jour de NetPharma+"
      subtitle={`Version installée : ${state?.current_version ?? '…'}`}
      action={
        <Button size="sm" variant="ghost" onClick={onClose}>
          Fermer
        </Button>
      }
    >
      <div className="space-y-3 px-5 py-4 text-sm">
        {!state && !failure && <Skeleton rows={3} />}
        {!state && failure && (
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-rose-600 dark:text-rose-300">
            <Icon path={icons.alert} className="h-4 w-4 shrink-0" />
            {failure}
            <Button size="sm" variant="secondary" onClick={() => void refresh()}>
              Réessayer
            </Button>
          </div>
        )}

        {state && !state.source_configured && (
          <div className="space-y-2">
            <p className="text-slate-600 dark:text-slate-300">
              Aucune source de mise à jour n’est réglée sur cette installation. Indiquez une fois l’adresse du
              fichier de mise à jour fourni par votre prestataire : la caisse vérifiera ensuite les versions toute seule.
            </p>
            {canSettings && (
              <Button size="sm" variant="secondary" icon={<Icon path={icons.settings} className="h-4 w-4" />} onClick={onOpenSettings}>
                Régler dans Paramètres
              </Button>
            )}
          </div>
        )}

        {state && state.source_configured && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {status && <Badge tone={status.tone}>{status.label}</Badge>}
              {available && state.status !== 'uptodate' && (
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Version {available.version}
                  {available.size ? ` · ${sizeLabel(available.size)}` : ''}
                </span>
              )}
              {state.checked_at && (
                <span className="text-[11px] text-slate-500">Dernière vérification : {dateTimeLabel(state.checked_at)}</span>
              )}
            </div>

            {available?.notes && state.status !== 'uptodate' && (
              <div className="whitespace-pre-line border-l-2 border-brand-500 bg-brand-50/60 px-3 py-2 text-xs leading-relaxed text-slate-700 dark:bg-brand-500/10 dark:text-slate-200">
                {available.notes}
              </div>
            )}

            {(state.status === 'downloading' || state.status === 'ready') && (
              <div>
                <div className="h-2 w-full overflow-hidden bg-slate-100 dark:bg-white/10">
                  <div
                    className="h-full bg-brand-600 transition-[width] duration-300"
                    style={{ width: `${state.status === 'ready' ? 100 : percent}%` }}
                  />
                </div>
                <p className="mt-1 text-[11px] tabular-nums text-slate-500">
                  {state.status === 'ready'
                    ? 'Installeur téléchargé et vérifié (empreinte du fichier contrôlée).'
                    : `${percent} %${state.progress.total ? ` · ${sizeLabel(state.progress.received)} / ${sizeLabel(state.progress.total)}` : ''}`}
                </p>
              </div>
            )}

            {errorText && !restarting && (
              <p className="flex items-start gap-2 border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
                <Icon path={icons.alert} className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="whitespace-pre-line">{errorText}</span>
              </p>
            )}

            {restarting && (
              <p className="border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold leading-relaxed text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
                {isDesktop()
                  ? 'La caisse va se fermer, installer la version et se rouvrir toute seule. Vos données restent en place.'
                  : 'Installation lancée. Elle démarre dès que NetPharma+ est fermé sur le poste de la caisse, puis la caisse se rouvre avec la nouvelle version.'}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              {(state.status === 'idle' || state.status === 'uptodate' || (state.status === 'error' && !available)) && (
                <Button
                  size="sm"
                  onClick={() => void run('check')}
                  disabled={busy !== null}
                  icon={<Icon path={icons.download} className="h-4 w-4" />}
                >
                  {busy === 'check' ? 'Vérification…' : 'Vérifier les mises à jour'}
                </Button>
              )}
              {(state.status === 'available' || (state.status === 'error' && available)) && (
                <Button
                  size="sm"
                  onClick={() => void run('download')}
                  disabled={busy !== null}
                  icon={<Icon path={icons.download} className="h-4 w-4" />}
                >
                  {busy === 'download' ? 'Démarrage…' : 'Télécharger la mise à jour'}
                </Button>
              )}
              {state.status === 'downloading' && (
                <Button size="sm" disabled icon={<Icon path={icons.download} className="h-4 w-4" />}>
                  Téléchargement… {percent} %
                </Button>
              )}
              {state.status === 'ready' && !restarting && (
                <Button
                  size="sm"
                  variant="success"
                  onClick={() => void run('restart')}
                  disabled={busy !== null}
                  icon={<Icon path={icons.upload} className="h-4 w-4" />}
                >
                  {busy === 'restart' ? 'Préparation…' : isDesktop() ? 'Redémarrer et installer' : 'Installer et redémarrer la caisse'}
                </Button>
              )}
              {(state.status === 'uptodate' || state.status === 'available') && (
                <Button size="sm" variant="ghost" onClick={() => void run('check')} disabled={busy !== null}>
                  Vérifier à nouveau
                </Button>
              )}
              {restarting && (
                <Button size="sm" variant="secondary" onClick={() => void reloadAfterRestart()}>
                  Actualiser l’état
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  )
}
