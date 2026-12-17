import { useEffect, useRef, useState } from 'react'
import { fxMotionDuration } from '../board/fx'

interface TweenState {
  key: unknown
  value: number
  /** The key changed while the previous key's number was still on screen: the first value
   *  that belongs to the new key must jump too (the new game's view can arrive a render
   *  later than its id). */
  fresh: boolean
}

function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden
}

/**
 * Tweens a number (life, counters) with rAF and cubic easing. Respects the effects settings: when
 * `fxMotionDuration` returns 0 (fx-off or reduced motion) it jumps straight to the final value.
 *
 * `resetKey` marks a hard boundary — the game id for a life label. When it changes the number
 * jumps to `value` instead of tweening from the previous key's display, and so does the first
 * value that arrives after the change. Both are returned during render, so the new game's first
 * paint cannot show the old number.
 *
 * A hidden tab never animates: rAF is throttled (or suspended) there, so the target value is
 * painted instead, including when the tab is hidden in the middle of a tween.
 */
export function useTweenNumber(value: number, durationMs = 350, resetKey?: unknown): number {
  const [state, setState] = useState<TweenState>({ key: resetKey, value, fresh: false })
  const displayRef = useRef(value)

  // Adjusting state during render (React's "store information from previous renders" pattern)
  // makes the target visible in this very commit; an effect would only land after the first paint.
  const boundary = !Object.is(state.key, resetKey)
  const freshJump = !boundary && state.fresh && !Object.is(state.value, value)
  if (boundary) {
    displayRef.current = value
    setState({ key: resetKey, value, fresh: Object.is(state.value, value) })
  } else if (freshJump) {
    displayRef.current = value
    setState((cur) => ({ ...cur, value, fresh: false }))
  }
  const display = boundary || freshJump ? value : state.value

  useEffect(() => {
    const from = displayRef.current
    if (from === value) return

    const jump = () => {
      displayRef.current = value
      setState((cur) => (Object.is(cur.value, value) ? cur : { ...cur, value }))
    }

    // No animation frame will arrive while the document is hidden: show the target instead
    // of a number frozen mid-tween that the user would see on returning to the tab.
    const duration = documentHidden() ? 0 : fxMotionDuration(durationMs)
    if (!duration) {
      jump()
      return
    }

    let raf = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      const v = Math.round(from + (value - from) * eased)
      displayRef.current = v
      setState((cur) => (Object.is(cur.value, v) ? cur : { ...cur, value: v }))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)

    const onVisibilityChange = () => {
      if (!documentHidden()) return
      cancelAnimationFrame(raf)
      jump()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [value, durationMs, resetKey])

  return display
}
