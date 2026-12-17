import { test, expect } from './fixtures'
import { fakeOnly } from './support/fake-mode'
import { dismissSetupWizard } from './support/start-game'
import { richCommanderGame, showGame } from './support/rich-game'

fakeOnly()

const V2 = { gameUi: 'v2', boardLayout: 'arena', boardLayoutManual: true }

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await dismissSetupWizard(page)
  await expect(page.locator('body')).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(300)
})

test('PNL-10: Escape closes the open v2 side panel on a phone and on a desktop @gameui', async ({ page }) => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size)
    await showGame(page, richCommanderGame(), V2)
    await expect(page.getByTestId('arena-board')).toBeVisible({ timeout: 10_000 })

    await page.getByTestId('drawer-tab-log').click()
    const panel = page.getByTestId('side-panel')
    await expect(panel, `${size.width}px: the log tab opens the side panel`).toBeVisible()
    await expect(panel).toHaveAttribute('data-tab', 'log')

    await page.keyboard.press('Escape')
    await expect(panel, `${size.width}px: Escape closes the side panel`).toHaveCount(0)
    await expect(page.getByTestId('game-topbar'), `${size.width}px: the game screen stays mounted`).toBeVisible()
    await expect(page.getByTestId('arena-board'), `${size.width}px: the board stays mounted`).toBeVisible()
  }
})
