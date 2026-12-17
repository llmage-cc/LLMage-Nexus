/**
 * Saved-replay candidate mapping and channel selection order.
 *
 * Pure data: listings and criteria in, candidates out. No store, no transport.
 */
import { describe, expect, it } from 'vitest'
import type { ReplayFileEntry } from '../../net/commands'
import type { TvCriteria } from './contract'
import { defaultTvCriteria } from './contract'
import {
  replayCandidateFromEntry,
  replayCandidatesFromFiles,
  selectFirstReplay,
  selectNextReplay,
} from './replays'

function entry(over: Partial<ReplayFileEntry> & { gameId: string }): ReplayFileEntry {
  return {
    bytes: 1024,
    savedAtMs: 1_700_000_000_000,
    ...over,
  }
}

function criteria(over: Partial<TvCriteria> = {}): TvCriteria {
  return { ...defaultTvCriteria, ...over }
}

const FULL: ReplayFileEntry = entry({
  gameId: 'g-full',
  savedAtMs: 1_700_000_500_000,
  meta: {
    gameId: 'g-full',
    tableName: 'Ranked Modern',
    gameType: 'Two Player Duel',
    deckType: 'Constructed - Modern',
    winner: 'Alice',
    turns: 12,
    players: [
      { name: 'Alice', wins: 2, deck: 'Izzet' },
      { name: 'Bob', wins: 1, deck: 'Mono Red' },
    ],
    playerTypes: ['HUMAN', 'HUMAN'],
    ratings: [1650, 1500],
    timeLimitMin: 40,
    startTime: '2023-11-14T22:13:20.000Z',
    endTime: '2023-11-14T22:31:20.000Z',
  },
})

const LEGACY: ReplayFileEntry = entry({ gameId: 'g-legacy', savedAtMs: 1_690_000_000_000 })

const COMMANDER: ReplayFileEntry = entry({
  gameId: 'g-commander',
  savedAtMs: 1_680_000_000_000,
  meta: {
    gameId: 'g-commander',
    tableName: 'Commander Night',
    gameType: 'Commander',
    winner: 'Cid',
    players: [{ name: 'Cid' }, { name: 'Dora', quit: true }],
  },
})

/** Newest save in the corpus, but played at a password-protected table. */
const PRIVATE: ReplayFileEntry = entry({
  gameId: 'g-private',
  savedAtMs: 1_710_000_000_000,
  meta: {
    gameId: 'g-private',
    tableName: 'Friends Only',
    gameType: 'Two Player Duel',
    players: [{ name: 'Eve' }, { name: 'Frank' }],
    private: true,
  },
})

describe('replayCandidateFromEntry', () => {
  it('maps sidecar metadata into a replay candidate', () => {
    const candidate = replayCandidateFromEntry(FULL)
    expect(candidate).toMatchObject({
      gameId: 'g-full',
      source: 'replay',
      format: 'Two Player Duel',
      tableName: 'Ranked Modern',
      winner: 'Alice',
      turns: 12,
      watchable: true,
      isTournament: false,
    })
    expect(candidate?.seats.map((seat) => seat.name)).toEqual(['Alice', 'Bob'])
    // The sidecar now names the seat types and ratings: the replay seats carry
    // them so the same four filters as a live candidate apply.
    expect(candidate?.seats.map((seat) => seat.human)).toEqual([true, true])
    expect(candidate?.seats.map((seat) => seat.elo)).toEqual([1650, 1500])
    expect(candidate?.timeLimitSeconds).toBe(2400)
  })

  it('leaves seat type, rating and time limit unknown on an old save', () => {
    const candidate = replayCandidateFromEntry(LEGACY)
    expect(candidate?.seats).toEqual([])
    expect(candidate?.timeLimitSeconds).toBeNull()
  })

  it('uses the game end as the recency value, falling back to the save time', () => {
    expect(replayCandidateFromEntry(FULL)?.savedAtMs).toBe(
      Date.parse('2023-11-14T22:31:20.000Z'),
    )
    expect(replayCandidateFromEntry(LEGACY)?.savedAtMs).toBe(1_690_000_000_000)
  })

  it('labels a legacy save by its id and keeps an empty format', () => {
    const candidate = replayCandidateFromEntry(LEGACY)
    expect(candidate?.tableName).toBe('g-legacy')
    expect(candidate?.format).toBe('')
    expect(candidate?.seats).toEqual([])
  })

  it('builds a seat-name label when the sidecar has no table name', () => {
    const candidate = replayCandidateFromEntry(entry({
      gameId: 'g-no-table',
      meta: { players: [{ name: 'Alice' }, { name: 'Bob' }] },
    }))
    expect(candidate?.tableName).toBe('Alice vs Bob')
  })

  it('rejects an empty game id', () => {
    expect(replayCandidateFromEntry(entry({ gameId: '' }))).toBeNull()
  })
})

describe('replayCandidatesFromFiles', () => {
  it('dedupes by game id and sorts newest first', () => {
    const candidates = replayCandidatesFromFiles([LEGACY, FULL, COMMANDER, FULL])
    expect(candidates.map((candidate) => candidate.gameId)).toEqual([
      'g-full',
      'g-legacy',
      'g-commander',
    ])
  })
})

describe('replay channel selection', () => {
  const all = replayCandidatesFromFiles([FULL, LEGACY, COMMANDER, PRIVATE])
  const failed = new Set<string>()

  it('starts with the newest eligible save', () => {
    expect(selectFirstReplay(all, criteria(), failed)?.gameId).toBe('g-full')
  })

  it('leaves a password-protected save out of the channel', () => {
    expect(all.map((candidate) => candidate.gameId)).toEqual(['g-full', 'g-legacy', 'g-commander'])
    expect(selectFirstReplay(all, criteria(), failed)?.gameId).not.toBe('g-private')
    expect(selectNextReplay(all, criteria(), 'g-full', failed)?.gameId).toBe('g-legacy')
    // A corpus of only private saves has nothing to play.
    expect(selectFirstReplay(replayCandidatesFromFiles([PRIVATE]), criteria(), failed)).toBeNull()
  })

  it('applies all four filters', () => {
    const commander = selectFirstReplay(all, criteria({ format: 'Commander' }), failed)
    expect(commander?.gameId).toBe('g-commander')
    expect(selectFirstReplay(all, criteria({ format: 'Nope' }), failed)).toBeNull()

    // One current save: 40-minute limit, two human seats rated 1650/1500.
    const current = replayCandidatesFromFiles([FULL])
    expect(selectFirstReplay(current, criteria({ maxTimeLimitSeconds: 50 * 60 }), failed)?.gameId).toBe('g-full')
    expect(selectFirstReplay(current, criteria({ maxTimeLimitSeconds: 30 * 60 }), failed)).toBeNull()
    expect(selectFirstReplay(current, criteria({ minElo: 1600 }), failed)?.gameId).toBe('g-full')
    expect(selectFirstReplay(current, criteria({ minElo: 1700 }), failed)).toBeNull()
    expect(selectFirstReplay(current, criteria({ population: 'humans' }), failed)?.gameId).toBe('g-full')
    expect(selectFirstReplay(current, criteria({ population: 'bots' }), failed)).toBeNull()
  })

  it('passes the three new filters for an old save with no field (unknown passes)', () => {
    const legacyOnly = replayCandidatesFromFiles([LEGACY])
    expect(selectFirstReplay(legacyOnly, criteria({ population: 'humans', minElo: 2000, maxTimeLimitSeconds: 60 }), failed)?.gameId)
      .toBe('g-legacy')
    expect(selectFirstReplay(legacyOnly, criteria({ format: 'Commander' }), failed)).toBeNull()
  })

  it('walks to the next older replay and wraps at the end', () => {
    expect(selectNextReplay(all, criteria(), 'g-full', failed)?.gameId).toBe('g-legacy')
    expect(selectNextReplay(all, criteria(), 'g-legacy', failed)?.gameId).toBe('g-commander')
    expect(selectNextReplay(all, criteria(), 'g-commander', failed)?.gameId).toBe('g-full')
  })

  it('falls back to the newest when the current save is gone', () => {
    expect(selectNextReplay(all, criteria(), 'g-missing', failed)?.gameId).toBe('g-full')
  })

  it('skips failed saves in both directions', () => {
    const withoutLegacy = new Set(['g-legacy'])
    expect(selectNextReplay(all, criteria(), 'g-full', withoutLegacy)?.gameId).toBe('g-commander')
    expect(selectFirstReplay(all, criteria(), withoutLegacy)?.gameId).toBe('g-full')
  })

  it('returns null for an empty corpus', () => {
    expect(selectFirstReplay([], criteria(), failed)).toBeNull()
    expect(selectNextReplay([], criteria(), 'g-full', failed)).toBeNull()
  })
})
