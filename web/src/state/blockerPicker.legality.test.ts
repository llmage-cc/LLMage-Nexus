import { describe, expect, it } from 'vitest'
import { combatFromSelect } from './gameUtils'
import type { GameView } from '../net/types'

/**
 * The declare-blockers prompt is a `GAME_SELECT` whose only legality datum is
 * `options.possibleBlockers`: every untapped creature with a free block slot
 * (`HumanPlayer.selectBlockers` -> `FilterCreatureForCombatBlock`, whose
 * `CanBlockPredicate` is about block *slots*, not about any attacker). The
 * pairwise check (`group.canBlock(blocker, game)`) runs server-side only after
 * a blocker is picked (`HumanPlayer.selectCombatGroup`) and reaches the client
 * as the follow-up `GAME_TARGET`'s `possibleTargets` ("Select attacker to
 * block"), which `parse.ts` renders verbatim.
 *
 * So the picker itself has nothing on the frame to filter with: a ground
 * creature is offered against a lone flyer, and picking it lands on a
 * zero-option target ask that only the optional-target "Finish" escapes.
 * The gap is pinned in ROADMAP.md §4.7 ("Block picker offers a blocker with
 * no legal attacker"); closing it needs the engine, not a client heuristic.
 */

function blockPrompt(possibleBlockers: string[]): unknown {
  return { options: { possibleBlockers } }
}

function flyerCombat(): GameView {
  return {
    combat: [{ attackers: { 'a-flyer': {} }, blockers: {}, defenderId: 'p-opp' }],
    players: [
      { playerId: 'p-me', name: 'Me', controlled: true, battlefield: {} },
      { playerId: 'p-opp', name: 'Foe', controlled: false, battlefield: {} },
    ],
  } as unknown as GameView
}

describe('blocker picker legality', () => {
  it('offers the server blocker list verbatim and never invents a legality filter', () => {
    const combat = combatFromSelect(blockPrompt(['b-flyer', 'b-ground']), flyerCombat())
    expect(combat?.mode).toBe('block')
    expect(combat?.selectable).toEqual(['b-flyer', 'b-ground'])
  })

  // Acceptance criterion of the issue, pinned as an expected failure: the
  // frame carries no per-blocker legality, so today both creatures are
  // offered. Flip this to `it` in the commit that consumes the engine's
  // per-blocker data (or an engine-narrowed `possibleBlockers`).
  it.fails('never offers a blocker that has no legal attacker (flying attacker, ground blocker)', () => {
    const combat = combatFromSelect(blockPrompt(['b-flyer', 'b-ground']), flyerCombat())
    expect(combat?.selectable).toEqual(['b-flyer'])
  })
})
