/**
 * TV Mode domain contract.
 *
 * Shared by the pure selector, the session reducer, the transport controller
 * and the UI. This module is deliberately free of React, store and I/O
 * imports: everything here is data and constants so every layer can depend on
 * it without a cycle.
 *
 */
import type { TableView, TournamentView } from '../../net/types'

/** Every automatic transition counts down for five seconds. */
export const TV_COUNTDOWN_MS = 5_000

/** Humans-only selection looks at the 10 most recently started games. */
export const TV_HUMAN_RECENT_WINDOW = 10

/** Bots-only / all-bot fallback selection looks at the 5 most recent games. */
export const TV_BOT_RECENT_WINDOW = 5

export type TvPopulation = 'all' | 'humans' | 'bots'

/** Game is the default unit; Match stays through sideboarding. */
export type TvWatchUnit = 'game' | 'match'

/**
 * A TV session follows one source of games at a time: live open tables, live
 * tournament tables, or saved replays. The channel is what distinguishes a
 * replay the viewer asked for from a replay played as idle filler for the open
 * channel.
 */
export type TvChannel = 'open' | 'tournament' | 'replay'

/** `source` is absent on live candidates (the pre-replay shape). */
export type TvCandidateSource = 'live' | 'replay'

export interface TvCriteria {
  /** gameType exactly as TableView.gameType; null means any format. */
  format: string | null
  population: TvPopulation
  /**
   * Minimum highest-individual-human Elo. null means no Elo filter. Seats
   * without user data never count as a measured rating.
   */
  minElo: number | null
  /**
   * Maximum per-player match time limit in seconds. null means any limit;
   * 0 (XMage's "None") passes every maximum.
   */
  maxTimeLimitSeconds: number | null
  watchUnit: TvWatchUnit
}

export const defaultTvCriteria: TvCriteria = {
  format: null,
  population: 'all',
  minElo: null,
  maxTimeLimitSeconds: null,
  watchUnit: 'game',
}

export interface TvSeat {
  playerId: string | null
  name: string
  /** true only for PlayerType.HUMAN; every COMPUTER_* type is a bot seat. */
  human: boolean
  /**
   * The rating that applies to this game's event (limitedRating for limited,
   * constructedRating for constructed, generalRating otherwise). null when
   * the seat has no user data or no measured rating — never zero-as-unknown.
   */
  elo: number | null
}

export interface TvCandidate {
  gameId: string
  tableId: string
  roomId: string
  /** Set only for tournament sub-table candidates. */
  tournamentId: string | null
  matchId: string | null
  /** Actual game start, epoch ms. Never TableView.createTime. */
  startedAt: number
  format: string
  /** Structured match time limit in seconds; 0 means no limit. */
  timeLimitSeconds: number | null
  seats: TvSeat[]
  /** spectatorsAllowed / watchingAllowed for the candidate's table. */
  watchable: boolean
  isTournament: boolean
  /**
   * Where the candidate comes from. Absent means `live` — the pre-replay
   * candidate shape — so existing sessions and fixtures stay valid.
   */
  source?: TvCandidateSource
  /** Saved-replay display metadata (source === 'replay' only). */
  tableName?: string
  winner?: string | null
  turns?: number | null
  /** Save file date; the replay channel's recency key. */
  savedAtMs?: number | null
  /**
   * Sidecar `playerTypes`, one per player in player order (replay source only).
   * Absent/null on an old save, which makes the population filter unknown.
   */
  playerTypes?: string[] | null
  /** Sidecar `ratings`, same order as `playerTypes`; absent/null = unknown. */
  ratings?: number[] | null
}

export type TvFollowKind = 'player' | 'leader' | 'random'

export interface TvTournamentTarget {
  tournamentId: string
  name: string
  follow: TvFollowKind
  /** Required when follow === 'player'. */
  playerId: string | null
}

export type TvWaitingReason =
  /** Matching tables exist but none is running yet; never join one. */
  | 'waiting-for-game'
  /** No running or waiting game meets criteria; offer Loosen criteria. */
  | 'no-games'
  /** The followed player/leader has no running game; a temporary game may play. */
  | 'primary-unavailable'
  /** The replay channel found no saved games to play. */
  | 'no-replays'
  /** Saved replays exist but could not be loaded (proxy/server refusal). */
  | 'replay-unavailable'

export type TvTransitionReason =
  | 'game-end'
  | 'match-end'
  | 'new-strict-game'
  | 'primary-available'
  | 'leader-change'
  | 'waiting-game'
  /** The current replay reached its last frame; move to the next one. */
  | 'replay-end'
  /** No live game matches; the open channel falls back to a saved replay. */
  | 'replay-filler'

export interface TvTransition {
  reason: TvTransitionReason
  candidate: TvCandidate
  /** Human-readable reason/destination for the countdown. */
  label: string
  /** True when the current table has a continuing match (offers Keep watching). */
  keepWatchingAvailable: boolean
}

export interface TvHeldResult {
  candidate: TvCandidate
  matchOver: boolean
}

export type TvSessionKind =
  | 'setup'
  | 'waiting'
  | 'watching'
  | 'countdown'
  | 'held'
  | 'eliminated'
  | 'tournament-complete'

export interface TvCountdown {
  transition: TvTransition
  /** Epoch ms when the countdown fires. */
  deadline: number
  /** Session generation captured when the countdown was created. */
  generation: number
}

export interface TvSession {
  kind: TvSessionKind
  criteria: TvCriteria
  /**
   * Which source this session follows. Absent means `open` (the pre-replay
   * session shape); `tournament` is also implied by a non-null target.
   */
  channel?: TvChannel
  /**
   * Open channel only: play a saved replay instead of sitting on the waiting
   * screen when no live game matches. Absent means enabled (the default).
   */
  replayFiller?: boolean
  /** null means the ordinary open-game channel. */
  tournament: TvTournamentTarget | null
  /** True during an explicitly authorized broad-fallback period. */
  broad: boolean
  /** The game currently being watched, including while held or counting down. */
  current: TvCandidate | null
  /** Still-running games already left this session, for Previous. */
  history: TvCandidate[]
  /** Per-current-game auto-advance; defaults ON for every newly selected game. */
  autoAdvance: boolean
  /** Non-null while the viewer is parked on a finished game's result screen. */
  held: TvHeldResult | null
  /** Non-null while the session is waiting for a game to become available. */
  waiting: TvWaitingReason | null
  /** At most one pending automatic transition. */
  transition: TvCountdown | null
  /** Monotonic; every transition/watch request carries its captured value. */
  generation: number
  /** Latest TournamentView for the followed event, when applicable. */
  tournamentView: TournamentView | null
  /** Elimination prompt payload. */
  eliminated: { playerId: string; playerName: string } | null
  /**
   * Candidate identity keys (`tvCandidateKey`) whose automatic proposal the
   * viewer cancelled on a waiting screen. Cancelling there must not let the
   * controller immediately propose the same destination again, so the
   * suppression lives in the session and is cleared only by an explicit
   * selection action: a watch, a channel change, a criteria change or an
   * explicit broad-fallback authorization.
   */
  suppressedWaitingTargets: string[]
  /**
   * One-match "Keep watching" override: the match identity
   * (`tvMatchKey`, i.e. `matchId` when the server reports one) that must not
   * trigger an automatic departure. Cleared when that match ends, when the
   * viewer watches another match, or on any new selection. Null = no override.
   */
  keepWatchingMatchId: string | null
}

export const emptyTvSession: TvSession = {
  kind: 'setup',
  criteria: defaultTvCriteria,
  channel: 'open',
  replayFiller: true,
  tournament: null,
  broad: false,
  current: null,
  history: [],
  autoAdvance: true,
  held: null,
  waiting: null,
  transition: null,
  generation: 0,
  tournamentView: null,
  eliminated: null,
  suppressedWaitingTargets: [],
  keepWatchingMatchId: null,
}

/**
 * Stable identity of a candidate within a TV session: a game id is unique per
 * game, but the table id guards against a server that reuses ids across
 * matches. Used for history dedupe, pending-transition comparison and the
 * waiting-screen suppression list.
 */
export function tvCandidateKey(candidate: TvCandidate): string {
  if (candidate.source === 'replay') return `replay/${candidate.gameId}`
  return `${candidate.tableId}/${candidate.gameId}`
}

/** True for a saved-replay candidate; absent `source` is a live candidate. */
export function isReplayCandidate(candidate: TvCandidate | null | undefined): boolean {
  return candidate?.source === 'replay'
}

/** The session's channel, with the pre-channel fixtures read as `open`. */
export function tvChannelOf(session: TvSession): TvChannel {
  if (session.channel != null) return session.channel
  return session.tournament != null ? 'tournament' : 'open'
}

/** Idle replay filler defaults ON; only an explicit false disables it. */
export function replayFillerEnabled(session: TvSession): boolean {
  return session.replayFiller !== false
}

/**
 * Identity of the match a candidate belongs to. Servers that predate the
 * match-id metadata report `matchId: null`; the candidate key then stands in so
 * the one-match "Keep watching" override still has something to pin itself to.
 */
export function tvMatchKey(candidate: TvCandidate): string {
  return candidate.matchId ?? tvCandidateKey(candidate)
}

/**
 * A lobby table is a candidate only when it is a real, running, watchable
 * table. Replay rows and waiting tables never reach the selector.
 */
export function isRunningTable(table: TableView): boolean {
  return table.tableState === 'DUELING'
}
