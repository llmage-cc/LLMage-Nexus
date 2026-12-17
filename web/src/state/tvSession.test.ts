/**
 * TV session reducer tests.
 *
 * The reducer is pure and every countdown assertion uses a seeded `now`, so
 * these tests never touch the wall clock. The controller (a later unit) is the
 * only thing that feeds actions in production; here we dispatch them directly.
 */
import { describe, expect, it } from 'vitest'
import type {
  TvCandidate,
  TvCriteria,
  TvSession,
  TvTournamentTarget,
  TvTransition,
  TvTransitionReason,
} from '../lobby/tv/contract'
import { TV_COUNTDOWN_MS, defaultTvCriteria, emptyTvSession, tvCandidateKey, tvMatchKey } from '../lobby/tv/contract'
import type { TournamentPlayerView, TournamentView } from '../net/types'
import { getTvSession, reduceTv, tvDispatch } from './tvSession'
import { setState } from './state'

/** A fixed clock: no test may depend on the wall clock. */
const NOW = 1_700_000_000_000

function candidate(over: Partial<TvCandidate> = {}): TvCandidate {
  return {
    gameId: 'g1',
    tableId: 't1',
    roomId: 'r1',
    tournamentId: null,
    matchId: 'm1',
    startedAt: NOW - 60_000,
    format: 'Constructed - Standard',
    timeLimitSeconds: 1_800,
    seats: [
      { playerId: 'p1', name: 'Alice', human: true, elo: 1700 },
      { playerId: 'p2', name: 'Bob', human: true, elo: 1600 },
    ],
    watchable: true,
    isTournament: false,
    ...over,
  }
}

function transition(
  reason: TvTransitionReason,
  target: TvCandidate,
  over: Partial<TvTransition> = {},
): TvTransition {
  return { reason, candidate: target, label: 'Next game', keepWatchingAvailable: false, ...over }
}

function criteria(over: Partial<TvCriteria> = {}): TvCriteria {
  return { ...defaultTvCriteria, ...over }
}

/** A session already watching `current`, generation 1 unless overridden. */
function watching(current: TvCandidate, over: Partial<TvSession> = {}): TvSession {
  return {
    ...emptyTvSession,
    kind: 'watching',
    criteria: criteria(),
    current,
    generation: 1,
    ...over,
  }
}

function player(name: string, over: Partial<TournamentPlayerView> = {}): TournamentPlayerView {
  return { name, state: 'Dueling', points: 0, playerId: `p-${name.toLowerCase()}`, ...over }
}

function tournamentView(over: Partial<TournamentView> = {}): TournamentView {
  return {
    tournamentName: 'Friday Night Magic',
    tournamentType: 'Constructed / Standard 3 rounds',
    tournamentState: 'Dueling',
    constructionTime: 0,
    watchingAllowed: true,
    rounds: [],
    players: [],
    endTime: null,
    ...over,
  }
}

function target(over: Partial<TvTournamentTarget> = {}): TvTournamentTarget {
  return { tournamentId: 'T1', name: 'Friday Night Magic', follow: 'player', playerId: 'p-alice', ...over }
}

// ─── open / close ───────────────────────────────────────────────────────────

describe('open and close', () => {
  it('TVR-01: open starts a clean setup session with the default criteria', () => {
    const s = reduceTv({ ...emptyTvSession, generation: 4 }, { type: 'open' }, NOW)
    expect(s.kind).toBe('setup')
    expect(s.criteria).toEqual(defaultTvCriteria)
    expect(s.current).toBeNull()
    expect(s.held).toBeNull()
    expect(s.transition).toBeNull()
    expect(s.waiting).toBeNull()
    expect(s.broad).toBe(false)
    expect(s.autoAdvance).toBe(true)
    expect(s.generation).toBe(5)
  })

  it('TVR-02: open keeps the criteria of the previous session', () => {
    const saved = criteria({ minElo: 1650, population: 'humans', watchUnit: 'match' })
    const s = reduceTv({ ...emptyTvSession, criteria: saved }, { type: 'open' }, NOW)
    expect(s.criteria).toEqual(saved)
  })

  it('TVR-03: open accepts explicit criteria and an event target without carrying state over', () => {
    const s = reduceTv(
      { ...watching(candidate(), { held: { candidate: candidate(), matchOver: true }, broad: true }) },
      { type: 'open', criteria: criteria({ population: 'bots' }), tournament: target() },
      NOW,
    )
    expect(s.criteria.population).toBe('bots')
    expect(s.tournament).toEqual(target())
    expect(s.current).toBeNull()
    expect(s.held).toBeNull()
    expect(s.broad).toBe(false)
  })

  it('TVR-04: close yields a neutral session for a direct caller (the bridge clears the slice)', () => {
    const s = reduceTv(watching(candidate()), { type: 'close' }, NOW)
    expect(s.kind).toBe('setup')
    expect(s.current).toBeNull()
    expect(s.generation).toBe(2)
  })

  it('TVR-05: tvDispatch opens a session in the store and close removes it', () => {
    setState({ tv: null })
    expect(getTvSession()).toBeNull()
    tvDispatch({ type: 'open' })
    expect(getTvSession()?.kind).toBe('setup')
    tvDispatch({ type: 'close' })
    expect(getTvSession()).toBeNull()
  })
})

// ─── criteria ───────────────────────────────────────────────────────────────

describe('criteria/set', () => {
  it('TVR-06: cancels the countdown but keeps the current game and auto-advance', () => {
    const c1 = candidate()
    const pending: TvSession = watching(c1, {
      kind: 'countdown',
      generation: 5,
      autoAdvance: true,
      transition: {
        transition: transition('new-strict-game', candidate({ gameId: 'g2', tableId: 't2' })),
        deadline: NOW + 2_000,
        generation: 5,
      },
    })
    const s = reduceTv(pending, { type: 'criteria/set', criteria: criteria({ minElo: 1_800 }) }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.transition).toBeNull()
    expect(s.current).toBe(c1)
    expect(s.autoAdvance).toBe(true)
    expect(s.criteria.minElo).toBe(1_800)
    expect(s.generation).toBe(6)
  })

  it('TVR-07: cancels the broad authorization and the waiting-target suppression', () => {
    const s = reduceTv(
      {
        ...emptyTvSession,
        kind: 'waiting',
        waiting: 'no-games',
        broad: true,
        suppressedWaitingTargets: ['t1/g1'],
      },
      { type: 'criteria/set', criteria: criteria({ maxTimeLimitSeconds: 600 }) },
      NOW,
    )
    expect(s.broad).toBe(false)
    expect(s.suppressedWaitingTargets).toEqual([])
    expect(s.criteria.maxTimeLimitSeconds).toBe(600)
    expect(s.kind).toBe('waiting')
  })

  it('TVR-08: a waiting-screen countdown falls back to waiting', () => {
    const pending: TvSession = {
      ...emptyTvSession,
      kind: 'countdown',
      waiting: 'waiting-for-game',
      generation: 3,
      transition: {
        transition: transition('waiting-game', candidate()),
        deadline: NOW + 1_000,
        generation: 3,
      },
    }
    const s = reduceTv(pending, { type: 'criteria/set', criteria: criteria() }, NOW)
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('waiting-for-game')
    expect(s.transition).toBeNull()
  })
})

// ─── channels ───────────────────────────────────────────────────────────────

describe('channel selection', () => {
  it('TVR-09: channel/open waits for an ordinary game and drops every prior target', () => {
    const s = reduceTv(
      watching(candidate(), {
        tournament: target(),
        tournamentView: tournamentView(),
        broad: true,
        held: { candidate: candidate(), matchOver: true },
        keepWatchingMatchId: 'm1',
        suppressedWaitingTargets: ['t1/g1'],
        transition: {
          transition: transition('game-end', candidate({ gameId: 'g2' })),
          deadline: NOW,
          generation: 1,
        },
      }),
      { type: 'channel/open' },
      NOW,
    )
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('waiting-for-game')
    expect(s.current).toBeNull()
    expect(s.held).toBeNull()
    expect(s.tournament).toBeNull()
    expect(s.tournamentView).toBeNull()
    expect(s.keepWatchingMatchId).toBeNull()
    expect(s.broad).toBe(false)
    expect(s.transition).toBeNull()
    expect(s.suppressedWaitingTargets).toEqual([])
    expect(s.generation).toBe(2)
  })

  it('TVR-10: channel/tournament waits for the primary target and keeps the bracket on screen', () => {
    const view = tournamentView()
    const s = reduceTv(
      watching(candidate(), { tournamentView: view, broad: true }),
      { type: 'channel/tournament', tournament: target() },
      NOW,
    )
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('primary-unavailable')
    expect(s.tournament).toEqual(target())
    expect(s.current).toBeNull()
    expect(s.tournamentView).toBe(view)
    expect(s.broad).toBe(false)
  })
})

// ─── candidate/watch ────────────────────────────────────────────────────────

describe('candidate/watch', () => {
  it('TVR-11: establishes a watching session with auto-advance ON', () => {
    const c1 = candidate()
    const s = reduceTv(
      { ...emptyTvSession, kind: 'waiting', waiting: 'waiting-for-game', autoAdvance: false },
      { type: 'candidate/watch', candidate: c1 },
      NOW,
    )
    expect(s.kind).toBe('watching')
    expect(s.current).toBe(c1)
    expect(s.autoAdvance).toBe(true)
    expect(s.held).toBeNull()
    expect(s.waiting).toBeNull()
    expect(s.transition).toBeNull()
    expect(s.eliminated).toBeNull()
    expect(s.generation).toBe(1)
  })

  it('TVR-12: pushes the game being left into history, capped at 10 entries', () => {
    let s: TvSession = emptyTvSession
    const games = Array.from({ length: 12 }, (_, i) => candidate({ gameId: `g${i}`, tableId: `t${i}` }))
    for (const g of games) s = reduceTv(s, { type: 'candidate/watch', candidate: g }, NOW)
    expect(s.history).toHaveLength(10)
    expect(s.history.map((c) => c.gameId)).toEqual([
      'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8', 'g9', 'g10',
    ])
  })

  it('TVR-13: re-watching the current game does not add a history entry', () => {
    const c1 = candidate()
    const s = reduceTv(watching(c1), { type: 'candidate/watch', candidate: c1 }, NOW)
    expect(s.history).toEqual([])
  })

  it('TVR-14: a new selection clears the waiting suppression and a stale elimination prompt', () => {
    const s = reduceTv(
      watching(candidate(), {
        kind: 'eliminated',
        suppressedWaitingTargets: ['t9/g9'],
        eliminated: { playerId: 'p-alice', playerName: 'Alice' },
      }),
      { type: 'candidate/watch', candidate: candidate({ gameId: 'g2', tableId: 't2' }) },
      NOW,
    )
    expect(s.kind).toBe('watching')
    expect(s.suppressedWaitingTargets).toEqual([])
    expect(s.eliminated).toBeNull()
  })
})

// ─── transition/propose ─────────────────────────────────────────────────────

describe('transition/propose', () => {
  it('TVR-15: ignores every automatic departure while auto-advance is OFF', () => {
    const base = watching(candidate(), { autoAdvance: false })
    const s = reduceTv(base, { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g2' })) }, NOW)
    expect(s).toBe(base)
  })

  it('TVR-16: a waiting screen may count down even with auto-advance OFF', () => {
    const base: TvSession = {
      ...emptyTvSession,
      kind: 'waiting',
      waiting: 'waiting-for-game',
      autoAdvance: false,
      generation: 2,
    }
    const c1 = candidate()
    const s = reduceTv(base, { type: 'transition/propose', transition: transition('waiting-game', c1) }, NOW)
    expect(s.kind).toBe('countdown')
    expect(s.transition?.transition.candidate).toBe(c1)
    expect(s.autoAdvance).toBe(false)
    expect(s.generation).toBe(3)
  })

  it('TVR-17: is idempotent for a duplicate event naming the same destination', () => {
    const base = watching(candidate(), { autoAdvance: true })
    const first = reduceTv(base, { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g2' })) }, NOW)
    const second = reduceTv(first, { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g2' })) }, NOW)
    expect(second).toBe(first)
    expect(second.generation).toBe(first.generation)
  })

  it('TVR-18: stores a five-second deadline under a fresh generation', () => {
    const base = watching(candidate(), { autoAdvance: true, generation: 7 })
    const s = reduceTv(base, { type: 'transition/propose', transition: transition('leader-change', candidate({ gameId: 'g2' })) }, NOW)
    expect(s.transition?.deadline).toBe(NOW + TV_COUNTDOWN_MS)
    expect(s.transition?.generation).toBe(8)
    expect(s.generation).toBe(8)
  })

  it('TVR-19: refuses a destination the viewer cancelled on the waiting screen', () => {
    const c1 = candidate()
    const base: TvSession = {
      ...emptyTvSession,
      kind: 'waiting',
      waiting: 'waiting-for-game',
      suppressedWaitingTargets: [tvCandidateKey(c1)],
    }
    const s = reduceTv(base, { type: 'transition/propose', transition: transition('waiting-game', c1) }, NOW)
    expect(s).toBe(base)
  })

  it('TVR-20: refuses a destination that cannot be watched', () => {
    const base = watching(candidate(), { autoAdvance: true })
    const s = reduceTv(
      base,
      { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g2', watchable: false })) },
      NOW,
    )
    expect(s).toBe(base)
  })

  it('TVR-21: refuses to start a countdown from setup or a terminal prompt', () => {
    const proposal = { type: 'transition/propose', transition: transition('waiting-game', candidate()) } as const
    expect(reduceTv({ ...emptyTvSession, kind: 'setup' }, proposal, NOW).kind).toBe('setup')
    expect(reduceTv({ ...emptyTvSession, kind: 'eliminated' }, proposal, NOW).kind).toBe('eliminated')
    expect(reduceTv({ ...emptyTvSession, kind: 'tournament-complete' }, proposal, NOW).kind).toBe('tournament-complete')
  })

  it('TVR-22: refuses a transition to the game already on screen', () => {
    const c1 = candidate()
    const base = watching(c1, { autoAdvance: true })
    expect(reduceTv(base, { type: 'transition/propose', transition: transition('leader-change', c1) }, NOW)).toBe(base)
  })

  it('TVR-23: Keep watching blocks target-priority interruptions for that match', () => {
    const c1 = candidate()
    const base = watching(c1, { autoAdvance: true, keepWatchingMatchId: tvMatchKey(c1) })
    const s = reduceTv(
      base,
      { type: 'transition/propose', transition: transition('new-strict-game', candidate({ gameId: 'g2', tableId: 't2', matchId: 'm2' })) },
      NOW,
    )
    expect(s).toBe(base)
  })
})

// ─── transition/cancel ──────────────────────────────────────────────────────

describe('transition/cancel', () => {
  it('TVR-24: cancelling on a current game turns auto-advance OFF and keeps the result screen', () => {
    const c1 = candidate()
    const held = { candidate: c1, matchOver: false }
    const base = watching(c1, {
      kind: 'countdown',
      generation: 5,
      autoAdvance: true,
      held,
      transition: {
        transition: transition('game-end', candidate({ gameId: 'g2' })),
        deadline: NOW + 3_000,
        generation: 5,
      },
    })
    const s = reduceTv(base, { type: 'transition/cancel' }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.transition).toBeNull()
    expect(s.autoAdvance).toBe(false)
    expect(s.held).toBe(held)
    expect(s.current).toBe(c1)
    expect(s.generation).toBe(6)
  })

  it('TVR-25: cancelling on a waiting screen stays waiting and suppresses that destination', () => {
    const c1 = candidate()
    const base: TvSession = {
      ...emptyTvSession,
      kind: 'countdown',
      waiting: 'waiting-for-game',
      autoAdvance: false,
      generation: 2,
      transition: { transition: transition('waiting-game', c1), deadline: NOW + 1_000, generation: 2 },
    }
    const s = reduceTv(base, { type: 'transition/cancel' }, NOW)
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('waiting-for-game')
    expect(s.transition).toBeNull()
    expect(s.suppressedWaitingTargets).toEqual([tvCandidateKey(c1)])
    expect(s.autoAdvance).toBe(false)
    // The suppressed destination cannot be counted down to again…
    expect(reduceTv(s, { type: 'transition/propose', transition: transition('waiting-game', c1) }, NOW)).toBe(s)
  })

  it('TVR-26: is a no-op when nothing is pending', () => {
    const base = watching(candidate())
    expect(reduceTv(base, { type: 'transition/cancel' }, NOW)).toBe(base)
  })
})

// ─── transition/fire ────────────────────────────────────────────────────────

describe('transition/fire', () => {
  it('TVR-27: does nothing before the deadline', () => {
    const base = watching(candidate(), { autoAdvance: true })
    const pending = reduceTv(base, { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g2' })) }, NOW)
    expect(reduceTv(pending, { type: 'transition/fire' }, NOW + TV_COUNTDOWN_MS - 1)).toBe(pending)
  })

  it('TVR-28: ignores a countdown created under an older generation', () => {
    const base = watching(candidate(), {
      kind: 'countdown',
      generation: 9,
      transition: {
        transition: transition('game-end', candidate({ gameId: 'g2' })),
        deadline: NOW,
        generation: 8,
      },
    })
    expect(reduceTv(base, { type: 'transition/fire' }, NOW)).toBe(base)
  })

  it('TVR-29: fires at the deadline, switching the game and restarting auto-advance', () => {
    const c1 = candidate()
    const c2 = candidate({ gameId: 'g2', tableId: 't2', matchId: 'm2' })
    const pending = reduceTv(
      watching(c1, { autoAdvance: true, held: { candidate: c1, matchOver: true }, generation: 3 }),
      { type: 'transition/propose', transition: transition('game-end', c2) },
      NOW,
    )
    const deadline = pending.transition?.deadline ?? 0
    expect(deadline).toBe(NOW + TV_COUNTDOWN_MS)
    const s = reduceTv(pending, { type: 'transition/fire' }, deadline)
    expect(s.kind).toBe('watching')
    expect(s.current).toBe(c2)
    expect(s.history).toEqual([c1])
    expect(s.held).toBeNull()
    expect(s.transition).toBeNull()
    expect(s.waiting).toBeNull()
    expect(s.autoAdvance).toBe(true)
    expect(s.generation).toBe(pending.generation + 1)
  })

  it('TVR-30: a return to strict criteria consumes the broad authorization', () => {
    for (const reason of ['new-strict-game', 'primary-available'] as const) {
      const base = watching(candidate(), { autoAdvance: true, broad: true })
      const pending = reduceTv(base, { type: 'transition/propose', transition: transition(reason, candidate({ gameId: 'g2', tableId: 't2' })) }, NOW)
      const s = reduceTv(pending, { type: 'transition/fire' }, NOW + TV_COUNTDOWN_MS)
      expect(s.broad).toBe(false)
      expect(s.current?.gameId).toBe('g2')
    }
  })

  it('TVR-31: game/match end and leader change leave the broad authorization alone', () => {
    for (const reason of ['game-end', 'match-end', 'leader-change'] as const) {
      const base = watching(candidate(), { autoAdvance: true, broad: true })
      const pending = reduceTv(base, { type: 'transition/propose', transition: transition(reason, candidate({ gameId: 'g2', tableId: 't2' })) }, NOW)
      const s = reduceTv(pending, { type: 'transition/fire' }, NOW + TV_COUNTDOWN_MS)
      expect(s.broad).toBe(true)
    }
  })

  it('TVR-32: cancels instead of watching a destination that lost spectating permission', () => {
    const c1 = candidate()
    const base = watching(c1, {
      kind: 'countdown',
      generation: 4,
      transition: {
        transition: transition('game-end', candidate({ gameId: 'g2', tableId: 't2', watchable: false })),
        deadline: NOW,
        generation: 4,
      },
    })
    const s = reduceTv(base, { type: 'transition/fire' }, NOW)
    expect(s.current).toBe(c1)
    expect(s.kind).toBe('watching')
    expect(s.transition).toBeNull()
    expect(s.generation).toBe(5)
  })
})

// ─── autoAdvance/set ────────────────────────────────────────────────────────

describe('autoAdvance/set', () => {
  it('TVR-34: turning it OFF cancels the pending countdown', () => {
    const base = watching(candidate(), {
      kind: 'countdown',
      generation: 5,
      transition: {
        transition: transition('game-end', candidate({ gameId: 'g2' })),
        deadline: NOW + 1_000,
        generation: 5,
      },
    })
    const s = reduceTv(base, { type: 'autoAdvance/set', enabled: false }, NOW)
    expect(s.autoAdvance).toBe(false)
    expect(s.transition).toBeNull()
    expect(s.kind).toBe('watching')
    expect(s.generation).toBe(6)
  })

  it('TVR-35: turning it OFF on a waiting countdown suppresses that destination', () => {
    const c1 = candidate()
    const base: TvSession = {
      ...emptyTvSession,
      kind: 'countdown',
      waiting: 'waiting-for-game',
      generation: 2,
      transition: { transition: transition('waiting-game', c1), deadline: NOW + 1_000, generation: 2 },
    }
    const s = reduceTv(base, { type: 'autoAdvance/set', enabled: false }, NOW)
    expect(s.kind).toBe('waiting')
    expect(s.autoAdvance).toBe(false)
    expect(s.suppressedWaitingTargets).toEqual([tvCandidateKey(c1)])
  })

  it('TVR-36: turning it OFF on a held result leaves the result screen and the game untouched', () => {
    const c1 = candidate()
    const held = { candidate: c1, matchOver: true }
    const base = watching(c1, { kind: 'held', held, autoAdvance: true })
    const s = reduceTv(base, { type: 'autoAdvance/set', enabled: false }, NOW)
    expect(s.autoAdvance).toBe(false)
    expect(s.kind).toBe('held')
    expect(s.held).toBe(held)
    expect(s.current).toBe(c1)
  })

  it('TVR-37: turning it ON never retroactively advances', () => {
    const base = watching(candidate(), { autoAdvance: false })
    const s = reduceTv(base, { type: 'autoAdvance/set', enabled: true }, NOW)
    expect(s.autoAdvance).toBe(true)
    expect(s.transition).toBeNull()
    expect(s.kind).toBe('watching')
    expect(s.generation).toBe(base.generation)
  })

  it('TVR-38: turning it ON when already ON keeps the session untouched', () => {
    const base = watching(candidate(), { autoAdvance: true })
    const s = reduceTv(base, { type: 'autoAdvance/set', enabled: true }, NOW)
    expect(s.autoAdvance).toBe(true)
    expect(s.generation).toBe(base.generation)
  })
})

// ─── game/ended ─────────────────────────────────────────────────────────────

describe('game/ended', () => {
  it('TVR-39: Game mode holds the result screen on a game end', () => {
    const c1 = candidate()
    const s = reduceTv(watching(c1), { type: 'game/ended', matchOver: false }, NOW)
    expect(s.kind).toBe('held')
    expect(s.held).toEqual({ candidate: c1, matchOver: false })
    expect(s.current).toBe(c1)
    expect(s.transition).toBeNull()
  })

  it('TVR-40: a match end is held with matchOver set', () => {
    const c1 = candidate()
    const s = reduceTv(watching(c1), { type: 'game/ended', matchOver: true }, NOW)
    expect(s.kind).toBe('held')
    expect(s.held?.matchOver).toBe(true)
    expect(s.current).toBe(c1)
  })

  it('TVR-41: Match mode stays watching through a game end and sideboarding', () => {
    const c1 = candidate()
    const base = watching(c1, { criteria: criteria({ watchUnit: 'match' }) })
    const s = reduceTv(base, { type: 'game/ended', matchOver: false }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.held).toBeNull()
    expect(s.current).toBe(c1)
  })

  it('TVR-42: Match mode still holds at the match end', () => {
    const base = watching(candidate(), { criteria: criteria({ watchUnit: 'match' }) })
    const s = reduceTv(base, { type: 'game/ended', matchOver: true }, NOW)
    expect(s.kind).toBe('held')
    expect(s.held?.matchOver).toBe(true)
  })

  it('TVR-43: a duplicate end event cannot resurrect a cleared countdown', () => {
    const c1 = candidate()
    const base = watching(c1, {
      kind: 'countdown',
      transition: { transition: transition('game-end', candidate({ gameId: 'g2' })), deadline: NOW, generation: 1 },
    })
    const first = reduceTv(base, { type: 'game/ended', matchOver: false }, NOW)
    const second = reduceTv(first, { type: 'game/ended', matchOver: false }, NOW)
    expect(second.transition).toBeNull()
    expect(second.kind).toBe('held')
    expect(second.current).toBe(c1)
    expect(second.held).toEqual({ candidate: c1, matchOver: false })
  })

  it('TVR-44: is a no-op when no game is being watched', () => {
    const base: TvSession = { ...emptyTvSession, kind: 'waiting', waiting: 'no-games' }
    expect(reduceTv(base, { type: 'game/ended', matchOver: false }, NOW)).toBe(base)
  })
})

// ─── Keep watching ──────────────────────────────────────────────────────────

describe('Keep watching', () => {
  it('TVR-45: pins the override to the current match and clears any countdown', () => {
    const c1 = candidate()
    const base = watching(c1, {
      kind: 'countdown',
      held: { candidate: c1, matchOver: false },
      transition: { transition: transition('game-end', candidate({ gameId: 'g2' })), deadline: NOW, generation: 1 },
    })
    const s = reduceTv(base, { type: 'keepWatching' }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.held).toBeNull()
    expect(s.transition).toBeNull()
    expect(s.keepWatchingMatchId).toBe('m1')
  })

  it('TVR-46: is a no-op without a current game', () => {
    const base: TvSession = { ...emptyTvSession, kind: 'waiting', waiting: 'waiting-for-game' }
    expect(reduceTv(base, { type: 'keepWatching' }, NOW)).toBe(base)
  })

  it('TVR-47: holds through the rest of the match and is consumed at match end', () => {
    const c1 = candidate()
    const c2 = candidate({ gameId: 'g2', tableId: 't1', matchId: 'm1' })
    let s = reduceTv(watching(c1), { type: 'keepWatching' }, NOW)
    // First game of the match ends: no result screen, no departure.
    s = reduceTv(s, { type: 'game/ended', matchOver: false }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.held).toBeNull()
    expect(s.keepWatchingMatchId).toBe('m1')
    // The next game of the same match starts.
    s = reduceTv(s, { type: 'candidate/watch', candidate: c2 }, NOW)
    expect(s.keepWatchingMatchId).toBe('m1')
    // Match end: held result, override consumed.
    s = reduceTv(s, { type: 'game/ended', matchOver: true }, NOW)
    expect(s.kind).toBe('held')
    expect(s.held?.matchOver).toBe(true)
    expect(s.keepWatchingMatchId).toBeNull()
  })

  it('TVR-48: an override pinned to another match does not suppress this game end', () => {
    const c1 = candidate({ matchId: 'm1' })
    const base = watching(c1, { keepWatchingMatchId: 'm-other' })
    const s = reduceTv(base, { type: 'game/ended', matchOver: false }, NOW)
    expect(s.kind).toBe('held')
    expect(s.keepWatchingMatchId).toBeNull()
  })

  it('TVR-49: falls back to the candidate key when the server reports no match id', () => {
    const c1 = candidate({ matchId: null })
    const base = watching(c1)
    const kept = reduceTv(base, { type: 'keepWatching' }, NOW)
    expect(kept.keepWatchingMatchId).toBe(tvCandidateKey(c1))
    const s = reduceTv(kept, { type: 'game/ended', matchOver: false }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.held).toBeNull()
  })
})

// ─── next / previous ────────────────────────────────────────────────────────

describe('next and previous', () => {
  it('TVR-50: manual Next switches and resets auto-advance ON', () => {
    const c1 = candidate()
    const c2 = candidate({ gameId: 'g2', tableId: 't2' })
    const base = watching(c1, { autoAdvance: false })
    const s = reduceTv(base, { type: 'next', candidate: c2 }, NOW)
    expect(s.current).toBe(c2)
    expect(s.kind).toBe('watching')
    expect(s.autoAdvance).toBe(true)
    expect(s.history).toEqual([c1])
    expect(s.generation).toBe(base.generation + 1)
  })

  it('TVR-51: manual Next clears the held result screen', () => {
    const c1 = candidate()
    const c2 = candidate({ gameId: 'g2', tableId: 't2' })
    const base = watching(c1, { kind: 'held', held: { candidate: c1, matchOver: true }, autoAdvance: false })
    const s = reduceTv(base, { type: 'next', candidate: c2 }, NOW)
    expect(s.held).toBeNull()
    expect(s.current).toBe(c2)
    expect(s.kind).toBe('watching')
  })

  it('TVR-52: Next with no eligible candidate keeps the game and clears the result screen', () => {
    const c1 = candidate()
    const base = watching(c1, { kind: 'held', held: { candidate: c1, matchOver: true }, autoAdvance: false })
    const s = reduceTv(base, { type: 'next', candidate: null }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.held).toBeNull()
    expect(s.current).toBe(c1)
    expect(s.autoAdvance).toBe(true)
    expect(s.generation).toBe(base.generation + 1)
  })

  it('TVR-53: Previous returns to a history game without pushing itself back', () => {
    const c0 = candidate({ gameId: 'g0', tableId: 't0' })
    const c1 = candidate({ gameId: 'g1', tableId: 't1' })
    const c2 = candidate({ gameId: 'g2', tableId: 't2' })
    const base = watching(c2, { history: [c0, c1] })
    const s = reduceTv(base, { type: 'previous', candidate: c1 }, NOW)
    expect(s.current).toBe(c1)
    expect(s.history).toEqual([c0])
    expect(s.history.map((c) => c.gameId)).not.toContain('g1')
    expect(s.kind).toBe('watching')
  })

  it('TVR-54: Previous re-enables auto-advance', () => {
    const c0 = candidate({ gameId: 'g0', tableId: 't0' })
    const base = watching(candidate({ gameId: 'g2', tableId: 't2' }), { autoAdvance: false, history: [c0] })
    const s = reduceTv(base, { type: 'previous', candidate: c0 }, NOW)
    expect(s.autoAdvance).toBe(true)
    expect(s.current).toBe(c0)
  })
})

// ─── tournament/view ────────────────────────────────────────────────────────

describe('tournament/view', () => {
  it('TVR-55: stores a plain refresh without bumping the generation', () => {
    const view = tournamentView({ players: [player('Alice')] })
    const base: TvSession = { ...emptyTvSession, kind: 'waiting', waiting: 'primary-unavailable', tournament: target(), generation: 3 }
    const s = reduceTv(base, { type: 'tournament/view', view }, NOW)
    expect(s.tournamentView).toBe(view)
    expect(s.kind).toBe('waiting')
    expect(s.generation).toBe(3)
    expect(s.eliminated).toBeNull()
  })

  it('TVR-56: prompts when the followed player is eliminated', () => {
    const view = tournamentView({
      players: [player('Alice', { playerId: 'p-alice', eliminated: true })],
    })
    const base = watching(candidate(), { tournament: target(), autoAdvance: true })
    const s = reduceTv(base, { type: 'tournament/view', view }, NOW)
    expect(s.kind).toBe('eliminated')
    expect(s.eliminated).toEqual({ playerId: 'p-alice', playerName: 'Alice' })
    expect(s.autoAdvance).toBe(false)
    expect(s.transition).toBeNull()
    expect(s.tournamentView).toBe(view)
  })

  it('TVR-57: another player being eliminated is not this viewer\'s prompt', () => {
    const view = tournamentView({ players: [player('Alice', { playerId: 'p-alice' }), player('Bob', { playerId: 'p-bob', eliminated: true })] })
    const base = watching(candidate(), { tournament: target() })
    const s = reduceTv(base, { type: 'tournament/view', view }, NOW)
    expect(s.kind).toBe('watching')
    expect(s.eliminated).toBeNull()
  })

  it('TVR-58: leader follow has no fixed player to be eliminated', () => {
    const view = tournamentView({ players: [player('Alice', { playerId: 'p-alice', eliminated: true })] })
    const base = watching(candidate(), { tournament: target({ follow: 'leader', playerId: null }) })
    expect(reduceTv(base, { type: 'tournament/view', view }, NOW).kind).toBe('watching')
  })

  it('TVR-59: a finished event stops automatic advancement and shows final standings', () => {
    const view = tournamentView({ tournamentState: 'Dueling', endTime: NOW })
    const base = watching(candidate(), {
      tournament: target(),
      autoAdvance: true,
      transition: { transition: transition('leader-change', candidate({ gameId: 'g2' })), deadline: NOW, generation: 1 },
    })
    const s = reduceTv(base, { type: 'tournament/view', view }, NOW)
    expect(s.kind).toBe('tournament-complete')
    expect(s.autoAdvance).toBe(false)
    expect(s.transition).toBeNull()
    expect(s.held).toBeNull()
  })

  it('TVR-60: recognises the finished state text without an end time', () => {
    for (const state of ['FINISHED', 'Finished']) {
      const view = tournamentView({ tournamentState: state, endTime: null })
      const s = reduceTv(watching(candidate(), { tournament: target() }), { type: 'tournament/view', view }, NOW)
      expect(s.kind).toBe('tournament-complete')
    }
  })

  it('TVR-61: completion wins over an elimination prompt', () => {
    const view = tournamentView({
      tournamentState: 'FINISHED',
      players: [player('Alice', { playerId: 'p-alice', eliminated: true })],
    })
    const s = reduceTv(watching(candidate(), { tournament: target() }), { type: 'tournament/view', view }, NOW)
    expect(s.kind).toBe('tournament-complete')
    expect(s.eliminated).toBeNull()
  })
})

// ─── tournament/choose ──────────────────────────────────────────────────────

describe('tournament/choose', () => {
  it('TVR-62: choosing another player clears the prompt and waits for their game', () => {
    const temporary = candidate({ gameId: 'gt', tableId: 'tt', tournamentId: 'T1', isTournament: true, matchId: 'mt' })
    const base = watching(temporary, {
      kind: 'eliminated',
      tournament: target({ playerId: 'p-alice' }),
      eliminated: { playerId: 'p-alice', playerName: 'Alice' },
      autoAdvance: false,
    })
    const s = reduceTv(base, { type: 'tournament/choose', tournament: target({ playerId: 'p-bob' }) }, NOW)
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('primary-unavailable')
    expect(s.eliminated).toBeNull()
    expect(s.tournament?.playerId).toBe('p-bob')
    expect(s.current).toBeNull()
    expect(s.history).toEqual([temporary])
  })

  it('TVR-63: choosing random games clears the primary target', () => {
    const base = watching(candidate({ tournamentId: 'T1', isTournament: true }), { tournament: target() })
    const s = reduceTv(base, { type: 'tournament/choose', tournament: target({ follow: 'random', playerId: null }) }, NOW)
    expect(s.tournament?.follow).toBe('random')
    expect(s.tournament?.playerId).toBeNull()
    expect(s.kind).toBe('waiting')
  })
})

// ─── waiting/set ────────────────────────────────────────────────────────────

describe('waiting/set', () => {
  it('TVR-64: records the waiting reason when no game is watched', () => {
    const base: TvSession = { ...emptyTvSession, kind: 'waiting', waiting: 'no-games' }
    const s = reduceTv(base, { type: 'waiting/set', reason: 'waiting-for-game' }, NOW)
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('waiting-for-game')
  })

  it('TVR-65: never replaces a current game with a waiting screen', () => {
    const c1 = candidate()
    const base = watching(c1)
    expect(reduceTv(base, { type: 'waiting/set', reason: 'no-games' }, NOW)).toBe(base)
  })
})

// ─── broad fallback ─────────────────────────────────────────────────────────

describe('broad fallback authorization', () => {
  it('TVR-66: authorize sets the flag and lifts the waiting-screen suppression', () => {
    const base: TvSession = {
      ...emptyTvSession,
      kind: 'waiting',
      waiting: 'no-games',
      suppressedWaitingTargets: ['t1/g1'],
    }
    const s = reduceTv(base, { type: 'broad/authorize' }, NOW)
    expect(s.broad).toBe(true)
    expect(s.suppressedWaitingTargets).toEqual([])
  })

  it('TVR-67: broad stays consumed after a strict return until a new authorization', () => {
    const base = watching(candidate(), { autoAdvance: true, broad: true })
    const pending = reduceTv(base, { type: 'transition/propose', transition: transition('new-strict-game', candidate({ gameId: 'g2', tableId: 't2' })) }, NOW)
    const strict = reduceTv(pending, { type: 'transition/fire' }, NOW + TV_COUNTDOWN_MS)
    expect(strict.broad).toBe(false)
    // A later ordinary advance does not re-authorize broad fallback.
    const end = reduceTv(strict, { type: 'game/ended', matchOver: false }, NOW)
    const again = reduceTv(end, { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g3', tableId: 't3' })) }, NOW)
    expect(reduceTv(again, { type: 'transition/fire' }, NOW + TV_COUNTDOWN_MS).broad).toBe(false)
  })
})

// ─── generation ────────────────────────────────────────────────────────────

describe('generation discipline', () => {
  it('TVR-68: every watch, transition, cancellation and countdown strictly increases the generation', () => {
    const seen: number[] = []
    let s: TvSession = emptyTvSession
    const record = () => seen.push(s.generation)

    s = reduceTv(s, { type: 'open' }, NOW); record()
    s = reduceTv(s, { type: 'channel/open' }, NOW); record()
    s = reduceTv(s, { type: 'candidate/watch', candidate: candidate() }, NOW); record()
    s = reduceTv(s, { type: 'transition/propose', transition: transition('game-end', candidate({ gameId: 'g2', tableId: 't2' })) }, NOW); record()
    s = reduceTv(s, { type: 'transition/cancel' }, NOW); record()
    s = reduceTv(s, { type: 'next', candidate: candidate({ gameId: 'g3', tableId: 't3' }) }, NOW); record()
    s = reduceTv(s, { type: 'keepWatching' }, NOW); record()
    s = reduceTv(s, { type: 'game/ended', matchOver: true }, NOW); record()

    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1])
  })
})

// ─── replay channel and filler ─────────────────────────────────────────────

function replayCandidate(over: Partial<TvCandidate> = {}): TvCandidate {
  return {
    gameId: 'replay-1',
    tableId: '',
    roomId: '',
    tournamentId: null,
    matchId: null,
    startedAt: NOW - 120_000,
    format: 'Commander',
    timeLimitSeconds: null,
    seats: [
      { playerId: null, name: 'Alice', human: false, elo: null },
      { playerId: null, name: 'Bob', human: false, elo: null },
    ],
    watchable: true,
    isTournament: false,
    source: 'replay',
    tableName: 'Commander Night',
    winner: 'Alice',
    turns: 9,
    savedAtMs: NOW - 60_000,
    ...over,
  }
}

describe('replay channel', () => {
  it('enters the replay channel with its own waiting state and no tournament', () => {
    const base: TvSession = { ...emptyTvSession, kind: 'watching', current: candidate(), generation: 4 }
    const s = reduceTv(base, { type: 'channel/replay' }, NOW)
    expect(s.channel).toBe('replay')
    expect(s.kind).toBe('waiting')
    expect(s.waiting).toBe('no-replays')
    expect(s.current).toBeNull()
    expect(s.tournament).toBeNull()
    expect(s.generation).toBe(5)
  })

  it('keeps the channel when a replay becomes current', () => {
    const s = reduceTv({ ...emptyTvSession, channel: 'replay' }, {
      type: 'candidate/watch',
      candidate: replayCandidate(),
    }, NOW)
    expect(s.channel).toBe('replay')
    expect(s.kind).toBe('watching')
    expect(s.current?.source).toBe('replay')
  })

  it('holds the last frame on replay/ended and ignores the action for a live game', () => {
    const replay = reduceTv({ ...emptyTvSession, channel: 'replay' }, {
      type: 'candidate/watch',
      candidate: replayCandidate(),
    }, NOW)
    const held = reduceTv(replay, { type: 'replay/ended' }, NOW)
    expect(held.kind).toBe('held')
    expect(held.held).toEqual({ candidate: replay.current, matchOver: true })
    expect(held.autoAdvance).toBe(true)

    const live = watching(candidate())
    expect(reduceTv(live, { type: 'replay/ended' }, NOW)).toBe(live)
  })

  it('a live game end does not end a replay candidate', () => {
    const session = reduceTv({ ...emptyTvSession, channel: 'replay' }, {
      type: 'candidate/watch',
      candidate: replayCandidate(),
    }, NOW)
    expect(reduceTv(session, { type: 'game/ended', matchOver: true }, NOW)).toBe(session)
  })

  it('counts down to the next replay and fires it', () => {
    const session = reduceTv({ ...emptyTvSession, channel: 'replay' }, {
      type: 'candidate/watch',
      candidate: replayCandidate(),
    }, NOW)
    const held = reduceTv(session, { type: 'replay/ended' }, NOW)
    const next = replayCandidate({ gameId: 'replay-2', tableName: 'Legacy League' })
    const pending = reduceTv(held, { type: 'transition/propose', transition: transition('replay-end', next) }, NOW)
    expect(pending.kind).toBe('countdown')
    expect(pending.transition?.transition.reason).toBe('replay-end')
    const fired = reduceTv(pending, { type: 'transition/fire' }, NOW + TV_COUNTDOWN_MS)
    expect(fired.current?.gameId).toBe('replay-2')
    expect(fired.history.map((c) => c.gameId)).toEqual(['replay-1'])
  })

  it('auto-advance OFF blocks the replay-end countdown', () => {
    const session = reduceTv({ ...emptyTvSession, channel: 'replay' }, {
      type: 'candidate/watch',
      candidate: replayCandidate(),
    }, NOW)
    const held = reduceTv({ ...session, autoAdvance: false }, { type: 'replay/ended' }, NOW)
    const pending = reduceTv(held, {
      type: 'transition/propose',
      transition: transition('replay-end', replayCandidate({ gameId: 'replay-2' })),
    }, NOW)
    expect(pending.transition).toBeNull()
  })
})

describe('replay filler preference', () => {
  it('defaults ON and is carried through open', () => {
    expect(emptyTvSession.replayFiller).toBe(true)
    const opened = reduceTv({ ...emptyTvSession, replayFiller: false }, { type: 'open' }, NOW)
    expect(opened.replayFiller).toBe(false)
    const explicit = reduceTv(emptyTvSession, { type: 'open', replayFiller: true }, NOW)
    expect(explicit.replayFiller).toBe(true)
  })

  it('sets the preference without touching the current view or generation', () => {
    const base = watching(candidate(), { generation: 7, replayFiller: true })
    const off = reduceTv(base, { type: 'replayFiller/set', enabled: false }, NOW)
    expect(off.replayFiller).toBe(false)
    expect(off.current).toEqual(base.current)
    expect(off.generation).toBe(7)
  })
})
