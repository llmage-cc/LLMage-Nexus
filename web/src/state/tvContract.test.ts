/**
 * Compile-time guard for TV Mode's end-game / match / tournament contract
 *.
 *
 * The runtime assertions only keep the fixtures honest; the real check is tsc:
 * - GameEndView/MatchView dates are epoch milliseconds as JsonUtil emits them,
 *   never ISO strings (the old wrong shape);
 * - MatchView mirrors mage.view.MatchView field-for-field, including the
 *   fork-only structured `playerList`;
 * - every TV additive field on TableView/TournamentPlayerView/
 *   TournamentGameView stays optional, so a stock server's absent field is
 *   representable as `undefined` instead of being approximated.
 *
 * `npm run typecheck` checks this file; the parent test gate runs it.
 */
import { describe, expect, it } from 'vitest'
import type {
  GameEndInfo,
  MatchPlayerView,
  MatchView,
  TableView,
  TournamentGameView,
  TournamentPlayerView,
} from '../net/types'

// ─── Full fork-server shape ──────────────────────────────────────────────────

const playerRow: MatchPlayerView = {
  name: 'Alice',
  wins: 2,
  quit: false,
  deckName: 'Mono Red',
}

const fullMatchView: MatchView = {
  tableId: 'table-1',
  matchId: 'match-1',
  matchName: 'Standard Bo3',
  gameType: 'Two Player Duel',
  deckType: 'Constructed - Standard',
  games: ['game-1', 'game-2'],
  result: 'Alice [2-0], Bob [0-2]',
  players: 'Alice, Bob',
  startTime: 1_760_000_000_000,
  endTime: 1_760_003_600_000,
  replayAvailable: true,
  isTournament: false,
  rated: true,
  playerList: [playerRow],
}

const spectatorEnd: GameEndInfo = {
  gameInfo: 'Alice won the game on turn 6.',
  matchInfo: 'Alice won the match!',
  additionalInfo: '',
  won: true,
  wins: 2,
  loses: 0,
  winsNeeded: 2,
  startTime: 1_760_000_000_000,
  endTime: 1_760_003_600_000,
  matchView: fullMatchView,
  players: [],
}

// ─── Stock-server shapes (fork-only fields absent) ──────────────────────────

/**
 * Stock 1.4.62: no endReason, no MatchView.playerList. The old inline
 * matchView subset is still valid because every MatchView field is optional.
 */
const stockEnd: GameEndInfo = {
  gameInfo: 'Alice won the game on turn 6.',
  matchInfo: 'Alice won the match!',
  additionalInfo: '',
  won: true,
  wins: 2,
  loses: 0,
  winsNeeded: 2,
  startTime: 1_760_000_000_000,
  endTime: 1_760_003_600_000,
  matchView: {
    matchId: 'match-1',
    result: 'Alice [2-0], Bob [0-2]',
    players: 'Alice, Bob',
    games: ['game-1', 'game-2'],
    startTime: 1_760_000_000_000,
    endTime: 1_760_003_600_000,
  },
  players: [],
}

/** A watcher/older payload with no match snapshot at all. */
const bareEnd: GameEndInfo = {}

// The pre-fix schema typed these as ISO strings; JsonUtil emits epoch millis.
// @ts-expect-error GameEndView dates are epoch milliseconds, not strings.
const wrongStartTime: GameEndInfo = { startTime: '2026-11-06T10:00:00Z' }

// @ts-expect-error MatchView dates are epoch milliseconds, not strings.
const wrongMatchStart: MatchView = { startTime: '2026-11-06T10:00:00Z' }

// ─── Additive TV metadata: absent, null and measured forms ──────────────────

type TvTableFields = Pick<
  TableView,
  'matchId' | 'currentGameId' | 'gameStartTime' | 'matchTimeLimitSeconds'
>

// Explicit undefined: a literal `null` would claim the server measured nothing.
const absentTableMetadata: TvTableFields = {
  matchId: undefined,
  currentGameId: undefined,
  gameStartTime: undefined,
  matchTimeLimitSeconds: undefined,
}
const emptyTableMetadata: TvTableFields = {}
const nullTableMetadata: TvTableFields = {
  matchId: null,
  currentGameId: null,
  gameStartTime: null,
  matchTimeLimitSeconds: null,
}
const liveTableMetadata: TvTableFields = {
  matchId: 'match-1',
  currentGameId: 'game-1',
  gameStartTime: 1_760_000_000_000,
  matchTimeLimitSeconds: 1800,
}

type TvTournamentPlayerFields = Pick<
  TournamentPlayerView,
  | 'playerId'
  | 'playerType'
  | 'generalRating'
  | 'constructedRating'
  | 'limitedRating'
  | 'eliminated'
>

const absentTournamentPlayer: TvTournamentPlayerFields = {
  playerId: undefined,
  playerType: undefined,
  generalRating: undefined,
  constructedRating: undefined,
  limitedRating: undefined,
  eliminated: undefined,
}
const emptyTournamentPlayer: TvTournamentPlayerFields = {}
const nullTournamentPlayerId: TvTournamentPlayerFields = { playerId: null }
const measuredTournamentPlayer: TvTournamentPlayerFields = {
  playerId: 'player-1',
  playerType: 'HUMAN',
  generalRating: 1700,
  constructedRating: 1712,
  limitedRating: 1650,
  eliminated: false,
}

type TvTournamentGameFields = Pick<
  TournamentGameView,
  'stateCode' | 'playerIds' | 'startTime' | 'endTime'
>

const absentTournamentGame: TvTournamentGameFields = {
  stateCode: undefined,
  playerIds: undefined,
  startTime: undefined,
  endTime: undefined,
}
const emptyTournamentGame: TvTournamentGameFields = {}
const liveTournamentGame: TvTournamentGameFields = {
  stateCode: 'DUELING',
  playerIds: ['player-1', 'player-2'],
  startTime: 1_760_000_000_000,
  endTime: null,
}

describe('TV end-game wire contract', () => {
  it('models the fork GameEndInfo with epoch-millis dates and a full MatchView', () => {
    expect(spectatorEnd.startTime).toBe(1_760_000_000_000)
    expect(spectatorEnd.matchView?.startTime).toBe(1_760_000_000_000)
    expect(spectatorEnd.matchView?.playerList).toEqual([playerRow])
  })

  it('keeps a stock payload representable with the fork-only fields absent', () => {
    expect(stockEnd.matchView?.playerList).toBeUndefined()
    expect(stockEnd.endReason).toBeUndefined()
    expect(bareEnd.matchView).toBeUndefined()
    // The wrong string shape is rejected by tsc; keep the fixtures referenced.
    expect(wrongStartTime).toBeDefined()
    expect(wrongMatchStart).toBeDefined()
  })

  it('distinguishes absent TV metadata from null and measured values', () => {
    expect(absentTableMetadata.gameStartTime).toBeUndefined()
    expect(emptyTableMetadata.matchTimeLimitSeconds).toBeUndefined()
    expect(nullTableMetadata.gameStartTime).toBeNull()
    expect(liveTableMetadata.matchTimeLimitSeconds).toBe(1800)

    expect(absentTournamentPlayer.eliminated).toBeUndefined()
    expect(emptyTournamentPlayer.generalRating).toBeUndefined()
    expect(nullTournamentPlayerId.playerId).toBeNull()
    expect(measuredTournamentPlayer.playerType).toBe('HUMAN')

    expect(absentTournamentGame.startTime).toBeUndefined()
    expect(emptyTournamentGame.playerIds).toBeUndefined()
    expect(liveTournamentGame.endTime).toBeNull()
    expect(liveTournamentGame.stateCode).toBe('DUELING')
  })
})
