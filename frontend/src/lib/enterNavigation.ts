/**
 * Entrée = contrôle suivant (champ, case, bouton), comme Tab. Le geste est attendu dans toute la
 * gestion, mais il ne doit jamais voler Entrée à un champ qui a son propre raccourci : code-barres
 * de la caisse, recherche d'un produit à scanner, validation d'un PIN. Ces champs portent
 * `data-enter-ignore`. Les boutons gardent leur clic natif quand ils ont le focus.
 * Les champs d'une modale se parcourent dans leur propre modale (`data-enter-scope`), pas dans
 * l'écran resté dessous.
 */

const FOCUSABLE = 'input:not([type="hidden"]):not([type="file"]), select, textarea, button'

function usable(element: HTMLElement): boolean {
  if (element.hasAttribute('disabled')) return false
  if (element.getAttribute('aria-hidden') === 'true') return false
  if (element.closest('[data-enter-ignore]')) return false
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (element.disabled || element.readOnly) return false
  }
  if (element instanceof HTMLSelectElement && element.disabled) return false
  return element.getClientRects().length > 0
}

export function installEnterNavigation(): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return
    if (target instanceof HTMLInputElement && target.type === 'file') return
    if (target.closest('[data-enter-ignore]')) return

    const scope = target.closest<HTMLElement>('[data-enter-scope]') ?? document.body
    const fields = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(usable)
    const index = fields.indexOf(target)
    if (index < 0) return
    const next = fields[index + 1]
    if (!next) return
    event.preventDefault()
    next.focus()
    if (next instanceof HTMLInputElement) {
      // On se comporte comme Tab : le texte déjà présent est sélectionné pour être remplacé.
      // Les types numériques/date ne supportent pas `select()` : ils gardent le focus, c'est tout.
      try {
        next.select()
      } catch {
        /* type de champ sans sélection de texte */
      }
    }
  }

  document.addEventListener('keydown', onKeyDown)
  return () => document.removeEventListener('keydown', onKeyDown)
}
