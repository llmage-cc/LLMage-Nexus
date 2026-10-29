import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import * as cmds from '../../net/commands'
import { requestDeckValidation } from '../DeckIssuesDialog'
import { PRESET_DEFAULT_DECK_NAME, type Deck } from '../decks'
import { setBundledCorpusForTests } from '../../decks/bundledDecks'
import { setState } from '../../state/state'
import { PresetDeckUnavailableError, presetJoinFallbackDeck } from './submitTable'
import { defaultLlmConfig } from './llmConfig'
import { useCreateTableForm } from './useCreateTableForm'

// The join fallback in `submitMatch` requires a resolved bundled-deck corpus and
// reports a TYPED, actionable error when it is not ready. `presetDefaultDeck()`
// keeps its fail-fast throw — that behaviour is pinned by `decks.test.ts` and is
// deliberately NOT touched here; these tests cover the guarded caller only.

vi.mock('../../net/commands', () => ({
  getGameTypes: vi.fn(),
  getDeckTypes: vi.fn(),
  getPlayerTypes: vi.fn(),
  getTournamentTypes: vi.fn(),
  getDraftCubes: vi.fn(),
  getExpansionsWithBoosters: vi.fn(),
  getP1Decks: vi.fn(),
  createTable: vi.fn(),
  createTournamentTable: vi.fn(),
  joinTable: vi.fn(),
  joinTournamentTable: vi.fn(),
  startMatch: vi.fn(),
  watchTable: vi.fn(),
  removeTable: vi.fn(),
}))

// The real issues dialog waits for the user; here it resolves at once.
vi.mock('../DeckIssuesDialog', () => ({ requestDeckValidation: vi.fn() }))

const burn: Deck = {
  id: 'majors:Modern/16525_Grand_Prix_Birmingham_2017/1__Boros_Burn_by_loic_le_briand.txt',
  name: PRESET_DEFAULT_DECK_NAME,
  cards: [{ cardName: 'Lightning Bolt', setCode: '', cardNumber: '', amount: 4 }],
  sideboard: [],
}

const ls = new Map<string, string>()

beforeEach(() => {
  ls.clear()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => { ls.set(k, v) },
    removeItem: (k: string) => { ls.delete(k) },
  })
  vi.mocked(cmds.getGameTypes).mockReset().mockResolvedValue([
    { name: 'Two Player Duel', minPlayers: 2, maxPlayers: 2 },
    { name: 'Free For All', minPlayers: 3, maxPlayers: 10 },
  ])
  vi.mocked(cmds.getDeckTypes).mockReset().mockResolvedValue(['Constructed - Modern', 'Limited'])
  vi.mocked(cmds.getPlayerTypes).mockReset().mockResolvedValue(['COMPUTER_MAD'])
  vi.mocked(cmds.getTournamentTypes).mockReset().mockResolvedValue(['Constructed Swiss'])
  vi.mocked(cmds.getDraftCubes).mockReset().mockResolvedValue([])
  vi.mocked(cmds.getExpansionsWithBoosters).mockReset().mockResolvedValue([])
  vi.mocked(cmds.getP1Decks).mockReset().mockResolvedValue({ decks: [], default: '', ok: true })
  vi.mocked(cmds.createTable).mockReset().mockResolvedValue({ ok: true, data: { tableId: 'tbl' } } as any)
  vi.mocked(cmds.createTournamentTable).mockReset().mockResolvedValue({ ok: true, data: { tableId: 'tour' } } as any)
  vi.mocked(cmds.joinTable).mockReset().mockResolvedValue({ ok: true } as any)
  vi.mocked(cmds.joinTournamentTable).mockReset().mockResolvedValue({ ok: true } as any)
  vi.mocked(cmds.startMatch).mockReset().mockResolvedValue({ ok: true } as any)
  vi.mocked(cmds.watchTable).mockReset().mockResolvedValue({ ok: true } as any)
  vi.mocked(cmds.removeTable).mockReset().mockResolvedValue({ ok: true } as any)
  vi.mocked(requestDeckValidation).mockReset().mockImplementation(async (deck) => deck)
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  setState({ capabilities: null } as never)
})

async function mount() {
  const onClose = vi.fn()
  const hook = renderHook(() => useCreateTableForm(onClose))
  await waitFor(() => expect(cmds.getTournamentTypes).toHaveBeenCalled())
  await act(async () => {})
  return { ...hook, onClose, form: () => hook.result.current }
}

/**
 * The path from the issue: a LIMITED match, bot seats and NO human seat. A
 * Limited match skips the per-seat bot decks (`isLimitedDeckType`), so the join
 * has no `nativeBotDecks` entry and no human deck, and lands on the corpus
 * fallback.
 */
async function limitedAllBotDuel() {
  const m = await mount()
  act(() => m.form().setDeckType('Limited'))
  act(() => m.form().setHumanSeat(false))
  act(() => m.form().setNumPlayers(2))
  act(() => m.form().applySeatTypeToAll('COMPUTER_MAD'))
  return m
}

describe('presetJoinFallbackDeck: the typed guard', () => {
  it('returns a typed, actionable failure — no throw, no silent default — when the corpus has not resolved', () => {
    setBundledCorpusForTests(null)

    const result = presetJoinFallbackDeck()
    expect(result.ok).toBe(false)
    if (result.ok) return // narrowing only; the assertion above is the contract

    expect(result.error).toBeInstanceOf(PresetDeckUnavailableError)
    expect(result.error).toBeInstanceOf(Error)
    expect(result.error.name).toBe('PresetDeckUnavailableError')
    expect(result.error.code).toBe('preset_deck_unavailable')
    expect(result.error.deckName).toBe(PRESET_DEFAULT_DECK_NAME)
    // Actionable: it names the missing deck, the cause and the next step.
    expect(result.error.message).toContain(PRESET_DEFAULT_DECK_NAME)
    expect(result.error.message).toMatch(/still loading/)
    expect(result.error.message).toMatch(/Wait for the deck list/)
    expect(result.error.message).toMatch(/create the table again/)
  })

  it('fails the same typed way when the build ships without bundled decks', () => {
    vi.stubEnv('VITE_BUNDLED_DECKS', '0')
    setBundledCorpusForTests([burn])

    const result = presetJoinFallbackDeck()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('preset_deck_unavailable')
  })

  it('returns the resolved corpus deck (identity, no copy) once the corpus has landed', () => {
    setBundledCorpusForTests([burn])

    const result = presetJoinFallbackDeck()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck).toBe(burn)
  })
})

describe('submit: the join fallback requires a resolved corpus', () => {
  it('discards the new table and surfaces the typed error instead of throwing mid-join', async () => {
    setBundledCorpusForTests(null)
    const m = await limitedAllBotDuel()
    expect(m.form().isTournament).toBe(false)
    expect(m.form().isDraftLimited).toBe(false)

    await act(() => m.form().submit())

    // The table WAS created (the failure is at join time, which is the point).
    expect(cmds.createTable).toHaveBeenCalledOnce()
    // The guard fires before any join is attempted: no unhandled rejection.
    expect(cmds.joinTable).not.toHaveBeenCalled()
    expect(cmds.removeTable).toHaveBeenCalledWith('tbl')
    expect(m.form().busy).toBe(false)
    expect(m.form().error).toBe(new PresetDeckUnavailableError(PRESET_DEFAULT_DECK_NAME).message)
    expect(m.form().error).toContain(PRESET_DEFAULT_DECK_NAME)
    expect(m.onClose).not.toHaveBeenCalled()
  })

  it('joins the same seats with the corpus deck once it has resolved (the guard does not block the path)', async () => {
    setBundledCorpusForTests([burn])
    const m = await limitedAllBotDuel()

    await act(() => m.form().submit())

    expect(cmds.createTable).toHaveBeenCalledOnce()
    expect(cmds.joinTable).toHaveBeenCalledTimes(2)
    for (const [args] of vi.mocked(cmds.joinTable).mock.calls) {
      expect(args.tableId).toBe('tbl')
      expect(args.deck?.name).toBe(PRESET_DEFAULT_DECK_NAME)
      expect(args.deck?.name).not.toBe('Mage Web bolt') // never the e2e lands deck
    }
    expect(cmds.removeTable).not.toHaveBeenCalled()
    expect(m.form().error).toBeNull()
    expect(m.onClose).toHaveBeenCalled()
  })
})

/**
 * apiDialect (frontier Phase 2): the per-seat dialect must reach the createTable
 * wire payload. The default is materialised as '' by defaultLlmConfig and the
 * conversion omits it, so the server applies its own dialect; an explicit value
 * rides verbatim (the engine validates it fail-fast).
 */
describe('apiDialect rides the createTable payload', () => {
  async function llmDuel(apiDialect: string) {
    setBundledCorpusForTests([burn])
    setState({ capabilities: { llm: true } } as never)
    vi.mocked(cmds.getPlayerTypes).mockResolvedValue(['COMPUTER_MAD', 'COMPUTER_LLM'])
    const m = await mount()
    act(() => m.form().setHumanSeat(false))
    act(() => m.form().setNumPlayers(2))
    await act(async () => {})
    act(() => m.form().applySeatTypeToAll('COMPUTER_LLM'))
    act(() =>
      m.form().setSeatLlmConfig(0, {
        ...defaultLlmConfig(),
        apiEndpoint: 'https://api.openai.com/v1/chat/completions',
        apiDialect,
      }),
    )
    await act(() => m.form().submit())
    expect(cmds.createTable).toHaveBeenCalledOnce()
    return vi.mocked(cmds.createTable).mock.calls[0][0] as unknown as Record<string, unknown>
  }

  it('sends an explicitly chosen dialect verbatim', async () => {
    const sent = await llmDuel('anthropic-messages')
    const cfgs = sent.llmConfigs as Array<Record<string, unknown>>
    expect(cfgs[0]).toMatchObject({
      apiDialect: 'anthropic-messages',
      apiEndpoint: 'https://api.openai.com/v1/chat/completions',
    })
    expect(cfgs).toHaveLength(2)
  })

  it('omits the key when the seat keeps the default', async () => {
    const sent = await llmDuel('')
    for (const cfg of sent.llmConfigs as Array<Record<string, unknown>>) {
      expect(cfg).not.toHaveProperty('apiDialect')
    }
  })
})
