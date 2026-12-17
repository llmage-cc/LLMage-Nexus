import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

export const COARSE_POINTER_QUERY = '(pointer: coarse)'
export const PHONE_WIDTH_QUERY = '(max-width: 600px)'

function mediaMatches(query: string): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(query).matches
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined
  const coarse = window.matchMedia(COARSE_POINTER_QUERY)
  const narrow = window.matchMedia(PHONE_WIDTH_QUERY)
  coarse.addEventListener('change', onChange)
  narrow.addEventListener('change', onChange)
  return () => {
    coarse.removeEventListener('change', onChange)
    narrow.removeEventListener('change', onChange)
  }
}

function snapshot(): boolean {
  return mediaMatches(COARSE_POINTER_QUERY) || mediaMatches(PHONE_WIDTH_QUERY)
}

export function usePhonePointer(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}

export interface CardPreview<C> {
  card: C | null
  anchorRect: DOMRect | null
  phone: boolean
  hover: (card: C | null, rect?: DOMRect) => void
  tap: (card: C, rect: DOMRect) => void
  clear: () => void
}

export function useCardPreview<C>(): CardPreview<C> {
  const phone = usePhonePointer()
  const [card, setCard] = useState<C | null>(null)
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null)

  useEffect(() => {
    setCard(null)
    setAnchorRect(null)
  }, [phone])

  const hover = useCallback((next: C | null, rect?: DOMRect) => {
    if (phone) return
    setCard(next)
    setAnchorRect(rect ?? null)
  }, [phone])

  const tap = useCallback((next: C, rect: DOMRect) => {
    if (!phone) return
    setCard(next)
    setAnchorRect(rect)
  }, [phone])

  const clear = useCallback(() => {
    setCard(null)
    setAnchorRect(null)
  }, [])

  return { card, anchorRect, phone, hover, tap, clear }
}
