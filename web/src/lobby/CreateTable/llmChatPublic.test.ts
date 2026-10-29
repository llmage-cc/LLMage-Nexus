import { describe, expect, it } from 'vitest'
import { inferLlmChatPublic, hasLlmSeat, llmChatPublicArg, resolveLlmChatPublic } from './llmChatPublic'

/**
 * The proxy owns the default (MatchOptionsParser.resolveLlmChatPublic). These
 * cases pin the client mirror of that rule, including the two shapes where a
 * naive "LLM seat and no HUMAN string" reading would diverge from the proxy.
 */
describe('inferLlmChatPublic — the proxy rule, mirrored', () => {
  it('an all-bot LLM table with no human seat is public (the LLM vs LLM showcase)', () => {
    expect(inferLlmChatPublic(['COMPUTER_LLM', 'COMPUTER_LLM'])).toBe(true)
  })

  it('a table with an LLM seat and a human seat stays private', () => {
    expect(inferLlmChatPublic(['HUMAN', 'COMPUTER_LLM'])).toBe(false)
  })

  it('a table with no LLM seat is private (there is no LLM chat to share)', () => {
    expect(inferLlmChatPublic(['HUMAN', 'COMPUTER_MAD'])).toBe(false)
    expect(inferLlmChatPublic(['HUMAN', 'HUMAN'])).toBe(false)
    expect(inferLlmChatPublic([])).toBe(false)
  })

  it('SIM counts as human: the proxy rewrites SIM to HUMAN before it decides', () => {
    // A SIM seat is a human seat waiting for a rival proxy-side, so an
    // [LLM, SIM] table must not be sent as public.
    expect(inferLlmChatPublic(['COMPUTER_LLM', 'SIM'])).toBe(false)
    expect(inferLlmChatPublic(['HUMAN', 'SIM'])).toBe(false)
  })
})

describe('resolveLlmChatPublic — explicit choice wins, else the rule', () => {
  it('follows the rule when there is no override', () => {
    expect(resolveLlmChatPublic(['COMPUTER_LLM', 'COMPUTER_LLM'], null)).toBe(true)
    expect(resolveLlmChatPublic(['HUMAN', 'COMPUTER_LLM'], null)).toBe(false)
  })

  it('returns the explicit override in both directions', () => {
    expect(resolveLlmChatPublic(['COMPUTER_LLM', 'COMPUTER_LLM'], false)).toBe(false)
    expect(resolveLlmChatPublic(['HUMAN', 'COMPUTER_LLM'], true)).toBe(true)
  })
})

describe('llmChatPublicArg — what the create payload carries', () => {
  it('carries the resolved value when the table has an LLM seat', () => {
    expect(llmChatPublicArg(['COMPUTER_LLM', 'COMPUTER_LLM'], null)).toBe(true)
    expect(llmChatPublicArg(['HUMAN', 'COMPUTER_LLM'], null)).toBe(false)
    expect(llmChatPublicArg(['HUMAN', 'COMPUTER_LLM'], true)).toBe(true)
  })

  it('is omitted (undefined) when the table has no LLM seat', () => {
    expect(llmChatPublicArg(['HUMAN', 'COMPUTER_MAD'], null)).toBeUndefined()
    expect(llmChatPublicArg(['HUMAN', 'COMPUTER_MAD'], true)).toBeUndefined()
  })
})

describe('hasLlmSeat', () => {
  it('detects the COMPUTER_LLM seat only', () => {
    expect(hasLlmSeat(['HUMAN', 'COMPUTER_LLM'])).toBe(true)
    expect(hasLlmSeat(['COMPUTER_MAD', 'COMPUTER_P1', 'SIM'])).toBe(false)
  })
})
