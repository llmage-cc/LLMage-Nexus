/**
 * A replay or a spectator's full board draws EVERY seat as an opponent's seat
 * on a phone, the bottom one mirrored top to bottom. No seat is drawn as
 * "you"; play mode is untouched.
 *
 * Fake mode only: the state is injected through the dev store hook, so no
 * stack is needed. The seat-fit checks mirror `phone-fit.spec.ts` (life totals
 * and text inside the seat, the priority timer painted in full) and are
 * applied to the mirrored bottom seat.
 */

import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { login } from './support/start-game'
import { makeBaseScenario } from '../fixtures/fake'
import { makeCard, makeGameView, makePermanent, makePlayer } from '../src/__fixtures__/gameViews'
import type { GameView } from '../src/net/types'

fakeOnly()

test.use({ viewport: { width: 390, height: 844 } })

/** Evidence is opt-in: without G3_EVIDENCE nothing is written, and with it the
 *  shots land in the per-test folder Playwright gives us (never a fixed path). */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!process.env.G3_EVIDENCE) return
  await page.screenshot({ path: testInfo.outputPath(name) })
  testInfo.annotations.push({ type: 'evidence', description: testInfo.outputPath(name) })
}

function land(id: string, name = 'Forest') {
  return makePermanent({ name, parentId: id, cardTypes: ['Land'] })
}

function creature(id: string, name: string) {
  return makePermanent({ name, parentId: id, cardTypes: ['Creature'], power: '2', toughness: '2' })
}

/** Four seats, a board on each, priority in the seat the arena board puts at the bottom. */
function fourSeatGame(controlled: boolean): GameView {
  return makeGameView({
    players: [
      makePlayer({
        playerId: 'p1',
        name: 'Alice',
        life: 40,
        controlled,
        hasPriority: controlled,
        priorityTimeLeftSecs: 250,
        battlefield: { 'a-l': land('a-l', 'Plains'), 'a-c': creature('a-c', 'Serra Angel') },
      }),
      makePlayer({
        playerId: 'p2',
        name: 'Bob',
        life: 37,
        battlefield: { 'b-l': land('b-l'), 'b-c': creature('b-c', 'Llanowar Elves') },
      }),
      makePlayer({
        playerId: 'p3',
        name: 'Carol',
        life: 35,
        battlefield: { 'c-l': land('c-l', 'Island'), 'c-c': creature('c-c', 'Air Elemental') },
      }),
      makePlayer({
        playerId: 'p4',
        name: 'Dave',
        life: 32,
        priorityTimeLeftSecs: 300,
        battlefield: { 'd-l': land('d-l', 'Mountain'), 'd-c': creature('d-c', 'Goblin Guide') },
      }),
    ],
    activePlayerId: 'p2',
    activePlayerName: 'Bob',
    turn: 6,
    myPlayerId: controlled ? 'p1' : null,
    myHand: controlled
      ? {
          'h-1': makeCard({ name: 'Counterspell', parentId: 'h-1' }),
          'h-2': makeCard({ name: 'Opt', parentId: 'h-2' }),
        }
      : {},
  })
}

const scenario = () =>
  makeBaseScenario({ tableId: 'seats-1', tableName: 'seats-room', gameId: 'seats-game', gameView: fourSeatGame(false) })

function planeswalkerGame(): GameView {
  const game = fourSeatGame(false)
  const battlefield: Record<string, ReturnType<typeof makePermanent>> = {}
  for (let i = 1; i <= 5; i++) battlefield[`d-l${i}`] = land(`d-l${i}`, 'Mountain')
  battlefield['d-c1'] = creature('d-c1', 'Goblin Guide')
  battlefield['d-c2'] = creature('d-c2', 'Raging Goblin')
  battlefield['d-pw'] = makePermanent({
    name: 'Chandra, Torch of Defiance',
    parentId: 'd-pw',
    cardTypes: ['Planeswalker'],
    loyalty: '4',
  })
  return {
    ...game,
    players: game.players?.map((p) => (p.playerId === 'p4' ? { ...p, battlefield } : p)),
  }
}

const PLANESWALKER_VIEWPORT = { width: 390, height: 844 }

const SIZE_TRACE = (frames: number) =>
  new Promise<string[]>((resolve) => {
    const zone = document.querySelector<HTMLElement>('.arena-board > .zone-bottom')
    if (!zone) return resolve(['no bottom seat'])
    const bands = [...zone.querySelectorAll<HTMLElement>('.bz-band')]
    const marquee = zone.querySelector<HTMLElement>('.bz-marquee--column')
    const slotW = (el: Element | null | undefined) => el?.querySelector<HTMLElement>('.card-slot')?.offsetWidth ?? -1
    const signature = () =>
      [
        ...bands.map((b, i) => `${i}|${b.style.getPropertyValue('--card-w')}|${slotW(b)}`),
        `marquee|${marquee?.style.getPropertyValue('--card-w') ?? ''}|${slotW(marquee)}`,
        `status|${zone.querySelector<HTMLElement>(':scope > .bz-status-row')?.offsetHeight ?? -1}`,
      ].join(',')
    const out: string[] = []
    let seen = 0
    const tick = () => {
      out.push(signature())
      if (++seen < frames) requestAnimationFrame(tick)
      else resolve(out)
    }
    requestAnimationFrame(tick)
  })

const REPLAY_SLICE = {
  gameId: 'seats-game',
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

async function setGame(page: Page, game: GameView, replay: boolean): Promise<void> {
  await page.evaluate(
    ({ view, slice }) => {
      const store = (globalThis as unknown as { __mageStore?: { setState: (s: unknown) => void } }).__mageStore
      if (!store) throw new Error('no __mageStore (dev hook missing)')
      store.setState({ phase: 'game', gameId: 'seats-game', game: view, replay: slice })
    },
    { view: game, slice: replay ? { ...REPLAY_SLICE, frame: game } : null },
  )
}

type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number }

async function bottomSeat(page: Page) {
  return page.locator('.arena-board > .zone-bottom').evaluate((el) => {
    const r = el.getBoundingClientRect()
    const status = el.querySelector('.bz-status-row')?.getBoundingClientRect()
    const bar = el.querySelector('.player-info-bar')?.getBoundingClientRect()
    const timer = el.querySelector('.player-timer-badge')?.getBoundingClientRect()
    const box = (rect: DOMRect | undefined) =>
      rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } : null
    return {
      className: el.className,
      name: el.getAttribute('data-player-name'),
      role: el.getAttribute('data-role'),
      zone: box(r),
      status: box(status),
      bar: box(bar),
      timer: box(timer),
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }
  })
}

async function topSeat(page: Page) {
  return page.locator('.arena-opp-cell .zone-top').first().evaluate((el) => {
    const r = el.getBoundingClientRect()
    const status = el.querySelector('.bz-status-row')?.getBoundingClientRect()
    return {
      name: el.getAttribute('data-player-name'),
      role: el.getAttribute('data-role'),
      zone: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
      status: status ? { left: status.left, right: status.right, top: status.top, bottom: status.bottom } : null,
    }
  })
}

/** The seat checks of `phone-fit.spec.ts`, applied to one seat. */
async function seatFitProblems(page: Page, seatSelector: string, requireTimer: boolean): Promise<string[]> {
  return page.locator(seatSelector).evaluateAll(
    (cards, needTimer) => {
      const problems: string[] = []
      const round = (n: number) => Math.round(n * 10) / 10
      const rect = (r: { left: number; right: number; top: number; bottom: number }) =>
        `${round(r.left)}..${round(r.right)}x${round(r.top)}..${round(r.bottom)}`
      const visibleRect = (el: Element, seat: Element) => {
        const r = el.getBoundingClientRect()
        let left = r.left
        let right = r.right
        let top = r.top
        let bottom = r.bottom
        for (let p = el.parentElement; p && p !== seat.parentElement; p = p.parentElement) {
          const cs = getComputedStyle(p)
          const clip = p.getBoundingClientRect()
          if (['hidden', 'clip', 'scroll', 'auto'].includes(cs.overflowX)) {
            left = Math.max(left, clip.left)
            right = Math.min(right, clip.right)
          }
          if (['hidden', 'clip', 'scroll', 'auto'].includes(cs.overflowY)) {
            top = Math.max(top, clip.top)
            bottom = Math.min(bottom, clip.bottom)
          }
        }
        return right <= left || bottom <= top ? null : { left, right, top, bottom }
      }
      for (const card of cards) {
        const seat = card.getBoundingClientRect()
        const id = card.getAttribute('data-player-id') ?? card.textContent?.trim() ?? '?'
        const life = card.querySelector('.life-value')?.getBoundingClientRect()
        if (!life || life.left < seat.left - 0.5 || life.right > seat.right + 0.5) {
          problems.push(`seat ${id} (${rect(seat)}): life total missing or outside the seat`)
        }
        for (const el of [...card.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent?.trim())) {
          const vis = visibleRect(el, card)
          if (vis && vis.right > seat.right + 0.5) problems.push(`seat ${id}: text "${el.textContent?.trim()}" escapes the seat`)
        }
        if (!needTimer) continue
        const timers = card.querySelectorAll('.player-timer-badge')
        if (timers.length !== 1) {
          problems.push(`seat ${id}: ${timers.length} priority timers, expected 1`)
          continue
        }
        const timer = timers[0]
        const laid = timer.getBoundingClientRect()
        const vis = visibleRect(timer, card)
        if (!vis) {
          problems.push(`seat ${id} (${rect(seat)}): timer fully clipped (layout ${rect(laid)})`)
          continue
        }
        if (
          vis.left < seat.left - 0.5 ||
          vis.right > seat.right + 0.5 ||
          vis.top < seat.top - 0.5 ||
          vis.bottom > seat.bottom + 0.5
        ) {
          problems.push(`seat ${id} (${rect(seat)}): timer paints outside the seat at ${rect(vis)}`)
        }
        if (vis.right - vis.left < laid.width - 0.5 || vis.bottom - vis.top < laid.height - 0.5) {
          problems.push(`seat ${id}: timer only partially paints (${rect(vis)} of ${rect(laid)})`)
        }
      }
      return problems
    },
    requireTimer,
  )
}

function expectMirroredBottomSeat(state: Awaited<ReturnType<typeof bottomSeat>>, name: string) {
  expect(state.className).toContain('opponent-zone')
  expect(state.className).toContain('mirrored')
  expect(state.className).not.toContain('player-zone')
  expect(state.role, 'data-role').toBe('opponent')
  expect(state.name).toBe(name)
  expect(state.zone).not.toBeNull()
  expect(state.status).not.toBeNull()
  expect(state.bar).not.toBeNull()
  const zone = state.zone as Rect
  const status = state.status as Rect
  const bar = state.bar as Rect
  // The seat paints inside the phone viewport, without horizontal scroll.
  expect(zone.left).toBeGreaterThanOrEqual(-0.5)
  expect(zone.right).toBeLessThanOrEqual(state.viewportWidth + 0.5)
  expect(state.scrollWidth).toBeLessThanOrEqual(state.clientWidth)
  // Mirrored: the status row of the bottom seat sits in its LOWER half (the
  // top opponent keeps it in the upper half), creatures face the divider.
  expect(status.top).toBeGreaterThan(zone.top + zone.height / 2)
  expect(status.bottom).toBeLessThanOrEqual(zone.bottom + 0.5)
  // The compact status bar keeps its own size and touch targets, inside the seat.
  expect(bar.left).toBeGreaterThanOrEqual(zone.left - 0.5)
  expect(bar.right).toBeLessThanOrEqual(zone.right + 0.5)
  expect(bar.height).toBeGreaterThanOrEqual(44)
}

async function expectBottomMirrored(page: Page, testInfo: TestInfo, name: string, screenshot: string) {
  const state = await bottomSeat(page)
  expectMirroredBottomSeat(state, name)
  const top = await topSeat(page)
  expect(top.status).not.toBeNull()
  expect(top.status!.top).toBeLessThan(top.zone.top + (top.zone.bottom - top.zone.top) / 2)
  const problems = await seatFitProblems(page, '.arena-board > .zone-bottom .player-info-bar', true)
  expect(problems).toEqual([])
  await shot(page, testInfo, screenshot)
}

test('a spectator switching to the full board on a phone gets every seat as an opponent seat', async ({ page }, testInfo) => {
  await withFakeServer(scenario, async () => {
    await login(page, 'seats-watch')
    await setGame(page, fourSeatGame(false), false)
    await expect(page.getByTestId('mobile-spectator')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('mspec-full').click()
    await expect(page.getByTestId('mobile-spectator')).toHaveCount(0)
    await expect(page.locator('.arena-board')).toBeVisible({ timeout: 10_000 })
    await expectBottomMirrored(page, testInfo, 'Dave', 'spectator-full-board-390x844.png')
  })
})

test('a planeswalker on the spectator bottom seat keeps one card size while the board is idle', async ({ page }) => {
  await page.setViewportSize(PLANESWALKER_VIEWPORT)
  await withFakeServer(
    () =>
      makeBaseScenario({
        tableId: 'seats-pw',
        tableName: 'seats-room',
        gameId: 'seats-game',
        gameView: planeswalkerGame(),
      }),
    async () => {
      await login(page, 'seats-planeswalker')
      await setGame(page, planeswalkerGame(), false)
      await expect(page.getByTestId('mobile-spectator')).toBeVisible({ timeout: 10_000 })
      await page.getByTestId('mspec-full').click()
      await expect(page.locator('.arena-board > .zone-bottom')).toBeVisible({ timeout: 10_000 })
      await expect(page.locator('.arena-board > .zone-bottom .bz-marquee--column .card-slot')).toBeVisible({ timeout: 10_000 })
      await page.waitForTimeout(1500)
      const frames = await page.evaluate(SIZE_TRACE, 90)
      expect(new Set(frames).size, 'no band or the planeswalker column changes its card size while the board is idle').toBe(1)
      const cards = page.locator(
        '.arena-board > .zone-bottom .bz-band .card-slot, .arena-board > .zone-bottom .bz-marquee--column .card-slot',
      )
      const widths = await cards.evaluateAll((els) => els.map((el) => (el as HTMLElement).offsetWidth))
      const marqueeW = await page
        .locator('.arena-board > .zone-bottom .bz-marquee--column .card-slot')
        .first()
        .evaluate((el) => (el as HTMLElement).offsetWidth)
      expect(marqueeW, 'the planeswalker is not drawn larger than the band cards').toBeLessThanOrEqual(Math.max(...widths) + 1)
    },
  )
})

test('a replay on a phone draws every seat as an opponent seat, bottom mirrored', async ({ page }, testInfo) => {
  await withFakeServer(scenario, async () => {
    await login(page, 'seats-replay')
    const game = fourSeatGame(false)
    await setGame(page, game, true)
    await expect(page.getByTestId('replay-controls')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('mobile-spectator')).toBeVisible({ timeout: 10_000 })
    await page.getByTestId('mspec-full').click()
    await expect(page.locator('.arena-board')).toBeVisible({ timeout: 10_000 })
    await expectBottomMirrored(page, testInfo, 'Alice', 'replay-full-board-390x844.png')
  })
})

test('a player on a phone keeps the own seat and its hand bar (unchanged)', async ({ page }, testInfo) => {
  await withFakeServer(scenario, async () => {
    await login(page, 'seats-player')
    await setGame(page, fourSeatGame(true), false)
    await expect(page.locator('.arena-board > .player-zone')).toBeVisible({ timeout: 10_000 })
    const state = await bottomSeat(page)
    expect(state.className).toContain('player-zone')
    expect(state.className).not.toContain('mirrored')
    expect(state.role).toBe('player')
    expect(state.name).toBe('Alice')
    // Own seat unchanged on a phone: its status row is lifted to the top of the
    // own half to leave the bottom to the hand fan.
    const zone = state.zone as Rect
    const status = state.status as Rect
    expect(status.top).toBeLessThan(zone.top + zone.height / 2)
    await expect(page.getByTestId('hand-bar')).toBeVisible()
    const problems = await seatFitProblems(page, '.arena-board > .zone-bottom .player-info-bar', false)
    expect(problems).toEqual([])
    await shot(page, testInfo, 'player-board-390x844.png')
  })
})
