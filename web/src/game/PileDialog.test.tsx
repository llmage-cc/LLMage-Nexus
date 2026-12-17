import { useState } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PileDialog from './PileDialog'
import type { FeedbackPrompt } from './feedback'
import type { FeedbackCard } from './feedback/types'

vi.mock('../cards/useCardImageUrl', () => ({ useCardImageUrl: () => null }))

afterEach(cleanup)

function card(id: string, name: string): FeedbackCard {
  return { id, name, displayName: name, manaCost: [], cardTypes: ['Instant'], rules: [] }
}

function pilePrompt(): FeedbackPrompt {
  return {
    method: 'GAME_CHOOSE_PILE',
    gameId: 'game-1',
    title: 'Elige una pila',
    message: 'Elige una pila',
    mode: 'boolean',
    options: [],
    min: 0,
    max: 1,
    pileCards: {
      pile1: [card('c1', 'Lightning Bolt'), card('c2', 'Counterspell')],
      pile2: [card('c3', 'Brainstorm')],
    },
  }
}

function mockMatchMedia(matches: (query: string) => boolean) {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: matches(query),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return () => {
    window.matchMedia = original
  }
}

function previewOf(container: HTMLElement): HTMLElement | null {
  return container.querySelector('.floating-card-preview')
}

function previewName(container: HTMLElement): string {
  const preview = previewOf(container)
  return preview ? preview.textContent ?? '' : ''
}

function pileCard(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector(`.pile-card-wrap .card-slot[data-card-id="${id}"]`) as HTMLElement
}

function renderDialog() {
  const send = vi.fn()
  const result = render(<PileDialog prompt={pilePrompt()} send={send} busy={false} />)
  return { ...result, send }
}

function Harness() {
  const [open, setOpen] = useState(true)
  return (
    <>
      {open && <PileDialog prompt={pilePrompt()} send={vi.fn()} busy={false} />}
      <button data-testid="close-pile" onClick={() => setOpen(false)}>close</button>
      <button data-testid="reopen-pile" onClick={() => setOpen(true)}>reopen</button>
    </>
  )
}

describe('PileDialog big card preview', () => {
  it('keeps hovering the big card behaviour on a mouse layout', () => {
    const restore = mockMatchMedia(() => false)
    try {
      const { container } = renderDialog()
      const first = pileCard(container, 'c1')
      fireEvent.mouseEnter(first)
      expect(previewOf(container)).toBeTruthy()
      expect(previewName(container)).toContain('Lightning Bolt')
      fireEvent.mouseLeave(first)
      expect(previewOf(container)).toBeNull()
    } finally {
      restore()
    }
  })

  it('opens with no big card on a phone, even when the opening touch leaves a hover', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      const { container } = renderDialog()
      expect(previewOf(container)).toBeNull()
      fireEvent.mouseEnter(pileCard(container, 'c1'))
      expect(previewOf(container)).toBeNull()
    } finally {
      restore()
    }
  })

  it('shows the big card for a tapped card and hides it when the big card is tapped', () => {
    const restore = mockMatchMedia((query) => query === '(max-width: 600px)')
    try {
      const { container } = renderDialog()
      fireEvent.click(pileCard(container, 'c1'))
      expect(previewName(container)).toContain('Lightning Bolt')
      const big = previewOf(container) as HTMLElement
      expect(big.classList.contains('is-tappable')).toBe(true)
      fireEvent.click(big)
      expect(previewOf(container)).toBeNull()
    } finally {
      restore()
    }
  })

  it('switches the big card when another card is tapped', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      const { container } = renderDialog()
      fireEvent.click(pileCard(container, 'c1'))
      expect(previewName(container)).toContain('Lightning Bolt')
      fireEvent.click(pileCard(container, 'c3'))
      expect(previewName(container)).toContain('Brainstorm')
      expect(previewName(container)).not.toContain('Lightning Bolt')
    } finally {
      restore()
    }
  })

  it('clears the choice when the window closes and reopens', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      const { container, getByTestId } = render(<Harness />)
      fireEvent.click(pileCard(container, 'c1'))
      expect(previewName(container)).toContain('Lightning Bolt')
      fireEvent.click(getByTestId('close-pile'))
      expect(container.querySelector('.pile-dialog')).toBeNull()
      fireEvent.click(getByTestId('reopen-pile'))
      expect(container.querySelector('.pile-dialog')).toBeTruthy()
      expect(previewOf(container)).toBeNull()
    } finally {
      restore()
    }
  })
})
