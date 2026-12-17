import type { Page, TestInfo } from '@playwright/test'
import { test, expect } from './fixtures'
import { fakeOnly } from './support/fake-mode'
import { dismissSetupWizard } from './support/start-game'
import { richCommanderGame, showGame } from './support/rich-game'

fakeOnly()

test.describe.configure({ timeout: 180_000 })
test.use({ viewport: { width: 390, height: 844 } })

/** Evidence is opt-in: without G2_EVIDENCE nothing is written, and with it the
 *  shots land in the per-test folder Playwright gives us (never a fixed path). */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (!process.env.G2_EVIDENCE) return
  await page.screenshot({ path: testInfo.outputPath(name) })
  testInfo.annotations.push({ type: 'evidence', description: testInfo.outputPath(name) })
}

const V2 = { gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true }

const STACK = [
  { id: 's-bolt', name: 'Lightning Bolt', controllerId: 'p-mira', targets: ['p-adam'] },
  { id: 's-pact', name: 'Pact of Negation', controllerId: 'p-adam' },
]

function gameWithPriority(mine: boolean): Record<string, unknown> {
  const game = richCommanderGame({ stack: STACK }) as Record<string, any>
  const me = game.players.find((p: Record<string, unknown>) => p.controlled)
  const mira = game.players.find((p: Record<string, unknown>) => p.playerId === 'p-mira')
  me.hasPriority = mine
  mira.hasPriority = !mine
  game.priorityPlayerName = mine ? me.name : mira.name
  return game
}

async function openGame(page: Page, game: Record<string, unknown>, settings: Record<string, unknown> = V2): Promise<void> {
  await page.goto('/')
  await page.waitForFunction(() => !!(globalThis as { __mageStore?: unknown }).__mageStore, null, { timeout: 90_000 })
  await expect(page.locator('#root > *').first()).toBeVisible({ timeout: 90_000 })
  await dismissSetupWizard(page)
  await showGame(page, game, settings)
  await expect(page.getByTestId('arena-board')).toBeVisible({ timeout: 30_000 })
}

async function givePriorityBack(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = (globalThis as any).__mageStore
    const game = store.getState().game
    const players = game.players.map((p: Record<string, any>) =>
      p.controlled ? { ...p, hasPriority: false } : p.playerId === 'p-mira' ? { ...p, hasPriority: true } : p,
    )
    const mira = players.find((p: Record<string, any>) => p.playerId === 'p-mira')
    store.setState({ game: { ...game, players, priorityPlayerName: mira.name } })
  })
}

test('G2: the large card lingers, leaves a small stack button, and the button reopens the stack', async ({ page }, testInfo) => {
  await openGame(page, gameWithPriority(false))
  await expect(page.getByTestId('stack-deck-top')).toBeVisible({ timeout: 3_000 })
  await shot(page, testInfo, 'large-card.png')

  await expect(page.getByTestId('stack-button')).toBeVisible({ timeout: 5_000 })
  await expect(page.getByTestId('stack-deck')).toHaveCount(0)
  await expect(page.getByTestId('stack-button-count')).toHaveText('2')
  await shot(page, testInfo, 'small-stack-button.png')

  await page.getByTestId('stack-button').click()
  await expect(page.getByTestId('stack-deck')).toHaveAttribute('data-state', 'open')
  await expect(page.locator('.stack-trow')).toHaveCount(2)
})

test('G2: the large card stays while the player can respond and leaves once the answer is sent', async ({ page }) => {
  await openGame(page, gameWithPriority(true))
  await expect(page.getByTestId('stack-deck-top')).toBeVisible({ timeout: 3_000 })
  await page.waitForTimeout(3_200)
  await expect(page.getByTestId('stack-deck-top')).toBeVisible()
  await expect(page.getByTestId('stack-button')).toHaveCount(0)

  await givePriorityBack(page)
  await expect(page.getByTestId('stack-button')).toBeVisible({ timeout: 2_000 })
  await expect(page.getByTestId('stack-deck')).toHaveCount(0)
  await expect(page.getByTestId('stack-button-count')).toHaveText('2')
})

test('G2: the recently played list stays readable and usable while a card is on screen', async ({ page }, testInfo) => {
  const game = gameWithPriority(true) as Record<string, any>
  const mira = game.players.find((p: Record<string, unknown>) => p.playerId === 'p-mira')
  const names = ['Lightning Bolt', 'Grizzly Bears', 'Counterspell', 'Shock', 'Opt', 'Ponder']
  mira.graveyard = Object.fromEntries(
    names.map((name, i) => [`g-${i}`, { id: `g-${i}`, name, displayName: name, cardTypes: ['INSTANT'], manaValue: 1, controllerId: 'p-mira' }]),
  )
  await openGame(page, game, { ...V2, turnRecap: true })
  await page.evaluate(() => {
    const store = (globalThis as any).__mageStore
    const names = ['Lightning Bolt', 'Grizzly Bears', 'Counterspell', 'Shock', 'Opt', 'Ponder']
    store.setState({
      turnRecap: {
        key: 'g-v2:7',
        turn: 7,
        turnsOf: ['Mira'],
        actors: [{ playerId: 'p-mira', name: 'Mira', played: names, attackedWith: ['Grizzly Bears', 'Korvold, Fae-Cursed King'] }],
        life: [
          { playerId: 'p-adam', name: 'Adam', mine: true, delta: -3 },
          { playerId: 'p-mira', name: 'Mira', mine: false, delta: 2 },
        ],
        departures: names.map((name, i) => ({
          id: `g-${i}`,
          card: { id: `g-${i}`, name, cardTypes: ['INSTANT'], manaValue: 1, controllerId: 'p-mira' },
          dest: 'graveyard',
          mine: false,
        })),
        marks: {},
      },
    })
  })
  await expect(page.getByTestId('turn-recap')).toBeVisible({ timeout: 5_000 })
  await expect(page.getByTestId('stack-deck-top')).toBeVisible({ timeout: 3_000 })
  await page.waitForTimeout(400)
  await shot(page, testInfo, 'overlap-fixed.png')

  const blocked = await page.evaluate(() => {
    const recap = document.querySelector('[data-testid="turn-recap"]')
    if (!recap) return ['the turn recap is not mounted']
    const targets = [
      ...recap.querySelectorAll('[data-testid="turn-recap-departure"]'),
      recap.querySelector('button.ui-close'),
    ].filter((el): el is Element => el != null)
    const problems: string[] = []
    for (const el of targets) {
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (!hit || !hit.closest('[data-testid="turn-recap"]')) {
        const label = el.getAttribute('data-testid') ?? el.className.toString()
        problems.push(`${label} is covered by ${hit ? (hit as HTMLElement).className.toString() : 'nothing'}`)
      }
    }
    return problems
  })
  expect(blocked).toEqual([])

  await page.getByTestId('turn-recap').locator('button.ui-close').click()
  await expect(page.getByTestId('turn-recap')).toHaveCount(0)
})

test('G2: the small stack button stays hittable while the turn recap strip is visible', async ({ page }, testInfo) => {
  await openGame(page, gameWithPriority(false), { ...V2, turnRecap: true })
  await expect(page.getByTestId('stack-deck-top')).toBeVisible({ timeout: 3_000 })
  await expect(page.getByTestId('stack-button')).toBeVisible({ timeout: 5_000 })
  await page.evaluate(() => {
    const store = (globalThis as any).__mageStore
    store.setState({
      turnRecap: {
        key: 'g-v2:7',
        turn: 7,
        turnsOf: ['Mira'],
        actors: [{ playerId: 'p-mira', name: 'Mira', played: ['Lightning Bolt', 'Grizzly Bears'], attackedWith: [] }],
        life: [{ playerId: 'p-adam', name: 'Adam', mine: true, delta: -3 }],
        departures: [],
        marks: {},
      },
    })
  })
  await expect(page.getByTestId('turn-recap')).toBeVisible({ timeout: 5_000 })
  // The strip owns that corner: the only way back into the stack still has to
  // receive the tap. Hit-test the centre so a failure names the covering node.
  const hit = await page.evaluate(() => {
    const btn = document.querySelector<HTMLElement>('[data-testid="stack-button"]')
    if (!btn) return 'the stack button is not mounted'
    const r = btn.getBoundingClientRect()
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (at?.closest('[data-testid="stack-button"]')) return 'stack-button'
    return at ? `covered by ${(at as HTMLElement).className.toString() || at.tagName}` : 'covered by nothing'
  })
  expect(hit).toBe('stack-button')
  await shot(page, testInfo, 'stack-button-with-recap.png')
  await page.getByTestId('stack-button').click()
  await expect(page.getByTestId('stack-deck')).toHaveAttribute('data-state', 'open')
  await expect(page.locator('.stack-trow')).toHaveCount(2)
})
