/**
 * TV spectator transport adapter.
 *
 * One watch at a time per browser tab. A switch is a sequence, not one RPC:
 *
 * 1. stop the previous watcher (`stopWatching(prevGameId)`), bounded and
 *    error-tolerant because cleanup of an already-dead watch is expected;
 * 2. issue the new table watch (`watchTable` or `watchTournamentTable`);
 * 3. wait for store evidence that the watcher actually attached:
 *    `phase === 'spectating_pending' | 'game'` with the candidate's game id.
 *
 * `res.ok` alone is not proof (tournament `watchTournamentTable` returns true
 * after queueing the RPC). A timeout or rejection stops the candidate watch so
 * the controller can report failure without leaving an orphan watcher.
 *
 * Generation discipline: the controller passes the session generation captured
 * when the new current game was established. After every await this module
 * aborts if TV closed or the generation moved, stopping only the watch *this*
 * call issued so a newer switch is never torn down by an older one.
 */
import * as cmds from '../../net/commands'
import { getState } from '../../state/state'
import { getTvSession } from '../../state/tvSession'
import type { TvCandidate } from './contract'

/** Cleanup of the previous watcher may not stall the switch. */
export const TV_STOP_TIMEOUT_MS = 2_000
/** How long a watch request may take to produce store evidence. */
export const TV_WATCH_EVIDENCE_TIMEOUT_MS = 10_000
/** How long a replay load may take to produce its REPLAY_GAME evidence. */
export const TV_REPLAY_EVIDENCE_TIMEOUT_MS = 10_000
/** Evidence polling cadence inside the bounded wait. */
export const TV_WATCH_EVIDENCE_POLL_MS = 50

export type TvWatchFailure = 'rejected' | 'timeout' | 'stale'

export type TvWatchOutcome =
  | { ok: true }
  | { ok: false; reason: TvWatchFailure; detail?: string }

interface IssuedWatch {
  gameId: string
  ticket: number
  generation: number
}

let ticketSeq = 0
let issued: IssuedWatch | null = null
/** The replay this tab loaded through the TV controller. */
let issuedReplay: IssuedWatch | null = null
/** Serializes cleanup stops so a new watch never races a pending stop RPC. */
let pendingStop: Promise<void> | null = null
let pendingReplayStop: Promise<void> | null = null

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** Resolves within `ms` regardless of the underlying promise's fate. */
function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    const done = (): void => {
      clearTimeout(timer)
      resolve()
    }
    promise.then(done, done)
  })
}

/** Stops one watcher; failures/timeouts are tolerated for cleanup only. */
async function stopBounded(gameId: string): Promise<void> {
  try {
    await settleWithin(Promise.resolve(cmds.stopWatching(gameId)), TV_STOP_TIMEOUT_MS)
  } catch {
    // Cleanup errors never fail a switch.
  }
}

/** Queues a cleanup stop behind any stop already in flight. */
function queueStop(gameId: string): Promise<void> {
  const run = (pendingStop ?? Promise.resolve()).then(() => stopBounded(gameId))
  pendingStop = run
  void run.then(() => {
    if (pendingStop === run) pendingStop = null
  })
  return run
}

/** Stops one replay session; cleanup errors/timeouts are tolerated. */
async function stopReplayBounded(gameId: string): Promise<void> {
  try {
    await settleWithin(Promise.resolve(cmds.stopReplay(gameId)), TV_STOP_TIMEOUT_MS)
  } catch {
    // Cleanup errors never fail a switch.
  }
}

/** Queues a replay stop behind any replay stop already in flight. */
function queueReplayStop(gameId: string): Promise<void> {
  const run = (pendingReplayStop ?? Promise.resolve()).then(() => stopReplayBounded(gameId))
  pendingReplayStop = run
  void run.then(() => {
    if (pendingReplayStop === run) pendingReplayStop = null
  })
  return run
}

/**
 * A live watch and a replay session are mutually exclusive in the proxy
 * (`replayGame` is refused while a game is being watched). Every switch
 * therefore stops the OTHER transport first, and this is the single place
 * that does it for the replay side.
 */
async function stopReplayBeforeSwitch(nextGameId: string | null): Promise<void> {
  const previous = issuedReplay
  issuedReplay = null
  const ids = new Set<string>()
  if (previous != null && previous.gameId !== nextGameId) ids.add(previous.gameId)
  // A replay opened outside TV (the ordinary viewer) still occupies this
  // session; TV takes the screen over, so it is stopped too.
  const loaded = getState().replay
  if (loaded != null && loaded.gameId !== nextGameId) ids.add(loaded.gameId)
  for (const gameId of ids) {
    await queueReplayStop(gameId)
    // The proxy answers `stopReplay` before its STOPPED callback reaches the
    // store; waiting here keeps a late REPLAY_UPDATE from painting over the
    // watch/load that replaces it.
    await waitForReplayCleared(gameId)
  }
  if (pendingReplayStop != null) await pendingReplayStop
}

function sessionAborted(generation: number): boolean {
  const tv = getTvSession()
  return tv == null || tv.generation !== generation
}

/**
 * Stops every watcher this tab currently owns. Invalidates pending watch
 * sequences so their late callbacks cannot tear down a newer watch.
 */
export async function transportStopWatching(): Promise<void> {
  ticketSeq += 1
  const previous = issued
  issued = null
  if (previous != null) await queueStop(previous.gameId)
}

/** Stops the replay session this tab loaded (TV-owned or a manual viewer). */
export async function transportStopReplay(): Promise<void> {
  ticketSeq += 1
  await stopReplayBeforeSwitch(null)
}

/** Stops both transports; used when leaving TV Mode or losing the lease. */
export async function transportStopAll(): Promise<void> {
  ticketSeq += 1
  const previousWatch = issued
  issued = null
  if (previousWatch != null) await queueStop(previousWatch.gameId)
  await stopReplayBeforeSwitch(null)
}

/**
 * Waits (bounded) for `stopped replay` to clear the client slice, so a late
 * REPLAY_UPDATE cannot paint over the watch/replay that replaced it.
 */
async function waitForReplayCleared(gameId: string): Promise<void> {
  const deadline = Date.now() + TV_STOP_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (getState().replay?.gameId !== gameId) return
    await delay(TV_WATCH_EVIDENCE_POLL_MS)
  }
}

/** True while this tab has an issued (possibly not yet confirmed) replay. */
export function transportHasReplay(): boolean {
  return issuedReplay != null
}

/**
 * Stops the watcher only when it is still this candidate from this session
 * generation. Used when store evidence arrived but the session moved on
 * before the controller could adopt it; a newer watch is never touched.
 */
export async function transportStopCandidateIfCurrent(
  candidate: TvCandidate,
  generation: number,
): Promise<void> {
  const current = issued
  if (
    current == null ||
    current.gameId !== candidate.gameId ||
    current.generation !== generation
  ) {
    return
  }
  ticketSeq += 1
  issued = null
  await queueStop(candidate.gameId)
}

/**
 * Watches `candidate`, replacing any previous watcher. `generation` is the TV
 * session generation that must still be current when the watcher attaches.
 */
export async function transportWatchCandidate(
  candidate: TvCandidate,
  generation: number,
): Promise<TvWatchOutcome> {
  const ticket = ++ticketSeq
  const previous = issued
  issued = null

  // A live watch cannot coexist with a loaded replay (the proxy refuses the
  // replay load while watching; stopping it first also prevents its frames
  // from painting over the watch that replaces it).
  await stopReplayBeforeSwitch(null)

  // One watch at a time: the old watcher is stopped before the new request,
  // and a stop still in flight (e.g. tvShowSetup followed by a fast pick) is
  // awaited so the server cannot process the new watch before the old stop.
  if (previous != null) {
    await queueStop(previous.gameId)
  } else if (pendingStop != null) {
    await pendingStop
  }

  if (ticket !== ticketSeq || sessionAborted(generation)) return { ok: false, reason: 'stale' }

  let commandFailed = false
  let commandSettled = false
  let responseOk: boolean | null = null

  // Register the candidate as issued immediately: a newer switch can stop it
  // even while this call is still waiting for evidence.
  issued = { gameId: candidate.gameId, ticket, generation }

  let watchPromise: Promise<unknown>
  try {
    watchPromise = Promise.resolve(
      candidate.isTournament
        ? cmds.watchTournamentTable(candidate.tableId)
        : cmds.watchTable(candidate.tableId),
    )
  } catch {
    if (ticket === ticketSeq) {
      issued = null
      await stopBounded(candidate.gameId)
    }
    return { ok: false, reason: 'rejected' }
  }
  watchPromise.then(
    (res) => {
      commandSettled = true
      responseOk = res != null && (res as { ok?: boolean }).ok === true
    },
    () => {
      commandSettled = true
      commandFailed = true
    },
  )

  // Let an immediately rejected/resolved command settle before the first
  // evidence poll, so a refusal reports without a needless 50 ms wait.
  await Promise.resolve()
  await Promise.resolve()

  const deadline = Date.now() + TV_WATCH_EVIDENCE_TIMEOUT_MS

  while (Date.now() < deadline) {
    // Abort before observing evidence: a closed/superseded session must never
    // adopt this watcher.
    if (ticket !== ticketSeq || sessionAborted(generation)) {
      if (ticket === ticketSeq) {
        issued = null
        await stopBounded(candidate.gameId)
      }
      return { ok: false, reason: 'stale' }
    }

    const state = getState()
    if (
      (state.phase === 'spectating_pending' || state.phase === 'game') &&
      state.gameId === candidate.gameId
    ) {
      return { ok: true }
    }

    // A rejected request can never produce evidence; stop waiting early.
    if (commandSettled && (commandFailed || responseOk === false)) {
      if (ticket === ticketSeq) {
        issued = null
        await stopBounded(candidate.gameId)
      }
      return { ok: false, reason: 'rejected' }
    }

    await delay(TV_WATCH_EVIDENCE_POLL_MS)
  }

  // Timeout: a session that moved or closed while the deadline passed owns its
  // own cleanup; otherwise stop the candidate so no orphan watcher remains.
  if (ticket !== ticketSeq || sessionAborted(generation)) {
    if (ticket === ticketSeq) {
      issued = null
      await stopBounded(candidate.gameId)
    }
    return { ok: false, reason: 'stale' }
  }
  if (ticket === ticketSeq) {
    issued = null
    await stopBounded(candidate.gameId)
  }
  return { ok: false, reason: 'timeout' }
}

/**
 * Loads a saved replay and waits for the server's `REPLAY_GAME` callback as
 * proof the session exists (`replayGame`'s ack alone does not open a viewer).
 *
 * Sequencing is the mirror of `transportWatchCandidate`: the live watch is
 * stopped first because the proxy refuses `replayGame` while a game is active,
 * and any replay already loaded here is stopped so the first frame is a fresh
 * load. Cleanup stops are bounded; the evidence wait is generation-guarded so a
 * newer switch can never be torn down by this call's late callbacks.
 */
export async function transportReplayCandidate(
  candidate: TvCandidate,
  generation: number,
): Promise<TvWatchOutcome> {
  const ticket = ++ticketSeq
  const previousWatch = issued
  issued = null
  issuedReplay = null

  if (previousWatch != null) {
    await queueStop(previousWatch.gameId)
  } else if (pendingStop != null) {
    await pendingStop
  }
  await stopReplayBeforeSwitch(null)

  if (ticket !== ticketSeq || sessionAborted(generation)) return { ok: false, reason: 'stale' }

  issuedReplay = { gameId: candidate.gameId, ticket, generation }

  let commandFailed = false
  let commandSettled = false
  let responseOk: boolean | null = null
  let detail: string | undefined

  let loadPromise: Promise<unknown>
  try {
    loadPromise = Promise.resolve(cmds.replayGame(candidate.gameId))
  } catch {
    if (ticket === ticketSeq) issuedReplay = null
    return { ok: false, reason: 'rejected' }
  }
  loadPromise.then(
    (res) => {
      commandSettled = true
      const answer = res as { ok?: boolean; error?: string | null } | null | undefined
      responseOk = answer != null && answer.ok === true
      detail = typeof answer?.error === 'string' ? answer.error : undefined
    },
    () => {
      commandSettled = true
      commandFailed = true
    },
  )

  await Promise.resolve()
  await Promise.resolve()

  const deadline = Date.now() + TV_REPLAY_EVIDENCE_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (ticket !== ticketSeq || sessionAborted(generation)) {
      if (ticket === ticketSeq) {
        issuedReplay = null
        await stopReplayBounded(candidate.gameId)
      }
      return { ok: false, reason: 'stale' }
    }

    const state = getState()
    if (state.replay?.gameId === candidate.gameId) return { ok: true }

    if (commandSettled && (commandFailed || responseOk === false)) {
      if (ticket === ticketSeq) issuedReplay = null
      return { ok: false, reason: 'rejected', detail }
    }

    await delay(TV_WATCH_EVIDENCE_POLL_MS)
  }

  if (ticket !== ticketSeq || sessionAborted(generation)) {
    if (ticket === ticketSeq) {
      issuedReplay = null
      await stopReplayBounded(candidate.gameId)
    }
    return { ok: false, reason: 'stale' }
  }
  if (ticket === ticketSeq) {
    issuedReplay = null
    await stopReplayBounded(candidate.gameId)
  }
  return { ok: false, reason: 'timeout' }
}

/**
 * Stops the replay only when it is still this candidate from this session
 * generation (the replay twin of `transportStopCandidateIfCurrent`).
 */
export async function transportStopReplayIfCurrent(
  candidate: TvCandidate,
  generation: number,
): Promise<void> {
  const current = issuedReplay
  if (
    current == null ||
    current.gameId !== candidate.gameId ||
    current.generation !== generation
  ) {
    return
  }
  ticketSeq += 1
  issuedReplay = null
  await queueReplayStop(candidate.gameId)
}
