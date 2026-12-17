let pressed: Element | null = null
let pressHit: Element | null = null
let releasedAt: { x: number; y: number; at: number } | null = null
let clearTimer: ReturnType<typeof setTimeout> | null = null

export function isStaleClick(
  pressedElement: Element | null,
  pressedHit: Element | null,
  releasedHit: Element | null,
): boolean {
  if (!pressedElement) return false
  if (!pressedElement.isConnected) return true
  if (!pressedHit || !releasedHit) return false
  if (!pressedHit.isConnected) return true
  if (releasedHit === pressedHit) return false
  return !pressedHit.contains(releasedHit) && !releasedHit.contains(pressedHit)
}

export function installStaleClickGuard(): () => void {
  if (typeof window === 'undefined') return () => undefined

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target
    pressed = target instanceof Element ? target : null
    pressHit = document.elementFromPoint(event.clientX, event.clientY)
    releasedAt = null
  }

  const onPointerUp = (event: PointerEvent) => {
    releasedAt = { x: event.clientX, y: event.clientY, at: performance.now() }
    if (clearTimer !== null) clearTimeout(clearTimer)
    clearTimer = setTimeout(() => {
      pressed = null
      pressHit = null
      releasedAt = null
      clearTimer = null
    }, 0)
  }

  const onPointerCancel = () => {
    if (clearTimer !== null) {
      clearTimeout(clearTimer)
      clearTimer = null
    }
    pressed = null
    pressHit = null
    releasedAt = null
  }

  const onClick = (event: MouseEvent) => {
    const release = releasedAt
    const samePoint =
      release !== null &&
      Math.abs(event.clientX - release.x) <= 2 &&
      Math.abs(event.clientY - release.y) <= 2 &&
      performance.now() - release.at <= 2000
    if (!samePoint) return
    const releasedHit = document.elementFromPoint(event.clientX, event.clientY)
    const stale = isStaleClick(pressed, pressHit, releasedHit)
    pressed = null
    pressHit = null
    releasedAt = null
    if (!stale) return
    event.stopPropagation()
    event.preventDefault()
  }

  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', onPointerCancel, true)
  window.addEventListener('click', onClick, true)

  return () => {
    if (clearTimer !== null) clearTimeout(clearTimer)
    window.removeEventListener('pointerdown', onPointerDown, true)
    window.removeEventListener('pointerup', onPointerUp, true)
    window.removeEventListener('pointercancel', onPointerCancel, true)
    window.removeEventListener('click', onClick, true)
  }
}
