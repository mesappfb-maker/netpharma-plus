import { Component } from 'react'
import type { ReactNode } from 'react'
import { Button, Icon, ServerRemedy, icons } from './ui'

type Props = { screen: string; title: string; children: ReactNode }
type State = { failure: Error | null; screen: string }

/**
 * Barrière d'écran. Sans elle, la moindre exception de rendu démonte toute l'application : sur un
 * poste de caisse, la fenêtre devient noire, plus un bouton, plus un message — et le gérant croit
 * que la caisse est morte. Ici l'écran cassé se remplace lui-même, le reste du comptoir continue
 * de répondre et le texte affiché se dicte au téléphone.
 */
export class ScreenGuard extends Component<Props, State> {
  state: State = { failure: null, screen: this.props.screen }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.screen !== state.screen) return { failure: null, screen: props.screen }
    return null
  }

  static getDerivedStateFromError(failure: Error): Partial<State> {
    return { failure }
  }

  componentDidCatch(failure: Error): void {
    console.error(`[caisse] écran « ${this.props.title} » :`, failure)
  }

  render(): ReactNode {
    const { failure } = this.state
    if (failure === null) return this.props.children
    return (
      <ScreenCrash
        title={this.props.title}
        detail={failure.message || String(failure)}
        onRetry={() => this.setState({ failure: null })}
      />
    )
  }
}

function ScreenCrash({ title, detail, onRetry }: { title: string; detail: string; onRetry: () => void }) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 px-6 py-16 text-center">
      <div className="grid h-14 w-14 place-items-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300">
        <Icon path={icons.alert} className="h-6 w-6" />
      </div>
      <div>
        <p className="text-base font-bold text-slate-800 dark:text-slate-100">L’écran « {title} » s’est arrêté.</p>
        <p className="mt-2 text-sm leading-relaxed text-slate-500 dark:text-slate-300">
          Rien n’est perdu : vos ventes, vos entrées de marchandise et votre caisse sont déjà enregistrés sur ce
          poste. Rouvrez cet écran, ou passez à un autre — le comptoir continue de fonctionner autour de lui.
        </p>
      </div>
      <details className="max-w-md text-left">
        <summary className="cursor-pointer text-[11px] font-semibold text-slate-500 dark:text-slate-400">
          Détail technique (à transmettre au support)
        </summary>
        <p className="mt-1 break-words rounded-xl bg-slate-100 px-3 py-2 text-[11px] leading-relaxed text-slate-500 dark:bg-white/5 dark:text-slate-400">
          {detail}
        </p>
      </details>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button size="sm" onClick={onRetry}>
          Rouvrir cet écran
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            window.location.hash = '#/app/dashboard'
            onRetry()
          }}
        >
          Revenir au tableau de bord
        </Button>
        <Button size="sm" variant="ghost" onClick={() => window.location.reload()}>
          Recharger la caisse
        </Button>
      </div>
      <ServerRemedy label="Relancer la caisse" onDone={(ok) => ok && onRetry()} />
    </div>
  )
}
