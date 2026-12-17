/**
 * Deterministic fixtures for the TV Mode fake-browser E2E (`e2e/tv-mode.spec.ts`).
 *
 * TV Mode is driven by lobby snapshots + watch RPCs, so a spec can either
 *   - drive the real controller through the UI (open games / loosen / follow),
 *     which needs a scenario that answers `getTables`, `watchTable` and
 *     `watchTournamentTable` with watch evidence (`WATCHGAME`), or
 *   - seed an already-reached session through the dev-only `window.__mageStore`
 *     and assert the mounted components (TvModeDialog / TvStatusBar /
 *     TvCountdown / GameEndDialog).
 *
 * Everything here is data + the FakeServer scenario; no product code.
 */
import { expect, type Page } from '@playwright/test'
import type { FakeConn, Scenario } from '../../fixtures/fake'
import type { GameEndInfo, GameView, TableView, TournamentView } from '../../src/net/types'
import { emptyTvSession, type TvCandidate, type TvSession } from '../../src/lobby/tv/contract'

export const TV_TABLE_A = 'tv-table-a'
export const TV_GAME_A = 'tv-game-a'
export const TV_TABLE_B = 'tv-table-b'
export const TV_GAME_B = 'tv-game-b'
export const TV_TABLE_C = 'tv-table-c'
export const TV_GAME_C = 'tv-game-c'
export const TV_TABLE_D = 'tv-table-d'
export const TV_GAME_D = 'tv-game-d'

export const TV_MATCH_A = 'tv-match-a'

interface TvTableOptions {
  tableId: string
  gameId: string
  tableName?: string
  gameType?: string
  tableState?: string
  humans?: string[]
  bots?: string[]
  generalRating?: number
  spectatorsAllowed?: boolean
  isTournament?: boolean
  matchId?: string | null
  gameStartTime?: number | null
  matchTimeLimitSeconds?: number | null
  tournamentId?: string | null
}

/** A lobby row with the additive TV metadata already populated. */
export function tvTable(opts: TvTableOptions): TableView {
  const humans = opts.humans ?? ['alice', 'bob']
  const bots = opts.bots ?? []
  const now = Date.now()
  const seats = [
    ...humans.map((name, index) => ({
      playerName: name,
      playerId: `p-${name}`,
      seatIndex: index,
      playerType: 'HUMAN',
      generalRating: opts.generalRating ?? 1600,
      constructedRating: opts.generalRating ?? 1600,
    })),
    ...bots.map((name, index) => ({
      playerName: name,
      playerId: `p-${name}`,
      seatIndex: humans.length + index,
      playerType: 'COMPUTER_MAD',
    })),
  ]
  return {
    tableId: opts.tableId,
    gameType: opts.gameType ?? 'Two Player Duel',
    deckType: 'Constructed - Modern',
    tableName: opts.tableName ?? opts.tableId,
    controllerName: 'host',
    additionalInfoShort: `${seats.length}/${seats.length}`,
    additionalInfoFull: '',
    createTime: now - 120_000,
    tableState: opts.tableState ?? 'DUELING',
    skillLevel: 'Casual',
    tableStateText: opts.tableState ?? 'Dueling',
    seatsInfo: `${seats.length}/${seats.length}`,
    isTournament: opts.isTournament ?? false,
    seats,
    games: [opts.gameId],
    currentGameId: opts.gameId,
    matchId: opts.matchId === undefined ? TV_MATCH_A : opts.matchId,
    gameStartTime: opts.gameStartTime === undefined ? now - 60_000 : opts.gameStartTime,
    matchTimeLimitSeconds:
      opts.matchTimeLimitSeconds === undefined ? 1800 : opts.matchTimeLimitSeconds,
    tournamentId: opts.tournamentId ?? null,
    quitRatio: '100',
    minimumRating: '0',
    limited: false,
    rated: false,
    passworded: false,
    spectatorsAllowed: opts.spectatorsAllowed ?? true,
  } as TableView & { tournamentId?: string | null }
}

/** A TV domain candidate (what the store holds in `tv.current`). */
export function tvCandidate(overrides: Partial<TvCandidate> = {}): TvCandidate {
  return {
    gameId: TV_GAME_A,
    tableId: TV_TABLE_A,
    roomId: 'room-fake',
    tournamentId: null,
    matchId: TV_MATCH_A,
    startedAt: Date.now() - 60_000,
    format: 'Two Player Duel',
    timeLimitSeconds: 1800,
    seats: [
      { playerId: 'p-alice', name: 'alice', human: true, elo: 1600 },
      { playerId: 'p-bob', name: 'bob', human: true, elo: 1500 },
    ],
    watchable: true,
    isTournament: false,
    ...overrides,
  }
}

/** A complete TvSession, so a seeded slice cannot depend on a previous test. */
export function tvSession(overrides: Partial<TvSession> = {}): TvSession {
  return { ...emptyTvSession, ...overrides }
}

type MageStore = {
  getState: () => { tv: TvSession | null; lobby?: { tables?: TableView[] } | null }
  setState: (patch: Record<string, unknown>) => void
}

/** Enter TV Mode through the lobby header and wait for the setup surface. */
export async function openTvMode(page: Page): Promise<void> {
  await page.getByTestId('tv-open').click()
  await expect(page.getByTestId('tv-dialog')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('tv-setup')).toBeVisible()
}

/** Replace the TV slice with a fully-specified session (dev store seam). */
export async function seedTv(page: Page, session: TvSession): Promise<void> {
  await page.evaluate((next) => {
    const candidate = (globalThis as unknown as { __mageStore?: MageStore }).__mageStore
    if (!candidate) throw new Error('window.__mageStore is missing (dev build required)')
    candidate.setState({ tv: next })
  }, session)
}

/** The live TV session as the UI sees it. */
export async function readTv(page: Page): Promise<TvSession | null> {
  return page.evaluate(() => {
    const candidate = (globalThis as unknown as { __mageStore?: MageStore }).__mageStore
    return candidate ? candidate.getState().tv : null
  })
}

/** Wait until the lobby snapshot carries exactly `count` tables. */
export async function waitForLobbyTables(page: Page, count: number): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const candidate = (globalThis as unknown as { __mageStore?: MageStore }).__mageStore
          return candidate?.getState().lobby?.tables?.length ?? -1
        }),
      { timeout: 10_000 },
    )
    .toBe(count)
}

type WatchState = {
  phase?: string
  gameId?: string | null
}

/**
 * Wait for the store evidence the TV transport treats as "the watcher
 * attached": `phase` spectating_pending/game with the candidate's game id.
 */
export async function waitForWatchEvidence(page: Page, gameId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const candidate = (globalThis as unknown as { __mageStore?: MageStore }).__mageStore
          const state = candidate?.getState() as unknown as WatchState | undefined
          return `${state?.phase ?? ''}:${state?.gameId ?? ''}`
        }),
      { timeout: 10_000 },
    )
    .toBe(`spectating_pending:${gameId}`)
}


export interface ReplayListing {
  directory: string
  exists: boolean
  files: Array<{
    gameId: string
    bytes: number
    savedAtMs: number
    meta?: {
      gameId?: string
      tableName?: string
      gameType?: string
      deckType?: string
      winner?: string
      turns?: number
      players?: Array<{ name: string; wins?: number | null; quit?: boolean; deck?: string }>
      startTime?: string
      endTime?: string
      savedAt?: string
    }
  }>
}

export interface TvScenarioOptions {
  tables?: TableView[]
  replayListings?: ReplayListing[]
  tournamentView?: TournamentView | null
  /**
   * When set, `getTournament` answers the view only for this id. A directory
   * row's `tableId` is the event table, not the tournament, so a client that
   * sends the table id must fail exactly as it does on the real server.
   */
  tournamentId?: string | null
  /** Connect capabilities block; the replay channel needs `llm: true`. */
  capabilities?: Record<string, unknown>
  /** The GameView every replay frame carries (omit = no replay verbs). */
  replayFrame?: GameView
  /**
   * One GameView per replay state index (omit = every frame carries `replayFrame`).
   * The last entry repeats past the end, so a spec can model `[on the stack, …,
   * resolved]` and let playback cross the resolution on its own 1 fps tick.
   */
  replayFrames?: GameView[]
  /** Frames per replay before REPLAY_DONE "end of replay" (default 3). */
  replayStateCount?: number
}

export interface TvScenarioControls {
  scenario: Scenario
  /** Table ids the browser asked to watch, in order (negative controls use it). */
  watchedTables: string[]
  /** Ids the browser passed to `getTournament`, in order. */
  tournamentLookups: string[]
  setTables(tables: TableView[]): void
  setReplayListings(listings: ReplayListing[]): void
  setTournamentView(view: TournamentView | null): void
  /** Emit END_GAME_INFO for a watched game (default: match continues). */
  emitGameEnd(gameId: string, options?: { matchOver?: boolean; winner?: string }): void
}

const DEFAULT_REPLAY_LISTING: ReplayListing = {
  directory: '/tmp/replays',
  exists: true,
  files: [],
}

/**
 * One controllable FakeServer scenario for all TV specs.
 *
 * `watchTable` / `watchTournamentTable` answer ok AND emit the `WATCHGAME`
 * frame the proxy sends when a watcher attaches; the TV transport requires
 * that evidence (an RPC ok alone is explicitly insufficient).
 */
export function tvScenario(options: TvScenarioOptions = {}): TvScenarioControls {
  let tables = options.tables ?? []
  let tournamentView = options.tournamentView ?? null
  const tournamentId = options.tournamentId ?? null
  let replayListings = options.replayListings ?? [DEFAULT_REPLAY_LISTING]
  const capabilities = options.capabilities ?? null
  const replayFrame = options.replayFrame ?? null
  const replayFrames = options.replayFrames ?? []
  const hasReplayFrame = replayFrame != null || replayFrames.length > 0
  const replayStateCount = options.replayStateCount ?? 3
  let replayLoaded: string | null = null
  let replayIndex = -1
  let conn: FakeConn | null = null
  const watchedTables: string[] = []
  const tournamentLookups: string[] = []

  const replayFrameAt = (stateIndex: number): GameView => {
    const source = replayFrames.length > 0
      ? replayFrames[Math.min(stateIndex, replayFrames.length - 1)]
      : (replayFrame as GameView)
    return {
      ...source,
      replayStateIndex: stateIndex,
      replayStateCount,
    }
  }

  /** Emits after the ack, like the proxy's callback following a result. */
  const emitLater = (active: FakeConn, method: string, data: unknown, objectId: string): void => {
    setTimeout(() => {
      if (active.isOpen()) active.event(method, data, objectId)
    }, 10)
  }

  const gameIdForTable = (tableId: string): string => {
    const table = tables.find((entry) => entry.tableId === tableId)
    const gameId = table?.currentGameId ?? table?.games[table.games.length - 1]
    return gameId ?? tableId
  }

  const scenario: Scenario = {
    onConnect(active) {
      conn = active
      active.raw({ type: 'connected', message: 'Proxy ready.' })
      active.raw({ type: 'info', message: 'Proxy ready.' })
    },
    onStart(active) {
      conn = active
      active.lobby(tables)
    },
    onAction(active, action, args, requestId) {
      switch (action) {
        case 'connect':
          active.ok(requestId, action, capabilities ? { capabilities } : {})
          break
        case 'getTables':
          active.ok(requestId, action, tables)
          break
        case 'getRoomChatId':
          active.ok(requestId, action, 'room-chat-tv')
          break
        case 'getTournament': {
          const asked = String(args.tournamentId ?? '')
          tournamentLookups.push(asked)
          active.ok(requestId, action, tournamentId == null || asked === tournamentId ? tournamentView : null)
          break
        }
        case 'watchTable':
        case 'watchTournamentTable': {
          const tableId = String(args.tableId ?? '')
          watchedTables.push(tableId)
          active.ok(requestId, action, true)
          const gameId = gameIdForTable(tableId)
          // The proxy follows the ack with WATCHGAME once the watcher attaches.
          setTimeout(() => {
            if (active.isOpen()) active.event('WATCHGAME', {}, gameId)
          }, 10)
          break
        }
        case 'stopWatching':
          active.ok(requestId, action, true)
          break
        case 'getReplayFiles': {
          const listing = replayListings.length > 1
            ? replayListings.shift()!
            : replayListings[0] ?? DEFAULT_REPLAY_LISTING
          active.ok(requestId, action, listing)
          break
        }
        case 'replayGame': {
          const gameId = String(args.gameId ?? '')
          replayLoaded = gameId
          replayIndex = -1
          active.ok(requestId, action, true)
          emitLater(active, 'REPLAY_GAME', {}, gameId)
          break
        }
        case 'startReplay': {
          const gameId = String(args.gameId ?? replayLoaded ?? '')
          replayIndex = 0
          active.ok(requestId, action, true)
          if (hasReplayFrame) emitLater(active, 'REPLAY_INIT', replayFrameAt(0), gameId)
          break
        }
        case 'replayNext': {
          const gameId = String(args.gameId ?? replayLoaded ?? '')
          replayIndex += 1
          active.ok(requestId, action, true)
          if (hasReplayFrame) {
            if (replayIndex < replayStateCount) {
              emitLater(active, 'REPLAY_UPDATE', replayFrameAt(replayIndex), gameId)
            } else {
              emitLater(active, 'REPLAY_DONE', 'end of replay', gameId)
            }
          }
          break
        }
        case 'replayPrevious': {
          const gameId = String(args.gameId ?? replayLoaded ?? '')
          replayIndex = Math.max(0, replayIndex - 1)
          active.ok(requestId, action, true)
          if (hasReplayFrame) emitLater(active, 'REPLAY_UPDATE', replayFrameAt(replayIndex), gameId)
          break
        }
        case 'replaySeek': {
          const gameId = String(args.gameId ?? replayLoaded ?? '')
          const stateIndex = Number(args.stateIndex ?? -1)
          active.ok(requestId, action, true)
          if (hasReplayFrame && Number.isInteger(stateIndex) && stateIndex >= 0 && stateIndex < replayStateCount) {
            replayIndex = stateIndex
            emitLater(active, 'REPLAY_UPDATE', replayFrameAt(stateIndex), gameId)
          }
          break
        }
        case 'stopReplay': {
          const gameId = String(args.gameId ?? replayLoaded ?? '')
          replayLoaded = null
          active.ok(requestId, action, true)
          emitLater(active, 'REPLAY_DONE', 'stopped replay', gameId)
          break
        }
        default:
          active.ok(requestId, action, {})
          break
      }
    },
  }

  return {
    scenario,
    watchedTables,
    tournamentLookups,
    setTables(next) {
      tables = next
      conn?.lobby(tables)
    },
    setReplayListings(next) {
      replayListings = next
    },
    setTournamentView(view) {
      tournamentView = view
    },
    emitGameEnd(gameId, opts = {}) {
      const matchOver = opts.matchOver === true
      const now = Date.now()
      const end: GameEndInfo = {
        gameInfo: `${opts.winner ?? 'alice'} has won the game`,
        matchInfo: `${opts.winner ?? 'alice'} has won the game`,
        startTime: now - 15 * 60_000,
        endTime: now,
        matchView: matchOver ? { endTime: now, result: '2-0' } : { endTime: null },
      }
      conn?.event('END_GAME_INFO', end, gameId)
    },
  }
}
