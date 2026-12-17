import { useState } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PileOverlay from './PileOverlay'
import type { CardView } from '../net/types'

vi.mock('../cards/useCardImageUrl', () => ({ useCardImageUrl: () => null }))

afterEach(cleanup)

function card(id: string, name: string): CardView {
  return { id, name, manaValue: 1, cardTypes: ['Instant'] }
}

const CARDS: Record<string, CardView> = {
  c1: card('c1', 'Lightning Bolt'),
  c2: card('c2', 'Counterspell'),
  c3: card('c3', 'Brainstorm'),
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

function previewOf(): HTMLElement | null {
  return document.body.querySelector('.floating-card-preview')
}

function previewName(): string {
  return previewOf()?.textContent ?? ''
}

function pileCard(id: string): HTMLElement {
  return document.body.querySelector(`.pile-card[data-card-id="${id}"]`) as HTMLElement
}

function GraveyardHarness() {
  const [open, setOpen] = useState(true)
  return (
    <>
      {open && <PileOverlay title="Cementerio" cards={CARDS} onClose={() => setOpen(false)} />}
      <button data-testid="reopen-pile" onClick={() => setOpen(true)}>reopen</button>
    </>
  )
}

describe('PileOverlay big card preview on a phone', () => {
  it('keeps the hover preview on a mouse layout', () => {
    const restore = mockMatchMedia(() => false)
    try {
      render(<PileOverlay title="Cementerio" cards={CARDS} onClose={vi.fn()} />)
      fireEvent.mouseEnter(pileCard('c1'))
      expect(previewOf()).toBeTruthy()
      expect(previewName()).toContain('Lightning Bolt')
      fireEvent.mouseLeave(pileCard('c1'))
      expect(previewOf()).toBeNull()
    } finally {
      restore()
    }
  })

  it('opens with no big card on a phone, even when the opening touch leaves a hover', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      render(<PileOverlay title="Cementerio" cards={CARDS} onClose={vi.fn()} />)
      expect(previewOf()).toBeNull()
      fireEvent.mouseEnter(pileCard('c1'))
      expect(previewOf()).toBeNull()
    } finally {
      restore()
    }
  })

  it('shows the big card for a tapped card and hides it without closing the window', () => {
    const restore = mockMatchMedia((query) => query === '(max-width: 600px)')
    try {
      render(<PileOverlay title="Cementerio" cards={CARDS} onClose={vi.fn()} />)
      fireEvent.click(pileCard('c1'))
      expect(previewName()).toContain('Lightning Bolt')
      const big = previewOf() as HTMLElement
      expect(big.classList.contains('is-tappable')).toBe(true)
      fireEvent.click(big)
      expect(previewOf()).toBeNull()
      expect(document.body.querySelector('.pile-overlay')).toBeTruthy()
    } finally {
      restore()
    }
  })

  it('switches the big card when another card is tapped', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      render(<PileOverlay title="Cementerio" cards={CARDS} onClose={vi.fn()} />)
      fireEvent.click(pileCard('c1'))
      expect(previewName()).toContain('Lightning Bolt')
      fireEvent.click(pileCard('c3'))
      expect(previewName()).toContain('Brainstorm')
      expect(previewName()).not.toContain('Lightning Bolt')
    } finally {
      restore()
    }
  })

  it('clears the choice when the window closes and reopens', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      const { getByTitle, getByTestId } = render(<GraveyardHarness />)
      fireEvent.click(pileCard('c1'))
      expect(previewName()).toContain('Lightning Bolt')
      fireEvent.click(getByTitle('Cerrar (Esc)'))
      expect(document.body.querySelector('.pile-overlay')).toBeNull()
      fireEvent.click(getByTestId('reopen-pile'))
      expect(document.body.querySelector('.pile-overlay')).toBeTruthy()
      expect(previewOf()).toBeNull()
    } finally {
      restore()
    }
  })

  it('keeps the tap action of a targetable card', () => {
    const restore = mockMatchMedia((query) => query === '(pointer: coarse)')
    try {
      const onTargetClick = vi.fn()
      render(
        <PileOverlay
          title="Cementerio"
          cards={CARDS}
          onClose={vi.fn()}
          targetIds={new Set(['c1'])}
          onTargetClick={onTargetClick}
        />
      )
      fireEvent.click(pileCard('c1'))
      expect(onTargetClick).toHaveBeenCalledWith('c1')
      expect(previewOf()).toBeNull()
    } finally {
      restore()
    }
  })
})
