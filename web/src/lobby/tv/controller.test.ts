/**
 * TV controller tests.
 *
 * Commands are mocked and the store is driven directly. Fake timers run
 * discovery ticks and countdowns; no network, no real proxy, no browser audio.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getState, initialState, setState } from '../../state/state'
import { getTvSession, tvDispatch } from '../../state/tvSession'
import type { TableView, TournamentGameView, TournamentPlayerView, TournamentView } from '../../net/types'
import { defaultTvCriteria, type TvCandidate } from './contract'
import {
  tvCancelTransition,
  tvClose,
  tvOpen,
  tvOpenGames,
  tvOpenReplays,
  tvPrevious,
  tvSeekReplay,
  tvSelectTournament,
  tvSetAutoAdvance,
  tvSetCriteria,
  tvSetReplayFiller,
  tvSwitchNow,
  tvTakeover,
  __setTvControllerRngForTests,
} from './controller'
import { readTvLeaderLease, tvLeaderStorageKey, tvLeaderTabId } from './leadership'
import {
  getReplayFiles,
  getTables,
  getTournament,
  replayGame,
  replayNext,
  replaySeek,
  stopReplay,
  stopWatching,
  watchTable,
  watchTournamentTable,
} from '../../net/commands'
import type { ReplayState } from '../../state/slices/replay'

vi.mock('../../net/commands', () => ({
  getTables: vi.fn(),
  getTournament: vi.fn(),
  watchTable: vi.fn(),
  watchTournamentTable: vi.fn(),
  stopWatching: vi.fn(),
  getReplayFiles: vi.fn(),
  replayGame: vi.fn(),
  replayNext: vi.fn(),
  replaySeek: vi.fn(),
  stopReplay: vi.fn(),
}))

const NOW = 1_700_000_000_000

function seat(
  name: string,
  over: Partial<TableView['seats'][number]> = {},
): TableView['seats'][number] {
  return {
    playerName: name,
    seatIndex: 0,
    playerId: name.toLowerCase(),
    playerType: 'HUMAN',
    generalRating: 1_700,
    ...over,
  }
}

function table(over: Partial<TableView> = {}): TableView {
  return {
    tableId: 'table-1',
    gameType: 'Constructed - Standard',
    deckType: 'Constructed - Standard',
    tableName: 'Table 1',
    controllerName: 'Alice',
    additionalInfoShort: '',
    additionalInfoFull: '',
    createTime: NOW - 60_000,
    tableState: 'DUELING',
    skillLevel: 'CASUAL',
    tableStateText: 'Dueling',
    seatsInfo: '2/2',
    isTournament: false,
    seats: [seat('Alice')],
    games: [],
    quitRatio: '0%',
    minimumRating: '0',
    limited: false,
    rated: false,
    passworded: false,
    spectatorsAllowed: true,
    ...over,
  }
}

function runningTable(tableId: string, gameId: string, over: Partial<TableView> = {}): TableView {
  return table({
    tableId,
    currentGameId: gameId,
    gameStartTime: NOW - 10_000,
    matchTimeLimitSeconds: 1_800,
    seats: [seat('Alice')],
    ...over,
  })
}

function candidate(gameId: string, tableId: string, over: Partial<TvCandidate> = {}): TvCandidate {
  return {
    gameId,
    tableId,
    roomId: 'room-1',
    tournamentId: null,
    matchId: null,
    startedAt: NOW - 10_000,
    format: 'Constructed - Standard',
    timeLimitSeconds: 1_800,
    seats: [{ playerId: 'alice', name: 'Alice', human: true, elo: 1_700 }],
    watchable: true,
    isTournament: false,
    ...over,
  }
}

function player(id: string, name: string, over: Partial<TournamentPlayerView> = {}): TournamentPlayerView {
  return {
    name,
    state: '',
    points: 3,
    playerId: id,
    playerType: 'HUMAN',
    generalRating: 1_700,
    ...over,
  }
}

function gameRow(over: Partial<TournamentGameView> = {}): TournamentGameView {
  return { roundNum: 1, state: 'Dueling', players: '', ...over }
}

function tournamentView(over: Partial<TournamentView> = {}): TournamentView {
  return {
    tournamentName: 'Cup',
    tournamentType: 'Constructed - Standard',
    tournamentState: 'DUELING',
    constructionTime: 0,
    watchingAllowed: true,
    rounds: [],
    players: [],
    ...over,
  }
}

function installApp(tables: TableView[]): void {
  setState(initialState)
  setState({
    conn: {
      wsHost: 'localhost',
      proxyPort: 8787,
      serverHost: 'localhost',
      port: 17171,
      username: 'alice',
      password: '',
    },
    phase: 'lobby',
    lobby: { type: 'lobby', roomId: 'room-1', tables, users: [], serverMessages: [] },
    gameId: null,
    gameEnd: null,
  })
  vi.mocked(getTables).mockResolvedValue(tables)
}

/** Drains promise chains without moving the fake clock. */
async function flush(times = 60): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve()
}

beforeEach(() => {
  // Call history must not leak between tests: the controller issues watches
  // asynchronously, and a stale call from a prior session would make an
  // isolated no-op assertion read as a product failure.
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  window.localStorage.clear()
  installApp([])
  vi.mocked(getTournament).mockResolvedValue(null)
  vi.mocked(watchTable).mockResolvedValue({ ok: true } as never)
  vi.mocked(watchTournamentTable).mockResolvedValue({ ok: true } as never)
  vi.mocked(stopWatching).mockResolvedValue({ ok: true } as never)
  vi.mocked(getReplayFiles).mockResolvedValue({ directory: '/tmp/replays', exists: true, files: [] })
  vi.mocked(replayGame).mockResolvedValue({ ok: true } as never)
  // Model the proxy's STOPPED callback: stopping a replay clears the viewer.
  vi.mocked(stopReplay).mockImplementation((gameId: string) => {
    if (getState().replay?.gameId === gameId) setState({ replay: null })
    return Promise.resolve({ ok: true } as never)
  })
})

afterEach(() => {
  __setTvControllerRngForTests(Math.random)
  tvClose()
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('TV leadership integration', () => {
  it('opens only when the account lease is free', async () => {
    const result = await tvOpen()
    expect(result).toBe('opened')
    expect(getTvSession()?.kind).toBe('setup')
    expect(readTvLeaderLease('alice')?.tabId).toBe(tvLeaderTabId())
    expect(watchTable).not.toHaveBeenCalled()
  })

  it('returns owned-elsewhere for a fresh foreign lease without dispatching or polling', async () => {
    window.localStorage.setItem(
      tvLeaderStorageKey('alice'),
      JSON.stringify({ tabId: 'other-tab', expiresAt: NOW + 6_000 }),
    )
    const result = await tvOpen()
    expect(result).toBe('owned-elsewhere')
    expect(getTvSession()).toBeNull()
    expect(getTables).not.toHaveBeenCalled()
    expect(watchTable).not.toHaveBeenCalled()
  })

  it('heartbeats the lease and releases it on close', async () => {
    await tvOpen()
    const first = readTvLeaderLease('alice')?.expiresAt ?? 0
    await vi.advanceTimersByTimeAsync(2_000)
    expect(readTvLeaderLease('alice')?.expiresAt).toBeGreaterThan(first)

    tvClose()
    expect(readTvLeaderLease('alice')).toBeNull()
    expect(getTvSession()).toBeNull()
  })

  it('takeover force-claims a foreign lease and opens', async () => {
    window.localStorage.setItem(
      tvLeaderStorageKey('alice'),
      JSON.stringify({ tabId: 'other-tab', expiresAt: NOW + 6_000 }),
    )
    expect(await tvTakeover()).toBe(true)
    expect(getTvSession()?.kind).toBe('setup')
    expect(readTvLeaderLease('alice')?.tabId).toBe(tvLeaderTabId())
  })
})

describe('ordinary open-game selection', () => {
  it('watches a strict running candidate immediately without a countdown', async () => {
    const target = runningTable('table-1', 'game-1')
    installApp([target])
    vi.mocked(watchTable).mockImplementation((tableId: string) => {
      expect(tableId).toBe('table-1')
      setState({ phase: 'spectating_pending', gameId: 'game-1' })
      return Promise.resolve({ ok: true } as never)
    })

    await tvOpen()
    tvOpenGames()
    await flush()

    const tv = getTvSession()
    expect(tv?.kind).toBe('watching')
    expect(tv?.current?.gameId).toBe('game-1')
    expect(tv?.transition).toBeNull()
    expect(watchTable).toHaveBeenCalledWith('table-1')
  })

  it('shows waiting-for-game for a matching waiting table and no-games otherwise', async () => {
    const waiting = table({ tableId: 'wait-1', tableState: 'WAITING', matchTimeLimitSeconds: 1_800 })
    installApp([waiting])
    await tvOpen()
    tvOpenGames()
    await flush()
    expect(getTvSession()?.kind).toBe('waiting')
    expect(getTvSession()?.waiting).toBe('waiting-for-game')

    setState({
      lobby: { type: 'lobby', roomId: 'room-1', tables: [], users: [], serverMessages: [] },
    })
    tvOpenGames()
    await flush()
    expect(getTvSession()?.waiting).toBe('no-games')
  })
})

describe('broad fallback to strict', () => {
  async function watchBroad(): Promise<void> {
    const strict = runningTable('strict-table', 'strict-game')
    installApp([strict])
    vi.mocked(watchTable).mockImplementation((tableId: string) => {
      const gameId = tableId === 'strict-table' ? 'strict-game' : 'broad-game'
      setState({ phase: 'spectating_pending', gameId })
      return Promise.resolve({ ok: true } as never)
    })
    await tvOpen()
    tvDispatch({ type: 'broad/authorize' })
    tvDispatch({
      type: 'candidate/watch',
      candidate: candidate('broad-game', 'broad-table', { format: 'Legacy' }),
    })
    await flush()
  }

  it('proposes new-strict-game while auto-advance is ON', async () => {
    await watchBroad()
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    const transition = getTvSession()?.transition
    expect(transition?.transition.reason).toBe('new-strict-game')
    expect(transition?.transition.candidate.gameId).toBe('strict-game')
  })

  it('does not interrupt the broad game while auto-advance is OFF', async () => {
    await watchBroad()
    tvSetAutoAdvance(false)
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(getTvSession()?.transition).toBeNull()
    expect(getTvSession()?.current?.gameId).toBe('broad-game')
  })
})

describe('tournament temporary game to primary target', () => {
  function initialView(): TournamentView {
    return tournamentView({
      players: [player('p1', 'Primary'), player('p2', 'Temp')],
      rounds: [
        {
          games: [
            gameRow({
              gameId: 'temp-game',
              tableId: 'temp-table',
              stateCode: 'RUNNING',
              startTime: NOW - 20_000,
              playerIds: ['p2'],
            }),
          ],
        },
      ],
    })
  }

  function primaryView(): TournamentView {
    return tournamentView({
      players: [player('p1', 'Primary'), player('p2', 'Temp')],
      rounds: [
        {
          games: [
            gameRow({
              gameId: 'temp-game',
              tableId: 'temp-table',
              stateCode: 'RUNNING',
              startTime: NOW - 20_000,
              playerIds: ['p2'],
            }),
            gameRow({
              gameId: 'primary-game',
              tableId: 'primary-table',
              stateCode: 'RUNNING',
              startTime: NOW - 10_000,
              playerIds: ['p1'],
            }),
          ],
        },
      ],
    })
  }

  async function startOnTemporary(): Promise<void> {
    installApp([])
    vi.mocked(getTournament).mockResolvedValue(initialView() as never)
    vi.mocked(watchTournamentTable).mockImplementation((tableId: string) => {
      setState({
        phase: 'spectating_pending',
        gameId: tableId === 'temp-table' ? 'temp-game' : 'primary-game',
      })
      return Promise.resolve({ ok: true } as never)
    })
    await tvOpen()
    tvSelectTournament('tour-1', 'Cup', 'player', 'p1')
    await flush()
    expect(getTvSession()?.current?.gameId).toBe('temp-game')
  }

  it('proposes primary-available when the followed player starts a game (auto ON)', async () => {
    await startOnTemporary()
    vi.mocked(getTournament).mockResolvedValue(primaryView() as never)
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    const transition = getTvSession()?.transition
    expect(transition?.transition.reason).toBe('primary-available')
    expect(transition?.transition.candidate.gameId).toBe('primary-game')
  })

  it('stays on the temporary game while auto-advance is OFF', async () => {
    await startOnTemporary()
    tvSetAutoAdvance(false)
    vi.mocked(getTournament).mockResolvedValue(primaryView() as never)
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(getTvSession()?.transition).toBeNull()
    expect(getTvSession()?.current?.gameId).toBe('temp-game')
  })
})

describe('leader follow in a tied round', () => {
  function tiedRoundView(): TournamentView {
    return tournamentView({
      players: [
        player('p1', 'One', { points: 0 }),
        player('p2', 'Two', { points: 0 }),
        player('p3', 'Three', { points: 0 }),
        player('p4', 'Four', { points: 0 }),
      ],
      rounds: [
        {
          games: [
            gameRow({
              gameId: 'g1',
              tableId: 't1',
              stateCode: 'RUNNING',
              startTime: NOW - 20_000,
              playerIds: ['p1', 'p2'],
            }),
            gameRow({
              gameId: 'g2',
              tableId: 't2',
              stateCode: 'RUNNING',
              startTime: NOW - 10_000,
              playerIds: ['p3', 'p4'],
            }),
          ],
        },
      ],
    })
  }

  it('picks one table and keeps watching it while round 1 has no leader', async () => {
    installApp([])
    vi.mocked(getTournament).mockResolvedValue(tiedRoundView() as never)
    vi.mocked(watchTournamentTable).mockImplementation((tableId: string) => {
      setState({ phase: 'spectating_pending', gameId: tableId === 't1' ? 'g1' : 'g2' })
      return Promise.resolve({ ok: true } as never)
    })
    // Alternate the tiebreak draw between a player in each table: an
    // unstickied leader would change the followed game on almost every poll.
    const draws = [0, 0.6]
    let draw = 0
    __setTvControllerRngForTests(() => draws[draw++ % draws.length])

    await tvOpen()
    tvSelectTournament('tour-1', 'Cup', 'leader')
    await flush()

    expect(getTvSession()?.current?.gameId).toBe('g1')

    for (let tick = 0; tick < 6; tick += 1) {
      await vi.advanceTimersByTimeAsync(8_000)
      await flush()
      expect(getTvSession()?.transition).toBeNull()
      expect(getTvSession()?.current?.gameId).toBe('g1')
    }
  })
})

describe('countdown scheduling', () => {
  it('reschedules to one transition and fires the latest destination', async () => {
    installApp([
      runningTable('table-a', 'game-a'),
      runningTable('table-b', 'game-b'),
      runningTable('table-c', 'game-c'),
    ])
    let evidenceGame = 'game-a'
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: evidenceGame })
      return Promise.resolve({ ok: true } as never)
    })

    await tvOpen()
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-a', 'table-a') })
    await flush()

    tvDispatch({
      type: 'transition/propose',
      transition: {
        reason: 'leader-change',
        candidate: candidate('game-b', 'table-b'),
        label: 'B',
        keepWatchingAvailable: true,
      },
    })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(watchTable).not.toHaveBeenCalledWith('table-b')

    // Replacing the pending transition resets the five-second deadline.
    tvDispatch({
      type: 'transition/propose',
      transition: {
        reason: 'leader-change',
        candidate: candidate('game-c', 'table-c'),
        label: 'C',
        keepWatchingAvailable: true,
      },
    })
    await vi.advanceTimersByTimeAsync(2_100)
    expect(watchTable).not.toHaveBeenCalledWith('table-c')

    evidenceGame = 'game-c'
    await vi.advanceTimersByTimeAsync(3_000)
    await flush()
    expect(watchTable).toHaveBeenCalledWith('table-c')
    expect(getTvSession()?.current?.gameId).toBe('game-c')
    expect(getTvSession()?.transition).toBeNull()
  })

  it('cancels the pending timer', async () => {
    installApp([runningTable('table-a', 'game-a'), runningTable('table-c', 'game-c')])
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: 'game-a' })
      return Promise.resolve({ ok: true } as never)
    })

    await tvOpen()
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-a', 'table-a') })
    await flush()
    tvDispatch({
      type: 'transition/propose',
      transition: {
        reason: 'leader-change',
        candidate: candidate('game-c', 'table-c'),
        label: 'C',
        keepWatchingAvailable: true,
      },
    })
    expect(getTvSession()?.transition).not.toBeNull()
    tvCancelTransition()
    expect(getTvSession()?.transition).toBeNull()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(watchTable).not.toHaveBeenCalledWith('table-c')
  })
})

describe('game end and match-over discrimination', () => {
  async function watchOrdinary(): Promise<void> {
    installApp([runningTable('table-1', 'game-1')])
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: 'game-1' })
      return Promise.resolve({ ok: true } as never)
    })
    await tvOpen()
    tvSetCriteria({ ...defaultTvCriteria })
    tvOpenGames()
    await flush()
    tvSetAutoAdvance(false)
  }

  it('holds a continuing game with matchOver false and does not dispatch twice', async () => {
    await watchOrdinary()
    setState({ gameEnd: { matchView: { endTime: null } }, gameId: 'game-1', phase: 'game' })
    await flush()

    const held = getTvSession()
    expect(held?.kind).toBe('held')
    expect(held?.held?.matchOver).toBe(false)
    const generation = held?.generation

    // A later unrelated store change must not re-dispatch game/ended.
    setState({ error: null })
    await flush()
    expect(getTvSession()?.generation).toBe(generation)
  })

  it('treats a match view end time as match-over', async () => {
    await watchOrdinary()
    setState({ gameEnd: { matchView: { endTime: NOW } }, gameId: 'game-1', phase: 'game' })
    await flush()
    expect(getTvSession()?.kind).toBe('held')
    expect(getTvSession()?.held?.matchOver).toBe(true)
  })

  it('treats the match-end path (lobby with cleared gameId) as match-over', async () => {
    await watchOrdinary()
    setState({
      gameEnd: { matchInfo: 'Alice won the match' },
      gameId: null,
      phase: 'lobby',
    })
    await flush()
    expect(getTvSession()?.held?.matchOver).toBe(true)
  })

  it('polls the same table for its next game in Match mode', async () => {
    let nextGame = 'game-1'
    const first = runningTable('table-1', 'game-1')
    installApp([first])
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: nextGame })
      return Promise.resolve({ ok: true } as never)
    })
    await tvOpen()
    tvSetCriteria({ ...defaultTvCriteria, watchUnit: 'match' })
    tvOpenGames()
    await flush()

    setState({ gameEnd: { matchView: { endTime: null } }, gameId: 'game-1', phase: 'game' })
    await flush()
    expect(getTvSession()?.kind).toBe('watching')

    nextGame = 'game-2'
    const next = runningTable('table-1', 'game-2')
    vi.mocked(getTables).mockResolvedValue([next])
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(watchTable).toHaveBeenCalledWith('table-1')
    expect(getTvSession()?.current?.gameId).toBe('game-2')
  })
})

describe('previous game', () => {
  it('returns to the newest history entry still running in a fresh snapshot', async () => {
    installApp([runningTable('table-2', 'game-2')])
    vi.mocked(watchTable).mockImplementation(() => {
      setState({ phase: 'spectating_pending', gameId: 'game-2' })
      return Promise.resolve({ ok: true } as never)
    })

    await tvOpen()
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-1', 'table-1') })
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-2', 'table-2') })
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-3', 'table-3') })
    expect(getTvSession()?.current?.gameId).toBe('game-3')

    tvPrevious()
    await flush()
    expect(watchTable).toHaveBeenCalledWith('table-2')
    expect(getTvSession()?.current?.gameId).toBe('game-2')
    expect(getTvSession()?.history.map((entry) => entry.gameId)).toEqual(['game-1'])
  })

  it('is a no-op when no history game is still present', async () => {
    installApp([])
    await tvOpen()
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-1', 'table-1') })
    tvDispatch({ type: 'candidate/watch', candidate: candidate('game-2', 'table-2') })
    const generation = getTvSession()?.generation

    tvPrevious()
    await flush()
    expect(getTvSession()?.generation).toBe(generation)
    expect(watchTable).not.toHaveBeenCalled()
  })
})
// ─── replay channel and idle filler ────────────────────────────────────────

function enableReplayServer(): void {
  setState({
    capabilities: {
      llm: true,
      p1: false,
      replayScrubber: true,
      serverVersion: '1.4.62',
      playerTypes: [],
    },
  })
}

function replayFiles(): {
  directory: string
  exists: boolean
  files: Array<{ gameId: string; bytes: number; savedAtMs: number; meta: Record<string, unknown> }>
} {
  return {
    directory: '/tmp/replays',
    exists: true,
    files: [
      {
        gameId: 'replay-new',
        bytes: 4096,
        savedAtMs: NOW - 1_000,
        meta: {
          gameId: 'replay-new',
          tableName: 'Commander Night',
          gameType: 'Commander',
          players: [{ name: 'Alice' }, { name: 'Bob' }],
          startTime: '2023-11-14T22:00:00.000Z',
          endTime: '2023-11-14T22:30:00.000Z',
        },
      },
      {
        gameId: 'replay-old',
        bytes: 2048,
        savedAtMs: NOW - 86_400_000,
        meta: {
          gameId: 'replay-old',
          tableName: 'Legacy League',
          gameType: 'Two Player Duel',
          players: [{ name: 'Cid' }, { name: 'Dora' }],
          startTime: '2023-11-01T10:00:00.000Z',
          endTime: '2023-11-01T10:20:00.000Z',
        },
      },
    ],
  }
}

function replayState(gameId: string): ReplayState {
  return {
    gameId,
    frame: null,
    stateIndex: 0,
    stateCount: 10,
    frameCount: 1,
    playing: true,
    done: null,
    llmFrames: [],
    gameLog: [],
    hasLlmPlayers: null,
    perspectivePlayerId: null,
  }
}

/** The replay load path: the proxy's callback is what opens the viewer. */
function installReplayCorpus(): void {
  vi.mocked(getReplayFiles).mockResolvedValue(replayFiles() as never)
  vi.mocked(replayGame).mockImplementation((gameId: string) => {
    setState({ replay: replayState(gameId), phase: 'game', gameId })
    return Promise.resolve({ ok: true } as never)
  })
}

describe('replay channel', () => {
  it('plays the newest saved replay when the channel opens', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)

    const tv = getTvSession()
    expect(tv?.channel).toBe('replay')
    expect(tv?.kind).toBe('watching')
    expect(tv?.current?.source).toBe('replay')
    expect(tv?.current?.gameId).toBe('replay-new')
    expect(replayGame).toHaveBeenCalledWith('replay-new')
  })

  it('shows no-replays for an empty corpus without loading anything', async () => {
    installApp([])
    enableReplayServer()
    vi.mocked(getReplayFiles).mockResolvedValue({ directory: '/tmp/replays', exists: true, files: [] })

    await tvOpen()
    tvOpenReplays()
    await flush(120)

    expect(getTvSession()?.kind).toBe('waiting')
    expect(getTvSession()?.waiting).toBe('no-replays')
    expect(replayGame).not.toHaveBeenCalled()
  })

  it('counts down to the next replay at the boundary and switches on demand', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)
    expect(getTvSession()?.current?.gameId).toBe('replay-new')

    setState({
      replay: {
        ...replayState('replay-new'),
        playing: false,
        done: { reason: 'boundary', result: 'end of replay' },
      },
    })
    await flush(120)

    const pending = getTvSession()?.transition
    expect(pending?.transition.reason).toBe('replay-end')
    expect(pending?.transition.candidate.gameId).toBe('replay-old')

    tvSwitchNow()
    await vi.advanceTimersByTimeAsync(2_100)
    await flush(120)
    expect(getTvSession()?.current?.gameId).toBe('replay-old')
    expect(replayGame).toHaveBeenLastCalledWith('replay-old')
  })

  it('holds the last frame at the boundary when auto-advance is OFF', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)
    tvSetAutoAdvance(false)

    setState({
      replay: {
        ...replayState('replay-new'),
        playing: false,
        done: { reason: 'boundary', result: 'end of replay' },
      },
    })
    await flush(120)

    const tv = getTvSession()
    expect(tv?.kind).toBe('held')
    expect(tv?.held?.candidate.gameId).toBe('replay-new')
    expect(tv?.transition).toBeNull()
  })

  it('stops the replay session when TV Mode closes', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)
    tvClose()
    await flush(120)

    expect(stopReplay).toHaveBeenCalledWith('replay-new')
    expect(getTvSession()).toBeNull()
  })
})

describe('idle replay filler', () => {
  it('plays a replay instead of a blank screen when no live game matches', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenGames()
    await flush(120)

    const tv = getTvSession()
    expect(tv?.channel).toBe('open')
    expect(tv?.current?.source).toBe('replay')
    expect(tv?.current?.gameId).toBe('replay-new')
  })

  it('keeps the ordinary no-games waiting screen when filler is turned off', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvSetReplayFiller(false)
    tvOpenGames()
    await flush(120)

    expect(getTvSession()?.kind).toBe('waiting')
    expect(getTvSession()?.waiting).toBe('no-games')
    expect(replayGame).not.toHaveBeenCalled()
  })

  it('does not start filler while a matching table is only waiting to start', async () => {
    const waiting = table({ tableId: 'wait-1', tableState: 'WAITING', matchTimeLimitSeconds: 1_800 })
    installApp([waiting])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenGames()
    await flush(120)

    expect(getTvSession()?.kind).toBe('waiting')
    expect(getTvSession()?.waiting).toBe('waiting-for-game')
    expect(replayGame).not.toHaveBeenCalled()
  })
})
describe('TV replay playback tick', () => {
  it('steps one frame per second while playing and stops at the boundary', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)
    vi.mocked(replayNext).mockClear()

    await vi.advanceTimersByTimeAsync(3_000)
    const ticks = vi.mocked(replayNext).mock.calls.filter((call) => call[0] === 'replay-new')
    expect(ticks.length).toBeGreaterThanOrEqual(2)

    setState({
      replay: {
        ...replayState('replay-new'),
        playing: false,
        done: { reason: 'boundary', result: 'end of replay' },
      },
    })
    await flush(120)
    vi.mocked(replayNext).mockClear()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(replayNext).not.toHaveBeenCalled()
  })
})

describe('TV replay timeline seek', () => {
  it('seeks the watched replay inside the saved-state range', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)
    expect(getTvSession()?.current?.gameId).toBe('replay-new')
    vi.mocked(replaySeek).mockClear()

    tvSeekReplay(4)
    expect(replaySeek).toHaveBeenLastCalledWith('replay-new', 4)

    // Out-of-range requests are clamped to the saved state list, never sent raw.
    tvSeekReplay(-3)
    expect(replaySeek).toHaveBeenLastCalledWith('replay-new', 0)
    tvSeekReplay(99)
    expect(replaySeek).toHaveBeenLastCalledWith('replay-new', 9)
  })

  it('does nothing without the scrubber capability, on a held result, or for another replay', async () => {
    installApp([])
    enableReplayServer()
    installReplayCorpus()

    await tvOpen()
    tvOpenReplays()
    await flush(120)
    vi.mocked(replaySeek).mockClear()

    // A stock server advertises no seek verb even though the channel is visible
    // only on LLMage — the capability is still the gate, not the channel.
    setState({ capabilities: { ...getState().capabilities!, replayScrubber: false } })
    tvSeekReplay(2)
    expect(replaySeek).not.toHaveBeenCalled()

    enableReplayServer()
    setState({ replay: { ...replayState('some-other-replay') } })
    tvSeekReplay(2)
    expect(replaySeek).not.toHaveBeenCalled()

    setState({ replay: replayState('replay-new') })
    tvDispatch({ type: 'replay/ended' })
    expect(getTvSession()?.kind).toBe('held')
    tvSeekReplay(2)
    expect(replaySeek).not.toHaveBeenCalled()
  })
})
