import { test, expect } from './fixtures'
import { fakeOnly } from './support/fake-mode'
import { dismissSetupWizard } from './support/start-game'
import { showGame } from './support/rich-game'
import { BOARD_MOUNT_TIMEOUT_MS } from './support/board-paint'

fakeOnly()

type Rec = Record<string, unknown>

function perm(id: string, name: string, types: string[], extra: Rec = {}): Rec {
  return { id, parentId: id, name, displayName: name, cardTypes: types, subTypes: [], superTypes: [], rules: [], manaValue: 1, expansionSetCode: '', cardNumber: '0', tapped: false, ...extra }
}
const land = (id: string) => perm(id, 'Island', ['LAND'])
const artifact = (id: string) => perm(id, 'Relic', ['ARTIFACT'])
const creature = (id: string, name = 'Creature') => perm(id, name, ['CREATURE'], { power: '2', toughness: '2' })

function seat(id: string, name: string, battlefield: Rec[], controlled = false): Rec {
  return {
    playerId: id, name, life: 20, controlled, isActive: id === 'p1', hasPriority: id === 'p1', isHuman: true,
    defeated: false, left: false, battlefield: Object.fromEntries(battlefield.map((p) => [p.id as string, p])),
    handCount: 5, libraryCount: 60, counters: [], commandList: [], designationNames: [],
    manaPool: { white: 0, blue: 0, black: 0, red: 0, green: 0, colorless: 0 }, timers: {},
  }
}

function arenaGame(own: Rec[]): Rec {
  return {
    players: [
      seat('p1', 'NovaGlow', own, true),
      seat('p2', 'Jeeves', [creature('s1', 'Shark'), land('s2')]),
      seat('p3', 'Jay0707', [creature('t1', 'Kami'), land('t2')]),
      seat('p4', 'shinva', [creature('u1', 'Sidisi'), land('u2')]),
    ],
    myPlayerId: 'p1',
    myHand: {},
    turn: 12, phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN', activePlayerId: 'p1',
    activePlayerName: 'NovaGlow', priorityPlayerName: 'NovaGlow',
    stack: {}, combat: [], canPlayObjects: {}, opponentHands: {}, watchedHands: {}, revealed: [], exiles: {},
  }
}

const fewPermanents = [land('l0'), land('l1'), artifact('o0')]
const manyPermanents = [...Array.from({ length: 12 }, (_, i) => land(`ml${i}`)), ...Array.from({ length: 6 }, (_, i) => artifact(`mo${i}`))]
const creaturesOnly = Array.from({ length: 7 }, (_, i) => creature(`c${i}`, `Creature ${i}`))
const bothBands = [...fewPermanents, ...creaturesOnly]

const SETTINGS = { gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true, cardStyle: 'classic', cardRender: 'rendered', boardFill: true }

interface Probe {
  fits: Record<string, number>
  statusHeights: number[]
  statusShare: number
}

const PROBE = (frames: number) => new Promise<Probe>((resolve) => {
  const zone = [...document.querySelectorAll<HTMLElement>('.board-zone')].find((z) => z.getAttribute('data-player-name') === 'NovaGlow')!
  const bands = [...zone.querySelectorAll<HTMLElement>('.bz-band')]
  const key = (b: HTMLElement) => (b.classList.contains('creatures-band') ? 'creatures' : b.classList.contains('bz-lands-band') ? 'lands' : 'others')
  const state = (b: HTMLElement) => `${b.style.getPropertyValue('--card-w')}|${b.getAttribute('data-band-lines') ?? ''}`
  const snapshot = () => bands.map(state).join(',') + `|${zone.querySelector<HTMLElement>('.pz-bottom-row')?.offsetHeight ?? 0}`
  const last = new Map(bands.map((b) => [b, state(b)]))
  const fits: Record<string, number> = {}
  const statusHeights: number[] = []
  let zoneH = 0
  let framesSeen = 0
  let calm = 0
  let before = snapshot()
  const started = performance.now()
  const tick = () => {
    const now = snapshot()
    if (now !== before) {
      calm = 0
      before = now
    } else {
      calm += 1
    }
    const settled = calm >= 20 || performance.now() - started > 5000
    if (settled) {
      for (const b of bands) {
        const s = state(b)
        if (s !== last.get(b)) fits[key(b)] = (fits[key(b)] ?? 0) + 1
        last.set(b, s)
      }
      const status = zone.querySelector<HTMLElement>('.pz-bottom-row')
      statusHeights.push(status?.offsetHeight ?? 0)
      zoneH = zone.offsetHeight
      framesSeen += 1
    }
    if (framesSeen < frames) requestAnimationFrame(tick)
    else resolve({ fits, statusHeights, statusShare: Math.max(...statusHeights) / zoneH })
  }
  requestAnimationFrame(tick)
})

for (const [label, own] of [
  ['few permanents', fewPermanents],
  ['many permanents', manyPermanents],
  ['creatures only', creaturesOnly],
  ['both bands', bothBands],
] as const) {
  test(`phone own seat keeps one card fit with ${label} @board`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/')
    await dismissSetupWizard(page)
    await showGame(page, arenaGame(own as Rec[]), SETTINGS)
    await expect(page.locator('.board-zone .card-slot').first()).toBeVisible({ timeout: BOARD_MOUNT_TIMEOUT_MS })
    await page.waitForTimeout(600)
    const probe = await page.evaluate(PROBE, 100)
    expect(probe.fits, 'no band changes its fit while the board is idle').toEqual({})
    expect(new Set(probe.statusHeights).size, 'the own status row keeps one height').toBe(1)
    expect(probe.statusShare, 'the own status row keeps only its content height').toBeLessThan(0.4)
  })
}
