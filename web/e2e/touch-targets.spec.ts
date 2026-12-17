import { test, expect } from './fixtures'
import type { Locator } from '@playwright/test'
import { fakeOnly } from './support/fake-mode'
import { withFakeServer } from './support/fake-backend'
import { login } from './support/start-game'
import { tournamentScenario } from '../fixtures/scenarios/tournament'

fakeOnly()

test.use({ viewport: { width: 390, height: 844 } })

interface HitAndFace {
  hit: { w: number; h: number }
  face: { tag: string; w: number; h: number }
}

async function hitAndFace(locator: Locator): Promise<HitAndFace> {
  return locator.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const painted = [el, ...el.querySelectorAll('*')].find((node) => {
      const s = getComputedStyle(node)
      const border = parseFloat(s.borderTopWidth) > 0 && s.borderTopColor !== 'rgba(0, 0, 0, 0)'
      return s.backgroundColor !== 'rgba(0, 0, 0, 0)' || border
    }) ?? el
    const face = painted.getBoundingClientRect()
    return {
      hit: { w: box.width, h: box.height },
      face: { tag: painted.tagName.toLowerCase(), w: face.width, h: face.height },
    }
  })
}

test('ACC-11: the lobby eye and the bracket eye keep their face and grow a 44 px thumb target @lobby', async ({ page }) => {
  await withFakeServer(() => tournamentScenario(), async () => {
    await login(page, 'bigthumb')

    const eye = page.locator('.table-card [data-testid="watch-btn"]').first()
    await expect(eye).toBeVisible({ timeout: 10_000 })
    const lobby = await hitAndFace(eye)
    expect(Math.round(lobby.hit.w), `lobby eye hit width (${lobby.hit.w})`).toBeGreaterThanOrEqual(44)
    expect(Math.round(lobby.hit.h), `lobby eye hit height (${lobby.hit.h})`).toBeGreaterThanOrEqual(44)
    expect(Math.round(lobby.face.w), `lobby eye visible width (${lobby.face.w})`).toBe(24)
    expect(Math.round(lobby.face.h), `lobby eye visible height (${lobby.face.h})`).toBe(24)

    const eyeBox = (await eye.boundingBox())!
    const siblings = await page.locator('.table-card').first().locator('.table-actions button:not([data-testid="watch-btn"])').evaluateAll((els) =>
      els
        .map((el) => el.getBoundingClientRect())
        .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })),
    )
    for (const other of siblings) {
      const overlaps =
        eyeBox.x < other.right - 0.5 &&
        other.left < eyeBox.x + eyeBox.width - 0.5 &&
        eyeBox.y < other.bottom - 0.5 &&
        other.top < eyeBox.y + eyeBox.height - 0.5
      expect(overlaps, 'the enlarged lobby eye does not cover a neighbouring action').toBe(false)
    }

    await page.getByTestId('open-bracket').first().click()
    const bracket = page.locator('[data-testid="tournament-bracket"] [data-testid="bracket-watch"]').first()
    await expect(bracket).toBeVisible({ timeout: 10_000 })
    const match = await hitAndFace(bracket)
    expect(Math.round(match.hit.w), `bracket eye hit width (${match.hit.w})`).toBeGreaterThanOrEqual(44)
    expect(Math.round(match.hit.h), `bracket eye hit height (${match.hit.h})`).toBeGreaterThanOrEqual(44)
    expect(Math.round(match.face.w), `bracket eye visible width (${match.face.w})`).toBe(26)
    expect(Math.round(match.face.h), `bracket eye visible height (${match.face.h})`).toBe(16)
  })
})
