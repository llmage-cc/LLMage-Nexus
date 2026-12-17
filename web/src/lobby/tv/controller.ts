/**
 * TV Mode public controller surface.
 *
 * This is the only module the UI calls into. The implementation (transport,
 * discovery polling, countdown scheduler and single-tab leadership) lives in
 * `transport.ts` / `leadership.ts`; selection policy stays pure in
 * `discovery.ts` and `eligibility.ts`.
 *
 * While TV Mode is closed every call except `tvOpen` is a no-op. The functions
 * that change the viewing session dispatch into `state/tvSession.ts`; the UI
 * reads the session from `useStore((s) => s.tv)`.
 *
 * Ownership rules:
 * - One tab per account leads (localStorage lease + BroadcastChannel).
 * - One watcher per tab; every switch stops the previous one first.
 * - One countdown timer; every automatic transition runs through the reducer.
 * - Discovery polls only while waiting, watching a temporary/broad game, or
 *   following a tournament bracket, and never overlaps itself.
 */
import type { GameEndInfo, TableView, TournamentView } from '../../net/types'
import type { ReplayFileEntry } from '../../net/commands'
import type {
  TvCandidate,
  TvCriteria,
  TvFollowKind,
  TvSession,
  TvTournamentTarget,
  TvTransitionReason,
  TvWaitingReason,
} from './contract'
import {
  isReplayCandidate,
  replayFillerEnabled,
  tvCandidateKey,
  tvChannelOf,
} from './contract'
import { candidateFromTable, filterBroad, filterStrict, matchesCriteria } from './eligibility'
import { selectLeader, selectOpenGame, selectTournamentRandom } from './discovery'
import {
  replayCandidatesFromFiles,
  replayStillListed,
  selectFirstReplay,
  selectNextReplay,
} from './replays'
import { directoryTableFor, newestCandidate, tournamentCandidates } from './tournamentCandidates'
import { getTvSession, tvDispatch } from '../../state/tvSession'
import { getState, listeners } from '../../state/state'
import { setReplayPlaying } from '../../state/actions'
import { REPLAY_TICK_MS } from '../../state/replay'
import * as cmds from '../../net/commands'
import * as transport from './transport'
import {
  broadcastTvLeadership,
  claimTvLeadership,
  onTvLeadershipLost,
  releaseTvLeadership,
} from './leadership'

/** `owned-elsewhere` means another tab holds the account's TV lease. */
export type TvOpenResult = 'opened' | 'owned-elsewhere'

const TV_POLL_WAITING_MS = 2_000
const TV_POLL_BRACKET_MS = 8_000
const TV_DISCOVERY_TIMEOUT_MS = 8_000
const TV_ENDED_DEDUPE_LIMIT = 50
/** Consecutive replay load failures before the channel stops auto-skipping. */
const TV_REPLAY_FAILURE_BUDGET = 3
/** Bounded memory of replays that failed to load this session. */
const TV_REPLAY_FAILED_LIMIT = 24

/** Lobby states that mean "a table exists but no game is running yet". */
const WAITING_TABLE_STATES: ReadonlySet<string> = new Set([
  'WAITING',
  'READY_TO_START',
  'STARTING',
])

// ── Module state ────────────────────────────────────────────────────────────

let sessionOpen = false
let storeUnsub: (() => void) | null = null
let leadershipUnsub: (() => void) | null = null
let pagehideInstalled = false

let pollTimer: number | null = null
let pollSignature: string | null = null
let pollInFlight = false

let countdownTimer: number | null = null
let countdownSignature: string | null = null

/** The game id whose watch the store confirmed; game-end events only count for it. */
let establishedGameId: string | null = null
/** The replay id whose load the store confirmed (replay channel / filler). */
let establishedReplayId: string | null = null
/** The replay whose end-of-replay boundary was already handled. */
let replayBoundaryHandledFor: string | null = null
/** Replays that refused to load during this session, so selection skips them. */
const failedReplayIds = new Set<string>()
/** Consecutive load failures; reset by any successful load. */
let replayFailureStreak = 0
/** The TV-owned 1 fps playback tick for the current replay. */
let replayTickTimer: number | null = null
/**
 * `gameEnd` object that existed when the current watch was issued. A later end
 * event must be a different object, so a stale end from the previous game that
 * the watch path did not clear cannot end the new game.
 */
let gameEndBaseline: GameEndInfo | null = null
/** Match continuity: same table, waiting for its next running game. */
let continuation: { tableId: string; gameId: string; tournamentId: string | null } | null = null
/** Current game came from the temporary tournament pool, not a primary target. */
let temporaryGameKey: string | null = null
/** Leader-follow tracking: the leader's running-game identity at the last check. */
let leaderGameKey: string | null = null
let leaderPlayerId: string | null = null
/** Event the sticky leader belongs to; a new event draws a fresh leader. */
let leaderTournamentId: string | null = null

const endedGameIds = new Set<string>()

/** Viewer's saved criteria; survives `tvDispatch close` clearing the slice. */
let savedCriteria: TvCriteria | null = null
/** Viewer's idle-filler preference, saved with the criteria. */
let savedReplayFiller = true

/** Injectable for deterministic tests; production uses the platform RNG. */
let rng: () => number = Math.random

// ── Small helpers ───────────────────────────────────────────────────────────

function roomId(): string {
  return getState().lobby?.roomId ?? ''
}

function tablesSnapshot(): TableView[] {
  return getState().lobby?.tables ?? []
}

function candidatesFromTables(tables: TableView[]): TvCandidate[] {
  const room = roomId()
  const candidates: TvCandidate[] = []
  for (const table of tables) {
    if (table.isTournament) continue
    const result = candidateFromTable(table, room)
    if (result.ok) candidates.push(result.candidate)
  }
  return candidates
}

function relaxedCriteria(criteria: TvCriteria): TvCriteria {
  return {
    ...criteria,
    format: null,
    population: 'all',
    minElo: null,
    maxTimeLimitSeconds: null,
  }
}

function selectBroadOrdinary(
  candidates: TvCandidate[],
  tv: TvSession,
  excludeGameId: string | null,
): TvCandidate | null {
  return selectOpenGame(
    filterBroad(candidates),
    relaxedCriteria(tv.criteria),
    rng,
    excludeGameId,
  )
}

function isWaitingTable(table: TableView): boolean {
  return !table.isTournament && WAITING_TABLE_STATES.has(table.tableState)
}

function waitingTableMatches(table: TableView, criteria: TvCriteria): boolean {
  if (criteria.format != null && table.gameType !== criteria.format) return false
  if (criteria.maxTimeLimitSeconds != null) {
    const limit = table.matchTimeLimitSeconds
    if (typeof limit !== 'number' || !Number.isFinite(limit)) return false
    if (limit !== 0 && limit > criteria.maxTimeLimitSeconds) return false
  }
  return true
}

/** Waiting-for-game only when a matching table exists; otherwise no-games. */
function ordinaryWaitingReason(tables: TableView[], criteria: TvCriteria): TvWaitingReason {
  return tables.some((table) => isWaitingTable(table) && waitingTableMatches(table, criteria))
    ? 'waiting-for-game'
    : 'no-games'
}

function tournamentWaitingReason(target: TvTournamentTarget): TvWaitingReason {
  return target.follow === 'player' || target.follow === 'leader'
    ? 'primary-unavailable'
    : 'no-games'
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TV discovery timeout')), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function fetchTables(): Promise<TableView[]> {
  try {
    const tables = await withTimeout(cmds.getTables(roomId() || undefined), TV_DISCOVERY_TIMEOUT_MS)
    return Array.isArray(tables) ? tables : []
  } catch {
    // Never treat a failed bounded poll as an authoritative empty lobby.
    return tablesSnapshot()
  }
}

/** The server's saved-replay corpus as TV candidates; [] on failure. */
async function fetchReplayCandidates(): Promise<TvCandidate[]> {
  try {
    const listing = await withTimeout(cmds.getReplayFiles(), TV_DISCOVERY_TIMEOUT_MS)
    return replayCandidatesFromFiles((listing.files ?? []) as ReplayFileEntry[])
  } catch {
    // A failed bounded listing must not delete the channel; the caller decides.
    return []
  }
}

/** The replay verbs exist only on the fork server; the UI hides the channel. */
function replayChannelSupported(): boolean {
  return getState().capabilities?.llm === true
}

function clearReplayTick(): void {
  if (replayTickTimer != null) window.clearInterval(replayTickTimer)
  replayTickTimer = null
}

/**
 * TV owns replay playback: one `replayNext` per second while the server-side
 * replay is playing. The ordinary viewer chrome is not mounted during a TV
 * replay, so this is the only tick and two timers can never double-step.
 */
function syncReplayTick(): void {
  const tv = getTvSession()
  const replay = getState().replay
  const active =
    sessionOpen &&
    tv != null &&
    tv.current != null &&
    isReplayCandidate(tv.current) &&
    replay != null &&
    replay.gameId === tv.current.gameId &&
    replay.playing &&
    !isTerminal(tv)
  if (!active) {
    clearReplayTick()
    return
  }
  if (replayTickTimer != null) return
  replayTickTimer = window.setInterval(() => {
    const latest = getTvSession()
    const current = latest?.current ?? null
    if (!sessionOpen || latest == null || current == null || !isReplayCandidate(current)) {
      clearReplayTick()
      return
    }
    void cmds.replayNext(current.gameId)
  }, REPLAY_TICK_MS)
}

function rememberFailedReplay(gameId: string): void {
  failedReplayIds.add(gameId)
  if (failedReplayIds.size <= TV_REPLAY_FAILED_LIMIT) return
  const oldest = failedReplayIds.values().next().value
  if (oldest != null) failedReplayIds.delete(oldest)
}

function isTournamentView(value: unknown): value is TournamentView {
  if (value == null || typeof value !== 'object') return false
  const view = value as Partial<TournamentView>
  return (
    typeof view.tournamentName === 'string' &&
    Array.isArray(view.rounds) &&
    Array.isArray(view.players) &&
    typeof view.watchingAllowed === 'boolean'
  )
}

async function fetchTournamentView(tournamentId: string): Promise<TournamentView | null> {
  try {
    const data = await withTimeout(cmds.getTournament(tournamentId), TV_DISCOVERY_TIMEOUT_MS)
    return isTournamentView(data) ? data : null
  } catch {
    return null
  }
}

function transitionLabel(candidate: TvCandidate): string {
  if (isReplayCandidate(candidate)) {
    const name = candidate.tableName?.trim()
    if (name) return name
  }
  const format = candidate.format.trim()
  return format !== '' ? format : 'TV'
}

function rememberEndedGame(gameId: string): void {
  endedGameIds.add(gameId)
  if (endedGameIds.size <= TV_ENDED_DEDUPE_LIMIT) return
  const oldest = endedGameIds.values().next().value
  if (oldest != null) endedGameIds.delete(oldest)
}

function requireSession(): TvSession | null {
  if (!sessionOpen) return null
  return getTvSession()
}

/** Remembers the viewer's criteria before the session slice is cleared. */
function rememberCriteria(): void {
  const tv = getTvSession()
  if (tv != null) {
    savedCriteria = tv.criteria
    savedReplayFiller = replayFillerEnabled(tv)
  }
}

function isTerminal(tv: TvSession): boolean {
  return tv.kind === 'eliminated' || tv.kind === 'tournament-complete'
}

// ── Leadership / lifecycle ──────────────────────────────────────────────────

function clearPollTimer(): void {
  if (pollTimer != null) window.clearTimeout(pollTimer)
  pollTimer = null
  pollSignature = null
}

function clearCountdownTimer(): void {
  if (countdownTimer != null) window.clearTimeout(countdownTimer)
  countdownTimer = null
  countdownSignature = null
}

function clearAllTimers(): void {
  clearPollTimer()
  clearCountdownTimer()
  clearReplayTick()
}

function resetTransientState(): void {
  clearAllTimers()
  continuation = null
  temporaryGameKey = null
  establishedGameId = null
  establishedReplayId = null
  replayBoundaryHandledFor = null
  replayFailureStreak = 0
  failedReplayIds.clear()
  gameEndBaseline = null
  leaderGameKey = null
  leaderPlayerId = null
  leaderTournamentId = null
  endedGameIds.clear()
}

function onPageHide(): void {
  if (!sessionOpen) return
  sessionOpen = false
  resetTransientState()
  void transport.transportStopAll()
  broadcastTvLeadership('close')
  releaseTvLeadership()
  detachStoreListener()
  detachLeadershipListener()
  detachPagehideListener()
  // A bfcache restore must not revive a stale TV session with no watcher.
  if (getTvSession() != null) tvDispatch({ type: 'close' })
}

function installPagehideListener(): void {
  if (pagehideInstalled || typeof window === 'undefined') return
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('beforeunload', onPageHide)
  pagehideInstalled = true
}

function detachPagehideListener(): void {
  if (!pagehideInstalled || typeof window === 'undefined') return
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('beforeunload', onPageHide)
  pagehideInstalled = false
}

function detachStoreListener(): void {
  if (storeUnsub != null) storeUnsub()
  storeUnsub = null
}

function detachLeadershipListener(): void {
  if (leadershipUnsub != null) leadershipUnsub()
  leadershipUnsub = null
}

function attachSubscriptions(): void {
  if (storeUnsub == null) {
    listeners.add(onStoreChanged)
    storeUnsub = () => listeners.delete(onStoreChanged)
  }
  if (leadershipUnsub == null) leadershipUnsub = onTvLeadershipLost(onLeadershipLost)
  installPagehideListener()
}

function teardown(options: { broadcast: boolean; release: boolean }): void {
  resetTransientState()
  void transport.transportStopAll()
  if (options.broadcast) broadcastTvLeadership('close')
  if (options.release) releaseTvLeadership()
  detachStoreListener()
  detachLeadershipListener()
  detachPagehideListener()
}

function onLeadershipLost(): void {
  if (!sessionOpen) return
  sessionOpen = false
  rememberCriteria()
  teardown({ broadcast: false, release: true })
  if (getTvSession() != null) tvDispatch({ type: 'close' })
}

function onDisconnected(): void {
  sessionOpen = false
  rememberCriteria()
  teardown({ broadcast: false, release: true })
  tvDispatch({ type: 'close' })
}

// ── Store observation: game end and reconnect ───────────────────────────────

function onStoreChanged(): void {
  if (!sessionOpen) return
  const state = getState()
  const tv = state.tv
  if (tv == null) {
    sessionOpen = false
    teardown({ broadcast: true, release: true })
    return
  }
  if (state.phase === 'idle') {
    onDisconnected()
    return
  }
  detectWatchedGameEnd(tv)
  detectReplayEnd(tv)
  syncReplayTick()
  syncTimers()
}

function detectWatchedGameEnd(tv: TvSession): void {
  const current = tv.current
  if (current == null || establishedGameId !== current.gameId) return
  if (endedGameIds.has(current.gameId)) return

  const state = getState()
  const phaseEnded = state.phase === 'lobby' && state.gameId == null
  const freshEnd = state.gameEnd != null && state.gameEnd !== gameEndBaseline
  const eventEnded =
    freshEnd &&
    (state.gameId === current.gameId || state.gameId == null || state.phase === 'lobby')
  if (!phaseEnded && !eventEnded) return

  rememberEndedGame(current.gameId)
  // Match-over is the server's match view end time, or the match-end path that
  // clears gameId/phase. Never GameEndDialog's spectator display boolean.
  const matchOver = (freshEnd && state.gameEnd?.matchView?.endTime != null) || phaseEnded
  onWatchedGameEnded(tv, current, matchOver)
}

function onWatchedGameEnded(tv: TvSession, ended: TvCandidate, matchOver: boolean): void {
  // The server ends the watcher with the game; drop our handle so a later
  // switch cannot stop an unrelated new watcher.
  void transport.transportStopWatching()

  const generationBefore = tv.generation
  tvDispatch({ type: 'game/ended', matchOver })
  const after = getTvSession()
  if (after == null || after.generation === generationBefore) return

  const stayedInMatch =
    !matchOver &&
    after.kind === 'watching' &&
    after.current != null &&
    after.current.gameId === ended.gameId
  if (stayedInMatch) {
    // Game-or-Match continuity and Keep watching: poll this table for its next
    // running game and watch it directly (no countdown).
    continuation = {
      tableId: ended.tableId,
      gameId: ended.gameId,
      tournamentId: ended.tournamentId,
    }
    establishedGameId = null
    syncTimers()
    return
  }

  establishedGameId = null
  if (isTerminal(after)) {
    syncTimers()
    return
  }
  if (matchOver && after.tournament != null) {
    // The bracket must refresh immediately after a match ends, even when
    // auto-advance is off (the viewer keeps the result screen).
    void refreshTournamentNow()
  }
  if (!after.autoAdvance) {
    // Held result screen: the viewer stays indefinitely.
    syncTimers()
    return
  }
  void advanceAfterGameEnd(ended, matchOver)
}

/** The replay twin of `detectWatchedGameEnd`: the server's boundary callback. */
function detectReplayEnd(tv: TvSession): void {
  const current = tv.current
  if (current == null || !isReplayCandidate(current)) return
  if (establishedReplayId !== current.gameId) return
  if (replayBoundaryHandledFor === current.gameId) return
  const state = getState()
  if (state.replay == null || state.replay.gameId !== current.gameId) return
  if (state.replay.done?.reason !== 'boundary') return
  replayBoundaryHandledFor = current.gameId
  onReplayEnded(tv, current)
}

function onReplayEnded(tv: TvSession, ended: TvCandidate): void {
  clearReplayTick()
  const generationBefore = tv.generation
  // Mirrors game/ended: hold the result screen first, then let the automatic
  // selection propose a countdown on top of it when auto-advance is ON.
  tvDispatch({ type: 'replay/ended' })
  const after = getTvSession()
  if (after == null || after.generation === generationBefore) return
  establishedReplayId = null
  if (isTerminal(after)) {
    syncTimers()
    return
  }
  if (!after.autoAdvance) {
    syncTimers()
    return
  }
  void advanceAfterReplayEnd(ended)
}

/**
 * Next destination after a replay's last frame. In the open channel (filler) a
 * newly running live game wins; otherwise the channel walks to the next
 * eligible save, and a channel with nothing left shows its honest waiting
 * screen.
 */
async function advanceAfterReplayEnd(ended: TvCandidate): Promise<void> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null || !tv.autoAdvance) return
  const channel = tvChannelOf(tv)
  const generation = tv.generation

  if (channel === 'open') {
    const tables = await fetchTables()
    const latest = getTvSession()
    if (!sessionOpen || latest == null || latest.generation !== generation) return
    const live = selectOpenGame(candidatesFromTables(tables), latest.criteria, rng, ended.gameId)
    if (live != null && live.gameId !== ended.gameId) {
      proposeTransition(live, 'new-strict-game', false)
      return
    }
  }

  const candidates = await fetchReplayCandidates()
  const latest = getTvSession()
  if (!sessionOpen || latest == null) return
  // The viewer acted while selection was loading: never override that.
  if (latest.held?.candidate.gameId !== ended.gameId) return

  const next = selectNextReplay(candidates, latest.criteria, ended.gameId, failedReplayIds)
  if (next != null) {
    proposeTransition(next, 'replay-end', false)
    return
  }
  if (channel === 'replay') {
    enterReplayWaiting('no-replays')
    return
  }
  enterWaiting(ordinaryWaitingReason(tablesSnapshot(), latest.criteria))
}

/** Honest waiting state for the replay channel; clears the replay transport. */
function enterReplayWaiting(reason: TvWaitingReason): void {
  const tv = getTvSession()
  if (tv == null) return
  continuation = null
  establishedReplayId = null
  clearReplayTick()
  tvDispatch({ type: 'channel/replay' })
  tvDispatch({ type: 'waiting/set', reason })
  syncTimers()
}

// ── Timer scheduling ────────────────────────────────────────────────────────

function pollIntervalFor(tv: TvSession): number | null {
  if (tv.kind === 'setup' || isTerminal(tv)) return null
  const channel = tvChannelOf(tv)
  if (channel === 'replay') {
    // A playing replay has no live discovery to do; an empty channel re-lists
    // its corpus on a slow poll so newly saved games appear.
    return tv.kind === 'waiting' ? TV_POLL_BRACKET_MS : null
  }
  if (continuation != null) return TV_POLL_WAITING_MS
  if (tv.kind === 'waiting') return TV_POLL_WAITING_MS
  if (tv.kind === 'held') return tv.tournament != null ? TV_POLL_BRACKET_MS : null
  if (tv.kind === 'countdown' && tv.current == null) return TV_POLL_WAITING_MS

  // Idle filler: the open channel keeps watching for a live game to take over.
  if (isReplayCandidate(tv.current)) return TV_POLL_WAITING_MS

  if (tv.broad) return TV_POLL_WAITING_MS
  const watchingTemporary =
    tv.current != null &&
    (temporaryGameKey === tvCandidateKey(tv.current) || isTemporaryFor(tv.current))
  if (watchingTemporary) return TV_POLL_WAITING_MS
  if (tv.tournament != null) return TV_POLL_BRACKET_MS
  return null
}

function pollStateKey(tv: TvSession): string {
  return [
    tv.kind,
    tvChannelOf(tv),
    tv.waiting ?? '',
    tv.broad ? 'broad' : 'strict',
    tv.autoAdvance ? 'auto' : 'manual',
    tv.current != null ? tvCandidateKey(tv.current) : '',
    tv.tournament?.tournamentId ?? '',
    tv.tournament?.follow ?? '',
    temporaryGameKey ?? '',
    continuation != null ? `${continuation.tableId}/${continuation.gameId}` : '',
  ].join('|')
}

function syncPolling(): void {
  if (!sessionOpen) {
    clearPollTimer()
    return
  }
  const tv = getTvSession()
  if (tv == null) {
    clearPollTimer()
    return
  }
  const interval = pollIntervalFor(tv)
  const signature = `${interval ?? 'none'}|${pollStateKey(tv)}`
  if (pollTimer != null && signature === pollSignature) return
  clearPollTimer()
  pollSignature = signature
  if (interval == null) return
  pollTimer = window.setTimeout(() => {
    void pollTick()
  }, interval)
}

function syncCountdown(): void {
  const tv = getTvSession()
  const pending = tv?.transition ?? null
  const signature =
    pending != null
      ? `${pending.generation}:${pending.deadline}:${tvCandidateKey(pending.transition.candidate)}`
      : null
  if (signature === countdownSignature) return
  countdownSignature = signature
  if (countdownTimer != null) window.clearTimeout(countdownTimer)
  countdownTimer = null
  if (pending == null) return
  const delay = Math.max(0, pending.deadline - Date.now())
  countdownTimer = window.setTimeout(() => {
    countdownTimer = null
    countdownSignature = null
    void fireCountdown()
  }, delay)
}

function syncTimers(): void {
  syncCountdown()
  syncPolling()
  syncReplayTick()
}

// ── Polling ─────────────────────────────────────────────────────────────────

function pollAborted(generation: number): boolean {
  if (!sessionOpen) return true
  const tv = getTvSession()
  return tv == null || tv.generation !== generation
}

async function pollTick(): Promise<void> {
  pollTimer = null
  pollSignature = null
  if (!sessionOpen) return
  const tv = getTvSession()
  if (tv == null) return
  if (pollInFlight) {
    // A previous slow tick is still running; never overlap it.
    syncTimers()
    return
  }

  pollInFlight = true
  const generation = tv.generation
  try {
    if (continuation != null) {
      await continuationTick(generation)
      return
    }
    if (tvChannelOf(tv) === 'replay') {
      await replayTick(tv)
      return
    }
    const tables = await fetchTables()
    if (pollAborted(generation)) return
    const latest = getTvSession()
    if (latest == null) return
    if (latest.tournament != null) await tournamentTick(latest, generation, tables)
    else await ordinaryTick(latest, tables)
  } finally {
    pollInFlight = false
    syncTimers()
  }
}

async function ordinaryTick(tv: TvSession, tables: TableView[]): Promise<void> {
  const candidates = candidatesFromTables(tables)

  if (tv.current == null) {
    const selected = selectOpenGame(candidates, tv.criteria, rng)
    if (selected != null) {
      proposeTransition(selected, 'waiting-game', false)
      return
    }
    if (tv.broad) {
      const broad = selectBroadOrdinary(candidates, tv, null)
      if (broad != null) {
        proposeTransition(broad, 'waiting-game', false)
        return
      }
    }
    const reason = ordinaryWaitingReason(tables, tv.criteria)
    if (tv.waiting !== reason) tvDispatch({ type: 'waiting/set', reason })
    await offerFiller(tv, reason)
    return
  }

  if (isReplayCandidate(tv.current)) {
    // Idle filler: any strict live game replaces the replay (the reducer's
    // auto-advance gate decides whether that interruption is allowed).
    const live = selectOpenGame(candidates, tv.criteria, rng, tv.current.gameId)
    if (live != null) proposeTransition(live, 'new-strict-game', false)
    return
  }

  if (!tv.broad) return
  // Broad fallback: a newly available strict game interrupts only when the
  // reducer permits it (auto-advance ON); OFF leaves the broad game alone.
  const strict = selectOpenGame(candidates, tv.criteria, rng, tv.current.gameId)
  if (strict != null) proposeTransition(strict, 'new-strict-game', true)
}

/**
 * The open channel's idle filler: with no running or waiting strict game (the
 * `no-games` state only), a saved replay may stand in for the blank screen.
 * Never used for the `waiting-for-game` state — a table is about to start, so
 * switching to a replay would only be churn.
 */
async function offerFiller(tv: TvSession, reason: TvWaitingReason): Promise<boolean> {
  if (reason !== 'no-games') return false
  if (tvChannelOf(tv) !== 'open') return false
  if (!replayFillerEnabled(tv) || !replayChannelSupported()) return false
  const candidates = await fetchReplayCandidates()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.current != null) return false
  if (latest.held != null || latest.transition != null) return false
  const first = selectFirstReplay(candidates, latest.criteria, failedReplayIds)
  if (first == null) return false
  proposeTransition(first, 'replay-filler', false)
  return true
}

/** Replay-channel discovery while its waiting screen is up. */
async function replayTick(tv: TvSession): Promise<void> {
  // A countdown/hold owns the screen; never re-propose under it.
  if (tv.transition != null || tv.kind === 'held' || tv.current != null) return
  const candidates = await fetchReplayCandidates()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || tvChannelOf(latest) !== 'replay') return
  if (latest.current != null || latest.transition != null || latest.kind === 'held') return
  const first = selectFirstReplay(candidates, latest.criteria, failedReplayIds)
  if (first != null) {
    proposeTransition(first, 'waiting-game', false)
    return
  }
  if (latest.waiting !== 'no-replays') {
    tvDispatch({ type: 'waiting/set', reason: 'no-replays' })
  }
}

async function continuationTick(generation: number): Promise<void> {
  const entry = continuation
  if (entry == null) return
  const tables = await fetchTables()
  if (pollAborted(generation)) return

  let found: TvCandidate | null = null
  const table = tables.find((candidate) => candidate.tableId === entry.tableId)
  if (table != null && table.tableState === 'DUELING') {
    const result = candidateFromTable(table, roomId())
    if (result.ok && result.candidate.gameId !== entry.gameId) {
      found = {
        ...result.candidate,
        tournamentId: entry.tournamentId ?? result.candidate.tournamentId,
      }
    }
  }

  if (found == null && entry.tournamentId != null) {
    const view = await fetchTournamentView(entry.tournamentId)
    if (pollAborted(generation)) return
    if (view != null) {
      const latest = getTvSession()
      const directory = directoryTableFor(view, tables, entry.tournamentId)
      const candidates = tournamentCandidates({
        tournamentId: entry.tournamentId,
        roomId: roomId(),
        view,
        tables,
        directoryTable: directory,
      })
      const rowCandidate = candidates.find(
        (candidate) =>
          candidate.watchable &&
          candidate.tableId === entry.tableId &&
          candidate.gameId !== entry.gameId,
      )
      if (rowCandidate != null) found = rowCandidate
      if (latest == null) return
    }
  }

  if (found == null) return
  continuation = null
  await watchSelected(found, 'candidate/watch', false, isTemporaryFor(found))
}

// ── Tournament context and selection ────────────────────────────────────────

interface TournamentContext {
  target: TvTournamentTarget
  view: TournamentView
  candidates: TvCandidate[]
  limited: boolean
  generation: number
}

function buildTournamentContext(
  target: TvTournamentTarget,
  view: TournamentView,
  tables: TableView[],
): TournamentContext {
  const directory = directoryTableFor(view, tables, target.tournamentId)
  return {
    target,
    view,
    candidates: tournamentCandidates({
      tournamentId: target.tournamentId,
      roomId: roomId(),
      view,
      tables,
      directoryTable: directory,
    }),
    limited: directory?.limited === true,
    generation: getTvSession()?.generation ?? -1,
  }
}

async function loadTournamentContext(
  target: TvTournamentTarget,
): Promise<TournamentContext | null> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null) return null
  const generation = tv.generation

  const fetched = await fetchTournamentView(target.tournamentId)
  let current = getTvSession()
  if (
    !sessionOpen ||
    current == null ||
    current.generation !== generation ||
    current.tournament?.tournamentId !== target.tournamentId
  ) {
    return null
  }

  let view = fetched ?? current.tournamentView
  if (view == null) {
    const cached = getState().tournament
    if (cached != null && cached.tournamentId === target.tournamentId) view = cached.view
  }
  if (view == null) return null

  if (fetched != null) {
    tvDispatch({ type: 'tournament/view', view: fetched })
    current = getTvSession()
    if (!sessionOpen || current == null) return null
    if (current.kind === 'tournament-complete' || current.kind === 'eliminated') {
      syncTimers()
      return null
    }
    // A terminal/eliminated view bumps the generation; any slower selection is
    // stale by definition.
    if (current.generation !== generation) return null
  }

  const tables = await fetchTables()
  const latest = getTvSession()
  if (
    !sessionOpen ||
    latest == null ||
    latest.generation !== generation ||
    latest.tournament?.tournamentId !== target.tournamentId
  ) {
    return null
  }
  return buildTournamentContext(target, view, tables)
}

interface LeaderRefresh {
  candidate: TvCandidate | null
  changed: boolean
}

/**
 * Recomputes the followed leader once per refresh (points → Elo → a random
 * tiebreak that stays on the followed player while they remain in the leading
 * tie) and records the running game it points at. Keeping the tiebreak sticky
 * is what stops round 1 — where every player is tied on zero points — from
 * redrawing a different leader, and therefore a different match, on every poll.
 */
function refreshLeaderTracking(ctx: TournamentContext): LeaderRefresh {
  if (ctx.target.follow !== 'leader') {
    leaderPlayerId = null
    leaderGameKey = null
    leaderTournamentId = null
    return { candidate: null, changed: false }
  }
  const stickyPlayerId =
    leaderTournamentId === ctx.target.tournamentId ? leaderPlayerId : null
  const leader = selectLeader(ctx.view.players, ctx.limited, rng, stickyPlayerId)
  leaderPlayerId = leader?.playerId ?? null
  leaderTournamentId = leader != null ? ctx.target.tournamentId : null
  const candidate =
    leaderPlayerId != null
      ? newestCandidate(
          ctx.candidates.filter(
            (entry) =>
              entry.watchable && entry.seats.some((seat) => seat.playerId === leaderPlayerId),
          ),
        )
      : null
  const nextKey = candidate != null ? tvCandidateKey(candidate) : null
  const changed = leaderGameKey != null && nextKey != null && leaderGameKey !== nextKey
  leaderGameKey = nextKey
  return { candidate, changed }
}

function primaryCandidateFor(
  ctx: TournamentContext,
  playerId: string | null,
  excludeGameId: string | null,
): TvCandidate | null {
  if (playerId == null) return null
  const pool = ctx.candidates.filter(
    (candidate) =>
      candidate.watchable &&
      candidate.seats.some((seat) => seat.playerId === playerId) &&
      (excludeGameId == null || candidate.gameId !== excludeGameId),
  )
  return newestCandidate(pool)
}

interface TournamentChoice {
  candidate: TvCandidate | null
  primary: boolean
  fromBroad: boolean
  waiting: TvWaitingReason
}

function chooseTournamentCandidate(
  ctx: TournamentContext,
  tv: TvSession,
  excludeGameId: string | null,
): TournamentChoice {
  const target = ctx.target
  const waiting = tournamentWaitingReason(target)
  const exclude = (pool: TvCandidate[]): TvCandidate[] =>
    excludeGameId == null
      ? pool
      : pool.filter((candidate) => candidate.gameId !== excludeGameId)

  if (target.follow === 'random') {
    const candidate = selectTournamentRandom(exclude(ctx.candidates), rng)
    return {
      candidate,
      primary: false,
      fromBroad: false,
      waiting,
    }
  }

  let primary: TvCandidate | null = null
  if (target.follow === 'player') {
    primary = primaryCandidateFor(ctx, target.playerId, excludeGameId)
  } else if (target.follow === 'leader') {
    if (leaderPlayerId == null) refreshLeaderTracking(ctx)
    primary = primaryCandidateFor(ctx, leaderPlayerId, excludeGameId)
  }
  if (primary != null) {
    return { candidate: primary, primary: true, fromBroad: false, waiting }
  }

  // Temporary game: a random strict-criteria game inside this event only.
  const strictPool = exclude(filterStrict(ctx.candidates, tv.criteria))
  const temporary = selectTournamentRandom(strictPool, rng)
  if (temporary != null) {
    return { candidate: temporary, primary: false, fromBroad: false, waiting }
  }

  if (tv.broad) {
    const broad = selectTournamentRandom(exclude(filterBroad(ctx.candidates)), rng)
    if (broad != null) {
      return { candidate: broad, primary: false, fromBroad: true, waiting }
    }
  }

  return { candidate: null, primary: false, fromBroad: false, waiting }
}

function isTemporaryFor(candidate: TvCandidate): boolean {
  const tv = getTvSession()
  if (tv?.tournament == null) return false
  const target = tv.tournament
  if (target.follow === 'random') return false
  if (target.follow === 'player' && target.playerId != null) {
    return !candidate.seats.some((seat) => seat.playerId === target.playerId)
  }
  if (target.follow === 'leader' && leaderPlayerId != null) {
    return !candidate.seats.some((seat) => seat.playerId === leaderPlayerId)
  }
  return false
}

async function runInitialTournamentSelection(target: TvTournamentTarget): Promise<void> {
  const ctx = await loadTournamentContext(target)
  if (ctx == null) {
    syncTimers()
    return
  }
  const tv = getTvSession()
  if (
    !sessionOpen ||
    tv == null ||
    tv.generation !== ctx.generation ||
    tv.tournament?.tournamentId !== target.tournamentId
  ) {
    return
  }
  refreshLeaderTracking(ctx)
  const choice = chooseTournamentCandidate(ctx, tv, null)
  if (choice.candidate != null) {
    await watchSelected(
      choice.candidate,
      'candidate/watch',
      tv.broad && !choice.fromBroad,
      !choice.primary && target.follow !== 'random',
    )
    return
  }
  tvDispatch({ type: 'waiting/set', reason: choice.waiting })
  syncTimers()
}

async function nextTournament(
  target: TvTournamentTarget,
  excludeGameId: string | null,
): Promise<void> {
  const ctx = await loadTournamentContext(target)
  if (ctx == null) return
  const tv = getTvSession()
  if (
    !sessionOpen ||
    tv == null ||
    tv.generation !== ctx.generation ||
    tv.tournament?.tournamentId !== target.tournamentId
  ) {
    return
  }
  refreshLeaderTracking(ctx)
  const choice = chooseTournamentCandidate(ctx, tv, excludeGameId)
  if (choice.candidate != null) {
    await watchSelected(
      choice.candidate,
      'next',
      tv.broad && !choice.fromBroad,
      !choice.primary && target.follow !== 'random',
    )
    return
  }
  enterTournamentWaiting(choice.waiting)
}

async function proposeTournamentSelection(
  target: TvTournamentTarget,
  reason: TvTransitionReason,
  excludeGameId: string | null,
): Promise<void> {
  const ctx = await loadTournamentContext(target)
  if (ctx == null) return
  const tv = getTvSession()
  if (
    !sessionOpen ||
    tv == null ||
    tv.generation !== ctx.generation ||
    tv.tournament?.tournamentId !== target.tournamentId
  ) {
    return
  }
  refreshLeaderTracking(ctx)
  const latest = getTvSession()
  if (latest == null) return

  const choice = chooseTournamentCandidate(ctx, latest, excludeGameId)
  if (choice.candidate != null) {
    if (
      choice.fromBroad &&
      (reason === 'new-strict-game' || reason === 'primary-available')
    ) {
      // A broad game must not be re-proposed under a reason that consumes the
      // broad authorization; the strict destination vanished.
      syncTimers()
      return
    }
    if (reason === 'primary-available') {
      // Only the actual primary target may fire primary-available; a
      // temporary game selected during a rerun waits for the next tick.
      if (!choice.primary || !latest.autoAdvance) {
        syncTimers()
        return
      }
    }
    proposeTransition(
      choice.candidate,
      reason,
      latest.current != null && reason !== 'match-end',
    )
    return
  }

  if (reason === 'game-end' || reason === 'match-end' || reason === 'waiting-game') {
    if (latest.autoAdvance) enterTournamentWaiting(choice.waiting)
  } else if (latest.kind === 'waiting' && latest.waiting !== choice.waiting) {
    tvDispatch({ type: 'waiting/set', reason: choice.waiting })
  }
  syncTimers()
}

function maybeProposeLeaderChange(
  tv: TvSession,
  leader: LeaderRefresh,
): void {
  if (!leader.changed || leader.candidate == null) return
  if (!tv.autoAdvance) return
  if (tv.current != null && tvCandidateKey(tv.current) === tvCandidateKey(leader.candidate)) return
  proposeTransition(leader.candidate, 'leader-change', tv.current != null)
}

async function tournamentTick(
  tv: TvSession,
  generation: number,
  tables: TableView[],
): Promise<void> {
  const target = tv.tournament
  if (target == null) return

  const fetched = await fetchTournamentView(target.tournamentId)
  if (pollAborted(generation)) return

  let latest = getTvSession()
  if (latest == null || latest.tournament?.tournamentId !== target.tournamentId) return

  let view = latest.tournamentView
  if (fetched != null) {
    tvDispatch({ type: 'tournament/view', view: fetched })
    latest = getTvSession()
    if (latest == null) return
    if (latest.kind === 'tournament-complete' || latest.kind === 'eliminated') {
      syncTimers()
      return
    }
    if (latest.generation !== generation) return
    view = fetched
  }
  if (view == null) return

  const ctx = buildTournamentContext(target, view, tables)
  if (ctx.generation !== generation) return
  const leader = refreshLeaderTracking(ctx)
  maybeProposeLeaderChange(latest, leader)

  latest = getTvSession()
  if (latest == null) return

  if (latest.current == null || latest.kind === 'waiting') {
    const choice = chooseTournamentCandidate(ctx, latest, null)
    if (choice.candidate != null) {
      proposeTransition(choice.candidate, 'waiting-game', false)
      return
    }
    if (latest.broad) {
      const broad = selectTournamentRandom(filterBroad(ctx.candidates), rng)
      if (broad != null) {
        proposeTransition(broad, 'waiting-game', false)
        return
      }
    }
    if (latest.waiting !== choice.waiting) {
      tvDispatch({ type: 'waiting/set', reason: choice.waiting })
    }
    return
  }

  // Watching a game: primary-target priority and broad → strict return.
  if (target.follow === 'player' || target.follow === 'leader') {
    const playerId = target.follow === 'player' ? target.playerId : leaderPlayerId
    const primary = primaryCandidateFor(ctx, playerId, latest.current.gameId)
    if (primary != null) {
      if (latest.autoAdvance) proposeTransition(primary, 'primary-available', true)
      return
    }
  }

  if (latest.kind === 'held' && latest.autoAdvance) {
    // The game/move after a held tournament result could not be selected when
    // the game ended (e.g. a failed refresh): retry from this bracket.
    const choice = chooseTournamentCandidate(ctx, latest, latest.current.gameId)
    if (choice.candidate != null) {
      proposeTransition(
        choice.candidate,
        latest.held?.matchOver === true ? 'match-end' : 'game-end',
        latest.held?.matchOver !== true,
      )
    } else {
      enterTournamentWaiting(choice.waiting)
    }
    return
  }

  if (!latest.broad) return
  const strictPool = filterStrict(ctx.candidates, latest.criteria).filter(
    (candidate) => candidate.gameId !== latest.current?.gameId,
  )
  const strict = selectTournamentRandom(strictPool, rng)
  if (strict != null) proposeTransition(strict, 'new-strict-game', true)
}

async function refreshTournamentNow(): Promise<void> {
  const tv = getTvSession()
  const target = tv?.tournament
  if (!sessionOpen || tv == null || target == null) return
  const generation = tv.generation

  const view = await fetchTournamentView(target.tournamentId)
  if (view == null) return
  const current = getTvSession()
  if (
    !sessionOpen ||
    current == null ||
    current.generation !== generation ||
    current.tournament?.tournamentId !== target.tournamentId
  ) {
    return
  }
  tvDispatch({ type: 'tournament/view', view })
  const after = getTvSession()
  if (after == null) return
  if (after.kind === 'tournament-complete' || after.kind === 'eliminated') {
    syncTimers()
    return
  }
  if (after.generation !== generation) return

  const tables = await fetchTables()
  const latest = getTvSession()
  if (
    !sessionOpen ||
    latest == null ||
    latest.generation !== generation ||
    latest.tournament?.tournamentId !== target.tournamentId
  ) {
    return
  }
  const ctx = buildTournamentContext(target, view, tables)
  const leader = refreshLeaderTracking(ctx)
  maybeProposeLeaderChange(latest, leader)
  syncTimers()
}

// ── Transition proposals, countdown and switching ───────────────────────────

function proposeTransition(
  candidate: TvCandidate,
  reason: TvTransitionReason,
  keepWatchingAvailable: boolean,
): void {
  const tv = getTvSession()
  if (!sessionOpen || tv == null || isTerminal(tv) || tv.kind === 'setup') return
  // Auto-advance OFF blocks every interruption of a current game. On a waiting
  // screen there is no current game, so the first eligible game may count down.
  if (tv.current != null && !tv.autoAdvance) return
  tvDispatch({
    type: 'transition/propose',
    transition: {
      reason,
      candidate,
      label: transitionLabel(candidate),
      keepWatchingAvailable,
    },
  })
  syncTimers()
}

async function verifyDestination(destination: TvCandidate): Promise<boolean> {
  if (isReplayCandidate(destination)) {
    // A replay has no table to re-check; it is valid while its save is listed.
    return replayStillListed(await fetchReplayCandidates(), destination.gameId)
  }
  const tables = await fetchTables()

  if (destination.isTournament && destination.tournamentId != null) {
    const view = await fetchTournamentView(destination.tournamentId)
    if (view != null) {
      if (view.watchingAllowed !== true) return false
      const directory = directoryTableFor(view, tables, destination.tournamentId)
      const candidates = tournamentCandidates({
        tournamentId: destination.tournamentId,
        roomId: roomId(),
        view,
        tables,
        directoryTable: directory,
      })
      return candidates.some(
        (candidate) =>
          candidate.tableId === destination.tableId &&
          candidate.gameId === destination.gameId &&
          candidate.watchable,
      )
    }
    // The bracket could not be refreshed: fall through to the table snapshot.
  }

  const table = tables.find((candidate) => candidate.tableId === destination.tableId)
  if (table == null) return false
  const result = candidateFromTable(table, roomId())
  return (
    result.ok &&
    result.candidate.gameId === destination.gameId &&
    result.candidate.watchable
  )
}

async function fireCountdown(): Promise<void> {
  countdownTimer = null
  countdownSignature = null
  if (!sessionOpen) return
  const tv = getTvSession()
  const pending = tv?.transition
  if (tv == null || pending == null) return
  if (pending.deadline > Date.now()) {
    // Timer fired against an older clock value; let the deadline elapse.
    syncCountdown()
    return
  }

  const generation = tv.generation
  const destination = pending.transition.candidate
  const reason = pending.transition.reason
  const fresh = await verifyDestination(destination)

  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.generation !== generation) return

  if (!fresh) {
    // Destination ended or lost permission: cancel, keep auto-advance armed
    // (this is not a viewer Stay), and rerun selection against fresh state.
    const wasAuto = latest.autoAdvance
    tvDispatch({ type: 'transition/cancel' })
    const afterCancel = getTvSession()
    if (wasAuto && afterCancel != null && afterCancel.current != null && !afterCancel.autoAdvance) {
      tvDispatch({ type: 'autoAdvance/set', enabled: true })
    }
    await rerunSelection(reason)
    return
  }

  tvDispatch({ type: 'transition/fire' })
  let after = getTvSession()
  if (after == null || after.current == null) return
  if (after.generation === generation) return
  if (tvCandidateKey(after.current) !== tvCandidateKey(destination)) return

  // Leaving a broad-fallback game (or waiting screen) for a strict candidate
  // consumes the one-shot authorization. `transition/fire` only carries that
  // for new-strict-game / primary-available; these reasons need the equivalent
  // explicit selection so the broad indicator cannot survive them.
  if (
    (reason === 'game-end' || reason === 'match-end' || reason === 'waiting-game') &&
    after.broad &&
    matchesCriteria(after.current, after.criteria)
  ) {
    tvDispatch({ type: 'candidate/watch', candidate: after.current, strictPool: true })
    after = getTvSession()
    if (after == null || after.current == null) return
  }

  await transportCurrent(after.current, after.generation, isTemporaryFor(after.current))
}

async function rerunSelection(reason: TvTransitionReason): Promise<void> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null) return
  const exclude = tv.current?.gameId ?? tv.held?.candidate.gameId ?? null

  if (tv.tournament != null) {
    await proposeTournamentSelection(tv.tournament, reason, exclude)
    return
  }

  if (tvChannelOf(tv) === 'replay') {
    const replayGeneration = tv.generation
    const replays = await fetchReplayCandidates()
    const latestReplay = getTvSession()
    if (!sessionOpen || latestReplay == null || latestReplay.generation !== replayGeneration) return
    const nextReplayCandidate = selectNextReplay(replays, latestReplay.criteria, exclude, failedReplayIds)
    if (nextReplayCandidate != null) {
      proposeTransition(nextReplayCandidate, reason, false)
      return
    }
    enterReplayWaiting('no-replays')
    return
  }

  const generation = tv.generation
  const tables = await fetchTables()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.generation !== generation) return

  const candidates = candidatesFromTables(tables)
  const selected = selectOpenGame(candidates, latest.criteria, rng, exclude)
  const currentKey = latest.current != null ? tvCandidateKey(latest.current) : null
  if (selected != null && (currentKey == null || tvCandidateKey(selected) !== currentKey)) {
    proposeTransition(selected, reason, latest.current != null && reason !== 'match-end')
    return
  }
  if (latest.broad && reason !== 'new-strict-game' && reason !== 'primary-available') {
    const broad = selectBroadOrdinary(candidates, latest, exclude)
    if (broad != null && (currentKey == null || tvCandidateKey(broad) !== currentKey)) {
      proposeTransition(broad, reason, latest.current != null && reason !== 'match-end')
      return
    }
  }
  if (reason === 'new-strict-game' || reason === 'primary-available') {
    // The strict/target destination vanished; stay where the viewer is rather
    // than re-proposing a broad game under a strict-consumption reason.
    return
  }
  if (reason === 'game-end' || reason === 'match-end' || reason === 'waiting-game') {
    const waitingReason = ordinaryWaitingReason(tables, latest.criteria)
    if (await offerFiller(latest, waitingReason)) return
    enterWaiting(waitingReason)
  }
}

/** Issues the watch for a candidate the reducer has already made current. */
async function transportCurrent(
  candidate: TvCandidate,
  generation: number,
  temporary: boolean,
): Promise<'ok' | 'failed' | 'stale'> {
  if (isReplayCandidate(candidate)) return transportReplayCurrent(candidate, generation)
  establishedGameId = null
  establishedReplayId = null
  // Anything already in gameEnd belongs to the game being left, not this one.
  gameEndBaseline = getState().gameEnd
  const outcome = await transport.transportWatchCandidate(candidate, generation)
  if (!sessionOpen) return 'stale'
  const tv = getTvSession()

  if (outcome.ok) {
    if (
      tv == null ||
      tv.generation !== generation ||
      tv.current == null ||
      tvCandidateKey(tv.current) !== tvCandidateKey(candidate)
    ) {
      // Evidence arrived but the session moved on before adoption. Stop only
      // the watcher this call issued; a newer switch owns its own.
      await transport.transportStopCandidateIfCurrent(candidate, generation)
      return 'stale'
    }
    establishedGameId = candidate.gameId
    temporaryGameKey = temporary ? tvCandidateKey(candidate) : null
    // The game may have ended while the watch evidence was still arriving.
    detectWatchedGameEnd(tv)
    syncTimers()
    return 'ok'
  }

  if (outcome.reason === 'stale') return 'stale'
  if (tv == null || tv.generation !== generation) return 'stale'
  failToWaiting()
  return 'failed'
}

/** The replay half of `transportCurrent`: evidence is a loaded REPLAY_GAME. */
async function transportReplayCurrent(
  candidate: TvCandidate,
  generation: number,
): Promise<'ok' | 'failed' | 'stale'> {
  establishedGameId = null
  establishedReplayId = null
  replayBoundaryHandledFor = null
  const outcome = await transport.transportReplayCandidate(candidate, generation)
  if (!sessionOpen) return 'stale'
  const tv = getTvSession()

  if (outcome.ok) {
    if (
      tv == null ||
      tv.generation !== generation ||
      tv.current == null ||
      tvCandidateKey(tv.current) !== tvCandidateKey(candidate)
    ) {
      await transport.transportStopReplayIfCurrent(candidate, generation)
      return 'stale'
    }
    establishedReplayId = candidate.gameId
    replayFailureStreak = 0
    // The very first frame may already be the last one.
    detectReplayEnd(tv)
    syncTimers()
    return 'ok'
  }

  if (outcome.reason === 'stale') return 'stale'
  if (tv == null || tv.generation !== generation) return 'stale'
  await failReplay(candidate)
  return 'failed'
}

/**
 * A save that will not load is skipped for the rest of the session, and the
 * channel tries the next one. After a few consecutive failures the channel
 * stops hopping and shows the honest unavailable state instead of walking the
 * whole corpus at ten seconds per save.
 */
async function failReplay(candidate: TvCandidate): Promise<void> {
  rememberFailedReplay(candidate.gameId)
  replayFailureStreak += 1
  establishedReplayId = null
  if (replayFailureStreak >= TV_REPLAY_FAILURE_BUDGET) {
    enterReplayWaiting('replay-unavailable')
    return
  }
  const tv = getTvSession()
  if (tv == null) return
  if (tvChannelOf(tv) === 'replay' || isReplayCandidate(tv.current)) {
    const candidates = await fetchReplayCandidates()
    const next = selectNextReplay(candidates, tv.criteria, candidate.gameId, failedReplayIds)
    if (next != null && next.gameId !== candidate.gameId) {
      await watchSelected(next, 'candidate/watch')
      return
    }
    if (tvChannelOf(tv) === 'replay') {
      enterReplayWaiting('no-replays')
      return
    }
  }
  failToWaiting()
}

async function watchSelected(
  candidate: TvCandidate,
  action: 'candidate/watch' | 'next' | 'previous',
  strictPool = false,
  temporary = false,
): Promise<boolean> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null) return false

  // Any explicit/automatic switch out of a match ends its continuity poll.
  continuation = null
  establishedGameId = null
  establishedReplayId = null
  temporaryGameKey = null
  if (action === 'candidate/watch') {
    tvDispatch({ type: 'candidate/watch', candidate, strictPool })
  } else if (action === 'next') {
    tvDispatch({ type: 'next', candidate, strictPool })
  } else {
    tvDispatch({ type: 'previous', candidate, strictPool })
  }

  const after = getTvSession()
  if (
    after == null ||
    after.current == null ||
    tvCandidateKey(after.current) !== tvCandidateKey(candidate)
  ) {
    return false
  }
  const result = await transportCurrent(candidate, after.generation, temporary)
  return result === 'ok'
}

/** A watch that never attached leaves no watcher and a clean waiting session. */
function failToWaiting(): void {
  const tv = getTvSession()
  if (tv == null) return
  if (tvChannelOf(tv) === 'replay') {
    enterReplayWaiting('replay-unavailable')
    return
  }
  const wasBroad = tv.broad
  const target = tv.tournament

  if (target != null) {
    tvDispatch({ type: 'channel/tournament', tournament: target })
    if (wasBroad) tvDispatch({ type: 'broad/authorize' })
    tvDispatch({ type: 'waiting/set', reason: tournamentWaitingReason(target) })
  } else {
    const reason = ordinaryWaitingReason(tablesSnapshot(), tv.criteria)
    tvDispatch({ type: 'channel/open' })
    if (wasBroad) tvDispatch({ type: 'broad/authorize' })
    tvDispatch({ type: 'waiting/set', reason })
  }
  syncTimers()
}

function enterWaiting(reason: TvWaitingReason): void {
  const tv = getTvSession()
  if (tv == null) return
  continuation = null
  const wasBroad = tv.broad
  tvDispatch({ type: 'channel/open' })
  if (wasBroad) tvDispatch({ type: 'broad/authorize' })
  tvDispatch({ type: 'waiting/set', reason })
  syncTimers()
}

function enterTournamentWaiting(reason: TvWaitingReason): void {
  const tv = getTvSession()
  if (tv == null || tv.tournament == null) return
  continuation = null
  const wasBroad = tv.broad
  tvDispatch({ type: 'channel/tournament', tournament: tv.tournament })
  if (wasBroad) tvDispatch({ type: 'broad/authorize' })
  tvDispatch({ type: 'waiting/set', reason })
  syncTimers()
}

async function advanceAfterGameEnd(ended: TvCandidate, matchOver: boolean): Promise<void> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null || !tv.autoAdvance) return
  const reason: TvTransitionReason = matchOver ? 'match-end' : 'game-end'

  if (tv.tournament != null) {
    await proposeTournamentSelection(tv.tournament, reason, ended.gameId)
    return
  }

  const generation = tv.generation
  const tables = await fetchTables()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.generation !== generation) return

  const candidates = candidatesFromTables(tables)
  const selected = selectOpenGame(candidates, latest.criteria, rng, ended.gameId)
  if (selected != null && selected.gameId !== ended.gameId) {
    proposeTransition(selected, reason, !matchOver)
    return
  }
  if (latest.broad) {
    const broad = selectBroadOrdinary(candidates, latest, ended.gameId)
    if (broad != null && broad.gameId !== ended.gameId) {
      proposeTransition(broad, reason, !matchOver)
      return
    }
  }
  const waitingReason = ordinaryWaitingReason(tables, latest.criteria)
  if (await offerFiller(latest, waitingReason)) return
  enterWaiting(waitingReason)
}

async function previousGame(): Promise<void> {
  const tv = requireSession()
  if (tv == null || tv.history.length === 0) return
  const generation = tv.generation
  const tables = await fetchTables()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.generation !== generation) return

  for (let index = latest.history.length - 1; index >= 0; index -= 1) {
    const entry = latest.history[index]
    if (isReplayCandidate(entry)) {
      // A saved replay is replayable forever: Previous is a reload, not a
      // liveness check.
      await watchSelected(entry, 'previous')
      return
    }
    const table = tables.find((candidate) => candidate.tableId === entry.tableId)
    if (table == null) continue
    const result = candidateFromTable(table, roomId())
    if (!result.ok) continue
    if (result.candidate.gameId !== entry.gameId) continue
    if (!result.candidate.watchable) continue
    await watchSelected(
      { ...result.candidate, tournamentId: entry.tournamentId ?? result.candidate.tournamentId },
      'previous',
      false,
      isTemporaryFor(result.candidate),
    )
    return
  }
}

// ── Public surface ──────────────────────────────────────────────────────────

/**
 * Enter TV Mode at the setup screen. Criteria persist between sessions.
 * Never starts discovery or a watcher before the viewer chooses a channel.
 */
export async function tvOpen(): Promise<TvOpenResult> {
  if (sessionOpen && getTvSession() != null) return 'opened'
  rememberCriteria()
  const username = getState().conn?.username ?? ''
  if (!claimTvLeadership(username)) return 'owned-elsewhere'

  resetTransientState()
  sessionOpen = true
  attachSubscriptions()
  tvDispatch(
    savedCriteria != null
      ? { type: 'open', criteria: savedCriteria, replayFiller: savedReplayFiller }
      : { type: 'open', replayFiller: savedReplayFiller },
  )
  syncTimers()
  return 'opened'
}

/**
 * Take the account's TV lease from another tab. The old controller must stop
 * its watcher and timers before this resolves true.
 */
export async function tvTakeover(): Promise<boolean> {
  rememberCriteria()
  const username = getState().conn?.username ?? ''
  // Tell the old tab first; its channel listener tears down immediately.
  broadcastTvLeadership('takeover')
  if (!claimTvLeadership(username, { force: true })) return false

  resetTransientState()
  void transport.transportStopAll()
  sessionOpen = true
  attachSubscriptions()
  tvDispatch(
    savedCriteria != null
      ? { type: 'open', criteria: savedCriteria, replayFiller: savedReplayFiller }
      : { type: 'open', replayFiller: savedReplayFiller },
  )
  syncTimers()
  return true
}

/** Leave TV Mode: stop the watcher, discovery poll and countdown timer. */
export function tvClose(): void {
  const wasOpen = sessionOpen
  rememberCriteria()
  sessionOpen = false
  teardown({ broadcast: wasOpen, release: true })
  tvDispatch({ type: 'close' })
}

/**
 * Return to the setup screen without leaving TV Mode (choose another
 * tournament, edit criteria, or switch channels). Stops the current watcher
 * and every timer first; criteria are preserved.
 */
export function tvShowSetup(): void {
  const tv = requireSession()
  if (tv == null) return
  savedCriteria = tv.criteria
  savedReplayFiller = replayFillerEnabled(tv)
  resetTransientState()
  void transport.transportStopAll()
  tvDispatch({ type: 'open', criteria: tv.criteria, replayFiller: savedReplayFiller })
  syncTimers()
}

/** Edit criteria without changing the current game; cancels pending transitions. */
export function tvSetCriteria(criteria: TvCriteria): void {
  const tv = requireSession()
  if (tv == null) return
  tvDispatch({ type: 'criteria/set', criteria })
  savedCriteria = criteria
  clearCountdownTimer()
  syncTimers()
}

/** Start the ordinary open-game channel from the current lobby snapshot. */
export function tvOpenGames(): void {
  const tv = requireSession()
  if (tv == null) return
  clearCountdownTimer()
  continuation = null
  tvDispatch({ type: 'channel/open' })

  const tables = tablesSnapshot()
  const candidates = candidatesFromTables(tables)
  const selected = selectOpenGame(candidates, tv.criteria, rng)
  if (selected != null) {
    // A manual channel choice watches immediately; no countdown.
    void watchSelected(selected, 'candidate/watch', false, false)
    return
  }
  const reason = ordinaryWaitingReason(tables, tv.criteria)
  if (reason === 'no-games') {
    // A manual channel choice with nothing to watch starts the filler now
    // rather than showing a blank screen; a missing corpus falls back below.
    void startFillerNow()
    return
  }
  tvDispatch({ type: 'waiting/set', reason })
  syncTimers()
}

/**
 * Start the saved-replay channel: the newest eligible save plays immediately;
 * an empty corpus shows the channel's honest waiting screen.
 */
export function tvOpenReplays(): void {
  const tv = requireSession()
  if (tv == null || !replayChannelSupported()) return
  clearCountdownTimer()
  continuation = null
  tvDispatch({ type: 'channel/replay' })
  void startReplayChannel()
}

async function startReplayChannel(): Promise<void> {
  const candidates = await fetchReplayCandidates()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || tvChannelOf(latest) !== 'replay') return
  if (latest.current != null || latest.transition != null) return
  const first = selectFirstReplay(candidates, latest.criteria, failedReplayIds)
  if (first != null) {
    await watchSelected(first, 'candidate/watch')
    return
  }
  tvDispatch({ type: 'waiting/set', reason: 'no-replays' })
  syncTimers()
}

/** The open channel's filler, started by an explicit channel choice. */
async function startFillerNow(): Promise<void> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null || tvChannelOf(tv) !== 'open') return
  if (!replayFillerEnabled(tv) || !replayChannelSupported()) {
    tvDispatch({ type: 'waiting/set', reason: 'no-games' })
    syncTimers()
    return
  }
  const candidates = await fetchReplayCandidates()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.current != null) return
  const first = selectFirstReplay(candidates, latest.criteria, failedReplayIds)
  if (first != null) {
    await watchSelected(first, 'candidate/watch')
    return
  }
  tvDispatch({ type: 'waiting/set', reason: 'no-games' })
  syncTimers()
}

/** Idle replay filler preference (persisted for this browser session). */
export function tvSetReplayFiller(enabled: boolean): void {
  const tv = requireSession()
  if (tv == null) return
  savedReplayFiller = enabled
  tvDispatch({ type: 'replayFiller/set', enabled })
  // Turning it off never yanks the replay already on screen; it only stops the
  // next idle period from starting one.
  syncTimers()
}

/** Pause/resume the current TV replay (the controller owns the tick). */
export function tvToggleReplayPlayback(): void {
  const tv = requireSession()
  if (tv == null || tv.current == null || !isReplayCandidate(tv.current)) return
  const replay = getState().replay
  if (replay == null || replay.gameId !== tv.current.gameId) return
  setReplayPlaying(!replay.playing)
  syncReplayTick()
}

/**
 * Seek the TV replay to an absolute saved-state index (the timeline scrubber).
 *
 * Same transport as the ordinary viewer's scrubber: the server answers with a
 * REPLAY_UPDATE and that frame repaints the board. Playback state is left
 * alone, so a seek while playing keeps the tick running from the new position
 * (and a seek back from the boundary clears the boundary notice through the
 * frame itself).
 */
export function tvSeekReplay(stateIndex: number): void {
  const tv = requireSession()
  if (tv == null || tv.kind !== 'watching' || tv.current == null || !isReplayCandidate(tv.current)) return
  if (getState().capabilities?.replayScrubber !== true) return
  const replay = getState().replay
  if (replay == null || replay.gameId !== tv.current.gameId) return
  if (!Number.isFinite(stateIndex) || replay.stateCount <= 0) return
  const last = replay.stateCount - 1
  const index = Math.min(Math.max(Math.trunc(stateIndex), 0), last)
  void cmds.replaySeek(tv.current.gameId, index)
}

/** Follow one tournament: a specific player, its leader, or random games. */
export function tvSelectTournament(
  tournamentId: string,
  name: string,
  follow: TvFollowKind,
  playerId?: string,
): void {
  const tv = requireSession()
  if (tv == null) return
  const target: TvTournamentTarget = {
    tournamentId,
    name,
    follow,
    playerId: follow === 'player' ? (playerId ?? null) : null,
  }
  // Leaving the current view ends any match-continuity poll; switching events
  // also clears the previous bracket so it cannot be a fallback view.
  continuation = null
  if (tv.tournament?.tournamentId !== tournamentId) {
    tvDispatch({ type: 'channel/open' })
  }
  tvDispatch({ type: 'channel/tournament', tournament: target })
  void runInitialTournamentSelection(target)
}

/** Explicitly authorize one broad-fallback period. */
export function tvLoosenCriteria(): void {
  const tv = requireSession()
  if (tv == null) return
  continuation = null
  tvDispatch({ type: 'broad/authorize' })

  if (tv.tournament != null) {
    void loosenTournament(tv.tournament)
    return
  }

  const candidates = filterBroad(candidatesFromTables(tablesSnapshot()))
  const selected = selectOpenGame(candidates, relaxedCriteria(tv.criteria), rng)
  if (selected != null) {
    void watchSelected(selected, 'candidate/watch', false, false)
    return
  }
  tvDispatch({ type: 'waiting/set', reason: 'no-games' })
  syncTimers()
}

async function loosenTournament(target: TvTournamentTarget): Promise<void> {
  const ctx = await loadTournamentContext(target)
  if (ctx == null) return
  const tv = getTvSession()
  if (
    !sessionOpen ||
    tv == null ||
    tv.generation !== ctx.generation ||
    tv.tournament?.tournamentId !== target.tournamentId
  ) {
    return
  }
  refreshLeaderTracking(ctx)
  const choice = chooseTournamentCandidate(ctx, tv, null)
  if (choice.candidate != null) {
    await watchSelected(
      choice.candidate,
      'candidate/watch',
      tv.broad && !choice.fromBroad,
      !choice.primary && target.follow !== 'random',
    )
    return
  }
  tvDispatch({ type: 'waiting/set', reason: choice.waiting })
  syncTimers()
}

/** Manual Next inside the replay channel/filler. */
async function nextReplay(excludeGameId: string | null): Promise<void> {
  const tv = getTvSession()
  if (!sessionOpen || tv == null) return
  const generation = tv.generation
  const candidates = await fetchReplayCandidates()
  const latest = getTvSession()
  if (!sessionOpen || latest == null || latest.generation !== generation) return
  const next = selectNextReplay(candidates, latest.criteria, excludeGameId, failedReplayIds)
  if (next != null) {
    await watchSelected(next, 'next')
    return
  }
  if (tvChannelOf(latest) === 'replay') {
    enterReplayWaiting('no-replays')
    return
  }
  const reason = ordinaryWaitingReason(tablesSnapshot(), latest.criteria)
  if (await offerFiller(latest, reason)) return
  enterWaiting(reason)
}

/** Manually leave the current game/result screen and select another game. */
export function tvNext(): void {
  const tv = requireSession()
  if (tv == null) return
  clearCountdownTimer()
  continuation = null
  const exclude = tv.current?.gameId ?? tv.held?.candidate.gameId ?? null

  if (tvChannelOf(tv) === 'replay') {
    void nextReplay(exclude)
    return
  }

  if (tv.tournament != null) {
    void nextTournament(tv.tournament, exclude)
    return
  }

  const tables = tablesSnapshot()
  const candidates = candidatesFromTables(tables)
  const selected = selectOpenGame(candidates, tv.criteria, rng, exclude)
  const currentKey = tv.current != null ? tvCandidateKey(tv.current) : null
  if (selected != null && (currentKey == null || tvCandidateKey(selected) !== currentKey)) {
    // strictPool: returning from broad to a strict game consumes the
    // one-shot broad authorization.
    void watchSelected(selected, 'next', tv.broad, false)
    return
  }
  if (tv.broad) {
    const broad = selectBroadOrdinary(candidates, tv, exclude)
    if (broad != null && (currentKey == null || tvCandidateKey(broad) !== currentKey)) {
      void watchSelected(broad, 'next', false, false)
      return
    }
  }
  if (isReplayCandidate(tv.current) || isReplayCandidate(tv.held?.candidate)) {
    void nextReplay(exclude)
    return
  }
  enterWaiting(ordinaryWaitingReason(tables, tv.criteria))
}

/** Return to the previous still-running game in this session's history. */
export function tvPrevious(): void {
  void previousGame()
}

/** Per-current-game auto-advance toggle. */
export function tvSetAutoAdvance(enabled: boolean): void {
  const tv = requireSession()
  if (tv == null) return
  tvDispatch({ type: 'autoAdvance/set', enabled })
  if (!enabled) {
    clearCountdownTimer()
  } else if (tv.kind === 'held' && tv.held != null) {
    // Re-arming auto-advance on a held result runs the selection policy now;
    // the reducer itself never advances retroactively.
    if (isReplayCandidate(tv.held.candidate)) {
      void advanceAfterReplayEnd(tv.held.candidate)
    } else {
      void advanceAfterGameEnd(tv.held.candidate, tv.held.matchOver)
    }
  }
  syncTimers()
}

/** One-match override: stay at this table through the rest of the match. */
export function tvKeepWatching(): void {
  const tv = requireSession()
  if (tv == null || tv.current == null) return
  // A saved replay has no match to stay through.
  if (isReplayCandidate(tv.current)) return
  tvDispatch({ type: 'keepWatching' })
  clearCountdownTimer()
  syncTimers()
}

/** Execute the pending countdown immediately. */
export function tvSwitchNow(): void {
  const tv = requireSession()
  const pending = tv?.transition
  if (tv == null || pending == null) return
  const candidate = pending.transition.candidate
  const strictPool =
    pending.transition.reason === 'new-strict-game' ||
    pending.transition.reason === 'primary-available'
  clearCountdownTimer()
  // The reducer's fire action only acts at the deadline; Switch now is the
  // same transition taken immediately: cancel the countdown, then select.
  tvDispatch({ type: 'transition/cancel' })
  void watchSelected(candidate, 'candidate/watch', strictPool, isTemporaryFor(candidate))
}

/** Cancel the pending countdown (Stay). */
export function tvCancelTransition(): void {
  const tv = requireSession()
  if (tv == null) return
  if (tv.transition != null) tvDispatch({ type: 'transition/cancel' })
  clearCountdownTimer()
  syncTimers()
}

/** Switch the followed tournament to another player/leader/random. */
export function tvChooseFollow(follow: TvFollowKind, playerId?: string): void {
  const tv = requireSession()
  const target = tv?.tournament
  if (tv == null || target == null) return
  const next: TvTournamentTarget = {
    ...target,
    follow,
    playerId: follow === 'player' ? (playerId ?? null) : null,
  }
  continuation = null
  tvDispatch({ type: 'tournament/choose', tournament: next })
  void runInitialTournamentSelection(next)
}

/** Refresh the followed tournament's bracket/standings immediately. */
export function tvRefreshTournament(): void {
  void refreshTournamentNow()
}

/** Test seam: deterministic selection without touching production RNG. */
export function __setTvControllerRngForTests(next: () => number): void {
  rng = next
}

/** Test seam: true while this tab believes it owns an open TV session. */
export function __isTvControllerOpenForTests(): boolean {
  return sessionOpen
}
