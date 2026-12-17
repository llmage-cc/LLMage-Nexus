import { describe, expect, it } from 'vitest'
import { appPhase } from './appPhase'

describe('appPhase', () => {
  it('maps every session phase to one of the five observable app phases', () => {
    expect(appPhase('idle')).toBe('idle')
    expect(appPhase('connecting')).toBe('connecting')
    expect(appPhase('lobby')).toBe('lobby')
    expect(appPhase('spectating_pending')).toBe('watching')
    expect(appPhase('staging')).toBe('watching')
    expect(appPhase('game')).toBe('game')
  })
})
