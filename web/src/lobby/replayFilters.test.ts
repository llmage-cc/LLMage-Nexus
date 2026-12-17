/**
 * Saved-replay filter policy: the four criteria the TV replay channel and the
 * replay browser apply, against the sidecar fields the engine writes.
 */
import { describe, expect, it } from 'vitest'
import type { ReplayFileMeta } from '../net/commands'
import {
  defaultReplayFilters,
  highestReplayRating,
  isPrivateSidecar,
  parsePlayerTypes,
  parseRatings,
  replayPassesFilters,
  replayPopulation,
  timeLimitSecondsFromMeta,
  type ReplayFacts,
} from './replayFilters'

function meta(over: Partial<ReplayFileMeta> = {}): ReplayFileMeta {
  return { players: [{ name: 'Alice' }, { name: 'Bob' }], ...over }
}

function facts(over: Partial<ReplayFacts> = {}): ReplayFacts {
  return {
    format: 'Two Player Duel',
    playerTypes: null,
    ratings: null,
    timeLimitSeconds: null,
    ...over,
  }
}

describe('sidecar parsing', () => {
  it('reads the new fields of a current save', () => {
    const m = meta({
      playerTypes: ['HUMAN', 'COMPUTER_MAD'],
      ratings: [1650, 0],
      timeLimitMin: 40,
      private: true,
    })
    expect(parsePlayerTypes(m, 2)).toEqual(['HUMAN', 'COMPUTER_MAD'])
    expect(parseRatings(m, 2)).toEqual([1650, 0])
    expect(timeLimitSecondsFromMeta(m)).toBe(2400)
    expect(isPrivateSidecar(m)).toBe(true)
  })

  it('treats an old save (none of the fields) as unknown, never private', () => {
    const m = meta()
    expect(parsePlayerTypes(m, 2)).toBeNull()
    expect(parseRatings(m, 2)).toBeNull()
    expect(timeLimitSecondsFromMeta(m)).toBeNull()
    expect(isPrivateSidecar(m)).toBe(false)
    expect(isPrivateSidecar(undefined)).toBe(false)
  })

  it('does not trust arrays that are not aligned with the player list', () => {
    expect(parsePlayerTypes(meta({ playerTypes: ['HUMAN'] }), 2)).toBeNull()
    expect(parseRatings(meta({ ratings: [1600] }), 2)).toBeNull()
    expect(parsePlayerTypes(meta({ playerTypes: ['HUMAN', 7 as never] }), 2)).toBeNull()
    expect(parseRatings(meta({ ratings: [1600, 'x' as never] }), 2)).toBeNull()
  })

  it('keeps a null time limit and an explicit zero as different values', () => {
    expect(timeLimitSecondsFromMeta(meta({ timeLimitMin: null }))).toBeNull()
    expect(timeLimitSecondsFromMeta(meta({ timeLimitMin: 0 }))).toBe(0)
  })
})

describe('population and rating derivation', () => {
  it('classifies the player types', () => {
    expect(replayPopulation(['HUMAN', 'HUMAN'])).toBe('humans')
    expect(replayPopulation(['COMPUTER_MAD', 'COMPUTER_MONTE_CARLO'])).toBe('bots')
    expect(replayPopulation(['HUMAN', 'COMPUTER_MAD'])).toBe('mixed')
    expect(replayPopulation(null)).toBe('unknown')
    expect(replayPopulation([])).toBe('unknown')
  })

  it('takes the highest measured rating of the human seats only', () => {
    expect(highestReplayRating(facts({ ratings: [1650, 1500] }))).toBe(1650)
    expect(highestReplayRating(facts({ ratings: [0, 0] }))).toBeNull()
    expect(highestReplayRating(facts({ ratings: null }))).toBeNull()
    // A bot seat never contributes, even when the sidecar carries a rating for it.
    expect(
      highestReplayRating(facts({ playerTypes: ['COMPUTER_MAD', 'HUMAN'], ratings: [2200, 1500] })),
    ).toBe(1500)
  })
})

describe('replayPassesFilters', () => {
  it('passes everything when no filter is set', () => {
    expect(replayPassesFilters(facts(), defaultReplayFilters)).toBe(true)
    expect(replayPassesFilters(facts({ format: '', ratings: [0] }), defaultReplayFilters)).toBe(true)
  })

  it('applies the format filter as an exact match', () => {
    expect(replayPassesFilters(facts(), { ...defaultReplayFilters, format: 'Commander' })).toBe(false)
    expect(replayPassesFilters(facts({ format: 'Commander' }), { ...defaultReplayFilters, format: 'Commander' })).toBe(true)
  })

  it('passes the three new filters when the old save has no field (unknown passes)', () => {
    const old = facts({ format: '', playerTypes: null, ratings: null, timeLimitSeconds: null })
    expect(replayPassesFilters(old, { ...defaultReplayFilters, population: 'humans' })).toBe(true)
    expect(replayPassesFilters(old, { ...defaultReplayFilters, population: 'bots' })).toBe(true)
    expect(replayPassesFilters(old, { ...defaultReplayFilters, minElo: 1900 })).toBe(true)
    expect(replayPassesFilters(old, { ...defaultReplayFilters, maxTimeLimitSeconds: 1800 })).toBe(true)
  })

  it('applies the player-type filter to a current save', () => {
    const humans = facts({ playerTypes: ['HUMAN', 'HUMAN'] })
    const bots = facts({ playerTypes: ['COMPUTER_MAD', 'COMPUTER_MAD'] })
    const mixed = facts({ playerTypes: ['HUMAN', 'COMPUTER_MAD'] })
    expect(replayPassesFilters(humans, { ...defaultReplayFilters, population: 'humans' })).toBe(true)
    expect(replayPassesFilters(bots, { ...defaultReplayFilters, population: 'humans' })).toBe(false)
    expect(replayPassesFilters(bots, { ...defaultReplayFilters, population: 'bots' })).toBe(true)
    expect(replayPassesFilters(humans, { ...defaultReplayFilters, population: 'bots' })).toBe(false)
    expect(replayPassesFilters(mixed, { ...defaultReplayFilters, population: 'humans' })).toBe(false)
    expect(replayPassesFilters(mixed, { ...defaultReplayFilters, population: 'bots' })).toBe(false)
    expect(replayPassesFilters(mixed, { ...defaultReplayFilters, population: 'all' })).toBe(true)
  })

  it('applies the rating filter to a current save', () => {
    expect(replayPassesFilters(facts({ ratings: [1650, 1500] }), { ...defaultReplayFilters, minElo: 1600 })).toBe(true)
    expect(replayPassesFilters(facts({ ratings: [1450, 1500] }), { ...defaultReplayFilters, minElo: 1600 })).toBe(false)
    // Present but unmeasured ratings are still unknown, not a measured zero.
    expect(replayPassesFilters(facts({ ratings: [0, 0] }), { ...defaultReplayFilters, minElo: 1600 })).toBe(true)
  })

  it('applies the time-limit filter to a current save', () => {
    expect(replayPassesFilters(facts({ timeLimitSeconds: 1800 }), { ...defaultReplayFilters, maxTimeLimitSeconds: 1800 })).toBe(true)
    expect(replayPassesFilters(facts({ timeLimitSeconds: 3000 }), { ...defaultReplayFilters, maxTimeLimitSeconds: 1800 })).toBe(false)
    // 0 is XMage's "no limit": it passes every maximum.
    expect(replayPassesFilters(facts({ timeLimitSeconds: 0 }), { ...defaultReplayFilters, maxTimeLimitSeconds: 1800 })).toBe(true)
    expect(replayPassesFilters(facts({ timeLimitSeconds: null }), { ...defaultReplayFilters, maxTimeLimitSeconds: 1800 })).toBe(true)
  })
})
