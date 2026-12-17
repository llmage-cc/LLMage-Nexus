/**
 * Pure TV discovery and selection policy.
 *
 * The session controller owns discovery and transport; this module owns every
 * selection rule: recency windows, Elo choice, bot randomness, tournament
 * random games, leader ordering and the tournament directory filter. All
 * randomness is injected through `rng` so callers can reproduce a selection.
 */
import type { TableView, TournamentPlayerView } from '../../net/types'
import type { TvCandidate, TvCriteria } from './contract'
import { TV_BOT_RECENT_WINDOW, TV_HUMAN_RECENT_WINDOW } from './contract'
import { highestElo, matchesCriteria, populationOf } from './eligibility'

/** Directory states that are active or upcoming; finished events drop out. */
const DIRECTORY_STATES: ReadonlySet<string> = new Set([
  'WAITING',
  'READY_TO_START',
  'STARTING',
  'DUELING',
  'DRAFTING',
])

/** Newest-first copy; equal start times keep their incoming order. */
function mostRecent(candidates: TvCandidate[], limit: number): TvCandidate[] {
  return [...candidates].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit)
}

/** Uniform pick; `rng` is expected in [0, 1). */
function pickUniform<T>(items: readonly T[], rng: () => number): T {
  const index = Math.min(items.length - 1, Math.max(0, Math.floor(rng() * items.length)))
  return items[index]
}

/** Most recent start wins, then one fresh random draw among the tie. */
function pickMostRecentThenRandom(
  candidates: TvCandidate[],
  rng: () => number,
): TvCandidate {
  let newest = candidates[0].startedAt
  for (const candidate of candidates) {
    if (candidate.startedAt > newest) newest = candidate.startedAt
  }
  return pickUniform(
    candidates.filter((candidate) => candidate.startedAt === newest),
    rng,
  )
}

/**
 * Highest individual human Elo, then most recent start, then random.
 * When no candidate in the pool has a measured human Elo, the null-Elo tie is
 * resolved by recency and randomness rather than returning nothing.
 */
function pickHighestElo(candidates: TvCandidate[], rng: () => number): TvCandidate {
  let highest: number | null = null
  for (const candidate of candidates) {
    const elo = highestElo(candidate.seats)
    if (elo != null && (highest == null || elo > highest)) highest = elo
  }
  const finalists =
    highest == null
      ? candidates
      : candidates.filter((candidate) => highestElo(candidate.seats) === highest)
  return pickMostRecentThenRandom(finalists, rng)
}

/** Drops the current game for manual Next, unless it is the only candidate. */
function withoutExcluded(
  candidates: TvCandidate[],
  excludeGameId: string | null | undefined,
): TvCandidate[] {
  if (excludeGameId == null) return candidates
  const remaining = candidates.filter((candidate) => candidate.gameId !== excludeGameId)
  return remaining.length > 0 ? remaining : candidates
}

/**
 * Ordinary open-game selection.
 *
 * - humans: highest Elo among the 10 most recently started strict games.
 * - bots: uniform random among the 5 most recently started strict games.
 * - all: the 10 newest strict games; highest human Elo if any candidate has
 *   one, otherwise uniform random among the all-bot candidates.
 *
 * Equal Elo ties use the most recent start and then one random draw.
 * `excludeGameId` implements manual Next without ever returning null merely
 * because the current game is the only eligible one.
 */
export function selectOpenGame(
  candidates: TvCandidate[],
  criteria: TvCriteria,
  rng: () => number,
  excludeGameId: string | null = null,
): TvCandidate | null {
  const strict = candidates.filter((candidate) => matchesCriteria(candidate, criteria))
  const pool = withoutExcluded(strict, excludeGameId)
  if (pool.length === 0) return null

  if (criteria.population === 'bots') {
    return pickUniform(mostRecent(pool, TV_BOT_RECENT_WINDOW), rng)
  }

  const window = mostRecent(pool, TV_HUMAN_RECENT_WINDOW)
  if (criteria.population === 'humans') return pickHighestElo(window, rng)

  if (window.some((candidate) => highestElo(candidate.seats) != null)) {
    return pickHighestElo(window, rng)
  }

  const bots = window.filter((candidate) => populationOf(candidate.seats) === 'bots')
  // "Random-five all-bot rule": the fallback window is the five most recently
  // started all-bot games, not the five bots that happened to survive the
  // ten-game mixed window.
  return bots.length > 0 ? pickUniform(mostRecent(bots, TV_BOT_RECENT_WINDOW), rng) : null
}

/**
 * Random-game follow mode inside one tournament. The caller has
 * already scoped `candidates` to the selected event and built valid
 * candidates; only spectator permission and the current-game exclusion apply.
 */
export function selectTournamentRandom(
  candidates: TvCandidate[],
  rng: () => number,
  excludeGameId: string | null = null,
): TvCandidate | null {
  const watchable = candidates.filter((candidate) => candidate.watchable)
  if (watchable.length === 0) return null
  return pickUniform(withoutExcluded(watchable, excludeGameId), rng)
}

/**
 * Current-leader selection: most points, then highest Elo for the
 * event type, then a random draw among the finalists. Eliminated and quit
 * players never lead.
 *
 * `preferredPlayerId` makes the random tiebreak sticky: while the player we
 * are already following is still in the leading tie, keep them instead of
 * drawing a new leader on every poll. In round 1 (everyone on zero points) a
 * fresh draw per refresh would otherwise hop between matches every tick.
 */
export function selectLeader(
  players: TournamentPlayerView[],
  limited: boolean,
  rng: () => number,
  preferredPlayerId: string | null = null,
): TournamentPlayerView | null {
  const eligible = players.filter(
    (player) => player.eliminated !== true && player.quit !== true,
  )
  if (eligible.length === 0) return null

  const pointsOf = (player: TournamentPlayerView): number =>
    Number.isFinite(player.points) ? player.points : 0
  const ratingOf = (player: TournamentPlayerView): number => {
    const rating = limited ? player.limitedRating : player.generalRating
    return typeof rating === 'number' && Number.isFinite(rating) && rating > 0 ? rating : 0
  }

  const maxPoints = Math.max(...eligible.map(pointsOf))
  const pointLeaders = eligible.filter((player) => pointsOf(player) === maxPoints)
  const maxRating = Math.max(...pointLeaders.map(ratingOf))
  const finalists = pointLeaders.filter((player) => ratingOf(player) === maxRating)
  if (preferredPlayerId != null) {
    const kept = finalists.find((player) => player.playerId === preferredPlayerId)
    if (kept != null) return kept
  }
  return pickUniform(finalists, rng)
}

/**
 * Tournament directory filter: tournament tables that match
 * format and structured time-limit criteria and whose event is still active
 * or upcoming. A waiting/upcoming event needs no running game, and player
 * population/Elo are not applied because the event has not seated a game yet.
 */
export function filterTournamentDirectory(
  tables: TableView[],
  criteria: TvCriteria,
): TableView[] {
  return tables.filter((table) => {
    if (table.isTournament !== true) return false
    if (!DIRECTORY_STATES.has(table.tableState)) return false
    if (criteria.format != null && table.gameType !== criteria.format) return false
    if (criteria.maxTimeLimitSeconds != null) {
      const limit = table.matchTimeLimitSeconds
      if (typeof limit !== 'number' || !Number.isFinite(limit)) return false
      if (limit !== 0 && limit > criteria.maxTimeLimitSeconds) return false
    }
    return true
  })
}
