import type { SessionSlice } from './slices/session'
import { initialSession } from './slices/session'
import type { LobbySlice, LogChannel } from './slices/lobby'
import { initialLobby } from './slices/lobby'
import type { GameSlice } from './slices/game'
import { initialGame } from './slices/game'
import type { LimitedSlice } from './slices/limited'
import { initialLimited } from './slices/limited'
import type { ReplaySlice } from './slices/replay'
import { initialReplay } from './slices/replay'
import type { SettingsSlice } from './slices/settings'
import { initialSettings } from './slices/settings'
import type { TvSlice } from './slices/tv'
import { initialTv } from './slices/tv'

export type {
  SessionSlice,
  LogChannel, LogEntry, LobbySlice,
  CombatState, SideboardCard, SideboardScreenState, UserRequestButton,
  UserRequestView, CardViewerState, GameSlice,
  DraftState, TournamentState, ConstructState, LimitedSlice,
  ReplayState, ReplaySlice,
  SettingsState, SettingsSlice,
  TvSlice,
} from './slices'
export { initialTv } from './slices'

export interface AppState extends SessionSlice, LobbySlice, GameSlice, LimitedSlice, ReplaySlice, SettingsSlice, TvSlice {}

export const initialState: AppState = {
  ...initialSession,
  ...initialLobby,
  ...initialGame,
  ...initialLimited,
  ...initialReplay,
  ...initialSettings,
  ...initialTv,
}

let _state: AppState = initialState
const listeners = new Set<() => void>()
let logSeq = 0

export function setState(partial: Partial<AppState>) {
  _state = { ..._state, ...partial }
  listeners.forEach((l) => l())
}

export function getState(): AppState {
  return _state
}

export function addLog(from: string, text: string, gameId?: string, channel?: LogChannel, fromRoom?: boolean) {
  const ch: LogChannel = channel ?? (from === 'partida' ? 'game' : 'system')
  setState({ log: [..._state.log, { id: ++logSeq, time: Date.now(), from, text, gameId, channel: ch, ...(fromRoom ? { fromRoom } : {}) }].slice(-300) })
}

export { listeners }
