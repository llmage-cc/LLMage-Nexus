/**
 * TV Mode replay channel + idle filler — deterministic fake-browser E2E.
 *
 * Drives the real controller through the UI against the FixtureServer: the
 * scenario serves the saved-replay listing, the replay load callbacks and a
 * small deterministic frame track, so playback, the boundary and the
 * replay→live switch all happen through production code paths (no seeded
 * session state beyond what the UI itself reaches).
 */
import { test as base, expect } from './fixtures'
import type { Page } from '@playwright/test'
import type { GameView } from '../src/net/types'
import { makeCard, makeGameView, makePlayer } from '../src/__fixtures__/gameViews'
import { LLM_FAKE_CAPABILITIES } from '../fixtures/fake'
import { fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { login } from './support/start-game'
import {
  TV_GAME_A,
  TV_TABLE_A,
  openTvMode,
  readTv,
  tvScenario,
  tvTable,
  waitForWatchEvidence,
  type ReplayListing,
} from './support/tv-mode'

fakeOnly()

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

const REPLAY_NEW = '11111111-1111-4111-8111-111111111111'
const REPLAY_OLD = '22222222-2222-4222-8222-222222222222'

/** A spectator-shaped frame every replay state carries. */
function replayFrame(): GameView {
  return makeGameView({
    players: [
      makePlayer({ playerId: 'p1', name: 'Alice', controlled: true }),
      makePlayer({ playerId: 'p2', name: 'Bob', life: 18 }),
    ],
    myPlayerId: 'p1',
    activePlayerId: 'p1',
    activePlayerName: 'Alice',
    turn: 4,
  })
}

/** A replay frame whose stack holds one spell (the same spell every frame it is used in). */
function replayFrameWithSpell(): GameView {
  return {
    ...replayFrame(),
    stack: {
      's-bolt': makeCard({
        id: 's-bolt',
        parentId: 's-bolt',
        controllerId: 'p1',
        name: 'Lightning Bolt',
        cardTypes: ['INSTANT'],
        manaValue: 1,
      }),
    },
  }
}

function listing(): ReplayListing {
  return {
    directory: '/tmp/replays',
    exists: true,
    files: [
      {
        gameId: REPLAY_NEW,
        bytes: 4096,
        savedAtMs: Date.parse('2026-11-05T18:00:00.000Z'),
        meta: {
          gameId: REPLAY_NEW,
          tableName: 'Commander Night',
          gameType: 'Two Player Duel',
          winner: 'Alice',
          turns: 9,
          players: [{ name: 'Alice' }, { name: 'Bob' }],
          startTime: '2026-11-05T17:30:00.000Z',
          endTime: '2026-11-05T18:00:00.000Z',
        },
      },
      {
        gameId: REPLAY_OLD,
        bytes: 2048,
        savedAtMs: Date.parse('2026-11-01T12:00:00.000Z'),
        meta: {
          gameId: REPLAY_OLD,
          tableName: 'Legacy League',
          gameType: 'Two Player Duel',
          players: [{ name: 'Cid' }, { name: 'Dora' }],
          startTime: '2026-11-01T11:30:00.000Z',
          endTime: '2026-11-01T12:00:00.000Z',
        },
      },
    ],
  }
}

async function openReplayChannel(page: Page, gameId = REPLAY_NEW): Promise<void> {
  await page.getByTestId('tv-open-replays').click()
  await expect.poll(async () => (await readTv(page))?.current?.gameId, { timeout: 15_000 }).toBe(gameId)
  await expect(page.getByTestId('tv-status')).toBeVisible()
  await expect(page.getByTestId('tv-replay-badge')).toBeVisible()
}

test.describe('TV Mode replay channel', { tag: '@tv-mode' }, () => {
  test('plays the newest saved replay and hides the ordinary replay chrome', async ({ page }) => {
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      replayListings: [listing()],
      replayFrame: replayFrame(),
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)

      await expect(page.getByTestId('tv-open-replays')).toBeVisible()
      await openReplayChannel(page)

      const tv = await readTv(page)
      expect(tv?.channel).toBe('replay')
      expect(tv?.current?.source).toBe('replay')
      expect(tv?.current?.format).toBe('Two Player Duel')

      // The replay painted the board through the normal GameScreen path, and
      // TV owns playback (single tick), so the manual viewer chrome is absent.
      await expect(page.getByTestId('game-status')).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('replay-controls')).toHaveCount(0)
      await expect(page.getByTestId('tv-replay-toggle')).toBeVisible()
    })
  })

  test('drops a resolved spell: the v2 stack deck does not outlive the stack', async ({ page }) => {
    // The deck is the v2 stack surface; the default e2e appearance is v1.
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'mage-web-appearance',
        JSON.stringify({ gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true }),
      )
    })
    // One replay state with the spell on the stack, the same spell resolved later.
    const onStack = replayFrameWithSpell()
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      replayListings: [listing()],
      replayFrames: [onStack, onStack, replayFrame(), replayFrame()],
      replayStateCount: 4,
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openReplayChannel(page)

      // Pause the 1 fps playback so the seeks below land deterministically (the TV
      // channel would otherwise auto-advance to the next replay and hide a leak).
      await page.getByTestId('tv-replay-toggle').click()
      const timeline = page.getByTestId('tv-replay-timeline')
      await expect(timeline).toBeVisible()
      await timeline.focus()
      // Step to the resolved state and back, so the deck is built from the spell's
      // frame by the same frame update that a forward step will later retire.
      await timeline.press('End')
      await expect(page.getByTestId('tv-replay-timeline-label')).toHaveText('4 / 4')
      await timeline.press('Home')
      await expect(page.getByTestId('tv-replay-timeline-label')).toHaveText('1 / 4')

      // The deck shows exactly the frame's spell (the only stack entry).
      const deck = page.getByTestId('stack-deck')
      await expect(deck).toBeVisible({ timeout: 10_000 })
      await expect(page.getByTestId('stack-count')).toHaveText('1')
      await expect(deck.locator('.stack-deck-face[data-card-id="s-bolt"]')).toBeVisible()

      // The same replay, the last state: the spell has resolved. A view that holds a
      // departing spell until its resolution ends keeps it forever here (a replay runs
      // no transition engine), so the deck must go while the replay is still playing.
      await timeline.press('End')
      await expect(page.getByTestId('tv-replay-timeline-label')).toHaveText('4 / 4')
      await expect(deck).toHaveCount(0, { timeout: 5_000 })
      expect((await readTv(page))?.current?.source).toBe('replay')
      await expect(page.getByTestId('tv-replay-badge')).toBeVisible()
      await expect(page.getByTestId('replay-controls')).toHaveCount(0)
    })
  })

  test('offers a seekable timeline and skips to either end', async ({ page }) => {
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      replayListings: [listing()],
      replayFrame: replayFrame(),
      replayStateCount: 10,
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openReplayChannel(page)

      const timeline = page.getByTestId('tv-replay-timeline')
      await expect(timeline).toBeVisible()
      await expect(page.getByTestId('tv-replay-timeline-label')).toHaveText(/\/ 10$/)

      // TV owns playback at 1 fps; pause it so the slider value is the seek's own.
      await page.getByTestId('tv-replay-toggle').click()

      await timeline.focus()
      await timeline.press('Home')
      await expect(page.getByTestId('tv-replay-timeline-label')).toHaveText('1 / 10')

      await timeline.press('End')
      await expect(page.getByTestId('tv-replay-timeline-label')).toHaveText('10 / 10')
    })
  })

  test('counts down to the next replay at the end and switches on demand', async ({ page }) => {
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      replayListings: [listing()],
      replayFrame: replayFrame(),
      replayStateCount: 3,
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openReplayChannel(page)

      // Three 1 fps frames, then the server's "end of replay" boundary.
      await expect
        .poll(async () => (await readTv(page))?.transition?.transition.reason, { timeout: 20_000 })
        .toBe('replay-end')
      expect((await readTv(page))?.transition?.transition.candidate.gameId).toBe(REPLAY_OLD)

      await expect(page.getByTestId('tv-countdown')).toBeVisible()
      await page.getByTestId('tv-countdown-switch').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId, { timeout: 15_000 }).toBe(REPLAY_OLD)
    })
  })

  test('auto-advance OFF holds the last frame instead of counting down', async ({ page }) => {
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      replayListings: [listing()],
      replayFrame: replayFrame(),
      replayStateCount: 2,
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await openReplayChannel(page)
      await page.getByTestId('tv-auto-advance').click()

      await expect
        .poll(async () => (await readTv(page))?.held?.candidate.gameId, { timeout: 20_000 })
        .toBe(REPLAY_NEW)
      expect((await readTv(page))?.transition).toBeNull()
    })
  })
})

test.describe('TV Mode replay filler', { tag: '@tv-mode' }, () => {
  test('plays a replay when no live game matches and switches when one starts', async ({ page }) => {
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      tables: [],
      replayListings: [listing()],
      replayFrame: replayFrame(),
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)

      await page.getByTestId('tv-open-games').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId, { timeout: 15_000 }).toBe(REPLAY_NEW)
      const filled = await readTv(page)
      expect(filled?.channel).toBe('open')
      expect(filled?.current?.source).toBe('replay')

      // A live game appears: the open channel interrupts after its countdown.
      ctl.setTables([tvTable({ tableId: TV_TABLE_A, gameId: TV_GAME_A })])
      await expect
        .poll(async () => (await readTv(page))?.transition?.transition.reason, { timeout: 20_000 })
        .toBe('new-strict-game')
      await page.getByTestId('tv-countdown-switch').click()
      await expect.poll(async () => (await readTv(page))?.current?.gameId, { timeout: 15_000 }).toBe(TV_GAME_A)
      await waitForWatchEvidence(page, TV_GAME_A)
    })
  })

  test('filler OFF keeps the honest no-games waiting screen', async ({ page }) => {
    const ctl = tvScenario({
      capabilities: LLM_FAKE_CAPABILITIES,
      tables: [],
      replayListings: [listing()],
      replayFrame: replayFrame(),
    })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)

      await page.getByTestId('tv-replay-filler').click()
      await page.getByTestId('tv-open-games').click()
      await expect(page.getByTestId('tv-no-games')).toBeVisible({ timeout: 15_000 })
      expect((await readTv(page))?.current).toBeNull()
    })
  })

  test('a stock server hides the replay channel', async ({ page }) => {
    const ctl = tvScenario({ tables: [] })
    await withFakeServer(() => ctl.scenario, async () => {
      await login(page, 'e2e')
      await openTvMode(page)
      await expect(page.getByTestId('tv-open-replays')).toHaveCount(0)
      await expect(page.getByTestId('tv-replay-filler')).toHaveCount(0)
    })
  })
})
test.describe('TV Mode replay layout', { tag: '@tv-mode' }, () => {
  test('the replay channel card and filler toggle fit a 390px viewport', async ({ page }) => {
    const ctl = tvScenario({ capabilities: LLM_FAKE_CAPABILITIES, tables: [] })
    await withFakeServer(() => ctl.scenario, async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await login(page, 'e2e')
      await openTvMode(page)

      await expect(page.locator('.tv-channel')).toHaveCount(3)
      for (const hint of await page.locator('.tv-channel-hint').all()) {
        expect(
          await hint.evaluate(
            (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
          ),
          'channel hint is clipped instead of wrapping',
        ).toBe(true)
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await expect(page.getByTestId('tv-replay-filler')).toBeVisible()
    })
  })
})
