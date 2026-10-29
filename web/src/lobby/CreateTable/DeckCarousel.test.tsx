import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import DeckCarousel from './DeckCarousel'
import type { Deck } from '../decks'

const decks: Deck[] = [
  { name: 'Burn', cards: [{ cardName: 'Lightning Bolt', setCode: 'M10', cardNumber: '146', amount: 60 }], sideboard: [] },
  { name: 'Humans', cards: [{ cardName: 'Savannah Lions', setCode: 'LEA', cardNumber: '1', amount: 60 }], sideboard: [] },
  { name: 'Control', cards: [{ cardName: 'Counterspell', setCode: 'LEA', cardNumber: '2', amount: 60 }], sideboard: [] },
]

const corpus = (count: number): Deck[] =>
  Array.from({ length: count }, (_, index) => ({
    name: `Deck ${index}`,
    cards: [{ cardName: 'Island', setCode: 'LEA', cardNumber: '288', amount: 60 }],
    sideboard: [],
  }))

const cardAt = (container: HTMLElement, index: number) =>
  container.querySelector<HTMLElement>(`[data-deck-index="${index}"]`)

describe('DeckCarousel', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('marks only the selected deck as checked', () => {
    render(<DeckCarousel decks={decks} selected="Humans" onSelect={() => {}} label="Deck" />)
    const checked = screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true')
    expect(checked).toHaveLength(1)
    expect(checked[0].textContent).toContain('Humans')
  })

  it('selects a deck on click and on Enter', () => {
    const onSelect = vi.fn()
    render(<DeckCarousel decks={decks} selected="Burn" onSelect={onSelect} label="Deck" />)
    fireEvent.click(screen.getByRole('radio', { name: /Control/ }))
    expect(onSelect).toHaveBeenLastCalledWith('Control')
    fireEvent.keyDown(screen.getByRole('radio', { name: /Humans/ }), { key: 'Enter' })
    expect(onSelect).toHaveBeenLastCalledWith('Humans')
  })

  it('moves the selection with the arrow keys and wraps around', () => {
    const onSelect = vi.fn()
    render(<DeckCarousel decks={decks} selected="Control" onSelect={onSelect} label="Deck" />)
    fireEvent.keyDown(screen.getByRole('radio', { name: /Control/ }), { key: 'ArrowRight' })
    expect(onSelect).toHaveBeenLastCalledWith('Burn')
    fireEvent.keyDown(screen.getByRole('radio', { name: /Control/ }), { key: 'ArrowLeft' })
    expect(onSelect).toHaveBeenLastCalledWith('Humans')
  })

  it('does not select anything when disabled', () => {
    const onSelect = vi.fn()
    render(<DeckCarousel decks={decks} selected="Burn" onSelect={onSelect} label="Deck" disabled />)
    fireEvent.click(screen.getByRole('radio', { name: /Control/ }))
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('renders nothing without decks', () => {
    const { container } = render(<DeckCarousel decks={[]} selected="" onSelect={() => {}} label="Deck" />)
    expect(container.firstChild).toBeNull()
  })

  it('mounts a bounded window of a 5,013-deck list and keeps the full track width', () => {
    const list = corpus(5013)
    const { container } = render(<DeckCarousel decks={list} selected="Deck 0" onSelect={() => {}} label="Deck" />)
    const mounted = container.querySelectorAll('.deck-carousel-card').length
    expect(mounted).toBeLessThanOrEqual(80)
    expect(mounted).toBeGreaterThan(0)
    expect(container.querySelector('.deck-carousel-track')?.getAttribute('role')).toBe('radiogroup')
    const spacers = container.querySelectorAll<HTMLElement>('.deck-carousel-spacer')
    expect(spacers).toHaveLength(1)
    expect(spacers[0].getAttribute('aria-hidden')).toBe('true')
    expect(Number.parseFloat(spacers[0].style.width)).toBe((list.length - mounted) * 160)
  })

  it('stays bounded at a 1600x900 viewport with the measured pitch', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(152)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1600)
    const list = corpus(5013)
    const { container } = render(<DeckCarousel decks={list} selected="Deck 0" onSelect={() => {}} label="Deck" />)
    const mounted = container.querySelectorAll('.deck-carousel-card').length
    expect(mounted).toBe(27)
    expect(mounted).toBeLessThanOrEqual(80)
    const spacer = container.querySelector<HTMLElement>('.deck-carousel-spacer')
    expect(Number.parseFloat(spacer?.style.width ?? '0')).toBe((list.length - mounted) * 152)
  })

  it('mounts a far deck when the selection moves to it', () => {
    const list = corpus(5013)
    const { container, rerender } = render(<DeckCarousel decks={list} selected="Deck 0" onSelect={() => {}} label="Deck" />)
    expect(cardAt(container, 4000)).toBeNull()
    rerender(<DeckCarousel decks={list} selected="Deck 4000" onSelect={() => {}} label="Deck" />)
    const card = cardAt(container, 4000)
    expect(card).not.toBeNull()
    expect(card?.getAttribute('aria-checked')).toBe('true')
    expect(card?.querySelector('.deck-carousel-name')?.getAttribute('title')).toBe('Deck 4000')
  })

  it('walks past the window edge with the arrow keys and focuses the newly mounted card', () => {
    const onSelect = vi.fn()
    const list = corpus(5013)
    const { container } = render(<DeckCarousel decks={list} selected="Deck 0" onSelect={onSelect} label="Deck" />)
    const lastInWindow = cardAt(container, 15)
    expect(lastInWindow).not.toBeNull()
    expect(cardAt(container, 16)).toBeNull()
    fireEvent.keyDown(lastInWindow as HTMLElement, { key: 'ArrowRight' })
    expect(onSelect).toHaveBeenLastCalledWith('Deck 16')
    const target = cardAt(container, 16)
    expect(target).not.toBeNull()
    expect(document.activeElement).toBe(target)
  })

  it('wraps from the last deck of the list back to the first', () => {
    const onSelect = vi.fn()
    const list = corpus(5013)
    const { container } = render(<DeckCarousel decks={list} selected="Deck 5012" onSelect={onSelect} label="Deck" />)
    const selectedCard = container.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
    expect(selectedCard?.getAttribute('data-deck-index')).toBe('5012')
    fireEvent.keyDown(selectedCard as HTMLElement, { key: 'ArrowRight' })
    expect(onSelect).toHaveBeenLastCalledWith('Deck 0')
    expect(document.activeElement).toBe(cardAt(container, 0))
  })

  it('advances the window on scroll using the measured card pitch', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(150)
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
    const list = corpus(5013)
    const { container } = render(<DeckCarousel decks={list} selected="Deck 0" onSelect={() => {}} label="Deck" />)
    const track = container.querySelector<HTMLElement>('.deck-carousel-track')
    expect(track).not.toBeNull()
    expect(cardAt(container, 0)).not.toBeNull()
    Object.defineProperty(track, 'scrollLeft', { value: 5000, configurable: true })
    fireEvent.scroll(track as HTMLElement)
    expect(cardAt(container, 0)).toBeNull()
    expect(cardAt(container, 25)).not.toBeNull()
    expect(cardAt(container, 25)?.querySelector('.deck-carousel-name')?.getAttribute('title')).toBe('Deck 25')
  })
})
