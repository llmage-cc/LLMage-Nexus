// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PhonePhaseChrome } from './TurnPill'
import { makeGameView, makePlayer } from '../__fixtures__/gameViews'
import { setLanguage } from '../i18n'
import { setState } from '../state/state'

const updatePreferences = vi.fn().mockResolvedValue({ ok: true })
vi.mock('../net/commands', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../net/commands')>()),
  updatePreferences: (...args: unknown[]) => updatePreferences(...args),
}))

/** Pretend the viewport is a phone (the pill/dial only mount below 601 px). */
function mockNarrow(matches: boolean) {
  const original = window.matchMedia
  window.matchMedia = ((query: string) => ({
    matches: matches && query === '(max-width: 600px)',
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  return () => {
    window.matchMedia = original
  }
}

function midGameGame() {
  return makeGameView({
    players: [
      makePlayer({ playerId: 'me', name: 'Alex', controlled: true, hasPriority: true, isActive: true, priorityTimeLeftSecs: 754 }),
      makePlayer({ playerId: 'opp', name: 'Ana', hasPriority: false, priorityTimeLeftSecs: 600 }),
    ],
    activePlayerId: 'me',
    activePlayerName: 'Alex',
    priorityPlayerName: 'Alex',
    step: 'PRECOMBAT_MAIN',
    phase: 'PRECOMBAT_MAIN',
    turn: 3,
  })
}

describe('TurnPill (phone, rule 1)', () => {
  let restore: () => void = () => undefined
  beforeEach(() => {
    setLanguage('en')
    setState({ phaseStops: { yourTurn: { main1: true }, opponentTurn: {} } })
    updatePreferences.mockClear()
    restore = mockNarrow(true)
  })
  afterEach(() => {
    cleanup()
    restore()
  })

  it('shows the current step, the active player and that player’s clock', () => {
    const { getByTestId } = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" />)
    expect(getByTestId('turn-pill-step').textContent).toBe('Main Phase 1')
    expect(getByTestId('turn-pill-name').textContent).toBe('Alex')
    expect(getByTestId('turn-pill-clock').textContent).toContain('12:34')
  })

  it('names the opponent when the turn is theirs, with their clock', () => {
    const game = midGameGame()
    game.activePlayerId = 'opp'
    game.activePlayerName = 'Ana'
    game.players = [
      makePlayer({ playerId: 'me', name: 'Alex', controlled: true, hasPriority: false, isActive: false, priorityTimeLeftSecs: 754 }),
      makePlayer({ playerId: 'opp', name: 'Ana', hasPriority: true, isActive: true, priorityTimeLeftSecs: 95 }),
    ]
    const { getByTestId } = render(<PhonePhaseChrome game={game} step="DRAW" />)
    expect(getByTestId('turn-pill-step').textContent).toBe('Draw')
    expect(getByTestId('turn-pill-name').textContent).toBe('Ana')
    expect(getByTestId('turn-pill-clock').textContent).toContain('01:35')
  })

  it('opens the full dial on a tap and closes it on a second tap', () => {
    const { getByTestId, queryByTestId, container } = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" />)
    expect(queryByTestId('phone-dial-overlay')).toBeNull()
    fireEvent.click(getByTestId('turn-pill'))
    expect(getByTestId('phone-dial-overlay')).not.toBeNull()
    expect(container.querySelectorAll('.phase-dial-pip')).toHaveLength(6)
    expect(getByTestId('dial-stop-scope')).not.toBeNull()
    expect(getByTestId('turn-pill').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(getByTestId('turn-pill'))
    expect(queryByTestId('phone-dial-overlay')).toBeNull()
  })

  it('closes the dial on a tap outside it', () => {
    const { getByTestId, queryByTestId } = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" />)
    fireEvent.click(getByTestId('turn-pill'))
    expect(getByTestId('phone-dial-overlay')).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(queryByTestId('phone-dial-overlay')).toBeNull()
  })

  it('keeps the dial open when the tap lands inside it', () => {
    const { getByTestId } = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" />)
    fireEvent.click(getByTestId('turn-pill'))
    fireEvent.pointerDown(getByTestId('dial-stop-opponent'))
    expect(getByTestId('phone-dial-overlay')).not.toBeNull()
  })

  it('watches information only: the same pill, but no button, no dial and no stop control', () => {
    const { getByTestId, queryByTestId, container } = render(
      <PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" infoOnly />,
    )
    const pill = getByTestId('turn-pill')
    expect(pill.tagName).not.toBe('BUTTON')
    expect(pill.getAttribute('data-info-only')).toBe('true')
    expect(pill.getAttribute('aria-expanded')).toBeNull()
    expect(getByTestId('turn-pill-step').textContent).toBe('Main Phase 1')
    expect(getByTestId('turn-pill-name').textContent).toBe('Alex')
    fireEvent.click(pill)
    fireEvent.pointerDown(pill)
    expect(queryByTestId('phone-dial-overlay')).toBeNull()
    expect(queryByTestId('dial-stop-scope')).toBeNull()
    expect(container.querySelectorAll('.phase-dial-pip')).toHaveLength(0)
  })

  it('never styles the information-only pill as your turn, even with a controlled active seat', () => {
    // A replay frame still carries the recorder's controlled seat; while
    // watching, no seat is "you" (rule 4), so the gold your-turn border is out.
    const first = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" infoOnly />)
    expect(first.getByTestId('turn-pill').className).not.toContain('is-your-turn')
    first.unmount()
    const second = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" />)
    expect(second.getByTestId('turn-pill').className).toContain('is-your-turn')
  })

  it('is inert while a blocking dialog is open and takes taps again once it closes', () => {
    const { container } = render(<PhonePhaseChrome game={midGameGame()} step="PRECOMBAT_MAIN" />)
    const chrome = container.querySelector<HTMLElement>('.phone-phase-chrome')!
    expect(chrome.hasAttribute('inert')).toBe(false)
    act(() => setState({ userRequest: { title: 'Notice', message: 'Pick one', buttons: [] } }))
    expect(chrome.hasAttribute('inert')).toBe(true)
    act(() => setState({ userRequest: null }))
    expect(chrome.hasAttribute('inert')).toBe(false)
  })

  it('shows only the bar before the game starts, and nothing without one', () => {
    const pregame = makeGameView({
      players: [makePlayer({ playerId: 'me', name: 'Alex', controlled: true }), makePlayer({ playerId: 'opp', name: 'Ana' })],
      step: null,
      phase: null,
      turn: 1,
    } as never)
    const first = render(<PhonePhaseChrome game={pregame} step="" bar={<div data-testid="stub-bar" />} />)
    expect(first.queryByTestId('turn-pill')).toBeNull()
    expect(first.getByTestId('stub-bar')).not.toBeNull()
    first.unmount()
    const second = render(<PhonePhaseChrome game={pregame} step="" />)
    expect(second.container.firstChild).toBeNull()
  })
})
