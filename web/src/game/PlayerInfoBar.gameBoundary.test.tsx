import { StrictMode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PlayerInfoBar from './PlayerInfoBar'
import { setSetting, setState } from '../state/store'
import { makeGameView, makePlayer } from '../__fixtures__/gameViews'
import { clearCombatSnapshots, combatImpactRemaining, primeCombatHolds } from '../board/combatStrikes'
import type { GameView, PlayerView } from '../net/types'

const player6 = makePlayer({ playerId: 'p-opp', name: 'NemotronN', life: 6 })
const player11: PlayerView = { ...player6, life: 11 }

/** A combat step pair that leaves an impact hold on `p-opp` for the strike to land. */
function combat(step: string): GameView {
  return makeGameView({
    phase: 'COMBAT',
    step,
    combat: [{ attackers: ['a1'], blockers: [], defenderId: 'p-opp' }] as unknown as GameView['combat'],
  })
}

function lifeText(container: HTMLElement): string | null | undefined {
  return container.querySelector('.life-value')?.textContent
}

describe('PlayerInfoBar across a game boundary', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout', 'Date'] })
    setSetting('gameUi', 'v1')
    setState({ gameId: 'game-a', game: makeGameView({ players: [player6] }) })
    clearCombatSnapshots()
  })

  afterEach(() => {
    cleanup()
    clearCombatSnapshots()
    vi.useRealTimers()
    setState({ gameId: null, game: null })
  })

  it('shows the new game life immediately instead of tweening from the previous game number', () => {
    const view = render(<PlayerInfoBar player={player6} side="opp" />)
    expect(lifeText(view.container)).toBe('6')

    // START_GAME flips the game id before the new game's first view arrives.
    act(() => {
      setState({ gameId: 'game-b' })
    })
    expect(lifeText(view.container)).toBe('6')

    // GAME_INIT paints the same seat at 11 in the new game.
    view.rerender(<PlayerInfoBar player={player11} side="opp" />)
    expect(lifeText(view.container)).toBe('11')

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(lifeText(view.container)).toBe('11')
  })

  it('drops a combat hold left by the previous game for the same player id', () => {
    primeCombatHolds(combat('DECLARE_BLOCKERS'), combat('COMBAT_DAMAGE'))
    expect(combatImpactRemaining('p-opp')).toBeGreaterThan(0)

    const view = render(<PlayerInfoBar player={player6} side="opp" />)
    expect(lifeText(view.container)).toBe('6')

    act(() => {
      setState({ gameId: 'game-b' })
    })
    expect(combatImpactRemaining('p-opp')).toBe(0)

    view.rerender(<PlayerInfoBar player={player11} side="opp" />)
    expect(lifeText(view.container)).toBe('11')

    // The old hold's safety net must not resurrect the previous game's number.
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(lifeText(view.container)).toBe('11')
  })

  it('still tweens a life change inside the same game', () => {
    const view = render(<PlayerInfoBar player={player6} side="opp" />)
    view.rerender(<PlayerInfoBar player={player11} side="opp" />)
    expect(lifeText(view.container)).toBe('6')

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(lifeText(view.container)).toBe('11')
  })

  it('paints the target value on a hidden tab instead of a throttled tween', () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      const view = render(<PlayerInfoBar player={player6} side="opp" />)
      view.rerender(<PlayerInfoBar player={player11} side="opp" />)
      expect(lifeText(view.container)).toBe('11')
    } finally {
      Reflect.deleteProperty(document, 'hidden')
    }
  })

  it('resets the same way under StrictMode', () => {
    const view = render(
      <StrictMode>
        <PlayerInfoBar player={player6} side="opp" />
      </StrictMode>,
    )
    act(() => {
      setState({ gameId: 'game-b' })
    })
    view.rerender(
      <StrictMode>
        <PlayerInfoBar player={player11} side="opp" />
      </StrictMode>,
    )
    expect(lifeText(view.container)).toBe('11')
  })
})
