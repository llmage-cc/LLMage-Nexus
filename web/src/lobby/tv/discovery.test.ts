import { describe, expect, it } from 'vitest'
import type { TableView, TournamentPlayerView } from '../../net/types'
import { defaultTvCriteria, type TvCandidate, type TvCriteria, type TvSeat } from './contract'
import {
  filterTournamentDirectory,
  selectLeader,
  selectOpenGame,
  selectTournamentRandom,
} from './discovery'
import { candidateFromTable } from './eligibility'

/** Deterministic mulberry32 so every random-selection test is reproducible. */
function seededRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

function humanSeats(elo: number | null): TvSeat[] {
  return [{ playerId: 'p-human', name: 'Human', human: true, elo }]
}

function botSeats(): TvSeat[] {
  return [{ playerId: 'p-bot', name: 'Bot', human: false, elo: null }]
}

function mixedSeats(humanElo: number | null): TvSeat[] {
  return [
    { playerId: 'p-human', name: 'Human', human: true, elo: humanElo },
    { playerId: 'p-bot', name: 'Bot', human: false, elo: 2_500 },
  ]
}

function makeCandidate(overrides: Partial<TvCandidate> = {}): TvCandidate {
  return {
    gameId: 'game-1',
    tableId: 'table-1',
    roomId: 'room-1',
    tournamentId: null,
    matchId: null,
    startedAt: 1_000,
    format: 'Two Player Duel',
    timeLimitSeconds: 60,
    seats: humanSeats(1_500),
    watchable: true,
    isTournament: false,
    ...overrides,
  }
}

function makeCriteria(overrides: Partial<TvCriteria> = {}): TvCriteria {
  return { ...defaultTvCriteria, ...overrides }
}

function makeTable(overrides: Partial<TableView> = {}): TableView {
  return {
    tableId: 'table-1',
    gameType: 'Two Player Duel',
    deckType: 'Constructed - Modern',
    tableName: 'Test table',
    controllerName: 'Alice',
    additionalInfoShort: '',
    additionalInfoFull: '',
    createTime: 1_000,
    tableState: 'DUELING',
    skillLevel: 'CASUAL',
    tableStateText: 'Dueling',
    seatsInfo: '2/2',
    isTournament: false,
    seats: [],
    games: [],
    quitRatio: '0%',
    minimumRating: '0',
    limited: false,
    rated: false,
    passworded: false,
    spectatorsAllowed: true,
    ...overrides,
  }
}

function asCandidate(table: TableView): TvCandidate {
  const result = candidateFromTable(table, 'room-1')
  if (!result.ok) throw new Error(`expected a candidate, got ${result.reason}`)
  return result.candidate
}

function makePlayer(
  name: string,
  points: number,
  generalRating: number,
  limitedRating: number,
  overrides: Partial<TournamentPlayerView> = {},
): TournamentPlayerView {
  return {
    name,
    state: 'active',
    points,
    generalRating,
    limitedRating,
    ...overrides,
  }
}

describe('selectOpenGame', () => {
  it('picks the highest human Elo inside the ten-game recency window', () => {
    const candidates = Array.from({ length: 12 }, (_, index) =>
      makeCandidate({
        gameId: `game-${index}`,
        startedAt: 1_000 + index,
        seats: humanSeats(index === 5 ? 2_000 : index === 0 ? 3_100 : 1_400 + index),
      }),
    )

    const picked = selectOpenGame(candidates, makeCriteria({ population: 'humans' }), seededRng(42))

    // game-0 has the highest Elo but is the oldest and outside the top 10.
    expect(picked?.gameId).toBe('game-5')
  })

  it('uses every available human candidate when fewer than ten exist', () => {
    const candidates = [
      makeCandidate({ gameId: 'old-strong', startedAt: 100, seats: humanSeats(2_100) }),
      makeCandidate({ gameId: 'mid', startedAt: 200, seats: humanSeats(1_800) }),
      makeCandidate({ gameId: 'new', startedAt: 300, seats: humanSeats(1_700) }),
    ]

    const picked = selectOpenGame(candidates, makeCriteria({ population: 'humans' }), seededRng(7))

    expect(picked?.gameId).toBe('old-strong')
  })

  it('draws bots only from the five most recent strict games', () => {
    const candidates = Array.from({ length: 7 }, (_, index) =>
      makeCandidate({
        gameId: `bot-${100 + index}`,
        startedAt: 100 + index,
        seats: botSeats(),
      }),
    )

    const picked = selectOpenGame(candidates, makeCriteria({ population: 'bots' }), seededRng(42))

    // Seed 42 draws index 3 of [106,105,104,103,102]; a ten-game window
    // would instead have drawn bot-102.
    expect(picked?.gameId).toBe('bot-103')
  })

  it('prefers the highest human Elo across humans, bots and mixed tables', () => {
    const candidates = [
      makeCandidate({ gameId: 'bot', startedAt: 300, seats: botSeats() }),
      makeCandidate({ gameId: 'mixed', startedAt: 200, seats: mixedSeats(1_900) }),
      makeCandidate({ gameId: 'human', startedAt: 100, seats: humanSeats(1_800) }),
    ]

    const picked = selectOpenGame(candidates, makeCriteria({ population: 'all' }), seededRng(7))

    expect(picked?.gameId).toBe('mixed')
  })

  it('falls back to uniform all-bot selection when no human Elo is measured', () => {
    const bots = Array.from({ length: 8 }, (_, index) =>
      makeCandidate({
        gameId: `bot-${100 + index}`,
        startedAt: 100 + index,
        seats: botSeats(),
      }),
    )
    const unratedHuman = makeCandidate({
      gameId: 'human-unrated',
      startedAt: 200,
      seats: humanSeats(null),
    })

    const picked = selectOpenGame(
      [...bots, unratedHuman],
      makeCriteria({ population: 'all' }),
      seededRng(99),
    )

    // Seed 99 draws index 1 of the five most recently started all-bot games
    // [107,106,105,104,103]. A ten-game window would have drawn index 2 and
    // returned bot-105; the spec's all-bot fallback is the five-game window.
    expect(picked?.gameId).toBe('bot-106')
  })

  it('breaks equal Elo by most recent start', () => {
    const candidates = [
      makeCandidate({ gameId: 'older', startedAt: 100, seats: humanSeats(1_800) }),
      makeCandidate({ gameId: 'newer', startedAt: 200, seats: humanSeats(1_800) }),
    ]

    const picked = selectOpenGame(candidates, makeCriteria({ population: 'humans' }), seededRng(1))

    expect(picked?.gameId).toBe('newer')
  })

  it('rerolls equal Elo and equal start through the injected rng', () => {
    const candidates = [
      makeCandidate({ gameId: 'a', startedAt: 500, seats: humanSeats(1_800) }),
      makeCandidate({ gameId: 'b', startedAt: 500, seats: humanSeats(1_800) }),
    ]

    const first = selectOpenGame(candidates, makeCriteria({ population: 'humans' }), seededRng(7))
    const second = selectOpenGame(candidates, makeCriteria({ population: 'humans' }), seededRng(1))

    expect([first?.gameId, second?.gameId]).toEqual(['a', 'b'])
  })

  it('uses the actual game start rather than table creation time', () => {
    const freshGameOnOldTable = asCandidate(
      makeTable({
        tableId: 'table-a',
        tableName: 'Old table, new game',
        currentGameId: 'game-a',
        gameStartTime: 1_000,
        createTime: 9_000,
        rated: true,
        seats: [
          {
            playerName: 'Alice',
            playerId: 'p-alice',
            seatIndex: 0,
            playerType: 'HUMAN',
            constructedRating: 1_800,
          },
        ],
      }),
    )
    const staleGameOnNewTable = asCandidate(
      makeTable({
        tableId: 'table-b',
        tableName: 'New table, old game',
        currentGameId: 'game-b',
        gameStartTime: 9_000,
        createTime: 1_000,
        rated: true,
        seats: [
          {
            playerName: 'Bob',
            playerId: 'p-bob',
            seatIndex: 0,
            playerType: 'HUMAN',
            constructedRating: 1_800,
          },
        ],
      }),
    )

    const picked = selectOpenGame(
      [freshGameOnOldTable, staleGameOnNewTable],
      makeCriteria({ population: 'humans' }),
      seededRng(7),
    )

    expect(picked?.gameId).toBe('game-b')
  })

  it('excludes the current game for manual Next unless it is the only one left', () => {
    const current = makeCandidate({ gameId: 'current', startedAt: 300, seats: humanSeats(1_900) })
    const second = makeCandidate({ gameId: 'other-1', startedAt: 200, seats: humanSeats(1_800) })
    const third = makeCandidate({ gameId: 'other-2', startedAt: 100, seats: humanSeats(1_700) })

    const next = selectOpenGame(
      [current, second, third],
      makeCriteria({ population: 'humans' }),
      seededRng(7),
      'current',
    )
    const only = selectOpenGame(
      [current],
      makeCriteria({ population: 'humans' }),
      seededRng(7),
      'current',
    )

    expect(next?.gameId).toBe('other-1')
    expect(only?.gameId).toBe('current')
  })

  it('returns null when no candidate satisfies the strict criteria', () => {
    const wrongFormat = makeCandidate({ gameId: 'wrong-format', format: 'Commander' })
    const unwatchable = makeCandidate({ gameId: 'unwatchable', watchable: false })

    expect(
      selectOpenGame(
        [wrongFormat, unwatchable],
        makeCriteria({ format: 'Two Player Duel' }),
        seededRng(1),
      ),
    ).toBeNull()
    expect(selectOpenGame([], makeCriteria(), seededRng(1))).toBeNull()
  })
})

describe('selectTournamentRandom', () => {
  const first = makeCandidate({ gameId: 't-a', tournamentId: 'tour-1', isTournament: true })
  const second = makeCandidate({ gameId: 't-b', tournamentId: 'tour-1', isTournament: true })
  const third = makeCandidate({ gameId: 't-c', tournamentId: 'tour-1', isTournament: true })

  it('draws uniformly across the eligible event candidates', () => {
    const picked = selectTournamentRandom([first, second, third], seededRng(2026))

    expect(picked?.gameId).toBe('t-b')
  })

  it('excludes the current game when another watchable game exists', () => {
    const picked = selectTournamentRandom([first, second, third], seededRng(1), 't-a')

    expect(picked?.gameId).toBe('t-c')
  })

  it('keeps the current game when it is the only watchable game', () => {
    expect(selectTournamentRandom([first], seededRng(1), 't-a')?.gameId).toBe('t-a')
  })

  it('never selects an unwatchable tournament game', () => {
    const unwatchable = makeCandidate({
      gameId: 't-unwatchable',
      tournamentId: 'tour-1',
      isTournament: true,
      watchable: false,
    })

    expect(selectTournamentRandom([unwatchable, first], seededRng(1))?.gameId).toBe('t-a')
    expect(selectTournamentRandom([], seededRng(1))).toBeNull()
  })
})

describe('selectLeader', () => {
  it('orders by tournament points before Elo', () => {
    const highEloSecond = makePlayer('High Elo Second', 6, 2_100, 2_100)
    const lowEloLeader = makePlayer('Low Elo Leader', 9, 1_500, 1_500)

    const leader = selectLeader([highEloSecond, lowEloLeader], false, seededRng(1))

    expect(leader?.name).toBe('Low Elo Leader')
  })

  it('uses limitedRating for limited events and generalRating otherwise', () => {
    const constructed = makePlayer('Constructed', 9, 2_000, 1_500)
    const limited = makePlayer('Limited', 9, 1_500, 2_100)

    expect(selectLeader([constructed, limited], false, seededRng(1))?.name).toBe('Constructed')
    expect(selectLeader([constructed, limited], true, seededRng(1))?.name).toBe('Limited')
  })

  it('ignores eliminated and quit players', () => {
    const eliminated = makePlayer('Eliminated', 12, 2_200, 2_200, { eliminated: true })
    const quit = makePlayer('Quit', 11, 2_100, 2_100, { quit: true })
    const active = makePlayer('Active', 9, 1_800, 1_800)

    expect(selectLeader([eliminated, quit, active], false, seededRng(1))?.name).toBe('Active')
  })

  it('draws a fresh leader when the caller has no sticky preference', () => {
    const tied = [
      makePlayer('A', 9, 1_800, 1_800),
      makePlayer('B', 9, 1_800, 1_800),
      makePlayer('C', 9, 1_800, 1_800),
    ]
    const rng = seededRng(1)

    const first = selectLeader(tied, false, rng)
    const second = selectLeader(tied, false, rng)

    expect([first?.name, second?.name]).toEqual(['B', 'A'])
  })

  it('keeps a followed leader who is still in the leading tie', () => {
    const tied = [
      makePlayer('A', 0, 1_800, 1_800, { playerId: 'a' }),
      makePlayer('B', 0, 1_800, 1_800, { playerId: 'b' }),
      makePlayer('C', 0, 1_800, 1_800, { playerId: 'c' }),
    ]
    const rng = seededRng(2026)

    const first = selectLeader(tied, false, rng)
    const second = selectLeader(tied, false, rng, first?.playerId ?? null)

    expect(second?.playerId).toBe(first?.playerId)
  })

  it('redraws when the followed player falls out of the leading tie', () => {
    const trailed = makePlayer('Trailed', 9, 1_700, 1_700, { playerId: 'trailed' })
    const leader = makePlayer('Leader', 9, 2_000, 2_000, { playerId: 'leader' })

    // Both have 9 points, but the followed player's Elo is lower, so only the
    // higher-Elo finalist remains eligible.
    expect(selectLeader([trailed, leader], false, seededRng(1), 'trailed')?.playerId).toBe('leader')
  })

  it('returns null when every player is eliminated or has quit', () => {
    const eliminated = makePlayer('Eliminated', 12, 2_200, 2_200, { eliminated: true })
    const quit = makePlayer('Quit', 11, 2_100, 2_100, { quit: true })

    expect(selectLeader([], false, seededRng(1))).toBeNull()
    expect(selectLeader([eliminated, quit], false, seededRng(1))).toBeNull()
  })
})

describe('filterTournamentDirectory', () => {
  const waiting = makeTable({
    tableId: 'waiting',
    tableState: 'WAITING',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const ready = makeTable({
    tableId: 'ready',
    tableState: 'READY_TO_START',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const starting = makeTable({
    tableId: 'starting',
    tableState: 'STARTING',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const dueling = makeTable({
    tableId: 'dueling',
    tableState: 'DUELING',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const drafting = makeTable({
    tableId: 'drafting',
    tableState: 'DRAFTING',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const finished = makeTable({
    tableId: 'finished',
    tableState: 'FINISHED',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const completed = makeTable({
    tableId: 'completed',
    tableState: 'COMPLETED',
    isTournament: true,
    matchTimeLimitSeconds: 60,
  })
  const ordinary = makeTable({
    tableId: 'ordinary',
    tableState: 'WAITING',
    isTournament: false,
    matchTimeLimitSeconds: 60,
  })
  const wrongFormat = makeTable({
    tableId: 'wrong-format',
    tableState: 'WAITING',
    isTournament: true,
    gameType: 'Commander',
    matchTimeLimitSeconds: 60,
  })
  const overLimit = makeTable({
    tableId: 'over-limit',
    tableState: 'WAITING',
    isTournament: true,
    matchTimeLimitSeconds: 61,
  })
  const noLimit = makeTable({
    tableId: 'no-limit',
    tableState: 'WAITING',
    isTournament: true,
    matchTimeLimitSeconds: 0,
  })
  const missingLimit = makeTable({
    tableId: 'missing-limit',
    tableState: 'WAITING',
    isTournament: true,
    matchTimeLimitSeconds: undefined,
  })

  const tables = [
    waiting,
    ready,
    starting,
    dueling,
    drafting,
    finished,
    completed,
    ordinary,
    wrongFormat,
    overLimit,
    noLimit,
    missingLimit,
  ]

  it('keeps active and upcoming tournaments and excludes completed events', () => {
    const result = filterTournamentDirectory(tables, makeCriteria())

    expect(result.map((table) => table.tableId)).toEqual([
      'waiting',
      'ready',
      'starting',
      'dueling',
      'drafting',
      'wrong-format',
      'over-limit',
      'no-limit',
      'missing-limit',
    ])
  })

  it('applies format and structured time-limit criteria without requiring a running game', () => {
    const result = filterTournamentDirectory(
      tables,
      makeCriteria({ format: 'Two Player Duel', maxTimeLimitSeconds: 60 }),
    )

    expect(result.map((table) => table.tableId)).toEqual([
      'waiting',
      'ready',
      'starting',
      'dueling',
      'drafting',
      'no-limit',
    ])
  })

  it('does not apply population or Elo to a directory entry with no seated game', () => {
    const result = filterTournamentDirectory(
      [waiting],
      makeCriteria({ population: 'humans', minElo: 1_900 }),
    )

    expect(result.map((table) => table.tableId)).toEqual(['waiting'])
    expect(waiting.seats).toEqual([])
    expect(waiting.gameStartTime).toBeUndefined()
  })
})
