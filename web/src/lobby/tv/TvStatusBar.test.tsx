import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import TvStatusBar from './TvStatusBar'
import type { TvCandidate } from './contract'
import type { ReplayState } from '../../state/slices/replay'
import { reset } from '../../state/store'
import { setState } from '../../state/state'
import { tvDispatch } from '../../state/tvSession'
import { makeGameView, makePlayer } from '../../__fixtures__/gameViews'
import * as controller from './controller'

vi.mock('./controller', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./controller')>()
  return { ...mod, tvSeekReplay: vi.fn() }
})

function replayCandidate(): TvCandidate {
  return {
    gameId: 'replay-1',
    tableId: 'replay-1',
    roomId: '',
    tournamentId: null,
    matchId: null,
    startedAt: 0,
    format: 'Two Player Duel',
    timeLimitSeconds: null,
    seats: [{ playerId: 'p1', name: 'Alice', human: true, elo: null }],
    watchable: true,
    isTournament: false,
    source: 'replay',
    savedAtMs: 0,
  }
}

function replayState(overrides: Partial<ReplayState> = {}): ReplayState {
  return {
    gameId: 'replay-1',
    frame: makeGameView({ players: [makePlayer({ playerId: 'p1', name: 'Alice' })] }),
    stateIndex: 3,
    stateCount: 10,
    frameCount: 4,
    playing: false,
    done: null,
    llmFrames: [],
    gameLog: [],
    hasLlmPlayers: null,
    perspectivePlayerId: null,
    ...overrides,
  }
}

function seed(options: { replay?: ReplayState; replayScrubber?: boolean } = {}) {
  tvDispatch({ type: 'open' })
  tvDispatch({ type: 'channel/replay' })
  tvDispatch({ type: 'candidate/watch', candidate: replayCandidate() })
  setState({
    capabilities: {
      llm: true,
      p1: false,
      replayScrubber: options.replayScrubber ?? true,
      serverVersion: 'x',
      playerTypes: [],
    },
    replay: options.replay ?? replayState(),
  })
}

describe('TvStatusBar replay timeline', () => {
  beforeEach(() => {
    reset()
    window.sessionStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders a seekable timeline for the watched replay', () => {
    seed()
    render(<TvStatusBar />)

    const range = screen.getByTestId('tv-replay-timeline') as HTMLInputElement
    expect(range.min).toBe('0')
    expect(range.max).toBe('9')
    expect(range.value).toBe('3')
    expect(range.disabled).toBe(false)
    expect(screen.getByTestId('tv-replay-timeline-label').textContent).toBe('4 / 10')

    fireEvent.change(range, { target: { value: '7' } })
    expect(controller.tvSeekReplay).toHaveBeenCalledWith(7)
  })

  it('keeps the timeline out when the server has no seek verb', () => {
    seed({ replayScrubber: false })
    render(<TvStatusBar />)
    expect(screen.queryByTestId('tv-replay-timeline')).toBeNull()
  })

  it('keeps the timeline out when the painted replay is not the watched one', () => {
    seed({ replay: replayState({ gameId: 'other-replay' }) })
    render(<TvStatusBar />)
    expect(screen.queryByTestId('tv-replay-timeline')).toBeNull()
  })

  it('keeps the timeline out once the replay has ended into a held result', () => {
    seed()
    tvDispatch({ type: 'replay/ended' })
    render(<TvStatusBar />)
    expect(screen.queryByTestId('tv-replay-timeline')).toBeNull()
  })
})

describe('TvStatusBar top strip', () => {
  beforeEach(() => {
    reset()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('always shows the full control set and has no fold control', () => {
    seed()
    render(<TvStatusBar />)

    const bar = screen.getByTestId('tv-status')
    expect(bar.parentElement?.className).toBe('tv-status-layer')
    expect(screen.queryByTestId('tv-fold')).toBeNull()
    expect(bar.getAttribute('data-folded')).toBeNull()
    expect(bar.className).not.toContain('is-folded')
    // Every wide control is present without an unfold step.
    expect(screen.getByTestId('tv-change-filters')).toBeTruthy()
    expect(screen.getByTestId('tv-exit')).toBeTruthy()
    expect(screen.getByTestId('tv-previous')).toBeTruthy()
    expect(screen.getByTestId('tv-next')).toBeTruthy()
    expect(screen.getByTestId('tv-auto-advance')).toBeTruthy()
  })
})
