/**
 * Single-tab TV Mode leadership.
 *
 * Same-account browser tabs share one proxy/XMage session, so two independent
 * TV controllers would fight over the same watcher. Leadership is a
 * localStorage lease plus a BroadcastChannel:
 *
 * - `xmage-tv-leader:<username>` holds `{ tabId, expiresAt }`.
 * - The owner renews it every 2 s; a lease older than 6 s is free to claim.
 * - `xmage-tv` carries `{ type: 'takeover' | 'close', tabId }`.
 *
 * A secondary tab never starts discovery or a watcher: `claimTvLeadership`
 * returns false while a fresh foreign lease exists, and the losing tab is
 * notified (via the channel or its own heartbeat) so it can tear down.
 */
export const TV_LEADER_HEARTBEAT_MS = 2_000
export const TV_LEADER_TTL_MS = 6_000
export const TV_LEADERSHIP_CHANNEL = 'xmage-tv'

export interface TvLeaderLease {
  tabId: string
  /** Epoch ms after which the lease is stale and may be claimed. */
  expiresAt: number
}

export type TvLeadershipMessageType = 'takeover' | 'close'

export interface TvLeadershipMessage {
  type: TvLeadershipMessageType
  tabId: string
}

/** Per-module tab identity; one per loaded document (not persisted). */
const tabId = `tv-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`

let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let currentUsername: string | null = null
let channel: BroadcastChannel | null | undefined

const lostListeners = new Set<() => void>()

/** The lease key for an account. Exported so tests and diagnostics agree. */
export function tvLeaderStorageKey(username: string): string {
  return `xmage-tv-leader:${username}`
}

/** This document's TV tab identity. */
export function tvLeaderTabId(): string {
  return tabId
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

/** Reads and validates the account's lease; malformed entries count as absent. */
export function readTvLeaderLease(username: string): TvLeaderLease | null {
  const raw = storage()?.getItem(tvLeaderStorageKey(username))
  if (raw == null) return null
  try {
    const parsed = JSON.parse(raw) as Partial<TvLeaderLease> | null
    if (
      parsed == null ||
      typeof parsed.tabId !== 'string' ||
      parsed.tabId === '' ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt)
    ) {
      return null
    }
    return { tabId: parsed.tabId, expiresAt: parsed.expiresAt }
  } catch {
    return null
  }
}

function writeTvLeaderLease(username: string, lease: TvLeaderLease): void {
  try {
    storage()?.setItem(tvLeaderStorageKey(username), JSON.stringify(lease))
  } catch {
    // Storage can be disabled (private mode/quota); leadership degrades to
    // best-effort rather than breaking TV Mode.
  }
}

function removeTvLeaderLease(username: string): void {
  try {
    storage()?.removeItem(tvLeaderStorageKey(username))
  } catch {
    // ignore
  }
}

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel
  try {
    if (typeof BroadcastChannel === 'undefined') {
      channel = null
      return null
    }
    const ch = new BroadcastChannel(TV_LEADERSHIP_CHANNEL)
    ch.onmessage = (ev: MessageEvent<unknown>) => handleTvLeadershipMessage(ev.data)
    // Node's BroadcastChannel (when present under a test runner) can keep the
    // process alive; browsers simply have no unref.
    ;(ch as unknown as { unref?: () => void }).unref?.()
    channel = ch
  } catch {
    channel = null
  }
  return channel
}

/** Broadcasts a leadership message; a missing channel is not an error. */
export function broadcastTvLeadership(type: TvLeadershipMessageType): void {
  try {
    getChannel()?.postMessage({ type, tabId } satisfies TvLeadershipMessage)
  } catch {
    // ignore
  }
}

function notifyLeadershipLost(): void {
  for (const listener of lostListeners) {
    try {
      listener()
    } catch {
      // A listener must never break the channel/heartbeat path.
    }
  }
}

/**
 * Handles one leadership message. A takeover from another tab always means
 * this document must stop: the new leader owns the account's watcher now.
 * A close only matters when the sender is the tab that actually holds the
 * lease (a secondary tab closing must not stop the leader).
 */
export function handleTvLeadershipMessage(raw: unknown): void {
  if (raw == null || typeof raw !== 'object') return
  const msg = raw as Partial<TvLeadershipMessage>
  if (msg.tabId == null || typeof msg.tabId !== 'string' || msg.tabId === tabId) return
  if (msg.type === 'takeover') {
    notifyLeadershipLost()
    return
  }
  if (msg.type === 'close') {
    const username = currentUsername
    if (username == null) return
    const lease = readTvLeaderLease(username)
    if (lease != null && lease.tabId === msg.tabId && lease.tabId !== tabId) notifyLeadershipLost()
  }
}

/** Registers a cleanup callback for when another tab takes leadership over. */
export function onTvLeadershipLost(listener: () => void): () => void {
  lostListeners.add(listener)
  return () => {
    lostListeners.delete(listener)
  }
}

function stopHeartbeat(): void {
  if (heartbeatTimer != null) clearInterval(heartbeatTimer)
  heartbeatTimer = null
}

function startHeartbeat(): void {
  stopHeartbeat()
  heartbeatTimer = setInterval(() => {
    const username = currentUsername
    if (username == null) return
    const lease = readTvLeaderLease(username)
    if (lease != null && lease.tabId !== tabId) {
      // Another tab claimed while this one was idle: stop renewing and let the
      // controller tear the session down. Never steal the lease back.
      stopHeartbeat()
      notifyLeadershipLost()
      return
    }
    writeTvLeaderLease(username, { tabId, expiresAt: Date.now() + TV_LEADER_TTL_MS })
  }, TV_LEADER_HEARTBEAT_MS)
}

/**
 * Claims the account's TV lease. Returns false when another tab holds a fresh
 * lease. The read-back makes a near-simultaneous claim resolve to one winner
 * where the browser's localStorage scheduling allows it.
 */
export function claimTvLeadership(username: string, opts: { force?: boolean } = {}): boolean {
  const now = Date.now()
  const existing = readTvLeaderLease(username)
  if (
    opts.force !== true &&
    existing != null &&
    existing.tabId !== tabId &&
    existing.expiresAt > now
  ) {
    return false
  }
  currentUsername = username
  writeTvLeaderLease(username, { tabId, expiresAt: now + TV_LEADER_TTL_MS })
  const check = readTvLeaderLease(username)
  if (check == null || check.tabId !== tabId) return false
  getChannel()
  startHeartbeat()
  return true
}

/** Releases only this document's lease; a foreign lease is never removed. */
export function releaseTvLeadership(): void {
  stopHeartbeat()
  const username = currentUsername
  currentUsername = null
  if (username == null) return
  const lease = readTvLeaderLease(username)
  if (lease != null && lease.tabId === tabId) removeTvLeaderLease(username)
}

/** True while this document holds the account's lease. */
export function isTvLeader(): boolean {
  const username = currentUsername
  if (username == null) return false
  const lease = readTvLeaderLease(username)
  return lease != null && lease.tabId === tabId
}

/** The account this document currently leads for, if any. */
export function currentTvLeaderUsername(): string | null {
  return currentUsername
}
