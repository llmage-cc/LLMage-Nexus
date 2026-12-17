import { test, expect } from './fixtures'
import { withFakeServer } from './support/fake-backend'
import { proxyPort } from './dual'
import { decksGalleryScenario } from '../fixtures/scenarios/decksGallery'
import { dismissSetupWizard } from './support/start-game'

/**
 * The import has to reach the browser store, not just the React list: importing
 * a deck once and reloading before playing is the whole workflow the deck
 * gallery exists for. This drives the real IndexedDB path in a real browser and
 * reads the store back after the reload.
 */
const DECK_TEXT = '4 Lightning Bolt\n4 Mountain\n'
const DECK_NAME = 'Reload Burn'

async function storeKeys(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(async () => {
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const req = indexedDB.open('mage-nexus')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('decks-v2')) { resolve([]); return }
        const tx = db.transaction('decks-v2', 'readonly')
        const kq = tx.objectStore('decks-v2').getAllKeys()
        kq.onsuccess = () => resolve(kq.result)
        kq.onerror = () => reject(kq.error)
      }
    })
    return keys.filter((k): k is string => typeof k === 'string')
  })
}

async function login(page: import('@playwright/test').Page, username: string) {
  await dismissSetupWizard(page)
  await page.getByPlaceholder(/Usuario|Username/i).fill(username)
  await page.getByPlaceholder(/Contraseña|Password/i).fill('pass')
  await page.getByRole('button', { name: /Conectar/i }).click()
  await expect(page.getByRole('button', { name: /Mesas/ })).toBeVisible({ timeout: 15000 })
}

async function openMyDecks(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /Mis Mazos|Mazos/i }).click()
  await expect(page.locator('.decks-gallery')).toBeVisible({ timeout: 8000 })
}

test('an imported deck is in the store and still listed after a reload @decks', async ({ page }) => {
  await withFakeServer(decksGalleryScenario, async () => {
    const username = `persist_${String(Date.now()).slice(-8)}`
    await page.goto(`/?proxyPort=${proxyPort()}`)
    await login(page, username)
    await openMyDecks(page)

    await page.getByTestId('decks-import-cta').click()
    await page.locator('.deck-import-body input').first().fill(DECK_NAME)
    await page.locator('.deck-import-textarea').fill(DECK_TEXT)
    await page.getByTestId('import-submit-btn').click()

    await expect(page.locator(`[aria-label="${DECK_NAME}"]`)).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('decks-counter')).toContainText('1/75')
    await expect.poll(() => storeKeys(page)).toHaveLength(1)
    const before = await storeKeys(page)
    expect(before[0]).toMatch(/^deck:/)
    // The deck was written to IndexedDB, not to the localStorage mirror.
    expect(await page.evaluate(() => window.localStorage.getItem('mage_decks_v2'))).toBeNull()

    await page.reload()
    // A reload either lands on the saved connection (auto-attach) or on login.
    if (await page.getByPlaceholder(/Usuario|Username/i).count()) {
      await login(page, username)
    } else {
      await expect(page.getByRole('button', { name: /Mesas/ })).toBeVisible({ timeout: 15000 })
    }
    expect(await storeKeys(page)).toEqual(before)

    await openMyDecks(page)
    await expect(page.getByTestId('decks-counter')).toContainText('1/75')
    await expect(page.locator(`[aria-label="${DECK_NAME}"]`)).toBeVisible({ timeout: 5000 })
  })
})
