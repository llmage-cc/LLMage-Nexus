import type { SessionSlice } from './state/slices/session'

export type AppPhase = 'idle' | 'connecting' | 'lobby' | 'watching' | 'game'

export function appPhase(phase: SessionSlice['phase']): AppPhase {
  if (phase === 'staging' || phase === 'spectating_pending') return 'watching'
  return phase
}
