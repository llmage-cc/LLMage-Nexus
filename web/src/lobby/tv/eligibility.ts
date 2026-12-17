/**
 * Pure TV candidate eligibility policy.
 *
 * Maps serialized lobby tables to TV domain candidates and applies the
 * viewer's filters. This module has no React, store or transport imports so
 * the selector, reducer and UI can all share exactly one definition of an
 * eligible game.
 */
import type { SeatView, TableView } from '../../net/types'
import type { TvCandidate, TvCriteria, TvSeat } from './contract'
import { isRunningTable } from './contract'

/**
 * Why a lobby table could not become a TV candidate.
 *
 * Check order is running → identifiable game → measured start → watchable, so
 * the first reason a table stops being usable is the one reported.
 */
export type CandidateResult =
  | { ok: true; candidate: TvCandidate }
  | {
      ok: false
      reason: 'not-running' | 'not-watchable' | 'missing-game-start' | 'missing-game-id'
    }

/**
 * Additive tournament identity that tournament-aware discovery attaches to a
 * sub-table view. It is optional so ordinary lobby tables and stock servers
 * keep working.
 */
type TableViewWithTournamentId = TableView & { tournamentId?: string | null }

function normalizeId(value: string | null | undefined): string | null {
  return value != null && value !== '' ? value : null
}

/**
 * Builds a candidate from an ordinary lobby table.
 *
 * Only `DUELING` tables qualify. The game id comes from `currentGameId`, or
 * else the last entry of `games`; the start time must come from the additive
 * `gameStartTime` field and never from `createTime`.
 */
export function candidateFromTable(table: TableView, roomId: string): CandidateResult {
  if (!isRunningTable(table)) return { ok: false, reason: 'not-running' }

  let gameId = normalizeId(table.currentGameId)
  if (gameId == null) {
    for (let i = table.games.length - 1; i >= 0; i -= 1) {
      const id = normalizeId(table.games[i])
      if (id != null) {
        gameId = id
        break
      }
    }
  }
  if (gameId == null) return { ok: false, reason: 'missing-game-id' }

  const startedAt = table.gameStartTime
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) {
    return { ok: false, reason: 'missing-game-start' }
  }

  if (table.spectatorsAllowed !== true) return { ok: false, reason: 'not-watchable' }

  const seats: TvSeat[] = table.seats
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

  const rawTimeLimit = table.matchTimeLimitSeconds
  const timeLimitSeconds =
    typeof rawTimeLimit === 'number' && Number.isFinite(rawTimeLimit) ? rawTimeLimit : null

  return {
    ok: true,
    candidate: {
      gameId,
      tableId: table.tableId,
      roomId,
      tournamentId: table.isTournament
        ? normalizeId((table as TableViewWithTournamentId).tournamentId)
        : null,
      matchId: normalizeId(table.matchId),
      startedAt,
      format: table.gameType,
      timeLimitSeconds,
      seats,
      watchable: true,
      isTournament: table.isTournament === true,
    },
  }
}

/**
 * The rating that applies to a seat in this table's event: limited rating for
 * limited events, constructed rating for rated constructed events, general
 * rating otherwise. Zero and absent ratings are "unmeasured", never a real
 * zero Elo.
 */
export function applicableElo(seat: SeatView, table: TableView): number | null {
  const rating = table.limited
    ? seat.limitedRating
    : table.rated
      ? seat.constructedRating
      : seat.generalRating
  if (rating == null || !Number.isFinite(rating) || rating <= 0) return null
  return rating
}

/**
 * Highest individual human rating among the occupied seats. Bot seats never
 * contribute even if a serialized bot seat carries a rating, and unmeasured
 * seats are ignored.
 */
export function highestElo(seats: TvSeat[]): number | null {
  let highest: number | null = null
  for (const seat of seats) {
    if (!seat.human) continue
    const elo = seat.elo
    if (elo == null || !Number.isFinite(elo) || elo <= 0) continue
    if (highest == null || elo > highest) highest = elo
  }
  return highest
}

/** Classifies a candidate's occupied seats. */
export function populationOf(seats: TvSeat[]): 'humans' | 'bots' | 'mixed' | 'empty' {
  if (seats.length === 0) return 'empty'
  const humans = seats.filter((seat) => seat.human).length
  if (humans === 0) return 'bots'
  if (humans === seats.length) return 'humans'
  return 'mixed'
}

/**
 * Applies the viewer's strict criteria to an already-built candidate.
 *
 * Mixed games are included only under `all`. A candidate with no measured
 * human Elo fails an Elo minimum. Time limit `0` means "no limit" and passes
 * every maximum; a candidate without structured limit metadata fails a
 * configured maximum rather than silently passing it.
 */
export function matchesCriteria(candidate: TvCandidate, criteria: TvCriteria): boolean {
  if (!candidate.watchable) return false

  if (criteria.format != null && candidate.format !== criteria.format) return false

  const population = populationOf(candidate.seats)
  if (criteria.population === 'humans' && population !== 'humans') return false
  if (criteria.population === 'bots' && population !== 'bots') return false

  if (criteria.minElo != null) {
    const elo = highestElo(candidate.seats)
    if (elo == null || elo < criteria.minElo) return false
  }

  if (criteria.maxTimeLimitSeconds != null) {
    const limit = candidate.timeLimitSeconds
    if (limit == null || !Number.isFinite(limit)) return false
    if (limit !== 0 && limit > criteria.maxTimeLimitSeconds) return false
  }

  return true
}

/** Strict pool: every candidate must satisfy the viewer's criteria. */
export function filterStrict(
  candidates: TvCandidate[],
  criteria: TvCriteria,
): TvCandidate[] {
  return candidates.filter((candidate) => matchesCriteria(candidate, criteria))
}

/**
 * Broad pool: only normal spectator permission and candidate validity remain
 * enforced. Format, population, Elo and time limit are ignored.
 */
export function filterBroad(candidates: TvCandidate[]): TvCandidate[] {
  return candidates.filter((candidate) => candidate.watchable)
}
