#!/usr/bin/env node
// Verifies that a player whose connection drops mid-game gets the game back WITH
// the pending prompt, against the local stack (HUMAN vs HUMAN duel, no browser;
// both players only pass, so the game runs on its own):
//   1) short drop (reload, network switch, phone in the background): A stays
//      silent on a prompt of its own (the engine now waits for it), its WebSocket
//      closes for 20 s, a new one re-attaches to the SAME XMage session
//      (`attached: true`, the proxy kept it alive) and `joinGame` replays the
//      state + the pending prompt; answering it makes the game advance,
//   1b) resumable stream: A drops while B holds the prompt, B answers during the
//      gap, and A re-attaches with its resume token: the proxy replays every
//      frame A missed (`resumed: true`, in stream order), including A's new
//      prompt, with no rejoin at all,
//   2) proxy restart mid-game: the server sees a lost connection (NOT a
//      "left XMage", which would remove the players from the table), both players
//      log in again through the new proxy (`attached: false`), the server restores
//      the game (`User.onReconnect`: START_GAME, GAME_INIT, re-asked prompt) and
//      the restore reaches the clients in server order with nothing dropped by
//      the proxy; the game advances again,
//   3) the proxy negotiates permessage-deflate with a client that offers it,
//   4) SIM seat across a proxy restart: in a HUMAN vs SIM game the proxy keeps
//      the bot on its roster, logs it in again when its owner comes back, and the
//      game keeps going through the bot's turns,
//   5) closed tab: a player whose page announces `leaving` and closes is gone
//      for good after the short grace period (45 s, not the 180 s of a dropped
//      connection): the opponent wins the game then,
//   6) (--server-outage only) a server freeze has TWO independent detectors, and only the second
//      one can relink:
//      a) the jboss client validator (4 s ping / 3 s timeout, `SessionImpl.java:47-48`) fires
//         `disconnected()` 3-7 s into ANY freeze, so a 30 s freeze is EXPECTED to report
//         `serverLink lost` and then `restored` — the proxy answers the probe, the false alarm
//         clears, no relink happens. That is pre-existing stack behaviour, not the incident.
//         What a short freeze must NOT do: send a `disconnected` frame (login screen) or a
//         `serverLink failed` give-up, or leave a trail that ends anywhere but `restored`; the
//         pending prompt must still resolve on the same socket and the game must go on.
//      b) a 120 s freeze must be declared lost and relinked on the miss-based keep-alive — `lost`,
//         then `retrying`, then `restored` — with no `disconnected` frame and no
//         `failed`/`reason=superseded` give-up; the server restores the game and it goes on.
//      The keep-alive (three consecutive definite probe misses: 15 s probe on a 20 s tick plus the
//      45 s confirmation at the top of the relink) is the BACKSTOP for when the validator does not
//      fire — it is not what decides a short freeze.
//
// Regression guard for "the game froze waiting for my opponent, but it was my
// turn", and "it looked like I had abandoned the match", after a reconnect.
//
// Usage: node scripts/verify-reconnect.mjs [--skip-restart] [--server-outage] [--only-server-outage] [--only-leave]
// Requires: local server (testMode) + proxy started by scripts/ctl.mjs.

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isAlive, readPid, startingPlayerTargetId } from './lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(ROOT, 'web', 'package.json'))
const WebSocket = require('ws')

const WS_URL = 'ws://127.0.0.1:8787'
const SERVER_HOST = 'localhost'
const SERVER_PORT = 17171
const PROXY_LOG = path.join(ROOT, '.run', 'proxy.err.log')
const SKIP_RESTART = process.argv.includes('--skip-restart')
const ONLY_OUTAGE = process.argv.includes('--only-server-outage')
const SERVER_OUTAGE = ONLY_OUTAGE || process.argv.includes('--server-outage')
// A slow/busy server, not a dead one: the keep-alive sees at most one definite probe miss, so the
// proxy must keep the session (no relink), even though the jboss validator will report lost+restored.
const SHORT_FREEZE_SECS = 30
// Long enough for three definite misses (~85-105 s) plus the 45 s confirmation to expire while the
// server is still frozen, so the proxy has to relink instead of calling it a false alarm.
const LONG_FREEZE_SECS = 120
const ONLY_LEAVE = process.argv.includes('--only-leave')
const LEAVE_GRACE_SECS = 45
const STAMP = Date.now() % 1000000
const USER_A = `rcA${STAMP}`.slice(0, 14)
const USER_B = `rcB${STAMP}`.slice(0, 14)
const USER_C = `rcC${STAMP}`.slice(0, 14)
const USER_D = `rcD${STAMP}`.slice(0, 14)
const USER_E = `rcE${STAMP}`.slice(0, 14)
const USER_F = `rcF${STAMP}`.slice(0, 14)
const USER_G = `rcG${STAMP}`.slice(0, 14)
const USER_H = `rcH${STAMP}`.slice(0, 14)
const USER_I = `rcI${STAMP}`.slice(0, 14)
const SHORT_DROP_SECS = 20

const HUMAN_DECK = {
  name: 'Mage Web reconnect',
  cards: [{ cardName: 'Mountain', setCode: 'LEA', cardNumber: '292', amount: 60 }],
  sideboard: [],
}
const PROMPTS = new Set(['GAME_SELECT', 'GAME_ASK', 'GAME_TARGET', 'GAME_PLAY_MANA', 'GAME_PLAY_XMANA', 'GAME_CHOOSE_ABILITY', 'GAME_CHOOSE_CHOICE', 'GAME_GET_AMOUNT'])

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  return ok
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function mkConn(label) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL, { perMessageDeflate: true, handshakeTimeout: 10000 })
    const pending = new Map()
    const waiters = []
    const conn = { ws, label, gameId: null, maxTurn: 0, lastViewAt: 0, events: [], frames: [], links: [], answering: true, streamId: null, lastSeq: 0 }
    let rid = 0

    conn.call = (action, args, ms = 20000) =>
      new Promise((res) => {
        const id = `${label}-${++rid}`
        const timer = setTimeout(() => {
          pending.delete(id)
          res({ ok: false, error: 'timeout' })
        }, ms)
        pending.set(id, (m) => {
          clearTimeout(timer)
          res(m)
        })
        ws.send(JSON.stringify({ requestId: id, action, args }))
      })

    conn.wait = (pred, ms, what) =>
      new Promise((res, rej) => {
        const hit = conn.events.find((e) => pred(e.msg))?.msg ?? conn.frames.find((f) => f.type !== 'event' && pred(f))
        if (hit) return res(hit)
        const timer = setTimeout(() => rej(new Error(`timeout waiting for ${what}`)), ms)
        waiters.push((m) => {
          if (!pred(m)) return false
          clearTimeout(timer)
          res(m)
          return true
        })
      })

    conn.answer = (m) => {
      // The starting-player prompt arrives before START_GAME, so the game id may still be
      // empty here: take it from the callback itself. A boolean is not a valid answer and
      // the server would re-ask it forever (game stuck on turn 1).
      const gameId = conn.gameId ?? (m.objectId ? String(m.objectId) : null)
      const d = m.data ?? {}
      const q = String(d.message ?? '')
      const starting = startingPlayerTargetId(m)
      if (starting) return conn.call('sendPlayerUUID', { gameId, value: starting })
      if (m.method === 'GAME_TARGET' && /discard/i.test(q)) {
        const pt = d.options?.possibleTargets ?? d.targets ?? []
        const id = Array.isArray(pt) ? (typeof pt[0] === 'string' ? pt[0] : pt[0]?.id) : Object.keys(pt)[0]
        if (id) return conn.call('sendPlayerUUID', { gameId, value: id })
      }
      return conn.call('sendPlayerBoolean', { gameId, value: false })
    }

    ws.on('open', () => resolve(conn))
    ws.on('error', () => reject(new Error('cannot reach the proxy')))
    ws.on('message', (raw) => {
      let m
      try {
        m = JSON.parse(String(raw))
      } catch {
        return
      }
      if (m.requestId && pending.has(m.requestId)) {
        if (m.action === 'connect' && m.ok && m.data?.streamId) conn.streamId = m.data.streamId
        pending.get(m.requestId)(m)
        pending.delete(m.requestId)
        return
      }
      if (typeof m.seq === 'number') conn.lastSeq = Math.max(conn.lastSeq, m.seq)
      if (m.type !== 'lobby') conn.frames.push(m)
      if (m.type === 'serverLink') conn.links.push({ at: Date.now(), state: m.state, attempt: m.attempt, reason: m.reason })
      for (let i = waiters.length - 1; i >= 0; i--) if (m.type !== 'event' && waiters[i](m)) waiters.splice(i, 1)
      if (m.type !== 'event') return
      if (m.objectId && (m.method === 'START_GAME' || m.method === 'GAME_INIT') && !conn.gameId) conn.gameId = String(m.objectId)
      const view = m.data?.gameView ?? (m.method?.startsWith('GAME_') && m.data?.players ? m.data : null)
      if (view) {
        conn.maxTurn = Math.max(conn.maxTurn, Number(view.turn ?? 0))
        conn.lastViewAt = Date.now()
      }
      conn.events.push({ at: Date.now(), msg: m })
      // The starting-player GAME_TARGET arrives before START_GAME, when conn.gameId is
      // still empty; answer it from the callback's own objectId or the game never starts.
      if (conn.answering && PROMPTS.has(m.method) && (startingPlayerTargetId(m) || (conn.gameId && m.objectId === conn.gameId))) {
        void conn.answer(m)
      }
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i](m)) waiters.splice(i, 1)
    })
  })
}

const proxyPid = () => readPid('proxy')

function proxyLogSize() {
  try {
    return fs.statSync(PROXY_LOG).size
  } catch {
    return 0
  }
}

function proxyLogSince(offset) {
  try {
    const fd = fs.openSync(PROXY_LOG, 'r')
    const size = fs.fstatSync(fd).size
    const buf = Buffer.alloc(Math.max(0, size - offset))
    fs.readSync(fd, buf, 0, buf.length, offset)
    fs.closeSync(fd)
    return buf.toString('utf8')
  } catch {
    return ''
  }
}

async function login(label, user, gameId, attempts = 1, resume = null) {
  for (let i = 0; i < attempts; i++) {
    let c = null
    try {
      c = await mkConn(label)
    } catch {
      await sleep(2000)
      continue
    }
    c.gameId = gameId
    c.answering = false
    // right after a restart the server spends ~40 s on every callback to a session the old
    // proxy left behind, so a login can take minutes; like the web, wait for it instead of
    // opening a competing login
    const res = await c.call('connect', { host: SERVER_HOST, port: SERVER_PORT, username: user, password: 'x', ...(resume ? { resume } : null) }, 240000)
    if (res.ok) return { c, res }
    c.ws.terminate()
    await sleep(2000)
  }
  return { c: null, res: { ok: false, error: 'no login' } }
}

async function waitAdvance(conns, turn, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline && Math.max(...conns.map((c) => c.maxTurn)) <= turn) await sleep(250)
  return Math.max(...conns.map((c) => c.maxTurn))
}

async function silentPrompt(c) {
  c.answering = false
  const since = c.events.length
  return c.wait(
    (m) => m.objectId === c.gameId && PROMPTS.has(m.method) && c.events.findIndex((e) => e.msg === m) >= since,
    90000,
    `a prompt of ${c.label} to leave unanswered`,
  )
}

async function main() {
  console.log(`[reconnect] ${USER_A} vs ${USER_B} on ${SERVER_HOST}:${SERVER_PORT} via ${WS_URL}`)
  let A = await mkConn('A')
  let B = await mkConn('B')
  check('permessage-deflate negotiated with the proxy', /permessage-deflate/.test(A.ws.extensions ?? ''), `extensions='${A.ws.extensions}'`)

  let res = await A.call('connect', { host: SERVER_HOST, port: SERVER_PORT, username: USER_A, password: 'x' })
  if (!check('login A', !!res.ok, res.error ?? '')) return
  res = await B.call('connect', { host: SERVER_HOST, port: SERVER_PORT, username: USER_B, password: 'x' })
  if (!check('login B', !!res.ok, res.error ?? '')) return
  res = await A.call('createTable', {
    name: `reconnect-${STAMP}`,
    gameType: 'Two Player Duel',
    deckType: 'Constructed - Pioneer',
    winsNeeded: 1,
    playerTypes: ['HUMAN', 'HUMAN'],
    skipInitShuffling: true,
    skipStartingPlayerChoice: true,
  })
  const tableId = res.ok ? (res.data?.tableId ?? res.data?.table?.tableId ?? null) : null
  if (!check('createTable HUMAN vs HUMAN', !!tableId, res.error ?? '')) return
  for (const [c, user] of [[A, USER_A], [B, USER_B]]) {
    res = await c.call('joinTable', { tableId, playerName: user, playerType: 'HUMAN', skill: 1, deck: HUMAN_DECK })
    if (!check(`joinTable ${c.label}`, !!res.ok, res.error ?? '')) return
  }
  const startA = A.wait((m) => m.method === 'START_GAME', 30000, 'START_GAME A')
  const startB = B.wait((m) => m.method === 'START_GAME', 30000, 'START_GAME B')
  res = await A.call('startMatch', { tableId })
  if (!check('startMatch', !!res.ok, res.error ?? '')) return
  const gameId = String((await startA).objectId)
  await startB
  A.gameId = gameId
  B.gameId = gameId
  await A.call('joinGame', { gameId })
  await B.call('joinGame', { gameId })

  if (!check('the game reached turn >= 2', (await waitAdvance([A, B], 1, 90000)) >= 2, `turn=${Math.max(A.maxTurn, B.maxTurn)}`)) return

  // 1) short drop: the proxy keeps the XMage session, the web re-attaches
  let prompt = await silentPrompt(A)
  let turnAtDrop = Math.max(A.maxTurn, B.maxTurn)
  check('[drop] the engine waits for A', true, `${prompt.method} on turn ${turnAtDrop}`)
  A.ws.terminate()
  console.log(`[reconnect] A dropped for ${SHORT_DROP_SECS}s…`)
  await sleep(SHORT_DROP_SECS * 1000)
  ;({ c: A, res } = await login('A2', USER_A, gameId))
  if (!check('[drop] A logs in again', !!res.ok, res.error ?? '')) return
  check('[drop] it re-attached to the live XMage session', res.data?.attached === true, `attached=${res.data?.attached}`)
  res = await A.call('joinGame', { gameId })
  check('[drop] joinGame (the web resume)', !!res.ok, res.error ?? '')
  let replayed = null
  try {
    replayed = await A.wait((m) => m.objectId === gameId && PROMPTS.has(m.method), 10000, 'the replayed prompt')
  } catch {
    replayed = null
  }
  check('[drop] the pending prompt was replayed', !!replayed, replayed ? replayed.method : A.events.map((e) => e.msg.method).join(' '))
  A.answering = true
  if (replayed) await A.answer(replayed)
  check('[drop] the game advances after answering it', (await waitAdvance([A, B], turnAtDrop, 90000)) > turnAtDrop,
    `turn ${turnAtDrop} → ${Math.max(A.maxTurn, B.maxTurn)}`)

  // 1b) resumable stream: A misses frames while away and gets exactly those back
  B.answering = false
  prompt = await silentPrompt(B)
  turnAtDrop = Math.max(A.maxTurn, B.maxTurn)
  const token = { streamId: A.streamId, seq: A.lastSeq }
  check('[resume] A holds a resume token', !!token.streamId && token.seq > 0, JSON.stringify(token))
  A.ws.terminate()
  B.answering = true
  await B.answer(prompt)
  await sleep(4000)
  ;({ c: A, res } = await login('A4', USER_A, gameId, 1, token))
  if (!check('[resume] A logs in again with its token', !!res.ok, res.error ?? '')) return
  check('[resume] the proxy resumed the stream', res.data?.resumed === true, JSON.stringify(res.data))
  await sleep(1500)
  const seqs = A.frames.map((f) => f.seq).filter((n) => typeof n === 'number')
  check('[resume] only frames after the token, in stream order',
    seqs.length > 0 && seqs[0] > token.seq && seqs.every((n, i) => i === 0 || n > seqs[i - 1]), seqs.slice(0, 10).join(','))
  const missedPrompt = A.events.find((e) => e.msg.objectId === gameId && PROMPTS.has(e.msg.method))
  check('[resume] the prompt A missed arrived without any rejoin', !!missedPrompt, A.events.map((e) => e.msg.method).join(' '))
  A.answering = true
  if (missedPrompt) await A.answer(missedPrompt.msg)
  check('[resume] the game advances', (await waitAdvance([A, B], turnAtDrop, 90000)) > turnAtDrop,
    `turn ${turnAtDrop} → ${Math.max(A.maxTurn, B.maxTurn)}`)

  if (SKIP_RESTART) {
    await cleanup(A, B, tableId)
    await leavePhase()
    if (SERVER_OUTAGE) await serverOutagePhase()
    return
  }

  // a HUMAN vs SIM game is started now so the proxy restart below also covers the bot
  const sim = await startSimGame()

  // 2) proxy restart: new XMage sessions, the server restores the game
  prompt = await silentPrompt(A)
  turnAtDrop = Math.max(A.maxTurn, B.maxTurn)
  check('[restart] the engine waits for A', true, `${prompt.method} on turn ${turnAtDrop}`)
  B.answering = false
  console.log('[reconnect] restarting the proxy…')
  A.ws.terminate()
  B.ws.terminate()
  const oldPid = proxyPid()
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'ctl.mjs'), 'restart', 'proxy'], { stdio: 'ignore' })
  const restartDeadline = Date.now() + 120000
  while (Date.now() < restartDeadline && (proxyPid() === oldPid || isAlive(oldPid))) await sleep(500)
  if (!check('[restart] the proxy process was replaced', proxyPid() !== oldPid && !isAlive(oldPid), `pid ${oldPid} → ${proxyPid()}`)) return
  const logOffset = proxyLogSize()
  ;({ c: A, res } = await login('A3', USER_A, gameId, 60))
  if (!check('[restart] A logs in through the new proxy', !!res.ok, res.error ?? '')) return
  check('[restart] it is a new XMage session', res.data?.attached === false, `attached=${res.data?.attached}`)
  ;({ c: B, res } = await login('B3', USER_B, gameId, 10))
  if (!check('[restart] B logs in through the new proxy', !!res.ok, res.error ?? '')) return

  let restored = null
  try {
    restored = await A.wait((m) => m.objectId === gameId && PROMPTS.has(m.method), 30000, 'the restored prompt')
  } catch {
    restored = null
  }
  const methods = A.events.map((e) => `${e.msg.method}#${e.msg.messageId}`)
  check('[restart] the restored prompt reached A without any rejoin', !!restored, restored ? restored.method : `events: ${methods.join(' ')}`)
  const init = A.events.find((e) => e.msg.method === 'GAME_INIT' && e.msg.objectId === gameId)
  check('[restart] GAME_INIT of the game was restored', !!init)
  if (restored && init) {
    check('[restart] the prompt arrived after its GAME_INIT', A.events.indexOf(init) < A.events.findIndex((e) => e.msg === restored),
      methods.slice(0, 8).join(' '))
  }
  // lobby chat is held back until the login handshake ends (ProxyClient.handshakeBuffer), so
  // only the game's own events must keep the server order
  const ids = A.events.filter((e) => e.msg.objectId === gameId || e.msg.method === 'JOINED_TABLE')
    .map((e) => e.msg.messageId).filter((n) => typeof n === 'number')
  check('[restart] restored game events are in messageId order', ids.every((n, i) => i === 0 || n > ids[i - 1]), ids.slice(0, 12).join(','))
  for (const c of [A, B]) {
    res = await c.call('joinGame', { gameId })
    check(`[restart] joinGame ${c.label} (the web resume)`, !!res.ok, res.error ?? '')
  }
  A.answering = true
  B.answering = true
  if (restored) await A.answer(restored)
  const lastB = [...B.events].reverse().find((e) => e.msg.objectId === gameId && PROMPTS.has(e.msg.method))
  if (lastB) await B.answer(lastB.msg)
  check('[restart] the game advances after answering it', (await waitAdvance([A, B], turnAtDrop, 90000)) > turnAtDrop,
    `turn ${turnAtDrop} → ${Math.max(A.maxTurn, B.maxTurn)}`)
  const ignored = proxyLogSince(logOffset).split('\n').filter((l) => l.includes('event IGNORED') && l.includes(gameId))
  check('[restart] the proxy dropped no event of the game as foreign', ignored.length === 0, ignored.slice(0, 2).join(' | '))
  await cleanup(A, B, tableId)
  if (sim) await simAfterRestart(sim, logOffset)
  await leavePhase()
  if (SERVER_OUTAGE) await serverOutagePhase()
}

const SIM_DECK = {
  name: 'Sim lands',
  cards: [{ cardName: 'Island', setCode: 'LEA', cardNumber: '288', amount: 60 }],
  sideboard: [],
}

async function startSimGame() {
  const C = await mkConn('C')
  const bail = async () => {
    await C.call('disconnect', {}, 3000).catch(() => {})
    C.ws.close()
    return null
  }
  let res = await C.call('connect', { host: SERVER_HOST, port: SERVER_PORT, username: USER_C, password: 'x' })
  if (!check('[sim] login C', !!res.ok, res.error ?? '')) return bail()
  res = await C.call('createTable', {
    name: `reconnect-sim-${STAMP}`,
    gameType: 'Two Player Duel',
    deckType: 'Constructed - Pioneer',
    winsNeeded: 1,
    playerTypes: ['HUMAN', 'SIM'],
    simDecks: [SIM_DECK],
    skipInitShuffling: true,
    skipStartingPlayerChoice: true,
  })
  const tableId = res.ok ? (res.data?.tableId ?? res.data?.table?.tableId ?? null) : null
  if (!check('[sim] createTable HUMAN vs SIM', !!tableId, res.error ?? '')) return bail()
  res = await C.call('joinTable', { tableId, playerName: USER_C, playerType: 'HUMAN', skill: 1, deck: HUMAN_DECK })
  if (!check('[sim] joinTable C', !!res.ok, res.error ?? '')) return bail()
  const start = C.wait((m) => m.method === 'START_GAME', 30000, 'START_GAME C')
  res = await C.call('startMatch', { tableId })
  if (!check('[sim] startMatch', !!res.ok, res.error ?? '')) return bail()
  const gameId = String((await start).objectId)
  C.gameId = gameId
  await C.call('joinGame', { gameId })
  if (!check('[sim] the SIM game reached turn >= 2', (await waitAdvance([C], 1, 90000)) >= 2, `turn=${C.maxTurn}`)) return bail()
  C.answering = false
  return { C, gameId, tableId }
}

async function simAfterRestart(sim, logOffset) {
  sim.C.ws.terminate()
  const turnAtRestart = sim.C.maxTurn
  const { c: C, res } = await login('C2', USER_C, sim.gameId, 30)
  if (!check('[sim] C logs in through the new proxy', !!res.ok, res.error ?? '')) return
  let restoredLine = ''
  const deadline = Date.now() + 30000
  while (Date.now() < deadline && !restoredLine) {
    restoredLine = proxyLogSince(logOffset).split('\n').find((l) => /sim sim-\d+ restored for .*=> true/.test(l)) ?? ''
    await sleep(500)
  }
  check('[sim] the proxy logged the SIM seat in again', !!restoredLine, restoredLine.trim())
  C.answering = true
  const lastPrompt = [...C.events].reverse().find((e) => e.msg.objectId === sim.gameId && PROMPTS.has(e.msg.method))
  if (lastPrompt) await C.answer(lastPrompt.msg)
  await C.call('joinGame', { gameId: sim.gameId })
  const turn = await waitAdvance([C], turnAtRestart + 1, 120000)
  check('[sim] the game goes on through the SIM turns', turn > turnAtRestart + 1, `turn ${turnAtRestart} → ${turn}`)
  C.answering = false
  await C.call('quitMatch', { gameId: sim.gameId })
  await C.call('removeTable', { tableId: sim.tableId })
  await logout(C)
}

async function startDuel(labelA, userA, labelB, userB) {
  const A = await mkConn(labelA)
  const B = await mkConn(labelB)
  const bail = async () => {
    for (const c of [A, B]) {
      await c.call('disconnect', {}, 3000).catch(() => {})
      try { c.ws.close() } catch { /* noop */ }
    }
    return null
  }
  for (const [c, user] of [[A, userA], [B, userB]]) {
    const r = await c.call('connect', { host: SERVER_HOST, port: SERVER_PORT, username: user, password: 'x' })
    if (!check(`login ${c.label}`, !!r.ok, r.error ?? '')) return bail()
  }
  let res = await A.call('createTable', {
    name: `reconnect-${labelA}-${STAMP}`,
    gameType: 'Two Player Duel',
    deckType: 'Constructed - Pioneer',
    winsNeeded: 1,
    playerTypes: ['HUMAN', 'HUMAN'],
    skipInitShuffling: true,
    skipStartingPlayerChoice: true,
  })
  const tableId = res.ok ? (res.data?.tableId ?? res.data?.table?.tableId ?? null) : null
  if (!check(`createTable ${labelA} vs ${labelB}`, !!tableId, res.error ?? '')) return bail()
  for (const [c, user] of [[A, userA], [B, userB]]) {
    res = await c.call('joinTable', { tableId, playerName: user, playerType: 'HUMAN', skill: 1, deck: HUMAN_DECK })
    if (!check(`joinTable ${c.label}`, !!res.ok, res.error ?? '')) return bail()
  }
  const startA = A.wait((m) => m.method === 'START_GAME', 30000, `START_GAME ${labelA}`)
  const startB = B.wait((m) => m.method === 'START_GAME', 30000, `START_GAME ${labelB}`)
  res = await A.call('startMatch', { tableId })
  if (!check(`startMatch ${labelA} vs ${labelB}`, !!res.ok, res.error ?? '')) return bail()
  const gameId = String((await startA).objectId)
  await startB
  A.gameId = gameId
  B.gameId = gameId
  await A.call('joinGame', { gameId })
  await B.call('joinGame', { gameId })
  return { A, B, gameId, tableId }
}

async function leavePhase() {
  const duel = await startDuel('F', USER_F, 'G', USER_G)
  if (!duel) return
  const { A: F, B: G, gameId, tableId } = duel
  if (!check('[leave] the game reached turn >= 2', (await waitAdvance([F, G], 1, 90000)) >= 2, `turn=${Math.max(F.maxTurn, G.maxTurn)}`)) return
  // F leaves; G keeps playing, as an opponent at the keyboard would (the server handles the
  // departure when the game gets to it, so a silent G on its own prompt would stall it)
  F.answering = false
  G.answering = true
  const leftAt = Date.now()
  F.ws.send(JSON.stringify({ action: 'leaving', args: {} }))
  F.ws.close(1001)
  const over = (m) => m.objectId === gameId && (m.method === 'GAME_OVER' || m.method === 'END_GAME_INFO')
  let ended = null
  try {
    ended = await G.wait(over, (LEAVE_GRACE_SECS + 60) * 1000, 'the end of the game')
  } catch {
    ended = null
  }
  const secs = Math.round((Date.now() - leftAt) / 1000)
  check('[leave] the opponent wins after the short grace period', !!ended && secs >= LEAVE_GRACE_SECS - 2 && secs < LEAVE_GRACE_SECS + 45,
    ended ? `${ended.method} after ${secs}s` : `nothing after ${secs}s`)
  G.answering = false
  await G.call('quitMatch', { gameId })
  await G.call('removeTable', { tableId })
  await logout(G)
}

function serverPid() {
  try {
    return Number(fs.readFileSync(path.join(ROOT, '.run', 'server.pid'), 'utf8').trim())
  } catch {
    return 0
  }
}

/**
 * SIGSTOPs the server for `secs` and resumes it on schedule, so a caller can keep waiting for
 * frames while the freeze runs. Returns the wall-clock instant of the freeze.
 */
async function freezeServer(pid, secs) {
  const at = Date.now()
  process.kill(pid, 'SIGSTOP')
  console.log(`[reconnect] [outage] froze the XMage server (pid ${pid}) for ${secs}s…`)
  await sleep(secs * 1000)
  process.kill(pid, 'SIGCONT')
  console.log(`[reconnect] [outage] server resumed by SIGCONT after ${Math.round((Date.now() - at) / 1000)}s`)
  return at
}

/**
 * Waits for one of `states` among the serverLink frames recorded after index `from`. Polls the
 * recorded list instead of conn.wait so a stale frame from an earlier phase can never satisfy the
 * wait, and returns the frame with its arrival offset for the trail.
 */
async function waitLink(c, states, from, ms) {
  const deadline = Date.now() + ms
  for (;;) {
    const hit = c.links.slice(from).find((l) => states.includes(l.state))
    if (hit) return hit
    if (Date.now() >= deadline) return null
    await sleep(250)
  }
}

/** Every serverLink frame a client got since `since`, with its offset in seconds. */
function linkTrail(c, since) {
  if (!c.links.length) return 'no serverLink frame'
  return c.links
    .map((l) => `${l.state}${l.attempt ? `#${l.attempt}` : ''}${l.reason ? `/${l.reason}` : ''}@${((l.at - since) / 1000).toFixed(1)}s`)
    .join(' → ')
}

async function serverOutagePhase() {
  await shortFreezeLeg()
  await longFreezeLeg()
}

async function shortFreezeLeg() {
  const duel = await startDuel('D', USER_D, 'E', USER_E)
  if (!duel) return
  const { A: D, B: E, gameId, tableId } = duel
  if (!check('[outage] the game reached turn >= 2', (await waitAdvance([D, E], 1, 90000)) >= 2, `turn=${Math.max(D.maxTurn, E.maxTurn)}`)) return
  const pid = serverPid()
  if (!check('[outage] server pid known', pid > 0)) return

  // A slow server is not a dead one. The jboss client validator (4 s ping, 3 s timeout) fires
  // `disconnected()` 3-7 s into ANY freeze, so a `lost`/`restored` pair inside a 30 s freeze is
  // expected behaviour, not a relink: the proxy answers the probe and the client sees the link
  // come back. What the contract forbids is a login screen (`disconnected`), a `failed` give-up,
  // or a trail that stays `lost`. The miss-based keep-alive never reaches three misses this fast.
  const prompt = await silentPrompt(D)
  const turnAtShort = Math.max(D.maxTurn, E.maxTurn)
  check('[outage] the engine waits for D at the short freeze', true, `${prompt.method} on turn ${turnAtShort}`)
  const shortFromD = D.links.length
  const shortFromE = E.links.length
  const shortAt = await freezeServer(pid, SHORT_FREEZE_SECS)
  await sleep(3000)
  D.answering = true
  let answered = null
  try {
    answered = await D.answer(prompt)
  } catch {
    answered = null
  }
  check('[outage] the pending prompt still resolves after SIGCONT', !!answered?.ok, answered?.error ?? `websocket state ${D.ws.readyState}`)
  const shortTurn = await waitAdvance([D, E], turnAtShort, 90000)
  check('[outage] the game continues on the same sockets after the 30 s freeze', shortTurn > turnAtShort, `turn ${turnAtShort} → ${shortTurn}`)
  // Let the post-freeze traffic settle before reading the trail: the validator's reconnect probe and
  // a relink the freeze may have triggered (~45 s after SIGCONT at the latest on the keep-alive
  // path) both have to have landed for the trail's final state to mean anything.
  await sleep(60000)
  const dShort = D.links.slice(shortFromD)
  const eShort = E.links.slice(shortFromE)
  const endsRestored = (links) => links.length === 0 || links[links.length - 1].state === 'restored'
  check('[outage] the 30 s freeze sent no serverLink failed to D',
    !dShort.some((l) => l.state === 'failed'), linkTrail(D, shortAt))
  check('[outage] the 30 s freeze sent no serverLink failed to E',
    !eShort.some((l) => l.state === 'failed'), linkTrail(E, shortAt))
  check('[outage] any 30 s serverLink trail on D ends in restored',
    endsRestored(dShort), linkTrail(D, shortAt))
  check('[outage] any 30 s serverLink trail on E ends in restored',
    endsRestored(eShort), linkTrail(E, shortAt))
  check('[outage] the 30 s freeze sent nobody to the login screen', ![D, E].some((c) => c.frames.some((f) => f.type === 'disconnected')))
  console.log(`[reconnect] [outage] 30 s trail: D ${linkTrail(D, shortAt)} | E ${linkTrail(E, shortAt)}`)
  await cleanup(D, E, tableId)
}

async function longFreezeLeg() {
  // A fresh duel: the short freeze's aftermath (a superseded retry may still own the link) must not
  // be read as the long freeze's own behaviour.
  const duel = await startDuel('H', USER_H, 'I', USER_I)
  if (!duel) return
  const { A: D, B: E, gameId, tableId } = duel
  if (!check('[outage] the long-freeze game reached turn >= 2', (await waitAdvance([D, E], 1, 90000)) >= 2, `turn=${Math.max(D.maxTurn, E.maxTurn)}`)) return
  const pid = serverPid()
  if (!check('[outage] server pid known (long freeze)', pid > 0)) return
  D.answering = false
  const prompt = await silentPrompt(D)
  const turnAtLong = Math.max(D.maxTurn, E.maxTurn)
  check('[outage] the link starts clean before the long freeze', D.links.length === 0 && E.links.length === 0,
    `D: ${linkTrail(D, Date.now())} | E: ${linkTrail(E, Date.now())}`)
  check('[outage] the engine waits for D at the long freeze', true, `${prompt.method} on turn ${turnAtLong}`)
  const eventsBefore = D.events.length
  const longFromD = D.links.length
  const longFromE = E.links.length
  const longAt = Date.now()
  const lostWait = waitLink(D, ['lost'], longFromD, (LONG_FREEZE_SECS + 90) * 1000)
  await freezeServer(pid, LONG_FREEZE_SECS)
  const lost = await lostWait
  check('[outage] the 120 s freeze declares the server link lost', !!lost, linkTrail(D, longAt))

  // The contract is the ORDERED trail lost → retrying → restored. A `restored` with no attempt
  // between them is the 45 s confirmation answering right after SIGCONT (false alarm, no relink);
  // the transport the freeze killed still forces the real relink ~45 s later, so keep waiting for
  // the ordered trail instead of stopping at the false alarm. A `restored` that does not follow a
  // `retrying` is not counted as the relink.
  const deadline = Date.now() + 240000
  while (lost && Date.now() < deadline) {
    const links = D.links.slice(longFromD)
    const iLost = links.findIndex((l) => l.state === 'lost')
    const iRetry = links.findIndex((l, i) => i > iLost && l.state === 'retrying')
    const iRestored = links.findIndex((l, i) => i > iRetry && l.state === 'restored')
    if (iLost >= 0 && iRetry >= 0 && iRestored >= 0) break
    await sleep(500)
  }
  const longLinks = D.links.slice(longFromD)
  const iLost = longLinks.findIndex((l) => l.state === 'lost')
  const iRetry = iLost >= 0 ? longLinks.findIndex((l, i) => i > iLost && l.state === 'retrying') : -1
  const iRestored = iRetry >= 0 ? longLinks.findIndex((l, i) => i > iRetry && l.state === 'restored') : -1
  const retried = iRetry >= 0 ? longLinks[iRetry] : null
  const restored = iRestored >= 0 ? longLinks[iRestored] : null
  const failed = longLinks.find((l) => l.state === 'failed')
  check('[outage] the proxy retried the login (retrying)', !!retried, linkTrail(D, longAt))
  check('[outage] the link was restored', !!restored, linkTrail(D, longAt))
  check('[outage] no failed/superseded give-up', !failed, failed ? linkTrail(D, longAt) : 'no failed frame')
  const eLinks = E.links.slice(longFromE)
  const eiLost = eLinks.findIndex((l) => l.state === 'lost')
  const eiRetry = eiLost >= 0 ? eLinks.findIndex((l, i) => i > eiLost && l.state === 'retrying') : -1
  const eiRestored = eiRetry >= 0 ? eLinks.findIndex((l, i) => i > eiRetry && l.state === 'restored') : -1
  check('[outage] and E saw the restore', eiRestored >= 0, linkTrail(E, longAt))
  check('[outage] nobody was sent to the login screen', ![D, E].some((c) => c.frames.some((f) => f.type === 'disconnected')))

  let again = null
  if (restored) {
    try {
      again = await D.wait((m) => m.objectId === gameId && PROMPTS.has(m.method) && D.events.findIndex((e) => e.msg === m) >= eventsBefore,
        60000, 'the restored prompt')
    } catch {
      again = null
    }
    if (!again) {
      // the web rejoins on `restored`; do the same
      await D.call('joinGame', { gameId })
      await E.call('joinGame', { gameId })
      try {
        again = await D.wait((m) => m.objectId === gameId && PROMPTS.has(m.method) && D.events.findIndex((e) => e.msg === m) >= eventsBefore,
          30000, 'the replayed prompt')
      } catch {
        again = null
      }
    }
  }
  check('[outage] D has its prompt again after the restore', !!again,
    again ? again.method : D.events.slice(eventsBefore).map((e) => e.msg.method).join(' ') || 'no event after the freeze')
  if (again) {
    D.answering = true
    await D.answer(again)
  }
  E.answering = true
  const lastE = [...E.events].reverse().find((e) => e.msg.objectId === gameId && PROMPTS.has(e.msg.method))
  if (lastE) await E.answer(lastE.msg)
  check('[outage] the game goes on after the 120 s freeze', (await waitAdvance([D, E], turnAtLong, 120000)) > turnAtLong,
    `turn ${turnAtLong} → ${Math.max(D.maxTurn, E.maxTurn)}`)
  await cleanup(D, E, tableId)
}

/** Logs the session out before closing the socket: the proxy would otherwise hold it for the grace period. */
async function logout(c) {
  await c.call('disconnect', {}, 3000).catch(() => {})
  c.ws.close()
}

async function cleanup(A, B, tableId) {
  for (const c of [A, B]) {
    c.answering = false
    await c.call('quitMatch', { gameId: c.gameId })
  }
  await A.call('removeTable', { tableId })
  await logout(A)
  await logout(B)
}

try {
  if (ONLY_OUTAGE) await serverOutagePhase()
  else if (ONLY_LEAVE) await leavePhase()
  else await main()
} catch (e) {
  check('run', false, e.message)
}
const failed = checks.filter((c) => !c.ok)
console.log(`[reconnect] ${checks.length - failed.length}/${checks.length} checks passed`)
process.exit(failed.length ? 1 : 0)
