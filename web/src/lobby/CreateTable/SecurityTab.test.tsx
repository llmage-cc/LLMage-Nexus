import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SecurityTab from './SecurityTab'
import type { CreateTableForm } from './useCreateTableForm'

/** A CreateTableForm stub with only the fields SecurityTab reads. */
function stubForm(over: Partial<Record<string, unknown>> = {}) {
  return {
    password: '',
    setPassword: vi.fn(),
    showPassword: false,
    setShowPassword: vi.fn(),
    minimumRating: 0,
    setMinimumRating: vi.fn(),
    quitRatio: 100,
    setQuitRatio: vi.fn(),
    edhPowerLevel: 0,
    setEdhPowerLevel: vi.fn(),
    isMultiplayerGame: false,
    bannedUsersRaw: '',
    setBannedUsersRaw: vi.fn(),
    spectatorsAllowed: true,
    setSpectatorsAllowed: vi.fn(),
    rollbackTurnsAllowed: true,
    setRollbackTurnsAllowed: vi.fn(),
    hasLlmSeat: false,
    llmChatPublic: false,
    setLlmChatPublic: vi.fn(),
    ...over,
  } as unknown as CreateTableForm
}

const shareCheckbox = () => screen.queryByTestId('llm-chat-public') as HTMLInputElement | null

/**
 * "Share LLM Chat Live". The control exists only when the
 * table has an LLM seat (nothing to share otherwise); its checked state is the
 * effective value the payload will carry (proxy rule unless toggled).
 */
describe('SecurityTab — Share LLM Chat Live checkbox', () => {
  afterEach(() => cleanup())

  it('renders the control checked for the all-bot LLM table (proxy default: public)', () => {
    render(<SecurityTab form={stubForm({ hasLlmSeat: true, llmChatPublic: true })} />)
    const checkbox = shareCheckbox()
    expect(checkbox).not.toBeNull()
    expect(checkbox!.checked).toBe(true)
  })

  it('renders the control unchecked for an LLM + HUMAN table (proxy default: private)', () => {
    render(<SecurityTab form={stubForm({ hasLlmSeat: true, llmChatPublic: false })} />)
    const checkbox = shareCheckbox()
    expect(checkbox).not.toBeNull()
    expect(checkbox!.checked).toBe(false)
  })

  it('reports a user toggle with the flipped value', () => {
    const setLlmChatPublic = vi.fn()
    render(<SecurityTab form={stubForm({ hasLlmSeat: true, llmChatPublic: true, setLlmChatPublic })} />)
    fireEvent.click(shareCheckbox()!)
    expect(setLlmChatPublic).toHaveBeenCalledWith(false)
  })

  it('offers no control when the table has no LLM seat', () => {
    render(<SecurityTab form={stubForm({ hasLlmSeat: false })} />)
    expect(shareCheckbox()).toBeNull()
  })
})

describe('SecurityTab password field', () => {
  afterEach(() => cleanup())

  it('caps the table password at 64 characters', () => {
    const { container } = render(<SecurityTab form={stubForm()} />)
    const input = container.querySelector('input[type="password"]') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(input.maxLength).toBe(64)
  })
})
