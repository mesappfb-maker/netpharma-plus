/** Carillon de démarrage : trois notes douces synthétisées sur place, aucun fichier ni son tiers. */
let carillonJoue = false

type FenetreAudio = Window & { webkitAudioContext?: typeof AudioContext }

export function playStartupSound(): void {
  if (carillonJoue || typeof window === 'undefined') return
  carillonJoue = true
  try {
    const Ctx = window.AudioContext || (window as FenetreAudio).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    void ctx.resume().catch(() => {})
    const debut = ctx.currentTime + 0.04

    const sortie = ctx.createGain()
    sortie.gain.setValueAtTime(0.12, debut)
    sortie.gain.setValueAtTime(0.12, debut + 0.85)
    sortie.gain.exponentialRampToValueAtTime(0.0001, debut + 1.45)
    sortie.connect(ctx.destination)

    const filtre = ctx.createBiquadFilter()
    filtre.type = 'lowpass'
    filtre.frequency.value = 2400
    filtre.connect(sortie)

    // Sol – Do – Mi égrenés : une tierce montante courte, douce et reconnaissable.
    const notes = [
      { frequence: 392.0, retard: 0, duree: 0.75, gain: 0.75 },
      { frequence: 523.25, retard: 0.17, duree: 0.8, gain: 0.7 },
      { frequence: 659.25, retard: 0.34, duree: 1.05, gain: 0.62 },
    ]
    for (const note of notes) {
      const depart = debut + note.retard
      const enveloppe = ctx.createGain()
      enveloppe.gain.setValueAtTime(0.0001, depart)
      enveloppe.gain.exponentialRampToValueAtTime(note.gain, depart + 0.025)
      enveloppe.gain.exponentialRampToValueAtTime(0.0001, depart + note.duree)
      enveloppe.connect(filtre)
      for (const [multiple, niveau] of [
        [1, 1],
        [2, 0.16],
        [3, 0.05],
      ] as const) {
        const oscillateur = ctx.createOscillator()
        oscillateur.type = 'sine'
        oscillateur.frequency.value = note.frequence * multiple
        const part = ctx.createGain()
        part.gain.value = niveau
        oscillateur.connect(part)
        part.connect(enveloppe)
        oscillateur.start(depart)
        oscillateur.stop(depart + note.duree + 0.05)
      }
    }
    window.setTimeout(() => void ctx.close().catch(() => {}), 2400)
  } catch {
    /* pas de sortie audio ou lecture refusée par le navigateur : la caisse démarre en silence */
  }
}
