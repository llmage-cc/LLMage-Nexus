import { isHumanSeatType, isLlmSeatType, isSimSeatType } from './constants'

/**
 * Public LLM chat: the `llmChatPublic` flag a table
 * is created with decides whether its LLM chat/reasoning is readable by the
 * opponents and spectators *during* live play. Replays always carry it.
 *
 * The proxy owns the default (`MatchOptionsParser.resolveLlmChatPublic`): a seat
 * list with an LLM seat and NO human seat is a public showcase, any other list
 * stays private. The wizard mirrors that rule so its checkbox shows the value
 * the table would get anyway; an explicit toggle then overrides it, because the
 * proxy reads the client field before applying its own inference.
 */
export function inferLlmChatPublic(playerTypes: readonly string[]): boolean {
  const hasLlmSeat = playerTypes.some((t) => isLlmSeatType(t))
  // The SIM seat counts as a human here on purpose: the proxy rewrites `SIM` to
  // `PlayerType.HUMAN` before it decides, so `[COMPUTER_LLM, SIM]` is a private
  // table proxy-side. Sending `true` for it would publish what the proxy keeps
  // private (a SIM seat is an open human seat in the making).
  const hasHumanSeat = playerTypes.some((t) => isHumanSeatType(t) || isSimSeatType(t))
  return hasLlmSeat && !hasHumanSeat
}

/** Whether the table has an LLM seat at all — i.e. whether there is chat to share. */
export function hasLlmSeat(playerTypes: readonly string[]): boolean {
  return playerTypes.some((t) => isLlmSeatType(t))
}

/**
 * The value the checkbox shows and the create payload carries: the user's
 * explicit choice when there is one, else the rule the proxy would apply on its
 * own. Resolving it client-side keeps the default behaviour identical (the
 * proxy's explicit-field branch returns the same value its inference would).
 */
export function resolveLlmChatPublic(playerTypes: readonly string[], override: boolean | null): boolean {
  return override ?? inferLlmChatPublic(playerTypes)
}

/**
 * The `llmChatPublic` field for a create payload, or `undefined` when the table
 * has no LLM seat: such a table has no LLM chat to share, and the LLMage-only
 * key then stays off the wire entirely (the same shape `llmConfigs` uses).
 */
export function llmChatPublicArg(playerTypes: readonly string[], override: boolean | null): boolean | undefined {
  return hasLlmSeat(playerTypes) ? resolveLlmChatPublic(playerTypes, override) : undefined
}
