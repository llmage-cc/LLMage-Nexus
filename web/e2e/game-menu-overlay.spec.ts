import { fakeOnly } from './support/fake-mode'
import { test, expect } from './fixtures'
import { combatHumanBlockScenario } from '../fixtures/scenarios/combatHuman'
import { withFakeServer } from './support/fake-backend'
import { quickStartGame } from './support/start-game'

fakeOnly()

const zOf = (page: import('@playwright/test').Page, sel: string) =>
  page.locator(sel).first().evaluate((el) => Number(getComputedStyle(el).zIndex))
const rawZOf = (page: import('@playwright/test').Page, sel: string) =>
  page.locator(sel).first().evaluate((el) => getComputedStyle(el).zIndex)

test('CMB-5: the game menu (⋯) sits above the dock and the arrows yield while it is open', { tag: '@combat' }, async ({ page }) => {
  await withFakeServer(() => combatHumanBlockScenario(), async () => {
    await quickStartGame(page, {
      prefix: 'gmo',
      skipCombat: true,
    })

    // 1. The control strip (which carries the ⋯ menu and the drawer) paints above
    //    the dock. Since the v0.7.0 redesign the dock is NOT a stacking island
    //    (z-index: auto, so its prompt segment can rise over the strip); the
    //    order is per segment: action button (auto) below the strip (30), dock
    //    prompt (31) above it. Comparing
    //    `getComputedStyle(.game-dock).zIndex` as a number no longer measures
    //    anything (auto → NaN), so the real ladder is checked.
    const stripZ = await zOf(page, '.board-shell-divider.has-strip')
    const dockZ = await rawZOf(page, '.game-dock')
    const pillZ = await rawZOf(page, '.big-action-btn')
    const promptZ = await zOf(page, '.game-dock-prompt')
    expect(stripZ, 'the control strip is an island at z 30').toBe(30)
    expect(dockZ, 'the dock is no longer a stacking island (it lets its prompt rise)').toBe('auto')
    expect(pillZ, 'the action button stays below the strip (auto, no island of its own)').toBe('auto')
    expect(promptZ, 'the dock prompt rises one step above the strip').toBeGreaterThan(stripZ)

    // 2. Con el cajón de pila abierto las flechas suben sobre el tablero…
    await page.locator('.drawer-toggles button').first().click()
    await expect(page.locator('.game-drawer[data-tab="stack"]')).toBeVisible()
    expect(await zOf(page, '.combat-arrows-overlay')).toBe(45)

    // 3. …pero ceden mientras el menú ⋯ está abierto: el popup es opaco y las
    //    líneas de combate no lo cruzan.
    await page.getByTestId('game-menu-btn').click()
    await expect(page.locator('.game-menu-panel')).toBeVisible()
    expect(await zOf(page, '.combat-arrows-overlay')).toBe(28)

    // 4. La prueba de pintado real: donde el panel solapa el dock, el punto
    //    pertenece al panel (si la geometría los solapa en este viewport).
    const overlapped = await page.evaluate(() => {
      const panel = document.querySelector('.game-menu-panel') as HTMLElement | null
      const pill = document.querySelector('.big-action-btn') as HTMLElement | null
      if (!panel || !pill) return null
      const a = panel.getBoundingClientRect()
      const b = pill.getBoundingClientRect()
      const x = Math.max(a.left, b.left) + 10
      const y = Math.min(a.bottom, b.bottom) - 10
      if (x >= Math.min(a.right, b.right) || y <= Math.max(a.top, b.top)) return null
      const hit = document.elementFromPoint(x, y)
      return hit ? panel.contains(hit) || hit === panel : false
    })
    if (overlapped !== null) expect(overlapped, 'el panel gana el solape con el dock').toBe(true)
  })
})
