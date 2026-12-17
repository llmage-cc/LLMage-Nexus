import { act } from 'react'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTweenNumber } from './useTweenNumber'
import { getState, setState } from '../state/state'

function setEffects(enabled: boolean) {
  setState({ settings: { ...getState().settings, effects: enabled } })
}

describe('useTweenNumber', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    setEffects(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    setEffects(true)
  })

  it('shows the initial value without animating', () => {
    const { result } = renderHook(() => useTweenNumber(20))
    expect(result.current).toBe(20)
  })

  it('tweens towards the new value and lands exactly on it', () => {
    const { result, rerender } = renderHook(({ v }) => useTweenNumber(v), {
      initialProps: { v: 20 },
    })

    rerender({ v: 12 })
    expect(result.current).toBe(20)

    act(() => {
      vi.advanceTimersByTime(120)
    })
    const midway = result.current
    expect(midway).toBeGreaterThan(12)
    expect(midway).toBeLessThan(20)

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(result.current).toBe(12)
  })

  it('jumps straight to the value when effects are disabled', () => {
    setEffects(false)
    const { result, rerender } = renderHook(({ v }) => useTweenNumber(v), {
      initialProps: { v: 20 },
    })

    rerender({ v: 12 })
    expect(result.current).toBe(12)
  })

  it('jumps to the value when the reset key changes instead of tweening the old number', () => {
    const { result, rerender } = renderHook(({ v, key }) => useTweenNumber(v, 350, key), {
      initialProps: { v: 6, key: 'game-a' },
    })
    expect(result.current).toBe(6)

    rerender({ v: 11, key: 'game-b' })
    expect(result.current).toBe(11)
  })

  it('also jumps the first value that arrives a render after the reset key changed', () => {
    const { result, rerender } = renderHook(({ v, key }) => useTweenNumber(v, 350, key), {
      initialProps: { v: 6, key: 'game-a' },
    })

    // The new game id lands before its first view: the old number is still on screen.
    rerender({ v: 6, key: 'game-b' })
    expect(result.current).toBe(6)

    rerender({ v: 11, key: 'game-b' })
    expect(result.current).toBe(11)
  })

  it('keeps tweening a change inside the same key', () => {
    const { result, rerender } = renderHook(({ v }) => useTweenNumber(v, 350, 'game-a'), {
      initialProps: { v: 20 },
    })

    rerender({ v: 12 })
    expect(result.current).toBe(20)

    act(() => {
      vi.advanceTimersByTime(120)
    })
    const midway = result.current
    expect(midway).toBeGreaterThan(12)
    expect(midway).toBeLessThan(20)

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(result.current).toBe(12)
  })

  it('shows the target value on a hidden tab instead of waiting for a frame', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      const { result, rerender } = renderHook(({ v }) => useTweenNumber(v), {
        initialProps: { v: 20 },
      })

      rerender({ v: 12 })
      expect(result.current).toBe(12)
    } finally {
      Reflect.deleteProperty(document, 'hidden')
    }
  })

  it('jumps to the target when the tab becomes hidden in the middle of a tween', () => {
    const { result, rerender } = renderHook(({ v }) => useTweenNumber(v), {
      initialProps: { v: 20 },
    })

    rerender({ v: 12 })
    act(() => {
      vi.advanceTimersByTime(120)
    })
    expect(result.current).toBeGreaterThan(12)

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(result.current).toBe(12)
    } finally {
      Reflect.deleteProperty(document, 'hidden')
    }
  })
})
