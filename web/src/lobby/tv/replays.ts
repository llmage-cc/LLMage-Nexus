/**
 * Saved-replay candidates for TV Mode's replay channel (spec extension).
 *
 * A saved `.game` is one completed game, not a table: it has no seats, no
 * spectators flag and no live game id to watch. `getReplayFiles` already lists
 * the proxy's corpus with its sidecar metadata, so this module maps a listing
 * row into the same `TvCandidate` shape the session reducer and the UI already
 * understand, and owns the replay-channel selection order.
 *
 * The sidecar now carries `playerTypes`, `ratings` and `timeLimitMin` beside
 * the format, so a save answers all four viewer filters; a save that predates
 * those fields is unknown for them and passes (see `replayFilters.ts`). A save
 * whose sidecar marks a password-protected table never becomes a candidate.
 */
import type { ReplayFileEntry } from '../../net/commands'
import {
  isPrivateSidecar,
  parsePlayerTypes,
  parseRatings,
  replayPassesFilters,
  timeLimitSecondsFromMeta,
  type ReplayFilterCriteria,
} from '../replayFilters'
import type { TvCandidate, TvCriteria, TvSeat } from './contract'

function isoMs(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

/**
 * The row's date: the game's end, else its start, else the save file's mtime.
 * Recency uses this value for both ordering and the "next replay" walk.
 */
export function replayDateMs(entry: ReplayFileEntry): number | null {
  const meta = entry.meta
  return (
    isoMs(meta?.endTime)
    ?? isoMs(meta?.startTime)
    ?? (typeof entry.savedAtMs === 'number' && Number.isFinite(entry.savedAtMs)
      ? entry.savedAtMs
      : null)
  )
}

/** A human-readable name: the table name, else the seat names, else the id. */
function replayLabel(entry: ReplayFileEntry, players: string[]): string {
  const tableName = entry.meta?.tableName?.trim()
  if (tableName) return tableName
  if (players.length > 0) return players.join(' vs ')
  return entry.gameId.slice(0, 8)
}

/**
 * Map one listed save to a TV candidate. Returns null for a row without a game
 * id or for a password-protected table. Seats carry the sidecar's player types
 * and ratings (seat order follows the player list, so the display name filter
 * below cannot shift them); an old save leaves both unknown.
 */
export function replayCandidateFromEntry(entry: ReplayFileEntry): TvCandidate | null {
  if (typeof entry.gameId !== 'string' || entry.gameId === '') return null
  if (isPrivateSidecar(entry.meta)) return null
  const meta = entry.meta
  const players = meta?.players ?? []
  const playerTypes = parsePlayerTypes(meta, players.length)
  const ratings = parseRatings(meta, players.length)

  const seats: TvSeat[] = []
  players.forEach((player, index) => {
    const name = typeof player?.name === 'string' ? player.name.trim() : ''
    if (name === '') return
    const type = playerTypes?.[index]
    const rating = ratings?.[index]
    seats.push({
      playerId: null,
      name,
      human: type != null && type.toUpperCase() === 'HUMAN',
      elo: typeof rating === 'number' && Number.isFinite(rating) && rating > 0 ? rating : null,
    })
  })

  const names = seats.map((seat) => seat.name)
  const dateMs = replayDateMs(entry)
  return {
    gameId: entry.gameId,
    // A replay is not a table: these fields exist because the session model is
    // shared with live candidates. The key function special-cases replay rows.
    tableId: '',
    roomId: '',
    tournamentId: null,
    matchId: null,
    startedAt: isoMs(meta?.startTime) ?? dateMs ?? 0,
    format: typeof meta?.gameType === 'string' ? meta.gameType : '',
    timeLimitSeconds: timeLimitSecondsFromMeta(meta),
    seats,
    watchable: true,
    isTournament: false,
    source: 'replay',
    tableName: replayLabel(entry, names),
    winner: typeof meta?.winner === 'string' ? meta.winner : null,
    turns: typeof meta?.turns === 'number' && Number.isFinite(meta.turns) ? meta.turns : null,
    savedAtMs: dateMs,
    playerTypes,
    ratings,
  }
}

/**
 * Dedupe by game id and sort newest first; a listing can repeat an id. A
 * password-protected save is dropped here, so every selection path (first,
 * next, filler, still-listed) sees the same public corpus.
 */
export function replayCandidatesFromFiles(files: ReplayFileEntry[]): TvCandidate[] {
  const seen = new Set<string>()
  const candidates: TvCandidate[] = []
  for (const entry of files) {
    const candidate = replayCandidateFromEntry(entry)
    if (candidate == null || seen.has(candidate.gameId)) continue
    seen.add(candidate.gameId)
    candidates.push(candidate)
  }
  return candidates.sort((a, b) => (b.savedAtMs ?? b.startedAt) - (a.savedAtMs ?? a.startedAt))
}

/**
 * Applies the viewer's four filters to a saved replay. The three fields an old
 * save lacks are unknown and pass; `TvCriteria` fits `ReplayFilterCriteria`, so
 * the live selector's criteria can be reused unchanged.
 */
export function replayMatchesCriteria(candidate: TvCandidate, criteria: TvCriteria): boolean {
  const replayCriteria: ReplayFilterCriteria = criteria
  return replayPassesFilters(
    {
      format: candidate.format,
      playerTypes: candidate.playerTypes ?? null,
      ratings: candidate.ratings ?? null,
      timeLimitSeconds: candidate.timeLimitSeconds,
    },
    replayCriteria,
  )
}

/**
 * The first replay to play in a channel: the newest eligible one that has not
 * failed to load. Null when the corpus has no eligible save.
 */
export function selectFirstReplay(
  candidates: TvCandidate[],
  criteria: TvCriteria,
  failed: ReadonlySet<string>,
): TvCandidate | null {
  return (
    candidates.find(
      (candidate) => replayMatchesCriteria(candidate, criteria) && !failed.has(candidate.gameId),
    ) ?? null
  )
}

/**
 * The next replay in the channel's recency walk: the eligible candidate
 * immediately OLDER than the current one, wrapping to the newest at the end of
 * the list. Walking the archive (instead of re-picking the newest every time)
 * is what makes Next/auto-advance cover the whole corpus before repeating.
 *
 * When the current replay is gone from the listing, the newest eligible save is
 * returned. `failed` rows are skipped in both directions.
 */
export function selectNextReplay(
  candidates: TvCandidate[],
  criteria: TvCriteria,
  currentGameId: string | null,
  failed: ReadonlySet<string>,
): TvCandidate | null {
  const eligible = candidates.filter(
    (candidate) => replayMatchesCriteria(candidate, criteria) && !failed.has(candidate.gameId),
  )
  if (eligible.length === 0) return null
  if (currentGameId == null) return eligible[0]

  const index = eligible.findIndex((candidate) => candidate.gameId === currentGameId)
  if (index < 0) return eligible[0]
  return eligible[(index + 1) % eligible.length]
}

/**
 * A replay channel has no running game to verify; the destination is valid
 * while the save is still listed and eligible.
 */
export function replayStillListed(
  candidates: TvCandidate[],
  gameId: string,
): boolean {
  return candidates.some((candidate) => candidate.gameId === gameId)
}
