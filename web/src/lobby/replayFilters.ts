/**
 * Saved-replay eligibility policy, shared by the TV replay channel and the
 * replay browser.
 *
 * A saved game's `<uuid>.json` sidecar may now carry `playerTypes` (one entry
 * per player, in player order), `ratings` (one entry per player, same order),
 * `timeLimitMin` (minutes, or null) and `private` (true only for a
 * password-protected table). Older saves carry none of them.
 *
 * A filter whose field is missing from a save is UNKNOWN for that save and
 * passes: an old replay must not be silently excluded from a channel it cannot
 * describe. A filter that is not set passes everything. Format is the one
 * field every sidecar generation carries, so it keeps its exact-match rule.
 */
import type { ReplayFileMeta } from '../net/commands'

/** What a save tells us about the four filters. Null/empty means unknown. */
export interface ReplayFacts {
  /** gameType, '' when the save does not name one. */
  format: string
  /** PlayerType per seat, player order; null when the save predates the field. */
  playerTypes: string[] | null
  /** Rating per seat, player order; null when unmeasured or predating the field. */
  ratings: number[] | null
  /** Structured match time limit in seconds; 0 is XMage's "no limit". */
  timeLimitSeconds: number | null
}

/**
 * The four replay filters. Structurally a subset of `TvCriteria`, so the TV
 * setup dialog's criteria can be passed straight in.
 */
export interface ReplayFilterCriteria {
  format: string | null
  population: 'all' | 'humans' | 'bots'
  minElo: number | null
  maxTimeLimitSeconds: number | null
}

export const defaultReplayFilters: ReplayFilterCriteria = {
  format: null,
  population: 'all',
  minElo: null,
  maxTimeLimitSeconds: null,
}

/** True only when the sidecar explicitly marks the table as password-protected. */
export function isPrivateSidecar(meta: ReplayFileMeta | null | undefined): boolean {
  return meta?.private === true
}

/**
 * PlayerType strings, aligned with the sidecar player list. An absent field, a
 * non-string entry or a length that does not match the player list is unknown
 * (null): a shifted array would mislabel every seat.
 */
export function parsePlayerTypes(meta: ReplayFileMeta | null | undefined, playerCount: number): string[] | null {
  const raw = meta?.playerTypes
  if (!Array.isArray(raw) || raw.length === 0) return null
  if (playerCount > 0 && raw.length !== playerCount) return null
  if (!raw.every((value) => typeof value === 'string' && value !== '')) return null
  return raw.map((value) => value as string)
}

/** Ratings aligned with the player list; 0 means "unmeasured" and is kept. */
export function parseRatings(meta: ReplayFileMeta | null | undefined, playerCount: number): number[] | null {
  const raw = meta?.ratings
  if (!Array.isArray(raw) || raw.length === 0) return null
  if (playerCount > 0 && raw.length !== playerCount) return null
  if (!raw.every((value) => typeof value === 'number' && Number.isFinite(value))) return null
  return raw.map((value) => value as number)
}

/**
 * The sidecar's match time limit in seconds. `null` and a missing field are
 * unknown; an explicit 0 is "no limit" and stays 0 so it passes every maximum.
 */
export function timeLimitSecondsFromMeta(meta: ReplayFileMeta | null | undefined): number | null {
  const raw = meta?.timeLimitMin
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null
  return raw * 60
}

export function replayFactsFromMeta(
  meta: ReplayFileMeta | null | undefined,
  playerCount: number,
): ReplayFacts {
  return {
    format: typeof meta?.gameType === 'string' ? meta.gameType : '',
    playerTypes: parsePlayerTypes(meta, playerCount),
    ratings: parseRatings(meta, playerCount),
    timeLimitSeconds: timeLimitSecondsFromMeta(meta),
  }
}

export type ReplayPopulation = 'humans' | 'bots' | 'mixed' | 'unknown'

/** Classifies the seats a save records; unknown when the field is absent. */
export function replayPopulation(playerTypes: string[] | null): ReplayPopulation {
  if (playerTypes == null || playerTypes.length === 0) return 'unknown'
  const humans = playerTypes.filter((type) => type.toUpperCase() === 'HUMAN').length
  if (humans === 0) return 'bots'
  if (humans === playerTypes.length) return 'humans'
  return 'mixed'
}

/**
 * Highest measured rating among the HUMAN seats. Unmeasured (0/absent) and bot
 * seats never contribute. Null when no seat carries a measured rating.
 */
export function highestReplayRating(facts: ReplayFacts): number | null {
  if (facts.ratings == null || facts.ratings.length === 0) return null
  const types = facts.playerTypes ?? []
  const aligned = types.length === facts.ratings.length
  let highest: number | null = null
  facts.ratings.forEach((rating, index) => {
    if (aligned && types[index].toUpperCase() !== 'HUMAN') return
    if (!Number.isFinite(rating) || rating <= 0) return
    if (highest == null || rating > highest) highest = rating
  })
  return highest
}

/**
 * Applies the viewer's filters to a save. Each of the three new fields is
 * optional: when absent the filter is unknown and passes (an old save stays
 * visible). A population filter that is not `all` compares the classified
 * seats; a mixed table satisfies neither `humans` nor `bots`, as live does.
 */
export function replayPassesFilters(facts: ReplayFacts, criteria: ReplayFilterCriteria): boolean {
  if (criteria.format != null && facts.format !== criteria.format) return false

  if (criteria.population !== 'all') {
    const population = replayPopulation(facts.playerTypes)
    if (population !== 'unknown' && population !== criteria.population) return false
  }

  if (criteria.minElo != null) {
    const highest = highestReplayRating(facts)
    if (highest != null && highest < criteria.minElo) return false
  }

  if (criteria.maxTimeLimitSeconds != null) {
    const limit = facts.timeLimitSeconds
    if (limit != null && Number.isFinite(limit) && limit !== 0 && limit > criteria.maxTimeLimitSeconds) {
      return false
    }
  }

  return true
}
