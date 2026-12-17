import { test, expect } from './fixtures'
import { fakeOnly } from './support/fake-mode'
import { quickStartGame } from './support/start-game'
import { withFakeServer } from './support/fake-backend'
import { spellsScenario } from '../fixtures/scenarios/spells'
import { mkdirSync } from 'node:fs'
import type { Page } from '@playwright/test'

fakeOnly()

async function useV2(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('mage-web-appearance', JSON.stringify({ gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true }))
    } catch {
      // storage unavailable: the app default applies
    }
  })
}

/** Starts the fake game and keeps its server alive for the whole `run` body. */
async function withV2Game(page: Page, prefix: string, run: () => Promise<void>) {
  await useV2(page)
  return withFakeServer(() => spellsScenario('blaze'), async () => {
    const { pageErrors } = await quickStartGame(page, { prefix, skipAsks: true })
    await expect(page.locator('[data-testid="hand-bar"] .hand-card').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(400)
    await run()
    expect(pageErrors).toEqual([])
  })
}

/** Which layer owns the centre of `testId`: the side panel, the phone chrome or something else. */
async function topAt(page: Page, testId: string): Promise<string> {
  return page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)
    if (!el) return 'missing'
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return 'no-box'
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (!at) return 'none'
    if (at.closest('[data-testid="side-panel"]')) return 'panel'
    if (at.closest('.phone-phase-chrome')) return 'chrome'
    return (at as HTMLElement).className || at.tagName
  }, testId)
}

async function boxes(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
  }, selector)
}

function overlapArea(a: { left: number; right: number; top: number; bottom: number }, b: typeof a): number {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return w > 0 && h > 0 ? w * h : 0
}

/** The first stacking level on the ancestor chain (auto = the default layer). */
async function effectiveZ(page: Page, selector: string): Promise<number | null> {
  return page.evaluate((sel) => {
    let node = document.querySelector(sel) as HTMLElement | null
    while (node) {
      const value = getComputedStyle(node).zIndex
      if (value !== 'auto') return Number(value)
      node = node.parentElement
    }
    return null
  }, selector)
}

test.describe('the game panels paint over the turn and phase indicator', () => {
  test('phone: the log panel covers the pill and the slim bar, which own their pixels while it is closed', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await withV2Game(page, 'spstack', async () => {
      await expect(page.getByTestId('turn-pill')).toBeVisible({ timeout: 30_000 })

      // Panel closed: the indicator is the top layer at its own place (unchanged).
      expect(await topAt(page, 'turn-pill')).toBe('chrome')
      expect(await topAt(page, 'action-bar')).toBe('chrome')
      const shots = process.env.SSP_EVIDENCE
      if (shots) {
        mkdirSync(shots, { recursive: true })
        await page.screenshot({ path: `${shots}/phone-panel-closed.png` })
      }

      await page.getByTestId('drawer-tab-log').click()
      await expect(page.getByTestId('side-panel')).toHaveAttribute('data-tab', 'log')
      await page.waitForTimeout(400)
      if (shots) await page.screenshot({ path: `${shots}/phone-panel-open.png` })

      // The panel really reaches the indicator: the hit test below is not vacuous.
      const panel = await boxes(page, '[data-testid="side-panel"]')
      const pill = await boxes(page, '[data-testid="turn-pill"]')
      const bar = await boxes(page, '[data-testid="action-bar"]')
      expect(panel && pill && bar).toBeTruthy()
      expect(overlapArea(panel!, pill!)).toBeGreaterThan(400)
      expect(overlapArea(panel!, bar!)).toBeGreaterThan(400)

      // At the indicator's own position the element on top belongs to the panel.
      expect(await topAt(page, 'turn-pill')).toBe('panel')
      expect(await topAt(page, 'action-bar')).toBe('panel')

      // And that order comes from the stacking levels, not from pointer-events.
      const panelZ = await effectiveZ(page, '[data-testid="side-panel"]')
      const chromeZ = await effectiveZ(page, '.phone-phase-chrome')
      expect(panelZ).not.toBeNull()
      expect(chromeZ === null ? 0 : chromeZ).toBeLessThan(panelZ!)
    })
  })

  test('desktop: the phase dial stays under the side panel where the two overlap', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await withV2Game(page, 'spstackd', async () => {
      await expect(page.getByTestId('phase-dial')).toBeVisible()
      await expect(page.getByTestId('turn-pill')).toHaveCount(0)

      await page.getByTestId('drawer-tab-log').click()
      await expect(page.getByTestId('side-panel')).toHaveAttribute('data-tab', 'log')
      await page.waitForTimeout(400)

      const panelZ = await effectiveZ(page, '[data-testid="side-panel"]')
      const dialZ = await effectiveZ(page, '[data-testid="phase-dial"]')
      expect(panelZ).not.toBeNull()
      expect(dialZ === null ? 0 : dialZ).toBeLessThan(panelZ!)

      // Widen the panel over the dial (test-only) so paint order can be measured at
      // the dial's own position; the app never lays the two on top of each other.
      await page.evaluate(() => {
        document.querySelector<HTMLElement>('[data-testid="side-panel"]')!.style.setProperty('--side-panel-w', '100%')
      })
      await page.waitForTimeout(50)
      expect(await topAt(page, 'phase-dial')).toBe('panel')
    })
  })
})
