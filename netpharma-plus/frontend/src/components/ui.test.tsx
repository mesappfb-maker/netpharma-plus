import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmDialog, Toggle } from './ui'

describe('composants · ConfirmDialog', () => {
  it('n’affiche rien quand il est fermé', () => {
    render(<ConfirmDialog open={false} title="Supprimer" message="Confirmer ?" onConfirm={() => {}} onCancel={() => {}} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('confirme ou annule au clic', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(
      <ConfirmDialog
        open
        title="Supprimer la notification"
        message="Elle disparaîtra de la cloche."
        confirmLabel="Supprimer"
        danger
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('dialog', { name: 'Supprimer la notification' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Supprimer' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Annuler' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('se ferme avec Échap', async () => {
    const onCancel = vi.fn()
    render(<ConfirmDialog open title="Fermer" message="x" onConfirm={() => {}} onCancel={onCancel} />)
    await userEvent.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('composants · Toggle', () => {
  it('inverse son état au clic', async () => {
    const onChange = vi.fn()
    render(<Toggle checked={false} onChange={onChange} />)
    const button = screen.getByRole('button')
    expect(button).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(button)
    expect(onChange).toHaveBeenCalledWith(true)
  })
})
