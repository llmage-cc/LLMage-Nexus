/**
 * Tournament bracket → TV candidate mapping.
 *
 * The bracket is the authority for which tournament games run: each
 * `TournamentView.rounds[].games[]` row with `stateCode === 'RUNNING'` is a
 * candidate (old servers without `stateCode` fall back to a state text that
 * starts with "Dueling"). Required identity/start metadata is never
 * substituted: a row missing `tableId`, `gameId` or a numeric `startTime` is
 * unsupported and is skipped rather than guessed.
 *
 * Seats come from the matching lobby sub-table when present (the richest
 * source) and otherwise from `row.playerIds` joined against `view.players`.
 */
import type { TableView, TournamentGameView, TournamentView } from '../../net/types'
import type { TvCandidate, TvSeat } from './contract'
import { applicableElo } from './eligibility'

function normalizeId(value: string | null | undefined): string | null {
  return value != null && value !== '' ? value : null
}

/** New server: structured state code; old server: display text only. */
export function isRunningTournamentGame(game: TournamentGameView): boolean {
  if (game.stateCode != null && game.stateCode !== '') return game.stateCode === 'RUNNING'
  return /^dueling/i.test((game.state ?? '').trim())
}

function seatsFromTable(table: TableView): TvSeat[] {
  return table.seats
    .filter(
      (seat) =>
        (seat.playerId != null && seat.playerId !== '') || seat.playerName.trim() !== '',
    )
    .map((seat) => ({
      playerId: normalizeId(seat.playerId),
      name: seat.playerName,
      human: seat.playerType === 'HUMAN',
      elo: applicableElo(seat, table),
    }))
}

function ratingOf(
  player: TournamentView['players'][number],
  limited: boolean,
): number | null {
  const raw = limited ? player.limitedRating : player.generalRating
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null
  return raw
}

function seatsFromPlayers(
  game: TournamentGameView,
  view: TournamentView,
  limited: boolean,
): TvSeat[] {
  const ids = game.playerIds ?? []
  const seats: TvSeat[] = []
  for (const id of ids) {
    if (id == null || id === '') continue
    const player = view.players.find((candidate) => candidate.playerId === id)
    if (player == null) continue
    seats.push({
      playerId: id,
      name: player.name,
      human: player.playerType === 'HUMAN',
      elo: ratingOf(player, limited),
    })
  }
  return seats
}

export interface TournamentCandidateContext {
  tournamentId: string
  roomId: string
  view: TournamentView
  /** Lobby snapshot: sub-tables (seats/permissions) and the event table. */
  tables: TableView[]
  /** Event-level tournament table, when the lobby still publishes it. */
  directoryTable: TableView | null
}

/** Builds every running, structurally supported candidate in the event. */
export function tournamentCandidates(context: TournamentCandidateContext): TvCandidate[] {
  const { tournamentId, roomId, view, tables, directoryTable } = context
  const limited = directoryTable?.limited === true
  const candidates: TvCandidate[] = []

  for (const round of view.rounds ?? []) {
    for (const game of round.games ?? []) {
      if (!isRunningTournamentGame(game)) continue
      const tableId = normalizeId(game.tableId)
      const gameId = normalizeId(game.gameId)
      const startedAt = game.startTime
      // Missing optional metadata is an explicit unsupported state for this
      // row; never borrow createTime or a neighbouring row's time.
      if (tableId == null || gameId == null) continue
      if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) continue

      const table = tables.find((candidate) => candidate.tableId === tableId) ?? null
      const tableSeats = table != null ? seatsFromTable(table) : []
      const seats =
        tableSeats.length > 0 ? tableSeats : seatsFromPlayers(game, view, limited)
      const rawTimeLimit = table?.matchTimeLimitSeconds ?? directoryTable?.matchTimeLimitSeconds
      const candidateTimeLimit =
        typeof rawTimeLimit === 'number' && Number.isFinite(rawTimeLimit) ? rawTimeLimit : null

      candidates.push({
        gameId,
        tableId,
        roomId,
        tournamentId,
        matchId: normalizeId(game.matchId) ?? normalizeId(table?.matchId),
        startedAt,
        format: table?.gameType ?? directoryTable?.gameType ?? view.tournamentType,
        timeLimitSeconds: candidateTimeLimit,
        seats,
        // The event view is the authority for tournament spectating permission.
        watchable: view.watchingAllowed === true,
        isTournament: true,
      })
    }
  }

  return candidates
}

/** Newest-start candidate, used for a followed player's running game. */
export function newestCandidate(candidates: readonly TvCandidate[]): TvCandidate | null {
  let newest: TvCandidate | null = null
  for (const candidate of candidates) {
    if (newest == null || candidate.startedAt > newest.startedAt) newest = candidate
  }
  return newest
}

/** The event-level table for a fetched view (format/limited metadata). */
export function directoryTableFor(
  view: TournamentView,
  tables: TableView[],
  tournamentId?: string,
): TableView | null {
  if (tournamentId != null) {
    const byId = tables.find(
      (table) => table.isTournament && table.tournamentId === tournamentId,
    )
    if (byId != null) return byId
  }
  // Older servers do not publish the event id on the lobby row; the name is
  // the only remaining identity.
  return (
    tables.find((table) => table.isTournament && table.tableName === view.tournamentName) ??
    null
  )
}
