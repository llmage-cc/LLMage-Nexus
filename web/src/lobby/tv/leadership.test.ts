/**
 * Single-tab TV leadership tests.
 *
 * Fake timers drive heartbeat expiry; localStorage is real jsdom storage but
 * cleared between cases. No network and no BroadcastChannel assumption: the
 * channel is optional in jsdom, so message handling is exercised directly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TV_LEADER_HEARTBEAT_MS,
  TV_LEADER_TTL_MS,
  claimTvLeadership,
  handleTvLeadershipMessage,
  onTvLeadershipLost,
  readTvLeaderLease,
  releaseTvLeadership,
  tvLeaderStorageKey,
  tvLeaderTabId,
} from './leadership'

const NOW = 1_700_000_000_000

function writeForeignLease(username: string, tabId = 'other-tab', expiresAt = NOW + TV_LEADER_TTL_MS): void {
  window.localStorage.setItem(tvLeaderStorageKey(username), JSON.stringify({ tabId, expiresAt }))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  window.localStorage.clear()
})

afterEach(() => {
  releaseTvLeadership()
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('TV leadership lease', () => {
  it('claims a free lease and starts the heartbeat', () => {
    expect(claimTvLeadership('alice')).toBe(true)
    const lease = readTvLeaderLease('alice')
    expect(lease).not.toBeNull()
    expect(lease?.tabId).toBe(tvLeaderTabId())
    expect(lease?.expiresAt).toBe(NOW + TV_LEADER_TTL_MS)

    const firstExpiry = lease?.expiresAt ?? 0
    vi.advanceTimersByTime(TV_LEADER_HEARTBEAT_MS)
    const renewed = readTvLeaderLease('alice')
    expect(renewed?.expiresAt).toBe(NOW + TV_LEADER_HEARTBEAT_MS + TV_LEADER_TTL_MS)
    expect(renewed?.expiresAt).toBeGreaterThan(firstExpiry)
  })

  it('refuses to claim a fresh foreign lease without touching it', () => {
    writeForeignLease('alice')
    expect(claimTvLeadership('alice')).toBe(false)
    expect(readTvLeaderLease('alice')?.tabId).toBe('other-tab')
  })

  it('claims an expired foreign lease', () => {
    writeForeignLease('alice', 'other-tab', NOW - 1)
    expect(claimTvLeadership('alice')).toBe(true)
    expect(readTvLeaderLease('alice')?.tabId).toBe(tvLeaderTabId())
  })

  it('force-claims during takeover', () => {
    writeForeignLease('alice')
    expect(claimTvLeadership('alice', { force: true })).toBe(true)
    expect(readTvLeaderLease('alice')?.tabId).toBe(tvLeaderTabId())
  })

  it('releases only its own lease', () => {
    writeForeignLease('alice')
    releaseTvLeadership()
    expect(readTvLeaderLease('alice')?.tabId).toBe('other-tab')

    window.localStorage.clear()
    expect(claimTvLeadership('alice')).toBe(true)
    releaseTvLeadership()
    expect(readTvLeaderLease('alice')).toBeNull()
  })

  it('treats malformed lease JSON as absent', () => {
    window.localStorage.setItem(tvLeaderStorageKey('alice'), '{"tabId":')
    expect(readTvLeaderLease('alice')).toBeNull()
    expect(claimTvLeadership('alice')).toBe(true)
  })

  it('notifies listeners on a foreign takeover message', () => {
    const lost = vi.fn()
    const off = onTvLeadershipLost(lost)
    expect(claimTvLeadership('alice')).toBe(true)

    handleTvLeadershipMessage({ type: 'takeover', tabId: 'other-tab' })
    expect(lost).toHaveBeenCalledTimes(1)

    // Own messages and malformed payloads never tear the leader down.
    handleTvLeadershipMessage({ type: 'takeover', tabId: tvLeaderTabId() })
    handleTvLeadershipMessage({ type: 'takeover' })
    handleTvLeadershipMessage(null)
    expect(lost).toHaveBeenCalledTimes(1)
    off()
  })

  it('stops renewing and reports loss when a foreign lease appears', () => {
    const lost = vi.fn()
    const off = onTvLeadershipLost(lost)
    expect(claimTvLeadership('alice')).toBe(true)

    writeForeignLease('alice')
    vi.advanceTimersByTime(TV_LEADER_HEARTBEAT_MS)
    expect(lost).toHaveBeenCalledTimes(1)
    expect(readTvLeaderLease('alice')?.tabId).toBe('other-tab')

    // The old heartbeat must not steal the lease back.
    vi.advanceTimersByTime(TV_LEADER_HEARTBEAT_MS * 3)
    expect(readTvLeaderLease('alice')?.tabId).toBe('other-tab')
    off()
  })
})
