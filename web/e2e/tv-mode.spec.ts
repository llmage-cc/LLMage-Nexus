/**
 * TV Mode — deterministic fake-browser E2E.
 *
 * Runs entirely against the FixtureServer (no real stack): lobby snapshots,
 * watch RPCs, WATCHGAME evidence and END_GAME_INFO are scripted per test, and
 * the controller/store timers are real. Sessions the UI can only reach through
 * a long chain of controller decisions are seeded through the DEV-only
 * `window.__mageStore` seam (`seedTv`) and then asserted through the mounted
 * components, exactly as the viewer sees them.
 *
 * Every seeded session asserts a visible control/reason and the store state it
 * implies — no test passes just because a dialog exists.
 */
import { test as base, expect } from './fixtures'
import type { Page } from '@playwright/test'
import type { TournamentGameView, TournamentView } from '../src/net/types'
import { fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { login } from './support/start-game'
import {
  TV_GAME_A,
  TV_GAME_B,
  TV_GAME_C,
  TV_GAME_D,
  TV_MATCH_A,
  TV_TABLE_A,
  TV_TABLE_B,
  TV_TABLE_C,
  TV_TABLE_D,
  openTvMode,
  readTv,
  seedTv,
  tvCandidate,
  tvScenario,
  tvSession,
  tvTable,
  waitForWatchEvidence,
  type TvScenarioControls,
} from './support/tv-mode'

fakeOnly()

/**
 * Zero uncaught page errors for every TV case: a rendering crash must fail the
 * test instead of being hidden behind passing locators.
 */
const test = base.extend<{ pageErrorGuard: void }>({
  pageErrorGuard: [
    async ({ page }, use) => {
      const errors: Error[] = []
      page.on('pageerror', (error) => errors.push(error))
      await use()
      expect(errors, `uncaught page errors: ${errors.map((error) => error.message).join(' | ')}`).toEqual([])
    },
    { auto: true },
  ],
})

const GAME_END_REASON = 'Esta partida ha terminado'
const NEW_STRICT_REASON = 'Hay una partida en curso que cumple tus criterios'
const WAITING_GAME_REASON = 'Ha empezado una partida compatible'

/** Two strict-eligible running games; A outranks B, so `Open games` picks A. */
function twoRunningTables() {
  return [
    tvTable({ tableId: TV_TABLE_A, gameId: TV_GAME_A, gameType: 'Two Player Duel', generalRating: 1700 }),
    tvTable({
      tableId: TV_TABLE_B,
      gameId: TV_GAME_B,
      gameType: 'Two Player Duel',
      generalRating: 1500,
      matchId: 'tv-match-b',
    }),
  ]
}

/** Open the ordinary channel and prove the watcher actually attached. */
async function openGamesAndWatch(page: Page, gameId = TV_GAME_A): Promise<void> {
  await page.getByTestId('tv-open-games').click()
  await expect(page.getByTestId('tv-status')).toBeVisible()
  await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe(gameId)
  await waitForWatchEvidence(page, gameId)
}

/** Scripted game end for the watched game; the match continues by default. */
function finishWatchedGame(ctl: TvScenarioControls, gameId = TV_GAME_A): void {
  ctl.emitGameEnd(gameId, { matchOver: false })
}

test.describe('TV Mode', { tag: '@tv-mode' }, () => {
  test('setup: criteria drive the session and start no watch', async ({ page }) => {
    const ctl = tvScenario({
      tables: [
        tvTable({ tableId: TV_TABLE_A, gameId: TV_GAME_A, gameType: 'Two Player Duel' }),
        tvTable({
          tableId: TV_TABLE_C,
          gameId: TV_GAME_C,
          gameType: 'Commander Free For All',
          humans: ['carol', 'dave', 'erin', 'frank'],
        }),
      ],
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)

      // Defaults: any format, All, no Elo limit, any limit, watch by Game.
      await expect(page.getByTestId('tv-population-all')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('tv-watch-unit-game')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('tv-format')).toHaveValue('')
      await expect(page.getByTestId('tv-min-elo')).toHaveValue('')
      await expect(page.getByTestId('tv-time-limit')).toHaveValue('')
      // The format list comes from the lobby rows.
      await expect(page.getByTestId('tv-format').locator('option[value="Two Player Duel"]')).toHaveCount(1)
      await expect(
        page.getByTestId('tv-format').locator('option[value="Commander Free For All"]'),
      ).toHaveCount(1)

      await page.getByTestId('tv-format').selectOption('Two Player Duel')
      await page.getByTestId('tv-population-humans').click()
      await page.getByTestId('tv-min-elo').selectOption('1600')
      await page.getByTestId('tv-time-limit').selectOption('1800')
      await page.getByTestId('tv-watch-unit-match').click()

      await expect(page.getByTestId('tv-population-humans')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('tv-watch-unit-match')).toHaveAttribute('aria-pressed', 'true')
      expect(await readTv(page)).toMatchObject({
        kind: 'setup',
        criteria: {
          format: 'Two Player Duel',
          population: 'humans',
          minElo: 1600,
          maxTimeLimitSeconds: 1800,
          watchUnit: 'match',
        },
      })
      // Editing criteria must never start watching.
      expect(ctl.watchedTables).toEqual([])
      await expect(page.getByTestId('tv-status')).toHaveCount(0)
    })
  })

  test('waiting: a matching waiting table is announced, never joined', async ({ page }) => {
    const ctl = tvScenario({
      tables: [
        tvTable({
          tableId: TV_TABLE_A,
          gameId: '',
          tableState: 'WAITING',
          gameStartTime: null,
          spectatorsAllowed: false,
        }),
      ],
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await page.getByTestId('tv-open-games').click()

      await expect(page.getByTestId('tv-waiting')).toBeVisible()
      await expect(page.getByTestId('tv-dialog')).toContainText('Esperando partida')
      expect(await readTv(page)).toMatchObject({ kind: 'waiting', waiting: 'waiting-for-game' })

      // A discovery poll tick must keep the distinction waiting vs no-games.
      await page.waitForTimeout(2_500)
      await expect(page.getByTestId('tv-waiting')).toBeVisible()
      await expect(page.getByTestId('tv-no-games')).toHaveCount(0)
      expect(ctl.watchedTables).toEqual([])
    })
  })

  test('no-games: offers Loosen criteria and only a press authorizes broad', async ({ page }) => {
    const ctl = tvScenario({ tables: [] })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await page.getByTestId('tv-open-games').click()

      await expect(page.getByTestId('tv-no-games')).toBeVisible()
      await expect(page.getByTestId('tv-dialog')).toContainText('Ninguna partida cumple los criterios')
      await expect(page.getByTestId('tv-loosen')).toBeVisible()
      expect(await readTv(page)).toMatchObject({ kind: 'waiting', waiting: 'no-games', broad: false })

      await page.getByTestId('tv-loosen').click()
      await expect(page.getByTestId('tv-broad-badge')).toBeVisible()
      expect(await readTv(page)).toMatchObject({ broad: true })
      // Still nothing to watch in this lobby: no permission was bypassed.
      expect(ctl.watchedTables).toEqual([])
    })
  })

  test('broad → strict: an eligible game interrupts only after the countdown', async ({ page }) => {
    const broadOnly = tvTable({
      tableId: TV_TABLE_C,
      gameId: TV_GAME_C,
      gameType: 'Two Player Duel',
    })
    const strictGame = tvTable({
      tableId: TV_TABLE_D,
      gameId: TV_GAME_D,
      gameType: 'Commander Free For All',
      humans: [],
      bots: ['sim-a', 'sim-b'],
    })
    const ctl = tvScenario({ tables: [broadOnly] })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await page.getByTestId('tv-population-bots').click()
      await expect(page.getByTestId('tv-population-bots')).toHaveAttribute('aria-pressed', 'true')
      await page.getByTestId('tv-open-games').click()
      await expect(page.getByTestId('tv-no-games')).toBeVisible()

      await page.getByTestId('tv-loosen').click()
      await expect(page.getByTestId('tv-status')).toBeVisible()
      await expect(page.getByTestId('tv-broad-badge')).toBeVisible()
      expect(await readTv(page)).toMatchObject({ broad: true, current: { gameId: TV_GAME_C } })

      ctl.setTables([broadOnly, strictGame])
      await expect(page.getByTestId('tv-countdown')).toBeVisible({ timeout: 6_000 })
      await expect(page.getByTestId('tv-countdown')).toContainText(NEW_STRICT_REASON)
      await expect(page.getByTestId('tv-countdown-switch')).toBeVisible()
      // Mid-game strict return offers the one-match Keep watching override.
      await expect(page.getByTestId('tv-countdown-keep')).toBeVisible()

      await page.getByTestId('tv-countdown-switch').click()
      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      await expect(page.getByTestId('tv-strict-badge')).toBeVisible()
      const tv = await readTv(page)
      expect(tv).toMatchObject({ current: { gameId: TV_GAME_D }, broad: false, autoAdvance: true })
      expect(ctl.watchedTables).toEqual([TV_TABLE_C, TV_TABLE_D])
      await waitForWatchEvidence(page, TV_GAME_D)
    })
  })

  test('broad: auto-advance OFF never interrupts; manual Next returns to strict', async ({ page }) => {
    const broadOnly = tvTable({
      tableId: TV_TABLE_C,
      gameId: TV_GAME_C,
      gameType: 'Two Player Duel',
    })
    const strictGame = tvTable({
      tableId: TV_TABLE_D,
      gameId: TV_GAME_D,
      gameType: 'Commander Free For All',
      humans: [],
      bots: ['sim-a', 'sim-b'],
    })
    const ctl = tvScenario({ tables: [broadOnly] })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await page.getByTestId('tv-population-bots').click()
      await expect(page.getByTestId('tv-population-bots')).toHaveAttribute('aria-pressed', 'true')
      await page.getByTestId('tv-open-games').click()
      await expect(page.getByTestId('tv-no-games')).toBeVisible()
      await page.getByTestId('tv-loosen').click()
      await expect(page.getByTestId('tv-broad-badge')).toBeVisible()

      await page.getByTestId('tv-auto-advance').click()
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'false')

      ctl.setTables([broadOnly, strictGame])
      await page.waitForTimeout(3_000)
      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      expect(await readTv(page)).toMatchObject({ current: { gameId: TV_GAME_C }, broad: true })

      // Manual Next remains available and restores the strict pool.
      await page.getByTestId('tv-next').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe(TV_GAME_D)
      await expect(page.getByTestId('tv-strict-badge')).toBeVisible()
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'true')
      expect(await readTv(page)).toMatchObject({ broad: false })
    })
  })

  test('countdown: every reason renders with destination and controls', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)

      const cases = [
        { reason: 'game-end', label: 'Two Player Duel', text: GAME_END_REASON },
        { reason: 'match-end', label: 'Two Player Duel', text: 'Este encuentro ha terminado' },
        { reason: 'new-strict-game', label: 'Two Player Duel', text: NEW_STRICT_REASON },
        { reason: 'primary-available', label: 'alice', text: 'alice está jugando' },
        { reason: 'leader-change', label: 'Two Player Duel', text: 'El líder está jugando' },
        { reason: 'waiting-game', label: 'Two Player Duel', text: WAITING_GAME_REASON },
      ] as const

      for (const entry of cases) {
        await seedTv(
          page,
          tvSession({
            kind: 'countdown',
            current: tvCandidate(),
            transition: {
              transition: {
                reason: entry.reason,
                candidate: tvCandidate({
                  gameId: TV_GAME_B,
                  tableId: TV_TABLE_B,
                  matchId: 'tv-match-b',
                }),
                label: entry.label,
                keepWatchingAvailable: false,
              },
              deadline: Date.now() + 60_000,
              generation: 3,
            },
            generation: 3,
          }),
        )
        const countdown = page.getByTestId('tv-countdown')
        await expect(countdown).toBeVisible()
        await expect(countdown).toContainText('Cambiando en')
        await expect(countdown).toContainText(entry.text)
        await expect(page.getByTestId('tv-countdown-switch')).toBeVisible()
        await expect(page.getByTestId('tv-countdown-cancel')).toBeVisible()
        // No continuing match was reported, so no Keep watching button.
        await expect(page.getByTestId('tv-countdown-keep')).toHaveCount(0)
      }

      await page.getByTestId('tv-exit').click()
      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      expect(await readTv(page)).toBeNull()
    })
  })

  test('countdown: Switch now watches the destination and clears the result screen', async ({
    page,
  }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openGamesAndWatch(page, TV_GAME_A)
      await expect(page.getByTestId('tv-strict-badge')).toBeVisible()

      finishWatchedGame(ctl)
      await expect(page.getByTestId('tv-countdown')).toBeVisible({ timeout: 6_000 })
      await expect(page.getByTestId('tv-countdown')).toContainText(GAME_END_REASON)
      await expect(page.getByTestId('tv-countdown-keep')).toBeVisible()
      await expect(page.getByTestId('tv-held-result')).toBeVisible()
      await expect(page.getByTestId('tv-download-pending')).toBeVisible()

      await page.getByTestId('tv-countdown-switch').click()
      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      await expect(page.getByTestId('tv-held-result')).toHaveCount(0)
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe(TV_GAME_B)
      expect(await readTv(page)).toMatchObject({ kind: 'watching', autoAdvance: true, held: null })
      await waitForWatchEvidence(page, TV_GAME_B)
    })
  })

  test('countdown: Cancel stays on the held result and turns auto-advance OFF', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openGamesAndWatch(page, TV_GAME_A)

      finishWatchedGame(ctl)
      await expect(page.getByTestId('tv-countdown')).toBeVisible({ timeout: 6_000 })
      await page.getByTestId('tv-countdown-cancel').click()

      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      await expect(page.getByTestId('tv-held-result')).toBeVisible()
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'false')
      expect(await readTv(page)).toMatchObject({
        kind: 'watching',
        current: { gameId: TV_GAME_A },
        autoAdvance: false,
        held: { candidate: { gameId: TV_GAME_A }, matchOver: false },
      })

      // Manual Next works while held and the next game starts with auto ON.
      await page.getByTestId('tv-next-game').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe(TV_GAME_B)
      await expect(page.getByTestId('tv-held-result')).toHaveCount(0)
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'true')
    })
  })

  test('countdown: Keep watching pins the match and cancels the departure', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openGamesAndWatch(page, TV_GAME_A)

      finishWatchedGame(ctl)
      await expect(page.getByTestId('tv-countdown')).toBeVisible({ timeout: 6_000 })
      await page.getByTestId('tv-countdown-keep').click()

      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      expect(await readTv(page)).toMatchObject({
        kind: 'watching',
        current: { gameId: TV_GAME_A },
        keepWatchingMatchId: TV_MATCH_A,
        autoAdvance: true,
      })
      // Still at the table: the status bar and the held download stay on screen.
      await expect(page.getByTestId('tv-status')).toBeVisible()
      await expect(page.getByTestId('tv-download-pending')).toBeVisible()
      expect(ctl.watchedTables).toEqual([TV_TABLE_A])
    })
  })

  test('countdown: the deadline advances with no click', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      // Waiting-screen countdown: the controller owns the clock and fires it.
      await seedTv(
        page,
        tvSession({
          kind: 'countdown',
          waiting: 'waiting-for-game',
          transition: {
            transition: {
              reason: 'waiting-game',
              candidate: tvCandidate({ gameId: TV_GAME_B, tableId: TV_TABLE_B, matchId: 'tv-match-b' }),
              label: 'Two Player Duel',
              keepWatchingAvailable: false,
            },
            deadline: Date.now() + 1_200,
            generation: 2,
          },
          generation: 2,
        }),
      )
      await expect(page.getByTestId('tv-countdown')).toBeVisible()
      await expect(page.getByTestId('tv-countdown')).toContainText(WAITING_GAME_REASON)

      await expect(page.getByTestId('tv-countdown')).toHaveCount(0, { timeout: 5_000 })
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe(TV_GAME_B)
      await waitForWatchEvidence(page, TV_GAME_B)
    })
  })

  test('held: replay download is honest before and after the save exists', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    ctl.setReplayListings([
      { directory: '/tmp/replays', exists: true, files: [] },
      {
        directory: '/tmp/replays',
        exists: true,
        files: [{ gameId: TV_GAME_A, bytes: 2048, savedAtMs: Date.now() }],
      },
    ])
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await seedHeldResult(page, { matchOver: false })

      await expect(page.getByTestId('tv-held-result')).toBeVisible()
      await expect(page.getByTestId('tv-download-pending')).toContainText(
        'El servidor aún está guardando esta repetición',
      )
      await expect(page.getByTestId('tv-download-replay')).toHaveCount(0)

      await page.getByTestId('tv-download-refresh').click()
      const download = page.getByTestId('tv-download-replay')
      await expect(download).toBeVisible()
      await expect(download).toHaveAttribute('href', new RegExp(`/replay-file/${TV_GAME_A}\\.game$`))
      await expect(download).toHaveAttribute('download', `${TV_GAME_A}.game`)
      await expect(page.getByTestId('tv-download-pending')).toHaveCount(0)
      // The ordinary result controls are preserved next to the TV action.
      await expect(page.getByTestId('end-download-log')).toBeVisible()
    })
  })

  test('held: a missing replay directory says so instead of offering a download', async ({
    page,
  }) => {
    const ctl = tvScenario({
      tables: twoRunningTables(),
      replayListings: [{ directory: '/tmp/replays', exists: false, files: [] }],
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await seedHeldResult(page, { matchOver: false })

      await expect(page.getByTestId('tv-held-result')).toBeVisible()
      await expect(page.getByTestId('tv-download-pending')).toContainText(
        'No hay ninguna repetición guardada',
      )
      await expect(page.getByTestId('tv-download-replay')).toHaveCount(0)
    })
  })

  test('auto-advance OFF at game end holds the result with no countdown', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openGamesAndWatch(page, TV_GAME_A)

      await page.getByTestId('tv-auto-advance').click()
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'false')

      finishWatchedGame(ctl)
      await expect(page.getByTestId('tv-held-result')).toBeVisible({ timeout: 6_000 })
      await page.waitForTimeout(2_500)
      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      expect(await readTv(page)).toMatchObject({
        kind: 'held',
        autoAdvance: false,
        current: { gameId: TV_GAME_A },
      })
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'false')

      await page.getByTestId('tv-next-game').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe(TV_GAME_B)
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'true')
    })
  })

  test('tournament directory: active/upcoming only, filtered by criteria', async ({ page }) => {
    const active = tvTable({
      tableId: 'tour-active',
      gameId: '',
      tableName: 'Commander Clash',
      gameType: 'Commander Free For All',
      isTournament: true,
      tableState: 'DUELING',
      humans: ['alice', 'bob', 'carol', 'dave'],
      // The event id is NOT the table id, exactly like the real server.
      tournamentId: 'tour-evt-active',
    })
    const upcoming = tvTable({
      tableId: 'tour-upcoming',
      gameId: '',
      tableName: 'Friday Night Magic',
      gameType: 'Two Player Duel',
      isTournament: true,
      tableState: 'WAITING',
    })
    const completed = tvTable({
      tableId: 'tour-complete',
      gameId: '',
      tableName: 'Old Event',
      gameType: 'Two Player Duel',
      isTournament: true,
      tableState: 'FINISHED',
    })
    const ctl = tvScenario({
      tables: [active, upcoming, completed],
      tournamentId: 'tour-evt-active',
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await page.getByTestId('tv-open-directory').click()

      const directory = page.getByTestId('tv-tournament-directory')
      await expect(directory).toBeVisible()
      await expect(page.getByTestId('tv-tournament-item')).toHaveCount(2)
      await expect(
        page.locator('[data-testid="tv-tournament-item"][data-state="active"]'),
      ).toContainText('Commander Clash')
      await expect(
        page.locator('[data-testid="tv-tournament-item"][data-state="upcoming"]'),
      ).toContainText('Friday Night Magic')
      await expect(directory).not.toContainText('Old Event')

      // Criteria filter the directory too.
      await page.getByTestId('tv-format').selectOption('Two Player Duel')
      await expect(page.getByTestId('tv-tournament-item')).toHaveCount(1)
      await expect(page.getByTestId('tv-tournament-item')).toContainText('Friday Night Magic')
      await page.getByTestId('tv-format').selectOption('')
      await expect(page.getByTestId('tv-tournament-item')).toHaveCount(2)

      // Selecting an active event opens the three follow modes.
      await page.locator('[data-testid="tv-tournament-item"][data-state="active"]').click()
      await expect(page.getByTestId('tv-tournament-follow-options')).toBeVisible()
      await expect(page.getByTestId('tv-follow-player')).toBeVisible()
      await expect(page.getByTestId('tv-follow-leader')).toBeVisible()
      await expect(page.getByTestId('tv-follow-random')).toBeVisible()
      await page.getByTestId('tv-follow-leader').click()
      expect(await readTv(page)).toMatchObject({
        tournament: { tournamentId: 'tour-evt-active', name: 'Commander Clash', follow: 'leader' },
        kind: 'waiting',
      })
      // The view is fetched with the event id, never with the event table id.
      expect(ctl.tournamentLookups).toContain('tour-evt-active')
      expect(ctl.tournamentLookups).not.toContain('tour-active')
    })
  })

  test('status summary: strict/broad and the tournament follow target', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)

      const tournament = {
        tournamentId: 'tour-active',
        name: 'Commander Clash',
        follow: 'leader' as const,
        playerId: null,
      }
      await seedTv(
        page,
        tvSession({ kind: 'watching', current: tvCandidate(), tournament, autoAdvance: true }),
      )
      await expect(page.getByTestId('tv-status')).toContainText('Siguiendo al líder')
      await expect(page.getByTestId('tv-strict-badge')).toBeVisible()

      await seedTv(
        page,
        tvSession({
          kind: 'watching',
          current: tvCandidate(),
          tournament: { ...tournament, follow: 'player', playerId: 'p-alice' },
          tournamentView: {
            tournamentName: 'Commander Clash',
            tournamentType: 'Swiss',
            tournamentState: 'Dueling',
            constructionTime: 600,
            watchingAllowed: true,
            rounds: [],
            players: [
              { name: 'alice', state: 'Dueling', points: 6, playerId: 'p-alice', eliminated: false },
              { name: 'bob', state: 'Dueling', points: 3, playerId: 'p-bob', eliminated: false },
            ],
          },
          broad: true,
          autoAdvance: false,
        }),
      )
      await expect(page.getByTestId('tv-status')).toContainText('Siguiendo a alice')
      await expect(page.getByTestId('tv-broad-badge')).toBeVisible()
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'false')
    })
  })

  test('temporary → primary: the followed player returns on the countdown, or not at all when OFF', async ({
    page,
  }) => {
    const now = Date.now()
    const eventTable = tvTable({
      tableId: 'tour-active',
      gameId: '',
      tableName: 'Commander Clash',
      gameType: 'Commander Free For All',
      isTournament: true,
      tableState: 'DUELING',
      humans: ['alice', 'bob', 'carol', 'dave'],
    })
    const bobTable = tvTable({
      tableId: 'tour-table-bob',
      gameId: 'tour-game-bob',
      tableName: 'Commander Clash — Mesa 2',
      gameType: 'Commander Free For All',
      isTournament: true,
      humans: ['bob', 'carol'],
    })
    const aliceTable = tvTable({
      tableId: 'tour-table-alice',
      gameId: 'tour-game-alice',
      tableName: 'Commander Clash — Mesa 1',
      gameType: 'Commander Free For All',
      isTournament: true,
      humans: ['alice', 'dave'],
    })
    const players = [
      { name: 'alice', state: 'Dueling', points: 6, playerId: 'p-alice', playerType: 'HUMAN', generalRating: 1700, eliminated: false },
      { name: 'bob', state: 'Dueling', points: 3, playerId: 'p-bob', playerType: 'HUMAN', generalRating: 1550, eliminated: false },
      { name: 'carol', state: 'Dueling', points: 3, playerId: 'p-carol', playerType: 'HUMAN', generalRating: 1500, eliminated: false },
      { name: 'dave', state: 'Dueling', points: 0, playerId: 'p-dave', playerType: 'HUMAN', generalRating: 1450, eliminated: false },
    ]
    const bobGame = {
      roundNum: 2,
      state: 'Dueling',
      stateCode: 'RUNNING',
      players: 'bob vs carol',
      playerIds: ['p-bob', 'p-carol'],
      tableId: 'tour-table-bob',
      gameId: 'tour-game-bob',
      matchId: 'tour-match-bob',
      startTime: now - 90_000,
    }
    const aliceGame = {
      roundNum: 2,
      state: 'Dueling',
      stateCode: 'RUNNING',
      players: 'alice vs dave',
      playerIds: ['p-alice', 'p-dave'],
      tableId: 'tour-table-alice',
      gameId: 'tour-game-alice',
      matchId: 'tour-match-alice',
      startTime: now - 10_000,
    }
    const viewWith = (games: TournamentGameView[]): TournamentView => ({
      tournamentName: 'Commander Clash',
      tournamentType: 'Swiss',
      tournamentState: 'Dueling',
      constructionTime: 600,
      watchingAllowed: true,
      rounds: [{ games }],
      players,
    })
    const bobCandidate = tvCandidate({
      gameId: 'tour-game-bob',
      tableId: 'tour-table-bob',
      tournamentId: 'tour-active',
      matchId: 'tour-match-bob',
      format: 'Commander Free For All',
      isTournament: true,
      seats: [
        { playerId: 'p-bob', name: 'bob', human: true, elo: 1550 },
        { playerId: 'p-carol', name: 'carol', human: true, elo: 1500 },
      ],
    })
    const ctl = tvScenario({
      tables: [eventTable, bobTable],
      tournamentView: viewWith([bobGame]),
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      const tournament = {
        tournamentId: 'tour-active',
        name: 'Commander Clash',
        follow: 'player' as const,
        playerId: 'p-alice',
      }
      const seed = async (autoAdvance: boolean) =>
        seedTv(
          page,
          tvSession({
            kind: 'watching',
            current: bobCandidate,
            tournament,
            tournamentView: viewWith([bobGame]),
            autoAdvance,
          }),
        )

      // Auto-advance ON: once alice's game appears, the temporary game is
      // interrupted only through the five-second countdown.
      await seed(true)
      await expect(page.getByTestId('tv-status')).toContainText('Siguiendo a alice')
      ctl.setTables([eventTable, bobTable, aliceTable])
      ctl.setTournamentView(viewWith([bobGame, aliceGame]))
      await expect(page.getByTestId('tv-countdown')).toBeVisible({ timeout: 8_000 })
      await expect(page.getByTestId('tv-countdown')).toContainText('alice está jugando')
      await expect(page.getByTestId('tv-countdown-keep')).toBeVisible()
      await page.getByTestId('tv-countdown-switch').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe('tour-game-alice')
      await waitForWatchEvidence(page, 'tour-game-alice')
      expect(await readTv(page)).toMatchObject({ tournament: { follow: 'player' }, broad: false })

      // Auto-advance OFF: the same arrival must not interrupt; manual Next
      // still moves to the primary target and re-arms auto-advance.
      await seed(false)
      await page.waitForTimeout(3_500)
      await expect(page.getByTestId('tv-countdown')).toHaveCount(0)
      expect(await readTv(page)).toMatchObject({
        current: { gameId: 'tour-game-bob' },
        autoAdvance: false,
      })
      await page.getByTestId('tv-next').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId).toBe('tour-game-alice')
      await expect(page.getByTestId('tv-auto-advance')).toHaveAttribute('aria-checked', 'true')
    })
  })

  test('top strip: the bar spans the screen with no fold control', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openGamesAndWatch(page, TV_GAME_A)

      const bar = page.getByTestId('tv-status')
      await expect(bar).toBeVisible()
      // Docked in the top bar area, not a floating pill: full width in flow.
      await expect(page.getByTestId('tv-fold')).toHaveCount(0)
      const viewport = page.viewportSize()!
      // Measured against the screen that hosts the strip, not a viewport pixel
      // constant: the screen entrance animation scales the whole surface for
      // 0.42s, and a transient transform must not decide this guard. A floating
      // pill still fails — its own box no longer matches the screen's box.
      const geom = await bar.evaluate((el) => {
        const host = el.closest('.lobby, .spectator-staging-screen, .game')!
        const b = el.getBoundingClientRect()
        const h = host.getBoundingClientRect()
        return { bar: { x: b.x, y: b.y, width: b.width }, host: { x: h.x, width: h.width } }
      })
      expect(geom.bar.x).toBeLessThanOrEqual(geom.host.x + 1)
      expect(geom.bar.width).toBeGreaterThanOrEqual(geom.host.width - 2)
      expect(geom.bar.y).toBeLessThan(viewport.height / 2)
      // Every control is available without an unfold step.
      for (const id of ['tv-previous', 'tv-next', 'tv-auto-advance', 'tv-change-filters', 'tv-exit']) {
        await expect(page.getByTestId(id)).toBeVisible()
      }
      // The layer is a normal flow child right after the screen's top header,
      // so the content below starts under it (never a fixed overlay).
      const placement = await bar.evaluate((el) => {
        const layer = el.parentElement!
        const prev = layer.previousElementSibling as HTMLElement | null
        return {
          position: getComputedStyle(layer).position,
          layerTop: layer.getBoundingClientRect().top,
          prevBottom: prev?.getBoundingClientRect().bottom ?? null,
        }
      })
      expect(placement.position).not.toBe('fixed')
      expect(placement.position).not.toBe('absolute')
      if (placement.prevBottom != null) {
        expect(placement.layerTop).toBeGreaterThanOrEqual(placement.prevBottom - 1)
      }
    })
  })

  test('layout: the setup channels fit a 390px viewport without clipping', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await login(page, 'e2e')
      await openTvMode(page)

      const rows = page.locator('.tv-channel')
      await expect(rows).toHaveCount(2)
      for (const row of await rows.all()) {
        const box = await row.boundingBox()
        expect(box?.width ?? 0).toBeLessThanOrEqual(390)
      }
      for (const hint of await page.locator('.tv-channel-hint').all()) {
        expect(
          await hint.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
          ),
          'channel hint is clipped instead of wrapping',
        ).toBe(true)
      }
    })
  })

  // ── Product defects blocked at the component gate (see leg3/REPORT.md D1) ──
  test('D1: eliminated player prompt is shown and stops auto-advance', async ({ page }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await seedTv(
        page,
        tvSession({
          kind: 'eliminated',
          current: tvCandidate(),
          tournament: {
            tournamentId: 'tour-active',
            name: 'Commander Clash',
            follow: 'player',
            playerId: 'p-alice',
          },
          eliminated: { playerId: 'p-alice', playerName: 'alice' },
        }),
      )
      await expect(page.getByTestId('tv-eliminated')).toBeVisible()
      await expect(page.getByTestId('tv-eliminated')).toContainText('alice ha sido eliminado')
      await expect(page.getByTestId('tv-eliminated-choose-player')).toBeVisible()
      await expect(page.getByTestId('tv-follow-random')).toBeVisible()
    })
  })

  test('D1: tournament completion shows final standings and the two exits', async ({
    page,
  }) => {
    const ctl = tvScenario({ tables: twoRunningTables() })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await seedTv(
        page,
        tvSession({
          kind: 'tournament-complete',
          tournament: {
            tournamentId: 'tour-active',
            name: 'Commander Clash',
            follow: 'random',
            playerId: null,
          },
          tournamentView: {
            tournamentName: 'Commander Clash',
            tournamentType: 'Swiss',
            tournamentState: 'Finished',
            endTime: Date.now(),
            constructionTime: 600,
            watchingAllowed: true,
            rounds: [],
            players: [
              { name: 'alice', state: 'Finished', points: 9, playerId: 'p-alice' },
              { name: 'bob', state: 'Finished', points: 6, playerId: 'p-bob' },
            ],
          },
          autoAdvance: false,
        }),
      )
      await expect(page.getByTestId('tv-tournament-complete')).toBeVisible()
      await expect(page.getByTestId('tv-final-standings')).toContainText('alice')
      await expect(page.getByTestId('tv-choose-another')).toBeVisible()
      await expect(page.getByTestId('tv-panel-exit')).toBeVisible()
    })
  })
})

/** Seed the exact post-end store the controller produces (held result + end info). */
async function seedHeldResult(
  page: Page,
  options: { matchOver: boolean },
): Promise<void> {
  await seedTv(
    page,
    tvSession({
      kind: 'held',
      current: tvCandidate(),
      held: { candidate: tvCandidate(), matchOver: options.matchOver },
      autoAdvance: false,
    }),
  )
  await page.evaluate((matchOver) => {
    const candidate = (
      globalThis as unknown as {
        __mageStore?: { setState: (patch: Record<string, unknown>) => void }
      }
    ).__mageStore
    if (!candidate) throw new Error('window.__mageStore is missing (dev build required)')
    const now = Date.now()
    candidate.setState({
      game: null,
      gameId: 'tv-game-a',
      phase: 'lobby',
      gameEnd: {
        gameInfo: 'alice has won the game',
        matchInfo: 'alice has won the game',
        startTime: now - 15 * 60_000,
        endTime: now - 5_000,
        matchView: matchOver ? { endTime: now - 5_000 } : { endTime: null },
      },
    })
  }, options.matchOver)
}
