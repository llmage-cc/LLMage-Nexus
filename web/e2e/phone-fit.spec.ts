import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

const HIDE_DEV_SIDEBAR = '.gallery-sidebar{display:none!important}.gallery{grid-template-columns:1fr!important}'

async function openGalleryEntry(page: Page, id: string) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('mage-web-appearance', JSON.stringify({ gameUi: 'v2' }))
    } catch {
      return
    }
  })
  await page.goto('/#/gallery')
  await expect(page.locator('[data-gallery]')).toBeVisible({ timeout: 30_000 })
  await page.locator(`[data-gallery-entry="${id}"]`).click()
  await expect(page.locator(`[data-gallery-stage="${id}"]`)).toBeAttached({ timeout: 10_000 })
  await page.addStyleTag({ content: HIDE_DEV_SIDEBAR })
}

test.describe('BRD-19: life totals at phone width', () => {
  test.describe('390 px', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('BRD-19: every life total in a four-seat pod sits inside its seat and on the screen', async ({ page }) => {
      await openGalleryEntry(page, 'board:pod-4')
      const seats = page.locator('.player-info-bar')
      await expect(seats).toHaveCount(4)
      const checks = await seats.evaluateAll((cards, width) => cards.map((card) => {
        const life = card.querySelector('.life-value')?.getBoundingClientRect()
        const seat = card.getBoundingClientRect()
        return {
          hasLife: !!life,
          inSeat: !!life && life.left >= seat.left && life.right <= seat.right,
          onScreen: !!life && life.left >= 0 && life.right <= width,
        }
      }), 390)
      expect(checks.filter((c) => !c.hasLife || !c.inSeat || !c.onScreen)).toEqual([])
    })

    test('BRD-19: every piece of text in a seat, the stats row included, ends inside the seat', async ({ page }) => {
      await openGalleryEntry(page, 'board:pod-4')
      const escaping = await page.locator('.player-info-bar').evaluateAll((cards) =>
        cards.flatMap((card) => {
          const seat = card.getBoundingClientRect()
          // getBoundingClientRect ignores clipping: a badge laid out past a
          // descendant with overflow hidden paints nothing outside it, so the
          // visible extent — not the layout box — is what can escape the seat.
          const visibleRight = (el: Element): number | null => {
            const r = el.getBoundingClientRect()
            let left = r.left
            let right = r.right
            for (let p = el.parentElement; p && p !== card.parentElement; p = p.parentElement) {
              const overflowX = getComputedStyle(p).overflowX
              if (!['hidden', 'clip', 'scroll', 'auto'].includes(overflowX)) continue
              const clip = p.getBoundingClientRect()
              left = Math.max(left, clip.left)
              right = Math.min(right, clip.right)
            }
            return right <= left ? null : right
          }
          return [...card.querySelectorAll('*')]
            .filter((el) => el.children.length === 0 && el.textContent?.trim())
            .filter((el) => {
              const right = visibleRight(el)
              return right != null && right > seat.right + 0.5
            })
            .map((el) => el.textContent?.trim() ?? '')
        }),
      )
      expect(escaping).toEqual([])
    })

    // The opponent priority clock is the one piece of information a phone player
    // cannot recover elsewhere. It is a required control: `null` from the
    // clip-aware helper means "paints nothing", which is a failure here — not
    // "no escape" as in the text test above. The clock also has to paint in
    // full and inside the seat, so a half-clipped `00:` is red too. The pod is
    // the reported case; the 1v1 seat is checked so the compact geometry cannot
    // regress on the two-player board.
    for (const entry of ['board:pod-4', 'game:hand-3'] as const) {
      test(`BRD-19: the opponent priority timer is required and paints inside its seat (${entry})`, async ({ page }) => {
        await openGalleryEntry(page, entry)
        await expect(page.locator('.player-info-bar.opp')).toHaveCount(entry === 'board:pod-4' ? 3 : 1)
        const violations = await page.locator('.player-info-bar').evaluateAll((cards) => {
          const round = (n: number) => Math.round(n * 10) / 10
          const rect = (r: { left: number; right: number; top: number; bottom: number }) =>
            `${round(r.left)}..${round(r.right)}x${round(r.top)}..${round(r.bottom)}`
          // Clipped extent against every overflow ancestor up to the seat.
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
          const problems: string[] = []
          for (const card of cards) {
            if (!card.classList.contains('opp')) continue
            const id = card.getAttribute('data-player-id') ?? '?'
            const seat = card.getBoundingClientRect()
            const timers = card.querySelectorAll('.player-timer-badge')
            if (timers.length === 0) {
              problems.push(`seat ${id} (${rect(seat)}): opponent priority timer is missing`)
              continue
            }
            if (timers.length > 1) {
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
            if (vis.left < seat.left - 0.5 || vis.right > seat.right + 0.5 || vis.top < seat.top - 0.5 || vis.bottom > seat.bottom + 0.5) {
              problems.push(`seat ${id} (${rect(seat)}): timer paints outside the seat at ${rect(vis)}`)
            }
            if (vis.right - vis.left < laid.width - 0.5 || vis.bottom - vis.top < laid.height - 0.5) {
              problems.push(`seat ${id}: timer only partially paints (${rect(vis)} of ${rect(laid)})`)
            }
          }
          return problems
        })
        expect(violations, entry).toEqual([])
      })
    }
  })

  test.describe('1280 px', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    test('BRD-19: from 601 px up an opponent keeps the full-size life total', async ({ page }) => {
      await openGalleryEntry(page, 'board:pod-4')
      const size = await page.locator('.player-info-bar.is-portrait.opp .pp-life').first().evaluate((el) => getComputedStyle(el).fontSize)
      expect(size).toBe('38px')
    })
  })
})

test.describe('Emblem tile at phone width', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('an emblem leaves most of its row to the creatures', async ({ page }) => {
    await openGalleryEntry(page, 'frame:emblem')
    const sizes = await page.evaluate(() => {
      const wrap = document.querySelector('.emblems-wrap')
      const row = wrap?.closest('.bz-creatures-row')
      const band = row?.querySelector('.creatures-band')
      if (!wrap || !row || !band) return null
      return {
        emblem: wrap.getBoundingClientRect().width,
        row: row.getBoundingClientRect().width,
        band: band.getBoundingClientRect().width,
      }
    })
    if (!sizes) throw new Error('the emblem frame paints no emblem tile')
    expect(sizes.emblem / sizes.row).toBeLessThanOrEqual(0.34)
    expect(sizes.band / sizes.row).toBeGreaterThanOrEqual(0.5)
  })
})
