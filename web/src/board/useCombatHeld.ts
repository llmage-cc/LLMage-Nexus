import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { clearCombatHold, combatImpactUntil, subscribeCombatImpacts } from './combatStrikes'

interface HeldState<T> {
  key: unknown
  released: T
  /** The key changed while the previous key's value was still on screen: the first value
   *  that belongs to the new key must not be held either. */
  fresh: boolean
}

/**
 * Keeps a value on screen while the strike aimed at `id` is in flight (the model already has
 * the damage when the animation starts). `resetKey` marks a hard boundary — the game id: when
 * it changes the hook starts again from `value`, dropping anything the previous game was
 * holding for the same player id. The first value that arrives after the boundary bypasses
 * the hold too, because a new game's view can land a render after its id.
 */
export function useCombatHeld<T>(id: string | null | undefined, value: T, resetKey?: unknown): T {
  const [state, setState] = useState<HeldState<T>>({ key: resetKey, released: value, fresh: false })
  const keyRef = useRef(resetKey)
  const until = useSyncExternalStore(subscribeCombatImpacts, () => combatImpactUntil(id))

  // A boundary must not paint the previous game's number even for one frame: adjust the
  // state during render and return `value` from this pass.
  const boundary = !Object.is(state.key, resetKey)
  const freshChange = !boundary && state.fresh && !Object.is(state.released, value)
  if (boundary) {
    setState({ key: resetKey, released: value, fresh: Object.is(state.released, value) })
  } else if (freshChange) {
    setState((cur) => ({ ...cur, released: value, fresh: false }))
  }
  const released = boundary || freshChange ? value : state.released

  const wait = freshChange || Object.is(released, value) ? 0 : Math.max(0, until - Date.now())
  const holding = wait > 0

  // The holds belong to the previous game: drop this player's stale impact on the boundary
  // (the transition engine also clears everything on a game switch; this keeps the hook
  // self-contained and correct when mounted on its own).
  useEffect(() => {
    if (Object.is(keyRef.current, resetKey)) return
    keyRef.current = resetKey
    clearCombatHold(id)
  }, [id, resetKey])

  useEffect(() => {
    if (!holding) {
      setState((cur) => (Object.is(cur.released, value) ? cur : { ...cur, released: value }))
      return
    }
    const timer = setTimeout(() => setState((cur) => ({ ...cur, released: value })), wait)
    return () => clearTimeout(timer)
  }, [value, holding, until])

  return holding ? released : value
}
