import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

// The import path has to survive a reload, and reloading is what a fresh module
// registry plus a fresh tree models: `storage.ts` keeps its store and singleton
// at module scope, so a real reload starts from zero exactly like this. The
// existing gallery suite mocks `getDeckStorage`, which cannot catch a deck that
// is only ever put in React state; this file drives the real adapter.
const idb = vi.hoisted(() => new Map<string, unknown>())

vi.mock('idb-keyval', () => ({
  // The real createStore opens the DB right away: without `indexedDB` it throws.
  createStore: () => {
    if (!globalThis.indexedDB) throw new ReferenceError('indexedDB is not defined')
    return 'store'
  },
  keys: async () => [...idb.keys()],
  get: async (k: string) => idb.get(k),
  set: async (k: string, v: unknown) => { idb.set(k, v) },
  del: async (k: string) => { idb.delete(k) },
}))

const ls = new Map<string, string>()
const fakeLS = {
  getItem: (k: string) => (ls.has(k) ? ls.get(k)! : null),
  setItem: (k: string, v: string) => { ls.set(k, String(v)) },
  removeItem: (k: string) => { ls.delete(k) },
  clear: () => { ls.clear() },
}

const DECK_TEXT = '4 Lightning Bolt\n4 Mountain\n'
const DECK_NAME = 'Reload Burn'

/** One page load of the decks gallery, through the real storage module. */
async function openGallery() {
  // `vi.resetModules()` drops the locale the setup file loaded, so a reloaded
  // page has to load its own (as the app does at boot) before `t()` has strings.
  const i18n = await import('../i18n')
  i18n.setLanguage('es')
  await i18n.ensureLocaleLoaded('es')
  const mod = await import('./DecksGallery')
  render(<mod.default onEdit={() => {}} />)
  await waitFor(() => expect(document.querySelector('.decks-gallery')).toBeTruthy())
}

beforeEach(() => {
  idb.clear()
  ls.clear()
  vi.stubGlobal('localStorage', fakeLS)
  vi.stubGlobal('indexedDB', {})
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false }) as never))
  vi.resetModules()
})

afterEach(() => {
  cleanup()
  try { vi.unstubAllGlobals() } catch {}
  vi.restoreAllMocks()
})

describe('DecksGallery · imported decks are persisted, not just listed', () => {
  it('writes the deck to the store on import and lists it again after a reload', async () => {
    await openGallery()
    expect(screen.queryByLabelText(DECK_NAME)).toBeNull()

    fireEvent.click(screen.getByTestId('decks-import-cta'))
    fireEvent.change(document.querySelector('.deck-import-body input') as HTMLInputElement, { target: { value: DECK_NAME } })
    fireEvent.change(document.querySelector('textarea.deck-import-textarea') as HTMLTextAreaElement, { target: { value: DECK_TEXT } })
    fireEvent.click(screen.getByTestId('import-submit-btn'))

    await waitFor(() => expect(document.querySelector(`[aria-label="${DECK_NAME}"]`)).toBeTruthy(), { timeout: 3000 })
    // The deck is in the store before the reload, not only in the rendered list.
    const keys = [...idb.keys()]
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^deck:/)
    const stored = idb.get(keys[0]) as { name: string; source: string; cards: unknown[] }
    expect(stored.name).toBe(DECK_NAME)
    expect(stored.source).toBe('imported')
    expect(stored.cards).toHaveLength(2)
    // `put` returns after IndexedDB by design: the localStorage mirror stays empty.
    expect(ls.has('mage_decks_v2')).toBe(false)

    // Reload: new module registry, new tree, same browser storage.
    cleanup()
    vi.resetModules()
    await openGallery()
    await waitFor(() => expect(document.querySelector(`[aria-label="${DECK_NAME}"]`)).toBeTruthy(), { timeout: 3000 })
    expect((await screen.findByTestId('decks-counter')).textContent).toBe('Mazos 1/75')
  }, 20000)

  it('a deck created with Create Deck is also in the store for the next page', async () => {
    await openGallery()
    fireEvent.click(document.querySelector('.deck-box-create')!)
    await waitFor(() => expect([...idb.keys()]).toHaveLength(1))

    cleanup()
    vi.resetModules()
    await openGallery()
    await waitFor(async () => {
      const counter = await screen.findByTestId('decks-counter')
      expect(counter.textContent).toBe('Mazos 1/75')
    }, { timeout: 3000 })
  }, 20000)
})
