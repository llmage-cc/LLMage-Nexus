import { test, expect } from './fixtures'
import type { Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { fakeOnly } from './support/fake-mode'
import { login, quickStartGame } from './support/start-game'
import { withFakeServer } from './support/fake-backend'
import { spellsScenario } from '../fixtures/scenarios/spells'
import { makeBaseScenario } from '../fixtures/fake'
import { makeGameView, makePlayer } from '../src/__fixtures__/gameViews'
import type { GameView } from '../src/net/types'

fakeOnly()

test.use({ viewport: { width: 390, height: 844 } })

interface Box { left: number; right: number; top: number; bottom: number }

function intersects(a: Box, b: Box): boolean {
  return a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5
}

async function boxesOf(page: Page, selector: string): Promise<Box[]> {
  return page.locator(selector).evaluateAll((els) =>
    els
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })),
  )
}

async function useV2(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('mage-web-appearance', JSON.stringify({ gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true }))
    } catch {
      // storage unavailable: the app default applies
    }
  })
}

async function bootPhoneGame(page: Page, prefix: string) {
  await useV2(page)
  return withFakeServer(() => spellsScenario('blaze'), async () => {
    const { pageErrors } = await quickStartGame(page, { prefix, skipAsks: true })
    await expect(page.getByTestId('turn-pill')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="hand-bar"] .hand-card').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(400)
    return pageErrors
  })
}

/** Rewrites the live game view the way the server would after a turn change.
 *  The fake game has no scheduler, so this is the only clock-accurate source. */
async function patchGame(
  page: Page,
  patch: { mePriority?: boolean; simPriority?: boolean; pregame?: boolean; meTime?: number },
) {
  await page.evaluate((p) => {
    const store = (globalThis as unknown as { __mageStore: { getState: () => any; setState: (s: unknown) => void } }).__mageStore
    const game = store.getState().game as any
    const me = game.players.find((pl: any) => pl.controlled)
    const sim = game.players.find((pl: any) => !pl.controlled)
    const players = game.players.map((pl: any) => {
      const next = { ...pl }
      if (pl.controlled) {
        if (p.mePriority !== undefined) next.hasPriority = p.mePriority
        if (p.meTime !== undefined) next.priorityTimeLeftSecs = p.meTime
      } else if (p.simPriority !== undefined) next.hasPriority = p.simPriority
      return next
    })
    if (p.pregame) {
      store.setState({ game: { ...game, players, step: null, phase: null, priorityPlayerName: '' } })
      return
    }
    store.setState({
      game: {
        ...game,
        players,
        priorityPlayerName: p.mePriority === false ? sim.name : me.name,
      },
    })
  }, patch)
}

test.describe('G1: phone turn-and-phase pill, dial switch and action bar (rule 1 + rule 2)', () => {
  test('G1-1: the pill shows step, player and clock; a tap opens the dial, a second or outside tap closes it', async ({ page }) => {
    const pageErrors = await bootPhoneGame(page, 'g1pill')
    const pill = page.getByTestId('turn-pill')

    await expect(pill).toBeVisible()
    await expect(page.locator('.phase-dial-pip')).toHaveCount(0)
    expect((await page.getByTestId('turn-pill-step').textContent())?.trim()).not.toBe('')
    const player = (await page.getByTestId('turn-pill-name').textContent())?.trim()
    expect(player).toBeTruthy()

    // Give the active player a clock: the fake game starts with 0 seconds.
    await patchGame(page, { mePriority: true, meTime: 754 })
    await expect(page.getByTestId('turn-pill-clock')).toContainText(/12:(33|34)/)
    expect((await page.getByTestId('turn-pill-name').textContent())?.trim()).toBe(player)

    await pill.click()
    await expect(page.getByTestId('phone-dial-overlay')).toBeVisible()
    await expect(page.locator('.phase-dial-pip')).toHaveCount(6)
    await expect(page.getByTestId('dial-stop-scope')).toBeVisible()

    await pill.click()
    await expect(page.getByTestId('phone-dial-overlay')).toHaveCount(0)

    await pill.click()
    await expect(page.getByTestId('phone-dial-overlay')).toBeVisible()
    await page.locator('.board-wrap').click({ position: { x: 4, y: 4 } })
    await expect(page.getByTestId('phone-dial-overlay')).toHaveCount(0)
    expect(pageErrors).toEqual([])
  })

  test('G1-2: the action bar is full width and 44 px, hidden while waiting, present with priority and pregame', async ({ page }) => {
    const pageErrors = await bootPhoneGame(page, 'g1bar')
    const bar = page.getByTestId('action-bar')

    await expect(bar).toBeVisible()
    const [barBox] = await boxesOf(page, '[data-testid="action-bar"]')
    const vw = await page.evaluate(() => document.documentElement.clientWidth)
    expect(barBox.left).toBeLessThanOrEqual(10)
    expect(vw - barBox.right).toBeLessThanOrEqual(10)
    expect(barBox.bottom - barBox.top).toBeGreaterThanOrEqual(44)
    const cards = await boxesOf(page, '[data-testid="hand-bar"] .hand-card')
    expect(cards.length).toBeGreaterThan(0)
    for (const card of cards) expect(intersects(barBox, card)).toBe(false)

    // The slim bar is geometry only: no panel background and no top rule.
    const slim = await bar.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { background: cs.backgroundColor, borderTop: cs.borderTopWidth, padding: cs.padding }
    })
    expect(slim.background).toBe('rgba(0, 0, 0, 0)')
    expect(slim.borderTop).toBe('0px')
    expect(slim.padding).toBe('0px')

    // Waiting for the opponent mid-game: the bar is gone, the pill remains.
    await patchGame(page, { mePriority: false, simPriority: true })
    await expect(bar).toHaveCount(0)
    await expect(page.getByTestId('turn-pill')).toBeVisible()

    // A decision that arrives while the dial is open still shows the bar.
    await page.getByTestId('turn-pill').click()
    await expect(page.getByTestId('phone-dial-overlay')).toBeVisible()
    await patchGame(page, { mePriority: true, simPriority: false })
    await expect(bar).toBeVisible()
    await expect(page.getByTestId('phone-dial-overlay')).toBeVisible()
    await page.getByTestId('turn-pill').click()

    // Before the game starts: no pill, no dial, but the mulligan notice stays.
    await patchGame(page, { mePriority: false, simPriority: false, pregame: true })
    await expect(page.getByTestId('turn-pill')).toHaveCount(0)
    await expect(bar).toBeVisible()
    await expect(bar).toContainText(/mulligan/i)
    expect(pageErrors).toEqual([])
  })

  test("G1-3: with the switch on Opponent's turn, a pip tap sets that stop by touch", async ({ page }) => {
    const pageErrors = await bootPhoneGame(page, 'g1stop')
    await page.getByTestId('turn-pill').click()
    await expect(page.getByTestId('phone-dial-overlay')).toBeVisible()
    await expect(page.getByTestId('dial-stop-you')).toHaveAttribute('aria-pressed', 'true')

    await page.getByTestId('dial-stop-opponent').click()
    await expect(page.getByTestId('dial-stop-opponent')).toHaveAttribute('aria-pressed', 'true')
    const pip = page.getByTestId('phase-bar-step-DRAW')
    const stopsOf = () => page.evaluate(() => {
      const store = (globalThis as unknown as { __mageStore: { getState: () => any } }).__mageStore
      return store.getState().phaseStops
    })

    // The stored defaults have every opponent stop ON, so the first touch
    // clears it — on the opponent map, not on the your-turn map.
    await expect(pip.locator('.stop-dot-opp')).toHaveCount(1)
    await pip.click()
    await expect(pip.locator('.stop-dot-opp')).toHaveCount(0)
    expect((await stopsOf()).opponentTurn.draw).toBe(false)
    expect((await stopsOf()).yourTurn.draw).toBe(true)

    // The same touch-only control sets it again.
    await pip.click()
    await expect(pip.locator('.stop-dot-opp')).toHaveCount(1)
    expect((await stopsOf()).opponentTurn.draw).toBe(true)
    expect((await stopsOf()).yourTurn.draw).toBe(true)
    expect(pageErrors).toEqual([])
  })

  test('G1-4: a blocking dialog makes the phone chrome inert, so the backdrop takes the tap', async ({ page }) => {
    const pageErrors = await bootPhoneGame(page, 'g1inert')
    const bar = page.getByTestId('action-bar')
    await expect(bar).toBeVisible()
    const inertOf = () =>
      page.locator('.phone-phase-chrome').evaluate((el) => (el as HTMLElement).hasAttribute('inert'))
    expect(await inertOf()).toBe(false)

    await page.evaluate(() => {
      const store = (globalThis as unknown as { __mageStore: { setState: (s: unknown) => void } }).__mageStore
      store.setState({
        userRequest: { title: 'Server notice', message: 'Acknowledge to continue', buttons: [{ text: 'OK', action: 'ok' }] },
      })
    })
    await expect(page.locator('.user-request-dialog')).toBeVisible({ timeout: 5_000 })
    expect(await inertOf()).toBe(true)

    // The bar still sits above the seat bars, but a tap at its centre must not
    // land on the chrome while the dialog owns the screen.
    const hit = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="action-bar"]')
      if (!el) return 'no bar'
      const r = el.getBoundingClientRect()
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return at?.closest('.phone-phase-chrome') ? 'phone-chrome' : 'outside'
    })
    expect(hit).toBe('outside')
    expect(pageErrors).toEqual([])
  })

  test('G1-5: the log ticker docks small in the free corner under the seats, clear of the pill, seats, bar and hand', async ({ page }) => {
    const pageErrors = await bootPhoneGame(page, 'g1log')
    await page.evaluate(() => {
      const store = (globalThis as unknown as { __mageStore: { setState: (s: unknown) => void } }).__mageStore
      const long = 'Tobias casts Lightning Bolt targeting Adam with a much longer clause after the target so the phone line must truncate'
      store.setState({
        log: [
          { id: 1, time: Date.now(), text: 'Adam plays Forest', channel: 'game' },
          { id: 2, time: Date.now() + 1, text: long, channel: 'game' },
        ],
      })
    })
    const ticker = page.getByTestId('log-ticker')
    await expect(ticker).toBeVisible({ timeout: 10_000 })
    await expect(ticker).toHaveAttribute('data-expanded', '0')
    const [t] = await boxesOf(page, '[data-testid="log-ticker"]')
    const vw = await page.evaluate(() => document.documentElement.clientWidth)
    expect(t.left, 'docked against the left edge').toBeLessThanOrEqual(12)
    expect(t.right, 'a small element, not a band across the board').toBeLessThanOrEqual(vw * 0.55)
    expect(t.bottom - t.top, 'one small element').toBeLessThanOrEqual(30)

    const oppRow = (await boxesOf(page, '.arena-opp-row'))[0]
    const ownRow = (await boxesOf(page, '.pz-bottom-row'))[0]
    expect(t.top, 'below the seats band').toBeGreaterThanOrEqual(oppRow.bottom)
    expect(t.bottom, 'above the own status row').toBeLessThanOrEqual(ownRow.top - 4)

    const dock = (await boxesOf(page, '[data-testid="game-dock"]'))[0]
    expect(t.bottom, 'above the dock').toBeLessThanOrEqual(dock.top - 4)

    const mustClear = [
      ...(await boxesOf(page, '[data-testid="turn-pill"]')),
      ...(await boxesOf(page, '[data-testid="action-bar"]')),
      ...(await boxesOf(page, '[data-testid="action-bar"] button')),
      ...(await boxesOf(page, '[data-testid="hand-bar"] .hand-card')),
      ...(await boxesOf(page, '.arena-opp-row .player-info-bar')),
      ...(await boxesOf(page, '.pz-bottom-row .player-info-bar')),
    ]
    expect(mustClear.length).toBeGreaterThanOrEqual(4)
    for (const other of mustClear) expect(intersects(t, other), JSON.stringify({ t, other })).toBe(false)

    const line = page.getByTestId('log-ticker-line')
    await expect(line).toHaveCount(1)
    const text = line.locator('.log-ticker-text')
    const oneLine = await text.evaluate((el) => {
      const cs = getComputedStyle(el)
      return {
        h: el.getBoundingClientRect().height,
        lh: parseFloat(cs.lineHeight),
        ellipsis: cs.textOverflow,
        whiteSpace: cs.whiteSpace,
        clipped: el.scrollWidth > el.clientWidth,
      }
    })
    expect(oneLine.h, 'a single truncated line').toBeLessThanOrEqual(oneLine.lh + 1)
    expect(oneLine.ellipsis).toBe('ellipsis')
    expect(oneLine.whiteSpace).toBe('nowrap')
    expect(oneLine.clipped, 'the long line is cut, not wrapped').toBe(true)

    await ticker.click()
    await expect(page.getByTestId('side-panel')).toHaveAttribute('data-tab', 'log')
    expect(pageErrors).toEqual([])
  })

  test('G1: evidence shots at 390 x 844', async ({ page }, testInfo) => {
    const dir = process.env.G1_EVIDENCE
    test.skip(!dir, 'set G1_EVIDENCE to capture the rule-1/rule-2 screenshots')
    await bootPhoneGame(page, 'g1shot')
    // The fake game starts with no clock; give the active player one so the
    // shot shows the third field rule 1 asks for.
    await patchGame(page, { mePriority: true, meTime: 754 })
    await expect(page.getByTestId('turn-pill-clock')).toBeVisible()
    await page.getByTestId('turn-pill').screenshot({ path: `${dir}/pill.png` })
    await page.getByTestId('turn-pill').click()
    await expect(page.getByTestId('phone-dial-overlay')).toBeVisible()
    await page.screenshot({ path: `${dir}/dial-open.png` })
    await page.getByTestId('turn-pill').click()
    await page.getByTestId('action-bar').screenshot({ path: `${dir}/action-bar.png` })
    await page.screenshot({ path: `${dir}/phone-game.png` })
    testInfo.annotations.push({ type: 'evidence', description: dir })
  })
})

// Watching on a phone keeps the pill as information. The dial and its stop
// controls must never open in a replay or in a spectator's full board (a tap
// on the pill does nothing there).

function watchGame(controlled: boolean): GameView {
  return makeGameView({
    players: [
      makePlayer({
        playerId: 'p1',
        name: 'Alice',
        controlled,
        isActive: true,
        hasPriority: true,
        priorityTimeLeftSecs: 300,
      }),
      makePlayer({ playerId: 'p2', name: 'Bob', priorityTimeLeftSecs: 280 }),
    ],
    activePlayerId: 'p1',
    activePlayerName: 'Alice',
    priorityPlayerName: 'Alice',
    step: 'PRECOMBAT_MAIN',
    phase: 'PRECOMBAT_MAIN',
    turn: 4,
    myPlayerId: controlled ? 'p1' : null,
  })
}

const watchScenario = () =>
  makeBaseScenario({ tableId: 'watch-1', tableName: 'watch-room', gameId: 'watch-game', gameView: watchGame(false) })

const REPLAY_SLICE = {
  gameId: 'watch-game',
  stateIndex: 0,
  stateCount: 5,
  frameCount: 1,
  playing: false,
  done: null,
  llmFrames: [],
  gameLog: [],
  hasLlmPlayers: null,
  perspectivePlayerId: null,
}

async function setWatchedGame(page: Page, game: GameView, replay: boolean): Promise<void> {
  await page.evaluate(
    ({ view, slice }) => {
      const store = (globalThis as unknown as { __mageStore?: { setState: (s: unknown) => void } }).__mageStore
      if (!store) throw new Error('no __mageStore (dev hook missing)')
      store.setState({ phase: 'game', gameId: 'watch-game', game: view, replay: slice })
    },
    { view: game, slice: replay ? { ...REPLAY_SLICE, frame: game } : null },
  )
}

async function expectInfoOnlyPill(page: Page): Promise<void> {
  const pill = page.getByTestId('turn-pill')
  await expect(pill).toBeVisible()
  await expect(pill).toHaveAttribute('data-info-only', 'true')
  await expect(page.getByTestId('phase-dial')).toHaveCount(0)
  await pill.click()
  await expect(page.getByTestId('phone-dial-overlay')).toHaveCount(0)
  await expect(page.locator('.phase-dial-pip')).toHaveCount(0)
  await expect(page.getByTestId('dial-stop-scope')).toHaveCount(0)
  await expect(page.getByTestId('action-bar')).toHaveCount(0)
}

test.describe('G67: the phone pill while watching (no dial, no stops)', () => {
  test('a replay and a spectator full board show the pill and never the dial', async ({ page }, testInfo) => {
    const dir = process.env.G67_EVIDENCE
    await withFakeServer(watchScenario, async () => {
      await useV2(page)
      await login(page, 'g67watch')

      // Spectator full board (the compact list opens first on a phone).
      await setWatchedGame(page, watchGame(false), false)
      await expect(page.getByTestId('mobile-spectator')).toBeVisible({ timeout: 10_000 })
      await page.getByTestId('mspec-full').click()
      await expect(page.locator('.arena-board')).toBeVisible({ timeout: 10_000 })
      await expectInfoOnlyPill(page)

      // A saved replay keeps the pill even though the frame names a controlled
      // seat (that seat is the one that recorded it, not a player here).
      await setWatchedGame(page, watchGame(true), true)
      await expect(page.getByTestId('replay-controls')).toBeVisible({ timeout: 10_000 })
      await expectInfoOnlyPill(page)

      if (dir) {
        mkdirSync(dir, { recursive: true })
        await page.screenshot({ path: `${dir}/pill-in-replay-390x844.png` })
        testInfo.annotations.push({ type: 'evidence', description: dir })
      }
    })
  })
})
