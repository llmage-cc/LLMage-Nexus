import { test, expect } from './fixtures'
import { fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { login } from './support/start-game'
import { fullFlowScenario } from '../fixtures/scenarios/fullFlow'

fakeOnly()

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

async function useV2(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('mage-web-appearance', JSON.stringify({ gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true }))
    } catch {
      return
    }
  })
}

async function showSpectator(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    const store = (globalThis as unknown as { __mageStore: { setState: (s: unknown) => void } }).__mageStore
    store.setState({ phase: 'lobby' })
  })
  await expect(page.getByTestId('create-menu')).toBeVisible({ timeout: 10_000 })
  await page.evaluate(() => {
    const store = (globalThis as unknown as { __mageStore: { setState: (s: unknown) => void } }).__mageStore
    store.setState({ phase: 'game' })
  })
  await expect(page.getByTestId('mobile-spectator')).toBeVisible({ timeout: 10_000 })
}

test('DLG-13: the release of a tap that began on the previous screen does not open a pile window @game', async ({ page, context }) => {
  await withFakeServer(() => fullFlowScenario({ updateMs: 1000, maxUpdates: 60 }), async () => {
    await useV2(page)
    await login(page, 'staletap')

    const watch = page.locator('.table-card [data-testid="watch-btn"]').first()
    await expect(watch).toBeVisible({ timeout: 10_000 })
    await watch.tap()
    await expect(page.getByTestId('mobile-spectator')).toBeVisible({ timeout: 20_000 })

    await page.getByTestId('mspec-full').tap()
    await expect(page.getByTestId('game-topbar')).toBeVisible({ timeout: 20_000 })
    const graveyard = page.locator('.board-zone.zone-bottom .graveyard-chip').first()
    await expect(graveyard).toBeVisible({ timeout: 10_000 })
    const target = (await graveyard.boundingBox())!
    const x = Math.round(target.x + target.width / 2)
    const y = Math.round(target.y + target.height / 2)

    await showSpectator(page)
    const cdp = await context.newCDPSession(page)

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="mspec-full"]')!.click()
    })
    await expect(page.getByTestId('game-topbar')).toBeVisible({ timeout: 20_000 })
    await expect(graveyard).toBeVisible({ timeout: 10_000 })

    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(400)

    await expect(
      page.locator('.pile-overlay'),
      'the stale tap must not open the graveyard window on the board that arrived under the finger',
    ).toHaveCount(0)
  })
})
