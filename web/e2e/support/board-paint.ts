import { expect, type Page } from '@playwright/test'

/**
 * Cold-start budget for the game board in the specs that mount it by writing the
 * store directly (`band-fit-*`, which never log in): `App` imports `GameScreen`
 * dynamically on `phase === 'game'`, so the first paint waits for vite to compile
 * that chunk and the board modules behind it. Siblings that mount the same board
 * budget 20 s for `.game-board` (`game-feel.spec.ts`, `flights*.spec.ts`); this
 * constant keeps the band-fit pair on the same compiler budget instead of an
 * ad-hoc 10 s that a loaded 4-worker run can miss.
 */
export const BOARD_MOUNT_TIMEOUT_MS = 20_000

/**
 * Readiness for a geometry sweep: every image the browser was actually asked to
 * fetch has settled, and the fonts are final.
 *
 * `document.images.every(img => img.complete)` is NOT that contract. The card
 * faces carry `loading="lazy"` (`RenderedCard` art, deck boxes), and Chrome
 * defers a lazy image until it approaches the lazy-load margin, so an image far
 * off screen never starts and stays `complete === false` forever — the predicate
 * becomes a scroll-position lottery. Measured on the classic 3-player board:
 * 24 of 62 images never completed within 20 s while a direct load of one of
 * those same URLs finished in 308 ms. Lazy art has no layout weight (fixed art
 * box), so it is excluded here; an EAGER image that never settles still fails.
 */
export async function waitForSettledPaint(page: Page, timeout = 20_000): Promise<void> {
  await page.evaluate(() => document.fonts.ready)
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          [...document.images]
            .filter((img) => img.getAttribute('loading') !== 'lazy')
            .every((img) => img.complete),
        ),
      { timeout },
    )
    .toBe(true)
}
