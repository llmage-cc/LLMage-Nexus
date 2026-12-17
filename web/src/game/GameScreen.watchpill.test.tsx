import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GameScreen from './GameScreen'
import { initialState, setState } from '../state/state'
import { clearRewind, openReplay } from './rewind'
import { makeGameView, makePlayer, playerGameView } from '../__fixtures__/gameViews'
import type { GameView } from '../net/types'
import type { ReplayState } from '../state/slices/replay'

/** Pretend the viewport is a phone, the only width where the pill/dial mount. */
function mockNarrow() {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 600px)',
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

function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() { return m.size },
    clear: () => m.clear(),
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    key: (i) => Array.from(m.keys())[i] ?? null,
    removeItem: (k) => { m.delete(k) },
    setItem: (k, v) => { m.set(k, String(v)) },
  }
}

function show(extra: Record<string, unknown> = {}) {
  setState({
    ...initialState,
    settings: { ...initialState.settings, gameUi: 'v2' },
    conn: { serverHost: 'localhost', port: 17171, username: 'tester', wsHost: 'localhost', proxyPort: 8787 },
    gameId: 'game-1',
    game: playerGameView,
    myPlayerId: playerGameView.myPlayerId,
    ...extra,
  } as never)
  return render(<GameScreen />)
}

/** Two seats, nobody controlled: what a spectator's full board carries. */
function watchedGame(): GameView {
  return makeGameView({
    players: [
      makePlayer({ playerId: 'p1', name: 'Alice', isActive: true, hasPriority: true, priorityTimeLeftSecs: 300 }),
      makePlayer({ playerId: 'p2', name: 'Bob' }),
    ],
    activePlayerId: 'p1',
    activePlayerName: 'Alice',
    priorityPlayerName: 'Alice',
    step: 'PRECOMBAT_MAIN',
    phase: 'PRECOMBAT_MAIN',
    turn: 4,
    myPlayerId: null,
  })
}

function replaySlice(frame: GameView): ReplayState {
  return {
    gameId: 'replay-1',
    frame,
    stateIndex: 0,
    stateCount: 3,
    frameCount: 1,
    playing: false,
    done: null,
    llmFrames: [],
    gameLog: [],
    hasLlmPlayers: null,
    perspectivePlayerId: null,
  }
}

let restore: () => void = () => undefined

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => '' })))
  restore = mockNarrow()
  clearRewind()
})

afterEach(() => {
  cleanup()
  restore()
  clearRewind()
  vi.unstubAllGlobals()
  setState({ ...initialState } as never)
})

function expectInfoOnlyPill(container: HTMLElement) {
  const pill = container.querySelector<HTMLElement>('[data-testid="turn-pill"]')
  expect(pill).not.toBeNull()
  expect(pill!.getAttribute('data-info-only')).toBe('true')
  expect(pill!.tagName).not.toBe('BUTTON')
  // Tapping the pill is inert: no dial and no stop control appears.
  fireEvent.click(pill!)
  expect(container.querySelector('[data-testid="phone-dial-overlay"]')).toBeNull()
  expect(container.querySelector('[data-testid="dial-stop-scope"]')).toBeNull()
  expect(container.querySelectorAll('.phase-dial-pip')).toHaveLength(0)
  expect(container.querySelector('[data-testid="action-bar"]')).toBeNull()
}

describe('GameScreen — the turn pill while watching (G67, phone)', () => {
  it('a spectator full board gets the information-only pill and never the dial', () => {
    const { container, getByTestId } = show({ game: watchedGame(), myPlayerId: null })
    // A phone spectator opens on the compact list; the full board is one tap away.
    fireEvent.click(getByTestId('mspec-full'))
    expect(container.querySelector('.arena-board')).not.toBeNull()
    expectInfoOnlyPill(container)
  })

  it('a server saved replay gets the pill (not nothing) and never the dial, even with a controlled seat in the frame', () => {
    const frame = playerGameView
    const { container } = show({
      game: frame,
      replay: replaySlice(frame),
    })
    expect(container.querySelector('[data-testid="replay-controls"]')).not.toBeNull()
    expectInfoOnlyPill(container)
  })

  it('a saved replay file (local rewind replay) gets the pill and never the dial', () => {
    act(() => {
      openReplay({
        format: 'nexus-replay',
        version: 1,
        savedAt: 0,
        gameId: 'replay-file-1',
        snapshots: [{ key: '3:PRECOMBAT_MAIN:1', turn: 3, step: 'PRECOMBAT_MAIN', at: 0, game: playerGameView }],
      })
    })
    const { container } = show({ game: playerGameView })
    expect(container.querySelector('[data-testid="rewind-bar"]')).not.toBeNull()
    expectInfoOnlyPill(container)
  })

  it('the playing view at phone width keeps its interactive pill and its dial', () => {
    const { container } = show()
    const pill = container.querySelector<HTMLElement>('[data-testid="turn-pill"]')!
    expect(pill.tagName).toBe('BUTTON')
    expect(pill.getAttribute('data-info-only')).toBeNull()
    fireEvent.click(pill)
    expect(container.querySelector('[data-testid="phone-dial-overlay"]')).not.toBeNull()
    expect(container.querySelectorAll('.phase-dial-pip')).toHaveLength(6)
  })
})
