import { apiBase } from '../api/client'

/**
 * Une image du serveur est enregistrée en chemin relatif (/media/...). En web, ce chemin part de
 * l'origine de la page ; dans la caisse Tauri, la page est servie par tauri:// et il faut préfixer
 * l'adresse du serveur local. Une ancienne valeur absolue garde son origine seulement si elle ne
 * désigne pas /media/ (logo externe) : sinon le port mémorisé au moment de l'import serait faux
 * après un redémarrage du serveur sur un autre port.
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
  if (!/^https?:\/\//i.test(base)) return path
  try {
    // Retire /api/v1 (et un éventuel sous-chemin de proxy) pour retrouver la racine des médias.
    return base.replace(/\/api\/v1\/?$/, '') + path
  } catch {
    return path
  }
}
