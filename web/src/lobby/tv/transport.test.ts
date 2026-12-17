/**
 * Transport adapter tests.
 *
 * Commands are mocked; store evidence is simulated with `setState`. Fake timers
 * drive the evidence timeout. No network and no real proxy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getState, initialState, setState } from '../../state/state'
import { emptyTvSession, type TvCandidate } from './contract'
import {
  TV_REPLAY_EVIDENCE_TIMEOUT_MS,
  TV_WATCH_EVIDENCE_POLL_MS,
  TV_WATCH_EVIDENCE_TIMEOUT_MS,
  transportReplayCandidate,
  transportWatchCandidate,
} from './transport'
import {
  replayGame,
  stopReplay,
  stopWatching,
  watchTable,
  watchTournamentTable,
} from '../../net/commands'
import type { ReplayState } from '../../state/slices/replay'

vi.mock('../../net/commands', () => ({
  watchTable: vi.fn(),
  watchTournamentTable: vi.fn(),
  stopWatching: vi.fn(),
  replayGame: vi.fn(),
  stopReplay: vi.fn(),
}))

const NOW = 1_700_000_000_000

function candidate(gameId: string, tableId: string, over: Partial<TvCandidate> = {}): TvCandidate {
  return {
    gameId,
    tableId,
    roomId: 'room-1',
    tournamentId: null,
    matchId: null,
    startedAt: NOW - 60_000,
    format: 'Constructed - Standard',
    timeLimitSeconds: 1_800,
    seats: [{ playerId: 'p1', name: 'Alice', human: true, elo: 1_700 }],
    watchable: true,
    isTournament: false,
    ...over,
  }
}

function setTv(current: TvCandidate, generation: number): void {
  setState({
    tv: {
      ...emptyTvSession,
      kind: 'watching',
      current,
      generation,
    },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  setState(initialState)
  vi.mocked(watchTable).mockReset()
  vi.mocked(watchTournamentTable).mockReset()
  vi.mocked(stopWatching).mockReset()
  vi.mocked(stopWatching).mockResolvedValue({ ok: true } as never)
  vi.mocked(replayGame).mockReset()
  vi.mocked(stopReplay).mockReset()
  // Model the proxy's STOPPED callback: stopping a replay clears the viewer.
  vi.mocked(stopReplay).mockImplementation((gameId: string) => {
    if (getState().replay?.gameId === gameId) setState({ replay: null })
    return Promise.resolve({ ok: true } as never)
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('TV transport watch sequencing', () => {
  it('stops the previous watcher before issuing the next watch', async () => {
    const first = candidate('g1', 't1')
    const second = candidate('g2', 't2')
    setTv(first, 3)
    vi.mocked(watchTable).mockImplementation((tableId: string) => {
      setState({ phase: 'spectating_pending', gameId: tableId === 't1' ? 'g1' : 'g2' })
      return Promise.resolve({ ok: true } as never)
    })

    await expect(transportWatchCandidate(first, 3)).resolves.toEqual({ ok: true })

    setTv(second, 4)
    await expect(transportWatchCandidate(second, 4)).resolves.toEqual({ ok: true })

    expect(stopWatching).toHaveBeenCalledWith('g1')
    expect(watchTable).toHaveBeenLastCalledWith('t2')
    const stopOrder = vi.mocked(stopWatching).mock.invocationCallOrder[0]
    const secondWatchOrder = vi.mocked(watchTable).mock.invocationCallOrder[1]
    expect(stopOrder).toBeLessThan(secondWatchOrder)
  })

  it('aborts a watch whose session generation moved and stops the watcher it issued', async () => {
    const target = candidate('g2', 't2')
    setTv(target, 3)
    vi.mocked(watchTable).mockResolvedValue({ ok: true } as never)

    const pending = transportWatchCandidate(target, 3)
    await Promise.resolve()
    await Promise.resolve()
    // TV closed (or another selection) while the RPC was in flight.
    setState({ tv: null })

    await vi.advanceTimersByTimeAsync(TV_WATCH_EVIDENCE_POLL_MS + 10)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'stale' })
    expect(stopWatching).toHaveBeenCalledWith('g2')
  })

  it('times out without store evidence and stops the candidate watch', async () => {
    const target = candidate('g3', 't3')
    setTv(target, 5)
    vi.mocked(watchTable).mockResolvedValue({ ok: true } as never)

    const pending = transportWatchCandidate(target, 5)
    await vi.advanceTimersByTimeAsync(TV_WATCH_EVIDENCE_TIMEOUT_MS + 200)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' })
    expect(stopWatching).toHaveBeenCalledWith('g3')
  })

  it('reports a rejected watch as failure after stopping the candidate', async () => {
    const target = candidate('g4', 't4')
    setTv(target, 6)
    vi.mocked(watchTable).mockResolvedValue({ ok: false, error: 'no spectators' } as never)

    const pending = transportWatchCandidate(target, 6)
    await vi.advanceTimersByTimeAsync(TV_WATCH_EVIDENCE_POLL_MS + 10)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'rejected' })
    expect(stopWatching).toHaveBeenCalledWith('g4')
  })

  it('uses the tournament watch command for tournament candidates', async () => {
    const target = candidate('g5', 't5', {
      isTournament: true,
      tournamentId: 'tour-1',
      roomId: 'room-9',
    })
    setTv(target, 7)
    vi.mocked(watchTournamentTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: 'g5' })
      return Promise.resolve({ ok: true } as never)
    })

    await expect(transportWatchCandidate(target, 7)).resolves.toEqual({ ok: true })
    expect(watchTournamentTable).toHaveBeenCalledWith('t5')
    expect(watchTable).not.toHaveBeenCalled()
  })
})
function replayState(gameId: string): ReplayState {
  return {
    gameId,
    frame: null,
    stateIndex: -1,
    stateCount: -1,
    frameCount: 0,
    playing: true,
    done: null,
    llmFrames: [],
    gameLog: [],
    hasLlmPlayers: null,
    perspectivePlayerId: null,
  }
}

function replayCandidate(gameId: string, over: Partial<TvCandidate> = {}): TvCandidate {
  return candidate(gameId, '', {
    source: 'replay',
    tableId: '',
    roomId: '',
    matchId: null,
    timeLimitSeconds: null,
    format: 'Commander',
    tableName: 'Commander Night',
    ...over,
  })
}

describe('TV replay transport', () => {
  it('stops the live watch before loading a replay', async () => {
    const live = candidate('g1', 't1')
    setTv(live, 3)
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: 'g1' })
      return Promise.resolve({ ok: true } as never)
    })
    await expect(transportWatchCandidate(live, 3)).resolves.toEqual({ ok: true })

    const replay = replayCandidate('r1')
    setTv(replay, 4)
    vi.mocked(replayGame).mockImplementation(() => {
      setState({ replay: replayState('r1') })
      return Promise.resolve({ ok: true } as never)
    })

    await expect(transportReplayCandidate(replay, 4)).resolves.toEqual({ ok: true })
    expect(stopWatching).toHaveBeenCalledWith('g1')
    expect(replayGame).toHaveBeenCalledWith('r1')
    const stopOrder = vi.mocked(stopWatching).mock.invocationCallOrder[0]
    const loadOrder = vi.mocked(replayGame).mock.invocationCallOrder[0]
    expect(stopOrder).toBeLessThan(loadOrder)
  })

  it('waits for the REPLAY_GAME evidence instead of trusting the ack', async () => {
    const replay = replayCandidate('r2')
    setTv(replay, 5)
    // Ack ok, but the callback arrives one poll later.
    vi.mocked(replayGame).mockResolvedValue({ ok: true } as never)
    const pending = transportReplayCandidate(replay, 5)
    await vi.advanceTimersByTimeAsync(TV_WATCH_EVIDENCE_POLL_MS * 2)
    setState({ replay: replayState('r2') })
    await vi.advanceTimersByTimeAsync(TV_WATCH_EVIDENCE_POLL_MS * 2)
    await expect(pending).resolves.toEqual({ ok: true })
  })

  it('reports a refused load and leaves no replay handle', async () => {
    const replay = replayCandidate('r3')
    setTv(replay, 6)
    vi.mocked(replayGame).mockResolvedValue({
      ok: false,
      error: 'Cannot load a replay while a game is active',
    } as never)

    await expect(transportReplayCandidate(replay, 6)).resolves.toEqual({
      ok: false,
      reason: 'rejected',
      detail: 'Cannot load a replay while a game is active',
    })
    expect(stopReplay).not.toHaveBeenCalled()
  })

  it('times out without REPLAY_GAME evidence and stops the candidate replay', async () => {
    const replay = replayCandidate('r4')
    setTv(replay, 7)
    vi.mocked(replayGame).mockResolvedValue({ ok: true } as never)

    const pending = transportReplayCandidate(replay, 7)
    await vi.advanceTimersByTimeAsync(TV_REPLAY_EVIDENCE_TIMEOUT_MS + 200)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'timeout' })
    expect(stopReplay).toHaveBeenCalledWith('r4')
  })

  it('stops a loaded replay before a live watch replaces it', async () => {
    setState({ replay: replayState('r9'), phase: 'game', gameId: 'r9' })
    const live = candidate('g9', 't9')
    setTv(live, 8)
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: 'g9' })
      return Promise.resolve({ ok: true } as never)
    })

    await expect(transportWatchCandidate(live, 8)).resolves.toEqual({ ok: true })
    expect(stopReplay).toHaveBeenCalledWith('r9')
    const stopOrder = vi.mocked(stopReplay).mock.invocationCallOrder[0]
    const watchOrder = vi.mocked(watchTable).mock.invocationCallOrder[0]
    expect(stopOrder).toBeLessThan(watchOrder)
  })
})
