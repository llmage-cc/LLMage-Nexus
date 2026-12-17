import { describe, expect, it } from 'vitest'
import type { SeatView, TableView } from '../../net/types'
import {
  defaultTvCriteria,
  type TvCandidate,
  type TvCriteria,
  type TvSeat,
} from './contract'
import {
  applicableElo,
  candidateFromTable,
  filterBroad,
  filterStrict,
  highestElo,
  matchesCriteria,
  populationOf,
} from './eligibility'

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

function makeSeat(overrides: Partial<SeatView> = {}): SeatView {
  return {
    playerName: 'Alice',
    playerId: 'p-alice',
    seatIndex: 0,
    playerType: 'HUMAN',
    ...overrides,
  }
}

function makeTvSeat(overrides: Partial<TvSeat> = {}): TvSeat {
  return {
    playerId: 'p-1',
    name: 'Player',
    human: true,
    elo: 1_500,
    ...overrides,
  }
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
    seats: [makeTvSeat()],
    watchable: true,
    isTournament: false,
    ...overrides,
  }
}

function makeCriteria(overrides: Partial<TvCriteria> = {}): TvCriteria {
  return { ...defaultTvCriteria, ...overrides }
}

describe('candidateFromTable', () => {
  it('maps a running ordinary table with only occupied seats', () => {
    const table = makeTable({
      tableId: 'table-42',
      matchId: 'match-7',
      currentGameId: 'game-9',
      gameStartTime: 1_700_000_000_123,
      createTime: 1_600_000_000_000,
      matchTimeLimitSeconds: 1_800,
      seats: [
        makeSeat({
          playerId: 'p-alice',
          playerName: 'Alice',
          playerType: 'HUMAN',
          generalRating: 1_500,
          constructedRating: 1_820,
        }),
        makeSeat({
          seatIndex: 1,
          playerId: 'p-bot',
          playerName: 'Bot',
          playerType: 'COMPUTER_MAD',
          generalRating: 0,
          constructedRating: 0,
        }),
        makeSeat({ seatIndex: 2, playerId: undefined, playerName: '   ' }),
        makeSeat({ seatIndex: 3, playerId: '', playerName: '' }),
      ],
      rated: true,
    })

    expect(candidateFromTable(table, 'room-3')).toEqual({
      ok: true,
      candidate: {
        gameId: 'game-9',
        tableId: 'table-42',
        roomId: 'room-3',
        tournamentId: null,
        matchId: 'match-7',
        startedAt: 1_700_000_000_123,
        format: 'Two Player Duel',
        timeLimitSeconds: 1_800,
        seats: [
          { playerId: 'p-alice', name: 'Alice', human: true, elo: 1_820 },
          { playerId: 'p-bot', name: 'Bot', human: false, elo: null },
        ],
        watchable: true,
        isTournament: false,
      },
    })
  })

  it('falls back to the last non-empty entry of games', () => {
    const table = makeTable({
      currentGameId: null,
      games: ['game-first', 'game-last', ''],
      gameStartTime: 5_000,
    })

    const result = candidateFromTable(table, 'room-1')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.candidate.gameId).toBe('game-last')
  })

  it('rejects a table that is not dueling', () => {
    const table = makeTable({
      tableState: 'WAITING',
      currentGameId: 'game-9',
      gameStartTime: 5_000,
    })

    expect(candidateFromTable(table, 'room-1')).toEqual({
      ok: false,
      reason: 'not-running',
    })
  })

  it('reports a missing game id when currentGameId and games are empty', () => {
    const table = makeTable({
      currentGameId: null,
      games: [],
      gameStartTime: 5_000,
    })

    expect(candidateFromTable(table, 'room-1')).toEqual({
      ok: false,
      reason: 'missing-game-id',
    })
  })

  it('reports missing-game-start and never substitutes createTime', () => {
    const table = makeTable({
      currentGameId: 'game-9',
      createTime: 1_650_000_000_000,
      gameStartTime: undefined,
    })

    expect(candidateFromTable(table, 'room-1')).toEqual({
      ok: false,
      reason: 'missing-game-start',
    })
  })

  it('rejects a dueling table that does not allow spectators', () => {
    const table = makeTable({
      currentGameId: 'game-9',
      gameStartTime: 5_000,
      spectatorsAllowed: false,
    })

    expect(candidateFromTable(table, 'room-1')).toEqual({
      ok: false,
      reason: 'not-watchable',
    })
  })

  it('keeps tournament identity only when the additive field is present', () => {
    const tournamentTable: TableView & { tournamentId?: string | null } = {
      ...makeTable({
        isTournament: true,
        currentGameId: 'game-9',
        gameStartTime: 5_000,
      }),
      tournamentId: 'tournament-5',
    }

    const result = candidateFromTable(tournamentTable, 'room-1')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.candidate.tournamentId).toBe('tournament-5')
      expect(result.candidate.isTournament).toBe(true)
    }
  })
})

describe('applicableElo', () => {
  it('uses limitedRating for limited events even when constructed is higher', () => {
    const table = makeTable({ limited: true, rated: true })
    const seat = makeSeat({
      generalRating: 1_600,
      constructedRating: 1_900,
      limitedRating: 1_777,
    })

    expect(applicableElo(seat, table)).toBe(1_777)
  })

  it('does not fall through when a limited seat has no limitedRating', () => {
    const table = makeTable({ limited: true, rated: false })
    const seat = makeSeat({
      generalRating: 1_600,
      constructedRating: 1_900,
      limitedRating: undefined,
    })

    expect(applicableElo(seat, table)).toBeNull()
  })

  it('uses constructedRating for rated constructed tables', () => {
    const table = makeTable({ limited: false, rated: true })
    const seat = makeSeat({
      generalRating: 1_600,
      constructedRating: 1_900,
      limitedRating: 1_777,
    })

    expect(applicableElo(seat, table)).toBe(1_900)
  })

  it('uses generalRating for unrated non-limited tables', () => {
    const table = makeTable({ limited: false, rated: false })
    const seat = makeSeat({
      generalRating: 1_600,
      constructedRating: 1_900,
      limitedRating: 1_777,
    })

    expect(applicableElo(seat, table)).toBe(1_600)
  })

  it('treats zero, negative and absent ratings as unmeasured', () => {
    const table = makeTable()

    expect(applicableElo(makeSeat({ generalRating: 0 }), table)).toBeNull()
    expect(applicableElo(makeSeat({ generalRating: -5 }), table)).toBeNull()
    expect(applicableElo(makeSeat({ generalRating: undefined }), table)).toBeNull()
  })
})

describe('highestElo', () => {
  it('returns the highest measured human rating', () => {
    expect(
      highestElo([
        makeTvSeat({ elo: 1_500 }),
        makeTvSeat({ elo: 1_800 }),
        makeTvSeat({ elo: null }),
      ]),
    ).toBe(1_800)
  })

  it('ignores bot seats even when they carry a rating', () => {
    expect(
      highestElo([
        makeTvSeat({ human: false, elo: 2_500 }),
        makeTvSeat({ human: true, elo: 1_600 }),
      ]),
    ).toBe(1_600)
  })

  it('returns null when no human seat has a measured rating', () => {
    expect(highestElo([])).toBeNull()
    expect(highestElo([makeTvSeat({ elo: null }), makeTvSeat({ elo: 0 })])).toBeNull()
  })
})

describe('populationOf', () => {
  it('classifies human, bot, mixed and empty seat sets', () => {
    expect(populationOf([])).toBe('empty')
    expect(populationOf([makeTvSeat({ human: true }), makeTvSeat({ human: true })])).toBe(
      'humans',
    )
    expect(populationOf([makeTvSeat({ human: false }), makeTvSeat({ human: false })])).toBe(
      'bots',
    )
    expect(populationOf([makeTvSeat({ human: true }), makeTvSeat({ human: false })])).toBe(
      'mixed',
    )
  })
})

describe('matchesCriteria', () => {
  it('requires watchability before every other filter', () => {
    const candidate = makeCandidate({ watchable: false })

    expect(matchesCriteria(candidate, makeCriteria())).toBe(false)
  })

  it('matches format exactly and treats null as any format', () => {
    const candidate = makeCandidate({ format: 'Two Player Duel' })

    expect(matchesCriteria(candidate, makeCriteria({ format: 'Two Player Duel' }))).toBe(true)
    expect(matchesCriteria(candidate, makeCriteria({ format: 'Commander' }))).toBe(false)
    expect(matchesCriteria(candidate, makeCriteria({ format: null }))).toBe(true)
  })

  it('includes mixed games only in the all population', () => {
    const mixed = makeCandidate({
      seats: [makeTvSeat({ human: true, elo: 1_500 }), makeTvSeat({ human: false, elo: null })],
    })

    expect(matchesCriteria(mixed, makeCriteria({ population: 'all' }))).toBe(true)
    expect(matchesCriteria(mixed, makeCriteria({ population: 'humans' }))).toBe(false)
    expect(matchesCriteria(mixed, makeCriteria({ population: 'bots' }))).toBe(false)
  })

  it('excludes the other single population', () => {
    const allBots = makeCandidate({ seats: [makeTvSeat({ human: false, elo: null })] })
    const allHumans = makeCandidate({ seats: [makeTvSeat({ human: true, elo: 1_500 })] })

    expect(matchesCriteria(allBots, makeCriteria({ population: 'bots' }))).toBe(true)
    expect(matchesCriteria(allBots, makeCriteria({ population: 'humans' }))).toBe(false)
    expect(matchesCriteria(allHumans, makeCriteria({ population: 'humans' }))).toBe(true)
    expect(matchesCriteria(allHumans, makeCriteria({ population: 'bots' }))).toBe(false)
  })

  it('applies an inclusive Elo minimum to the highest human seat', () => {
    const candidate = makeCandidate({ seats: [makeTvSeat({ human: true, elo: 1_500 })] })

    expect(matchesCriteria(candidate, makeCriteria({ minElo: 1_500 }))).toBe(true)
    expect(matchesCriteria(candidate, makeCriteria({ minElo: 1_501 }))).toBe(false)
  })

  it('fails an Elo minimum when no human rating is measured', () => {
    const candidate = makeCandidate({
      seats: [
        makeTvSeat({ human: false, elo: 2_500 }),
        makeTvSeat({ human: true, elo: null }),
      ],
    })

    expect(matchesCriteria(candidate, makeCriteria({ minElo: 2_000 }))).toBe(false)
    expect(matchesCriteria(candidate, makeCriteria({ minElo: null }))).toBe(true)
  })

  it('applies the time-limit maximum with zero meaning no limit', () => {
    expect(
      matchesCriteria(makeCandidate({ timeLimitSeconds: 30 }), makeCriteria({ maxTimeLimitSeconds: 60 })),
    ).toBe(true)
    expect(
      matchesCriteria(makeCandidate({ timeLimitSeconds: 60 }), makeCriteria({ maxTimeLimitSeconds: 60 })),
    ).toBe(true)
    expect(
      matchesCriteria(makeCandidate({ timeLimitSeconds: 61 }), makeCriteria({ maxTimeLimitSeconds: 60 })),
    ).toBe(false)
    expect(
      matchesCriteria(makeCandidate({ timeLimitSeconds: 0 }), makeCriteria({ maxTimeLimitSeconds: 60 })),
    ).toBe(true)
    expect(
      matchesCriteria(makeCandidate({ timeLimitSeconds: null }), makeCriteria({ maxTimeLimitSeconds: 60 })),
    ).toBe(false)
    expect(
      matchesCriteria(makeCandidate({ timeLimitSeconds: null }), makeCriteria({ maxTimeLimitSeconds: null })),
    ).toBe(true)
  })
})

describe('filterStrict and filterBroad', () => {
  const good = makeCandidate({ gameId: 'good' })
  const wrongFormat = makeCandidate({
    gameId: 'wrong-format',
    format: 'Commander',
    seats: [makeTvSeat({ elo: 2_200 })],
  })
  const bot = makeCandidate({
    gameId: 'bot',
    seats: [makeTvSeat({ human: false, elo: null })],
  })
  const unwatchable = makeCandidate({ gameId: 'unwatchable', watchable: false })

  it('filterStrict keeps only candidates satisfying every criterion', () => {
    const result = filterStrict(
      [good, wrongFormat, bot, unwatchable],
      makeCriteria({ format: 'Two Player Duel', population: 'humans', minElo: 1_400 }),
    )

    expect(result.map((candidate) => candidate.gameId)).toEqual(['good'])
  })

  it('filterBroad ignores criteria but never watch permission', () => {
    const result = filterBroad([good, wrongFormat, bot, unwatchable])

    expect(result.map((candidate) => candidate.gameId)).toEqual([
      'good',
      'wrong-format',
      'bot',
    ])
  })
})
