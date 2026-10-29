import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { deckRef, type Deck } from '../decks'
import { useCardArtUrl } from '../../decks/useCardArtUrl'
import { deckInitials } from '../../decks/types'
import { useTranslation } from '../../i18n'
import Button from '../../ui/Button'
import { radioNavIndex } from './radioNav'

const PITCH_FALLBACK = 160
const OVERSCAN = 8
const MIN_RENDERED = OVERSCAN * 2
const MAX_RENDERED = 120

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

function focusCard(card: HTMLElement) {
  if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  card.focus()
}

export default function DeckCarousel({
  decks,
  selected,
  onSelect,
  label,
  disabled,
}: {
  decks: Deck[]
  selected: string
  onSelect: (ref: string) => void
  label: string
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const trackRef = useRef<HTMLDivElement>(null)
  const pendingCentreRef = useRef(false)
  const focusIndexRef = useRef<number | null>(null)

  const selectedIndex = decks.findIndex((deck) => deckRef(deck) === selected)
  const [pitch, setPitch] = useState(PITCH_FALLBACK)
  const [viewport, setViewport] = useState(0)
  // Only the visible slice plus OVERSCAN cards per side is mounted; the two spacers below keep the full track width, so the scrollbar and snap offsets stay those of the whole list.
  const size = clamp(Math.ceil(viewport / pitch) + OVERSCAN * 2, MIN_RENDERED, MAX_RENDERED)
  const maxStart = Math.max(0, decks.length - size)
  const [windowStart, setWindowStart] = useState(() => clamp(selectedIndex - Math.floor(size / 2), 0, maxStart))

  const start = clamp(windowStart, 0, maxStart)
  const end = Math.min(decks.length, start + size)

  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const measure = () => {
      const card = track.querySelector<HTMLElement>('.deck-carousel-card')
      const cardWidth = card?.offsetWidth ?? 0
      const gap = Number.parseFloat(getComputedStyle(track).columnGap) || 0
      const nextPitch = cardWidth > 0 ? cardWidth + gap : PITCH_FALLBACK
      setPitch((prev) => (prev === nextPitch ? prev : nextPitch))
      setViewport((prev) => (prev === track.clientWidth ? prev : track.clientWidth))
    }
    measure()
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(track)
    }
    return () => observer?.disconnect()
  }, [decks.length])

  const centreSelected = useCallback(() => {
    const track = trackRef.current
    const card = track?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (!track || !card) return false
    track.scrollTo?.({ left: card.offsetLeft - (track.clientWidth - card.offsetWidth) / 2, behavior: 'smooth' })
    return true
  }, [])

  useEffect(() => {
    if (selectedIndex < 0) return
    setWindowStart((prev) => {
      const current = clamp(prev, 0, maxStart)
      if (selectedIndex >= current && selectedIndex < current + size) return prev
      return clamp(selectedIndex - Math.floor(size / 2), 0, maxStart)
    })
  }, [selectedIndex, size, maxStart])

  useEffect(() => {
    pendingCentreRef.current = selectedIndex >= 0 && !centreSelected()
  }, [selected, selectedIndex, centreSelected])

  useEffect(() => {
    if (pendingCentreRef.current && centreSelected()) pendingCentreRef.current = false
  }, [start, end, centreSelected])

  useEffect(() => {
    const index = focusIndexRef.current
    const track = trackRef.current
    if (index === null || !track) return
    const card = track.querySelector<HTMLElement>(`[data-deck-index="${index}"]`)
    if (!card) return
    focusIndexRef.current = null
    focusCard(card)
  }, [start, end])

  const onScroll = () => {
    const track = trackRef.current
    const first = track?.querySelector<HTMLElement>('[role="radio"]')
    if (!track || !first) return
    const firstIndex = Number(first.dataset.deckIndex)
    if (!Number.isFinite(firstIndex)) return
    const delta = Math.max(0, Math.floor((track.scrollLeft - first.offsetLeft) / pitch))
    const next = clamp(firstIndex + delta - OVERSCAN, 0, maxStart)
    setWindowStart((prev) => (prev === next ? prev : next))
  }

  const scrollBy = (direction: 1 | -1) => {
    const track = trackRef.current
    track?.scrollBy?.({ left: direction * track.clientWidth * 0.8, behavior: 'smooth' })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const track = trackRef.current
    if (!track) return
    const cards = Array.from(track.querySelectorAll<HTMLElement>('[role="radio"]'))
    const focused = cards.indexOf(e.target as HTMLElement)
    const current = focused >= 0 ? start + focused : selectedIndex
    const next = radioNavIndex(e.key, current, decks.length)
    if (next === null) return
    e.preventDefault()
    onSelect(deckRef(decks[next]))
    const card = track.querySelector<HTMLElement>(`[data-deck-index="${next}"]`)
    if (card) {
      focusCard(card)
      return
    }
    focusIndexRef.current = next
    setWindowStart(clamp(next - Math.floor(size / 2), 0, maxStart))
  }

  if (decks.length === 0) return null

  const selectedMounted = selectedIndex >= start && selectedIndex < end

  return (
    <div className={`deck-carousel ${disabled ? 'is-disabled' : ''}`}>
      <Button variant="ghost" size="sm" className="deck-carousel-nav" aria-label={t('lobby', 'seats_carousel_prev')} onClick={() => scrollBy(-1)}>
        <span aria-hidden="true">‹</span>
      </Button>
      <div
        ref={trackRef}
        className="deck-carousel-track"
        role="radiogroup"
        aria-label={label}
        tabIndex={selectedMounted ? -1 : 0}
        onFocus={(e) => {
          if (e.target !== e.currentTarget || selectedIndex < 0) return
          setWindowStart(clamp(selectedIndex - Math.floor(size / 2), 0, maxStart))
          focusIndexRef.current = selectedIndex
        }}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
      >
        {start > 0 && <span className="deck-carousel-spacer" aria-hidden="true" style={{ width: `${start * pitch}px` }} />}
        {decks.slice(start, end).map((deck, offset) => {
          const index = start + offset
          const ref = deckRef(deck)
          return (
            <DeckCarouselCard
              key={ref}
              index={index}
              total={decks.length}
              deck={deck}
              selected={ref === selected}
              disabled={disabled}
              onPick={() => onSelect(ref)}
            />
          )
        })}
        {end < decks.length && <span className="deck-carousel-spacer" aria-hidden="true" style={{ width: `${(decks.length - end) * pitch}px` }} />}
      </div>
      <Button variant="ghost" size="sm" className="deck-carousel-nav" aria-label={t('lobby', 'seats_carousel_next')} onClick={() => scrollBy(1)}>
        <span aria-hidden="true">›</span>
      </Button>
    </div>
  )
}

function DeckCarouselCard({ index, total, deck, selected, disabled, onPick }: { index: number; total: number; deck: Deck; selected: boolean; disabled?: boolean; onPick: () => void }) {
  const { t } = useTranslation()
  const artUrl = useCardArtUrl(deck.commanders?.[0] ?? deck.cards[0])
  const totalCards = deck.cards.reduce((sum, c) => sum + c.amount, 0)
  return (
    <div
      role="radio"
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      aria-setsize={total}
      aria-posinset={index + 1}
      tabIndex={selected ? 0 : -1}
      data-deck-index={index}
      className={`deck-carousel-card ${selected ? 'selected' : ''}`}
      onClick={() => { if (!disabled) onPick() }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (!disabled) onPick()
      }}
    >
      <span className="deck-carousel-art">
        {artUrl ? <img src={artUrl} alt="" loading="lazy" /> : <span className="deck-carousel-fallback">{deckInitials(deck.name)}</span>}
      </span>
      <span className="deck-carousel-name" title={deck.name}>{deck.name}</span>
      <span className="deck-carousel-count">{totalCards} {t('decks', 'total_cards')}</span>
    </div>
  )
}
