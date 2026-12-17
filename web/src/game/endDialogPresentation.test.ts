import { describe, expect, it } from 'vitest'
import { endDialogPresentation } from './endDialogPresentation'
import { makePlayer } from '../__fixtures__/gameViews'
import type { GameEndInfo } from '../net/types'

/** A 4-seat (Commander) table: the seat count must not change the rule. */
function fourSeats(): GameEndInfo['players'] {
  return ['p-hero', 'p-llm-a', 'p-llm-b', 'p-llm-c'].map((playerId) =>
    makePlayer({ playerId, name: playerId }),
  )
}

describe('endDialogPresentation', () => {
  it('llm_failure + won at a 4-player table -> forfeit victory', () => {
    const p = endDialogPresentation(
      { won: true, endReason: 'llm_failure', players: fourSeats() },
      false,
    )
    expect(p).toEqual({
      tone: 'victory',
      variant: 'victory_forfeit',
      kickerIcon: 'trophy',
      titleKey: 'victory_forfeit',
      noteKey: 'end_forfeit_note',
      announceWinner: true,
    })
  })

  it('llm_failure + lost -> plain defeat (the failing seat does not forfeit the opponent)', () => {
    const p = endDialogPresentation({ won: false, endReason: 'llm_failure' }, false)
    expect(p.variant).toBe('defeat')
    expect(p.tone).toBe('defeat')
    expect(p.kickerIcon).toBe('skull')
    expect(p.titleKey).toBe('defeat')
    expect(p.noteKey).toBeNull()
  })

  it('technical_error + won -> neutral server-error outcome, not an ordinary victory', () => {
    const p = endDialogPresentation(
      { won: true, endReason: 'technical_error', players: fourSeats() },
      false,
    )
    expect(p).toEqual({
      tone: 'neutral',
      variant: 'technical_error',
      kickerIcon: 'alert',
      titleKey: 'technical_error',
      noteKey: 'end_technical_note',
      announceWinner: true,
    })
    // The point of the arm: a server abort must not read as a win.
    expect(p.variant).not.toBe('victory')
    expect(p.titleKey).not.toBe('victory')
  })

  it('technical_error + lost -> the same neutral outcome (the abort voids the game for every seat)', () => {
    const p = endDialogPresentation({ won: false, endReason: 'technical_error' }, false)
    expect(p).toEqual({
      tone: 'neutral',
      variant: 'technical_error',
      kickerIcon: 'alert',
      titleKey: 'technical_error',
      noteKey: 'end_technical_note',
      announceWinner: true,
    })
  })

  it('seat_disconnected + won -> neutral disconnect outcome, not an ordinary victory', () => {
    const p = endDialogPresentation(
      { won: true, endReason: 'seat_disconnected', players: fourSeats() },
      false,
    )
    expect(p).toEqual({
      tone: 'neutral',
      variant: 'seat_disconnected',
      kickerIcon: 'alert',
      titleKey: 'seat_disconnected',
      noteKey: 'end_disconnect_note',
      announceWinner: false,
    })
    // Pinned decision: the results must not present it as a win.
    expect(p.variant).not.toBe('victory')
    expect(p.variant).not.toBe('victory_forfeit')
    expect(p.titleKey).not.toBe('victory')
    expect(p.tone).not.toBe('victory')
  })

  it('seat_disconnected + lost -> the same neutral outcome (the disconnect is the outcome, not a defeat)', () => {
    const p = endDialogPresentation({ won: false, endReason: 'seat_disconnected' }, false)
    expect(p).toEqual({
      tone: 'neutral',
      variant: 'seat_disconnected',
      kickerIcon: 'alert',
      titleKey: 'seat_disconnected',
      noteKey: 'end_disconnect_note',
      announceWinner: false,
    })
  })

  it.each(['concede', 'timeout', 'idle', 'quit', 'unknown'])(
    'endReason %s + won -> ordinary victory, no forfeit note',
    (endReason) => {
      const p = endDialogPresentation({ won: true, endReason }, false)
      expect(p).toEqual({
        tone: 'victory',
        variant: 'victory',
        kickerIcon: 'trophy',
        titleKey: 'victory',
        noteKey: null,
        announceWinner: true,
      })
    },
  )

  it('absent/undefined endReason + won -> ordinary victory (older server)', () => {
    for (const end of [{ won: true }, { won: true, endReason: undefined }, undefined] as const) {
      const p = endDialogPresentation(end, false)
      if (end === undefined) {
        // No payload at all: the dialog cannot claim a seated result.
        expect(p.variant).toBe('spectator')
        continue
      }
      expect(p.variant).toBe('victory')
      expect(p.titleKey).toBe('victory')
      expect(p.noteKey).toBeNull()
    }
  })

  it('spectator -> neutral Game Over, even if the payload carries a reason', () => {
    for (const end of [
      { won: true, endReason: 'llm_failure' },
      { won: false, endReason: 'concede' },
      { won: true, endReason: 'technical_error' },
    ]) {
      const p = endDialogPresentation(end, true)
      expect(p).toEqual({
        tone: 'neutral',
        variant: 'spectator',
        kickerIcon: 'trophy',
        titleKey: 'game_over',
        noteKey: null,
        announceWinner: true,
      })
    }
  })

  it('announces a winner for every outcome except the disconnect', () => {
    expect(endDialogPresentation({ won: true, endReason: 'seat_disconnected' }, false).announceWinner).toBe(false)
    expect(endDialogPresentation({ won: false, endReason: 'seat_disconnected' }, false).announceWinner).toBe(false)
    for (const end of [
      { won: true, endReason: 'technical_error' },
      { won: true, endReason: 'llm_failure' },
      { won: true, endReason: 'concede' },
      { won: false },
      { won: true },
    ] as const) {
      expect(endDialogPresentation(end, false).announceWinner).toBe(true)
    }
    expect(endDialogPresentation({ won: true }, true).announceWinner).toBe(true)
  })
})
