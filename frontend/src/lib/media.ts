import { apiBase } from '../api/client'
import { licenseToken } from '../desktop/licensing'

/**
 * Une image du serveur est enregistrée en chemin relatif (/media/...). En web, ce chemin part de
 * l'origine de la page ; dans la caisse Tauri, la page est servie par tauri:// et il faut préfixer
 * l'adresse du serveur local. Une ancienne valeur absolue garde son origine seulement si elle ne
 * désigne pas /media/ (logo externe) : sinon le port mémorisé au moment de l'import serait faux
 * après un redémarrage du serveur sur un autre port.
 *
 * Le serveur protège /media/ derrière le verrou de licence (une balise `<img>` ne peut pas porter
 * d'en-tête `X-License-Token`) : le jeton signé du poste est donc ajouté en paramètre `?t=`.
 */
export function mediaUrl(value: string | null | undefined): string {
  const raw = (value ?? '').trim()
  if (!raw) return ''
  if (/^(data:|blob:)/i.test(raw)) return raw

  let path = raw
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      if (!parsed.pathname.startsWith('/media/')) return raw
      path = parsed.pathname
    } catch {
      return raw
    }
  }
  if (!path.startsWith('/media/')) return path

  const base = apiBase()
  let url = path
  if (/^https?:\/\//i.test(base)) {
    try {
      // Retire /api/v1 (et un éventuel sous-chemin de proxy) pour retrouver la racine des médias.
      url = base.replace(/\/api\/v1\/?$/, '') + path
    } catch {
      url = path
    }
  }
  const token = licenseToken()
  if (!token) return url
  return `${url}${url.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`
}
