import { afterEach, describe, expect, it } from 'vitest'
import { setApiBase } from '../api/client'
import { mediaUrl } from './media'

afterEach(() => {
  localStorage.clear()
  setApiBase(null)
})

describe('mediaUrl — jeton de licence', () => {
  it('laisse les chemins hors médias et les données embarquées intacts', () => {
    localStorage.setItem('pos.license.token', 'jeton-test')
    expect(mediaUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
    expect(mediaUrl('https://cdn.example/logo.png')).toBe('https://cdn.example/logo.png')
    expect(mediaUrl('/static/logo.png')).toBe('/static/logo.png')
    expect(mediaUrl('')).toBe('')
  })

  it('ajoute le jeton signé en ?t= aux médias servis par le serveur', () => {
    localStorage.setItem('pos.license.token', 'jeton avec espaces')
    expect(mediaUrl('/media/logo.png')).toBe('/media/logo.png?t=jeton%20avec%20espaces')
    expect(mediaUrl('http://127.0.0.1:8001/media/logo.png')).toBe('/media/logo.png?t=jeton%20avec%20espaces')
  })

  it('préfixe la racine du serveur puis joint le jeton quand l’API est distante', () => {
    setApiBase('http://127.0.0.1:8001/api/v1')
    localStorage.setItem('pos.license.token', 'jeton-test')
    expect(mediaUrl('/media/produits/a.jpg')).toBe('http://127.0.0.1:8001/media/produits/a.jpg?t=jeton-test')
  })

  it('n’ajoute aucun paramètre sans jeton de licence', () => {
    expect(mediaUrl('/media/logo.png')).toBe('/media/logo.png')
  })
})
