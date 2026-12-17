/**
 * TV Mode session state machine.
 *
 * `reduceTv` is pure: it reads no clock, touches no I/O and never mutates its
 * input. The controller and the UI dispatch every session change through
 * `tvDispatch`, which stamps the action with `Date.now()` and writes the next
 * session into the global store.
 *
 * Generation discipline: every action that starts a watch, creates a pending
 * transition or discards one bumps `generation`. A countdown stores the
 * generation it was created under and only fires while that value is still the
 * session's, so a stale timer can never advance a newer game.
 */
import type { TournamentView } from '../net/types'
import type {
  TvCandidate,
  TvCriteria,
  TvSession,
  TvTournamentTarget,
  TvTransition,
  TvWaitingReason,
} from '../lobby/tv/contract'
import {
  TV_COUNTDOWN_MS,
  emptyTvSession,
  tvCandidateKey,
  tvMatchKey,
} from '../lobby/tv/contract'
import { getState, setState } from './state'

/** History stays small; Previous only ever needs the games left this session. */
const TV_HISTORY_LIMIT = 10
/** Bounded so a long waiting spell cannot grow the suppression list forever. */
const TV_SUPPRESSION_LIMIT = 16

/** Every action the controller and the UI may dispatch into a TV session. */
export type TvAction =
  | {
      /** Enter TV Mode at the setup screen; criteria carry over between sessions. */
      type: 'open'
      criteria?: TvCriteria
      tournament?: TvTournamentTarget | null
      /** Viewer's idle-filler preference, carried over between sessions. */
      replayFiller?: boolean
    }
  /** Leave TV Mode. Handled by `tvDispatch`, which clears the slice. */
  | { type: 'close' }
  /** Edit filters without touching the current game. */
  | { type: 'criteria/set'; criteria: TvCriteria }
  /** Ordinary open-game channel: start automatic selection from live tables. */
  | { type: 'channel/open' }
  /** Follow an event (specific player, leader or random games). */
  | { type: 'channel/tournament'; tournament: TvTournamentTarget }
  /** Saved-replay channel: play the proxy's recorded games. */
  | { type: 'channel/replay' }
  /** Open-channel idle filler on/off. */
  | { type: 'replayFiller/set'; enabled: boolean }
  /** Watch a game — manual selection or the controller's automatic pick. */
  | {
      type: 'candidate/watch'
      candidate: TvCandidate
      /** The controller picked this from the restored strict pool. */
      strictPool?: boolean
    }
  /** Offer an automatic transition; ignored unless the policy allows it. */
  | { type: 'transition/propose'; transition: TvTransition }
  /** Cancel/Stay on the countdown. */
  | { type: 'transition/cancel' }
  /** Switch now, or the countdown expiring. */
  | { type: 'transition/fire' }
  /** Per-current-game auto-advance toggle. */
  | { type: 'autoAdvance/set'; enabled: boolean }
  /** The watched game ended; `matchOver` distinguishes game from match end. */
  | { type: 'game/ended'; matchOver: boolean }
  /** The current saved replay reached its last frame. */
  | { type: 'replay/ended' }
  /** Manual Next; null means selection found nothing to watch. */
  | { type: 'next'; candidate: TvCandidate | null; strictPool?: boolean }
  /** Return to a still-running game from the session history. */
  | { type: 'previous'; candidate: TvCandidate; strictPool?: boolean }
  /** One-match override. */
  | { type: 'keepWatching' }
  /** Latest bracket/standings snapshot for the followed event. */
  | { type: 'tournament/view'; view: TournamentView }
  /** Choose another player / the leader / random games in the same event. */
  | { type: 'tournament/choose'; tournament: TvTournamentTarget }
  /** Waiting-screen reason; only meaningful while no game is watched. */
  | { type: 'waiting/set'; reason: TvWaitingReason }
  /** Explicit "Loosen criteria temporarily" authorization. */
  | { type: 'broad/authorize' }

/** Keep the history bounded and free of the game that is already on screen. */
function pushHistory(history: TvCandidate[], candidate: TvCandidate | null): TvCandidate[] {
  if (candidate == null) return history
  const key = tvCandidateKey(candidate)
  if (history.some((c) => tvCandidateKey(c) === key)) return history
  return [...history, candidate].slice(-TV_HISTORY_LIMIT)
}

/** Previous consumes the entry it returns to, so going back twice cannot loop. */
function dropFromHistory(history: TvCandidate[], candidate: TvCandidate): TvCandidate[] {
  const key = tvCandidateKey(candidate)
  return history.filter((c) => tvCandidateKey(c) !== key)
}

function suppressTarget(list: string[], key: string): string[] {
  if (list.includes(key)) return list
  return [...list, key].slice(-TV_SUPPRESSION_LIMIT)
}

/**
 * A candidate is watchable only while its table still permits spectators
 *. The reducer is the last gate before the controller issues a
 * watch request, so a destination that lost permission mid-countdown must be
 * cancelled rather than watched.
 */
function isWatchable(candidate: TvCandidate): boolean {
  return candidate.watchable
}

interface WatchOptions {
  /** True when the viewer leaves the current game (Next); false for Previous. */
  pushHistory: boolean
  /** The candidate came from the restored strict pool and consumes broad. */
  strictPool?: boolean
}

/**
 * Apply a switch to `candidate`: the single place that establishes a watching
 * session, so manual, automatic and countdown-driven switches cannot drift.
 */
function watchCandidate(session: TvSession, candidate: TvCandidate, opts: WatchOptions): TvSession {
  // Re-watching the game already on screen is not leaving it: it must not add a
  // history entry for itself.
  const leaving = session.current != null && tvCandidateKey(session.current) !== tvCandidateKey(candidate)
    ? session.current
    : null
  const history = opts.pushHistory
    ? pushHistory(session.history, leaving)
    : dropFromHistory(session.history, candidate)
  const sameMatch = session.keepWatchingMatchId != null
    && session.keepWatchingMatchId === tvMatchKey(candidate)
  return {
    ...session,
    kind: 'watching',
    current: candidate,
    history,
    held: null,
    waiting: null,
    transition: null,
    // Every newly selected game starts with auto-advance ON.
    autoAdvance: true,
    generation: session.generation + 1,
    eliminated: null,
    broad: opts.strictPool === true ? false : session.broad,
    suppressedWaitingTargets: [],
    keepWatchingMatchId: sameMatch ? session.keepWatchingMatchId : null,
  }
}

/** A tournament that is over: no automatic advancement, show final standings. */
function tournamentEnded(view: TournamentView): boolean {
  if (view.endTime != null && view.endTime > 0) return true
  return /^(finished|ended|complete|completed|closed)$/i.test(view.tournamentState.trim())
}

/** The followed player, when this view marks them eliminated. */
function eliminatedFollowTarget(
  session: TvSession,
  view: TournamentView,
): { playerId: string; playerName: string } | null {
  const target = session.tournament
  if (target == null || target.follow !== 'player' || target.playerId == null) return null
  const player = view.players.find((p) => p.playerId === target.playerId)
  if (player == null || player.eliminated !== true) return null
  return { playerId: target.playerId, playerName: player.name }
}

/**
 * Pure reducer. `now` is the countdown clock supplied by the caller (a fake one
 * in tests), never read from the environment here.
 */
export function reduceTv(session: TvSession, action: TvAction, now: number): TvSession {
  switch (action.type) {
    case 'open':
      return {
        ...emptyTvSession,
        // Criteria are the viewer's saved preference, not session state: keep
        // them when a session is reopened, fall back to the defaults otherwise.
        criteria: action.criteria ?? session.criteria,
        replayFiller: action.replayFiller ?? session.replayFiller ?? true,
        tournament: action.tournament ?? null,
        generation: session.generation + 1,
      }

    case 'close':
      // The store bridge clears the slice; a direct caller gets a neutral setup
      // session so a closed session can never keep a watcher or timer alive.
      return { ...emptyTvSession, criteria: session.criteria, generation: session.generation + 1 }

    case 'criteria/set': {
      // Changing filters must not silently change the current game or the
      // auto-advance state; it does cancel a pending transition and it cancels
      // the broad authorization, which is scoped to the old criteria.
      const kind = session.kind === 'countdown'
        ? (session.current != null ? 'watching' : 'waiting')
        : session.kind
      return {
        ...session,
        criteria: action.criteria,
        transition: null,
        broad: false,
        suppressedWaitingTargets: [],
        kind,
        generation: session.generation + 1,
      }
    }

    case 'channel/open':
      return {
        ...session,
        kind: 'waiting',
        channel: 'open',
        waiting: 'waiting-for-game',
        current: null,
        held: null,
        tournament: null,
        tournamentView: null,
        eliminated: null,
        keepWatchingMatchId: null,
        broad: false,
        transition: null,
        suppressedWaitingTargets: [],
        generation: session.generation + 1,
      }

    case 'channel/tournament':
      return {
        ...session,
        kind: 'waiting',
        channel: 'tournament',
        waiting: 'primary-unavailable',
        tournament: action.tournament,
        current: null,
        held: null,
        eliminated: null,
        keepWatchingMatchId: null,
        broad: false,
        transition: null,
        suppressedWaitingTargets: [],
        // The bracket stays on screen while the event has no game to show.
        tournamentView: session.tournamentView,
        generation: session.generation + 1,
      }

    case 'channel/replay':
      return {
        ...session,
        kind: 'waiting',
        channel: 'replay',
        waiting: 'no-replays',
        current: null,
        held: null,
        tournament: null,
        tournamentView: null,
        eliminated: null,
        keepWatchingMatchId: null,
        broad: false,
        transition: null,
        suppressedWaitingTargets: [],
        generation: session.generation + 1,
      }

    case 'replayFiller/set':
      // A preference, not a lifecycle event: nothing is cancelled here. The
      // controller stops or starts filler on the next selection pass.
      return { ...session, replayFiller: action.enabled }

    case 'candidate/watch':
      return watchCandidate(session, action.candidate, {
        pushHistory: true,
        strictPool: action.strictPool === true,
      })

    case 'transition/propose': {
      const proposed = action.transition
      const target = tvCandidateKey(proposed.candidate)
      // Terminal prompts stop automatic advancement: an eliminated player or a
      // finished event needs the viewer's explicit choice.
      if (session.kind === 'setup' || session.kind === 'eliminated' || session.kind === 'tournament-complete') {
        return session
      }
      // Auto-advance OFF blocks every automatic departure from a current game.
      // A waiting screen has no game to stay on, so it may still count down to
      // the first eligible game.
      if (session.current != null && !session.autoAdvance) return session
      // Keep watching holds the viewer at this table through the rest of the
      // match, target-priority interruptions included.
      if (session.current != null && session.keepWatchingMatchId === tvMatchKey(session.current)) return session
      // One pending transition at a time; a repeat of the same destination is a
      // duplicate event (GAME_OVER + END_GAME_INFO) and must be idempotent.
      if (session.transition != null && tvCandidateKey(session.transition.transition.candidate) === target) {
        return session
      }
      // Switching to the game already on screen is not a transition.
      if (session.current != null && tvCandidateKey(session.current) === target) return session
      // A destination the viewer already cancelled on the waiting screen stays
      // suppressed until an explicit selection action.
      if (session.suppressedWaitingTargets.includes(target)) return session
      // Never count down to a destination that cannot be watched.
      if (!isWatchable(proposed.candidate)) return session

      const generation = session.generation + 1
      return {
        ...session,
        kind: 'countdown',
        transition: { transition: proposed, deadline: now + TV_COUNTDOWN_MS, generation },
        generation,
      }
    }

    case 'transition/cancel': {
      const pending = session.transition
      if (pending == null) return session
      const generation = session.generation + 1
      if (session.current != null) {
        // Cancelling on a current game turns auto-advance OFF. A held result
        // payload survives, so the viewer keeps the result screen they were on.
        return { ...session, transition: null, autoAdvance: false, kind: 'watching', generation }
      }
      // Cancelling on a waiting screen leaves the viewer waiting and suppresses
      // that destination until an explicit manual action or new selection.
      return {
        ...session,
        transition: null,
        kind: 'waiting',
        waiting: session.waiting ?? 'waiting-for-game',
        suppressedWaitingTargets: suppressTarget(
          session.suppressedWaitingTargets,
          tvCandidateKey(pending.transition.candidate),
        ),
        generation,
      }
    }

    case 'transition/fire': {
      const pending = session.transition
      if (pending == null) return session
      // Only the countdown created for this generation may act, and only once
      // its five seconds have elapsed.
      if (pending.generation !== session.generation) return session
      if (pending.deadline > now) return session
      const candidate = pending.transition.candidate
      if (!isWatchable(candidate)) {
        // The destination ended or lost spectating permission while counting
        // down: cancel and let the controller rerun selection.
        return {
          ...session,
          transition: null,
          kind: session.current != null ? 'watching' : 'waiting',
          waiting: session.current != null ? session.waiting : (session.waiting ?? 'waiting-for-game'),
          generation: session.generation + 1,
        }
      }
      // A return to strict criteria consumes the one-shot broad authorization;
      // game/match-end and leader-change advances leave it untouched.
      const consumesBroad =
        pending.transition.reason === 'new-strict-game'
        || pending.transition.reason === 'primary-available'
      return watchCandidate(session, candidate, { pushHistory: true, strictPool: consumesBroad })
    }

    case 'autoAdvance/set': {
      if (action.enabled) {
        // Turning it back on never retroactively advances: nothing is proposed
        // here, the policy runs on the next discovery pass.
        return { ...session, autoAdvance: true }
      }
      const pending = session.transition
      if (pending == null) return { ...session, autoAdvance: false }
      const generation = session.generation + 1
      if (session.current != null) {
        return { ...session, autoAdvance: false, transition: null, kind: 'watching', generation }
      }
      // Off on a waiting screen: cancel and do not re-propose the same game.
      return {
        ...session,
        autoAdvance: false,
        transition: null,
        kind: 'waiting',
        waiting: session.waiting ?? 'waiting-for-game',
        suppressedWaitingTargets: suppressTarget(
          session.suppressedWaitingTargets,
          tvCandidateKey(pending.transition.candidate),
        ),
        generation,
      }
    }

    case 'game/ended': {
      const current = session.current
      if (current == null || current.source === 'replay') return session
      const generation = session.generation + 1
      const keepMatch = session.keepWatchingMatchId
      const overrideActive = keepMatch != null && keepMatch === tvMatchKey(current)

      if (overrideActive && !action.matchOver) {
        // Keep watching: no result screen and no departure until the match ends.
        return { ...session, kind: 'watching', held: null, transition: null, generation }
      }
      if (!action.matchOver && session.criteria.watchUnit === 'match') {
        // Match mode stays at the table through sideboarding and the next game;
        // only the match end triggers ordinary TV selection.
        return {
          ...session,
          kind: 'watching',
          held: null,
          transition: null,
          keepWatchingMatchId: null,
          generation,
        }
      }
      return {
        ...session,
        kind: 'held',
        // The result screen has no timer: it is held whether or not the
        // controller later proposes a countdown on top of it.
        held: { candidate: current, matchOver: action.matchOver },
        transition: null,
        // Keep watching is a one-match override: the match end consumes it, and
        // an override pinned to another match is stale here.
        keepWatchingMatchId: null,
        generation,
      }
    }

    case 'replay/ended': {
      const current = session.current
      if (current == null || current.source !== 'replay') return session
      // A replay's last frame is its result screen: hold it until the viewer
      // moves on or an automatic countdown takes over (mirrors game/ended).
      return {
        ...session,
        kind: 'held',
        held: { candidate: current, matchOver: true },
        transition: null,
        keepWatchingMatchId: null,
        generation: session.generation + 1,
      }
    }

    case 'next': {
      if (action.candidate != null) {
        // Manual Next leaves the current view (held result included) and the
        // newly selected game starts with auto-advance ON again.
        return watchCandidate(session, action.candidate, {
          pushHistory: true,
          strictPool: action.strictPool === true,
        })
      }
      const generation = session.generation + 1
      return {
        ...session,
        held: null,
        transition: null,
        autoAdvance: true,
        kind: session.current != null ? 'watching' : 'waiting',
        waiting: session.current != null ? session.waiting : (session.waiting ?? 'waiting-for-game'),
        generation,
      }
    }

    case 'previous':
      // Back to a still-running game from this session's history. It must not
      // push itself onto the history, and the returned entry is consumed.
      return watchCandidate(session, action.candidate, {
        pushHistory: false,
        strictPool: action.strictPool === true,
      })

    case 'keepWatching': {
      const current = session.current
      if (current == null) return session
      return {
        ...session,
        kind: 'watching',
        held: null,
        transition: null,
        keepWatchingMatchId: tvMatchKey(current),
        generation: session.generation + 1,
      }
    }

    case 'tournament/view': {
      const view = action.view
      if (tournamentEnded(view)) {
        // Final standings replace every automatic prompt; no replacement event
        // is discovered automatically.
        return {
          ...session,
          tournamentView: view,
          kind: 'tournament-complete',
          autoAdvance: false,
          transition: null,
          held: null,
          eliminated: null,
          generation: session.generation + 1,
        }
      }
      const eliminated = eliminatedFollowTarget(session, view)
      if (eliminated != null) {
        return {
          ...session,
          tournamentView: view,
          kind: 'eliminated',
          eliminated,
          autoAdvance: false,
          transition: null,
          generation: session.generation + 1,
        }
      }
      // A plain refresh is not a lifecycle event: no generation bump.
      return { ...session, tournamentView: view }
    }

    case 'tournament/choose': {
      // A new follow target: leave the temporary game (history keeps it for
      // Previous) and wait for that target to have a running game.
      return {
        ...session,
        tournament: action.tournament,
        kind: 'waiting',
        waiting: 'primary-unavailable',
        history: pushHistory(session.history, session.current),
        current: null,
        held: null,
        eliminated: null,
        keepWatchingMatchId: null,
        transition: null,
        suppressedWaitingTargets: [],
        generation: session.generation + 1,
      }
    }

    case 'waiting/set': {
      // Only meaningful with no current game: a watching session keeps its view.
      if (session.current != null) return session
      const hadTransition = session.transition != null
      return {
        ...session,
        kind: 'waiting',
        waiting: action.reason,
        held: null,
        transition: null,
        generation: hadTransition ? session.generation + 1 : session.generation,
      }
    }

    case 'broad/authorize':
      // An explicit press is a selection event: the waiting-screen suppression
      // of a previously cancelled destination no longer applies.
      return { ...session, broad: true, suppressedWaitingTargets: [] }
  }
}

/**
 * Store bridge. The controller and the UI only ever call this; `reduceTv`
 * stays pure and testable with a fake clock.
 */
export function tvDispatch(action: TvAction): void {
  if (action.type === 'close') {
    setState({ tv: null })
    return
  }
  const prior = getState().tv ?? emptyTvSession
  setState({ tv: reduceTv(prior, action, Date.now()) })
}

/** The live TV session, or null while TV Mode is closed. */
export function getTvSession(): TvSession | null {
  return getState().tv
}
