/**
 * Tipos TS del protocolo del proxy (Mage.Proxy).
 *
 * Vue types (mage.view.*) are generated from schema/contract.schema.json.
 * Run: node scripts/gen-types.mjs (or npm run gen-types).
 *
 * Proxy-specific types (envelopes, deck, events) stay here.
 * The Java↔TS contract is JsonUtil: field names are camelCase (Java reflection),
 * UUID/enums are strings, maps have string keys, dates are epoch millis.
 */

import type { LlmPromptFrame } from './types.generated'

export type UUID = string

// ─── Generated view types (from JsonUtil wire format) ────────────────────────
export type {
  GameView, PlayerView, CardView, PermanentView,
  MutateView,
  CardsView, SimpleCardsView, SimpleCardView,
  CounterView, ManaPoolView,
  CombatGroupView, ExileView, RevealedView,
  TableView, SeatView,
  RoomUsersView, UsersView, UserView,
  ChatMessage, GameEndInfo,
  PlayableObjectsList, PlayableObjectStats, PlayableObjectRecord,
  DraftView, DraftPickView, DraftClientMessage, DeckView, TableClientMessage,
  TournamentView, TournamentPlayerView, TournamentGameView, RoundView,
  MatchView, MatchPlayerView,
  LLMConversationView, LLMMessageView,
  LlmPromptFrame,
} from './types.generated'

// ─── Proxy envelope types (proxy → cliente) ─────────────────────────────────

export type ProxyMessage =
  | { type: 'connected'; message?: string; seq?: number }
  | { type: 'disconnected'; reason?: string; seq?: number }
  | { type: 'info'; message: string; seq?: number }
  | { type: 'error'; message: string; seq?: number }
  | LlmListErrorEnvelope
  | LlmPromptEnvelope
  | ServerLinkEnvelope
  | LobbyEnvelope
  | ResultEnvelope
  | EventEnvelope

/** The proxy lost its link to the XMage server and logs the session in again
 *  (`lost` → `retrying` per attempt → `restored` | `failed`). */
export interface ServerLinkEnvelope {
  type: 'serverLink'
  state: 'lost' | 'retrying' | 'restored' | 'failed'
  attempt?: number
  /** `superseded`: another login of the same account took the session over. */
  reason?: 'superseded'
  seq?: number
}

/** Broadcast del lobby, cada ~2 s. */
export interface LobbyEnvelope {
  type: 'lobby'
  roomId?: UUID
  tables: import('./types.generated').TableView[]
  users:
    | import('./types.generated').RoomUsersView
    | import('./types.generated').RoomUsersView[]
    | import('./types.generated').UsersView[]
  serverMessages: string[]
}

/** Respuesta a una acción (una promesa por action+callId en el cliente). */
export interface ResultEnvelope {
  type: 'result'
  action: string
  requestId?: string | number
  ok: boolean
  data?: unknown
  error?: string
  errorCode?: string
}

/** Callback del servidor XMage reexpuesto (method = nombre del método MageClient). */
export interface EventEnvelope {
  type: 'event'
  /** Position in the proxy session's stream (absent on replays sent to one connection). */
  seq?: number
  method: string
  messageId: number
  objectId?: UUID | null
  data?: unknown
}

/**
 * Typed failure frame for an LLM list verb (`fetchModels` / `fetchPersonalities`).
 * The proxy answers a list-verb failure with THIS frame — carrying the requestId —
 * and never with the generic `error` frame: the picker's loading flag is cleared
 * only by a typed reply, so a generic error would leave it spinning forever. The
 * Gateway resolves the pending request from this frame (see `typedErrorToResult`).
 */
export interface LlmListErrorEnvelope {
  type: 'models_error' | 'personalities_error'
  action?: string
  requestId?: string | number
  ok?: boolean
  errorCode?: string
  message: string
}

/**
 * Typed server→client frame: the server asks THIS browser to run an LLM
 * provider call with the user's locally-stored key. The frame shape is
 * `LlmPromptFrame` in schema/contract.schema.json; the proxy relays
 * the fork-only `LLM_PROMPT` callback as this envelope, never as the generic
 * `event` envelope. The payload carries NO key: the browser attaches the key
 * it stored under `clientKeyTag`. The client answers with the `llm_decision`
 * or `llm_error` transport verbs (see net/commands.ts).
 */
export interface LlmPromptEnvelope extends LlmPromptFrame {
  seq?: number
}

// ─── Chat ────────────────────────────────────────────────────────────────────

export interface ChatMessageEvent {
  chatId: UUID
  username: string
  message: string
  messageType?: string
  soundToPlay?: string
  /** epoch ms del servidor (puede faltar en mensajes locales/antiguos: usar hora de recepción) */
  time?: number
}

// ─── Mazo JSON (proxy) ───────────────────────────────────────────────────────

export interface DeckJson {
  name: string
  cards: DeckCardEntry[]
  sideboard: DeckCardEntry[]
  /** Comandantes designados (1-2): el proxy los mueve al banquillo que XMage espera. */
  commanders?: DeckCardEntry[]
}

export interface DeckCardEntry {
  cardName: string
  setCode: string
  cardNumber: string
  amount: number
}

// ─── Validación de mazos (validateDeck del proxy) ────────────────────────────

/** Informe de commanderEligibility (clases reales de XMage del proxy). ready=false => BD no disponible. */
export interface CommanderEligibilityResult {
  ready: boolean
  results: { name: string; eligible: boolean }[]
}

/** Error crudo del DeckValidator oficial de XMage (texto oficial, en inglés). */
export interface XmageFormatError {
  type: 'PRIMARY' | 'DECK_SIZE' | 'BANNED' | 'WRONG_SET' | 'OTHER' | string
  group?: string
  message?: string
  cardName?: string
}

/**
 * Informe de validateDeckFormat (DeckValidator oficial de XMage del proxy).
 * ready=false => BD de cartas no disponible; supported=false => sin validador
 * para ese formato (el cliente mantiene su validación local).
 */
export interface DeckFormatValidationResult {
  ready: boolean
  supported: boolean
  valid: boolean
  validator: string
  errors: XmageFormatError[]
}

/** Impresión que elige XMage para un nombre (resolvePrintings del proxy). */
export interface XmagePrintingResolution {
  name: string
  found: boolean
  /** Nombre canónico en XMage (p.ej. "Fire // Ice") */
  cardName?: string
  setCode?: string
  cardNumber?: string
}

/** Informe de resolvePrintings. ready=false => BD de cartas del proxy no disponible. */
export interface ResolvePrintingsResult {
  ready: boolean
  results: XmagePrintingResolution[]
}

/** Informe de cardPrintings: impresiones implementadas en XMage (vacía => no implementada). */
export interface CardPrintingsResult {
  ready: boolean
  results: { name: string; printings: { setCode: string; cardNumber: string }[] }[]
}

/** Motivo por el que el servidor rechazaría una carta ("Card not found"). */
export type DeckIssueReason = 'UNIMPLEMENTED' | 'OUTDATED_PRINTING'

/** Impresión alternativa implementada en el servidor (reparación con un clic). */
export interface DeckPrintingSuggestion {
  cardName: string
  setCode: string
  cardNumber: string
}

/** Raw printing the client sent that the proxy normalized before validating (e.g. PWOE #242s → WOE #242s). */
export interface DeckPrintingSource {
  setCode: string
  cardNumber: string
}

/** Carta que el servidor rechazará al unirse ("Card not found"). */
export interface DeckMissingCard extends DeckCardEntry {
  reason: DeckIssueReason
  suggestions?: DeckPrintingSuggestion[]
  sources?: DeckPrintingSource[]
}

/** Carta aceptada pero que el servidor carga como OTRA carta (set/número de otra). */
export interface DeckMismatchCard extends DeckCardEntry {
  resolvedName: string
  suggestions?: DeckPrintingSuggestion[]
  sources?: DeckPrintingSource[]
}

/** Informe de validateDeck. ready=false => BD de cartas del proxy no disponible. */
export interface DeckValidationResult {
  ready: boolean
  missing: DeckMissingCard[]
  mismatches: DeckMismatchCard[]
  /** mazo sin las cartas rechazadas (solo si missing > 0) */
  fixedDeck?: DeckJson
}

// ─── Fin de partida / match (GameEndView del servidor) ───────────────────────

/** Evento SIDEBOARD del servidor (match best-of-N entre partidas). */
export interface SideboardEvent {
  deck?: {
    name?: string
    cards?: Record<string, unknown>
    sideboard?: Record<string, unknown>
  }
  currentTableId?: string
  parentTableId?: string
  roomId?: string
  time?: number
  flag?: boolean
}

// ─── Partidas Finalizadas (MatchView del servidor) ───────────────────────────
// The wire shape is generated from schema/contract.schema.json and re-exported
// above (`MatchView`, `MatchPlayerView`): JsonUtil writes MatchView field names
// 1:1 and serializes Date as epoch millis. Every field stays optional so a
// stock server (no `playerList`) and an unfinished match (no `endTime`) remain
// representable without approximating missing data.

// ─── Métodos de evento del servidor (MageClient) más comunes ────────────────

export const EVENT_METHODS = {
  gameInit: 'GAME_INIT',
  gameUpdate: 'GAME_UPDATE',
  gameUpdateAndInform: 'GAME_UPDATE_AND_INFORM',
  gameAsk: 'GAME_ASK',
  gameSelect: 'GAME_SELECT',
  gameTarget: 'GAME_TARGET',
  gameTargetPlayer: 'GAME_TARGET_PLAYER',
  gameTargetAmount: 'GAME_TARGET_AMOUNT',
  gamePlayMana: 'GAME_PLAY_MANA',
  gamePlayXMana: 'GAME_PLAY_XMANA',
  gameChooseAbility: 'GAME_CHOOSE_ABILITY',
  gameChooseMode: 'GAME_CHOOSE_MODE',
  gameChoosePile: 'GAME_CHOOSE_PILE',
  gameChooseCards: 'GAME_CHOOSE_CARDS',
  gameChooseColor: 'GAME_CHOOSE_COLOR',
  gameSelectCards: 'GAME_SELECT_CARDS',
  gameSelectTargets: 'GAME_SELECT_TARGETS',
  gameGetAmount: 'GAME_GET_AMOUNT',
  gameGetMultiAmount: 'GAME_GET_MULTI_AMOUNT',
  gameSelectPlayer: 'GAME_SELECT_PLAYER',
  gameChooseOne: 'GAME_CHOOSE_ONE',
  gameChooseNumber: 'GAME_CHOOSE_NUMBER',
  gameChooseString: 'GAME_CHOOSE_STRING',
  gameChooseBetween: 'GAME_CHOOSE_BETWEEN',
  gameChooseCardsOrder: 'GAME_CHOOSE_CARDS_ORDER',
  gameEnd: 'GAME_END',
  gameOver: 'GAME_OVER',
  endGameInfo: 'END_GAME_INFO',
  sideboard: 'SIDEBOARD',
  chat: 'CHATMESSAGE',
  serverMessage: 'SERVER_MESSAGE',
  joinedTable: 'JOINED_TABLE',
  startGame: 'START_GAME',
  replayGame: 'REPLAY_GAME',
  replayInit: 'REPLAY_INIT',
  replayUpdate: 'REPLAY_UPDATE',
  replayDone: 'REPLAY_DONE',
} as const
