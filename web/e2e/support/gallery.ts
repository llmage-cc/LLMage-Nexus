import { expect, type Page } from '@playwright/test'

/**
 * Cold-start contract for the dev-only `#/gallery` surface, shared by every spec
 * that opens it.
 *
 * `GalleryScreen` is a dynamic import (`#/gallery`) that builds its entry list at
 * module scope, so the first `[data-gallery]` paint waits for vite to compile
 * that chunk on demand. Measured on this repo's box with a fresh dev server and
 * a warm dependency cache: 5.3 s / 7.0 s / 7.1 s from `goto` to the root (three
 * runs). The default 5 s `toBeVisible()` therefore budgets the compiler, not the
 * mount: the failure snapshot shows the gallery painted right after the
 * deadline. Both call sites use this one bound so they cannot drift apart again.
 */
export const GALLERY_MOUNT_TIMEOUT_MS = 60_000

/** Navigate to `#/gallery` and wait until the gallery root has mounted. */
export async function openGalleryMount(page: Page): Promise<void> {
  await page.goto('/#/gallery')
  await expect(page.locator('[data-gallery]')).toBeVisible({ timeout: GALLERY_MOUNT_TIMEOUT_MS })
}
