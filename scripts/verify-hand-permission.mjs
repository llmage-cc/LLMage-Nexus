#!/usr/bin/env node
// Verifica el flujo de permiso de mano (G12-1) contra el stack real:
// A (jugador) crea mesa HUMAN vs IA y arranca; B (espectador) pide ver la
// mano de A -> A recibe USER_REQUEST_DIALOG (Accept) -> A concede ->
// B re-observa y su GameView trae watchedHands con la mano de A.
// Uso: node scripts/verify-hand-permission.mjs
// Requiere: servidor local (testMode) + proxy (node scripts/ctl.mjs status).

import { repoRoot, startingPlayerTargetId } from './lib.mjs'

const WS_URL = 'ws://127.0.0.1:8787'
const SERVER_HOST = 'localhost'
const SERVER_PORT = 17171
const SUFFIX = Date.now() % 100000
const USER_A = process.argv[2] ?? `hp-${SUFFIX}`
const USER_B = process.argv[3] ?? `hq-${SUFFIX}`

const STARTER_DECK = {
  name: 'Mage Web starter',
  cards: [
    { cardName: 'Plains', setCode: 'LEA', cardNumber: '286', amount: 12 },
    { cardName: 'Island', setCode: 'LEA', cardNumber: '288', amount: 12 },
    { cardName: 'Silvercoat Lion', setCode: 'M10', cardNumber: '32', amount: 12 },
    { cardName: 'Giant Growth', setCode: 'LEA', cardNumber: '197', amount: 12 },
    { cardName: 'Lightning Bolt', setCode: 'M10', cardNumber: '146', amount: 12 },
  ],
  sideboard: [],
}

// La IA juega solo tierras: nunca mata y la partida no termina mientras B espera vistas.
const AI_LANDS_DECK = {
  name: 'AI lands',
  cards: [
    { cardName: 'Plains', setCode: 'LEA', cardNumber: '286', amount: 20 },
    { cardName: 'Island', setCode: 'LEA', cardNumber: '288', amount: 20 },
    { cardName: 'Mountain', setCode: 'LEA', cardNumber: '292', amount: 20 },
  ],
  sideboard: [],
}

let passCount = 0
let failCount = 0

function check(name, ok, detail = '') {
  if (ok) {
    passCount++
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failCount++
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
  return ok
}

const timeout = (ms, label) =>
  new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout esperando ${label} (${ms}ms)`)), ms))

function makeConn(tag) {
  const ws = new WebSocket(WS_URL)
  const pending = new Map()
  const waiters = []
  ws.onmessage = (msg) => {
    let m
    try {
      m = JSON.parse(String(msg.data))
    } catch {
      return
    }
    if (process.env.HP_DEBUG && m.method) {
      const gv = m.data?.gameView ?? m.data ?? {}
      const text = m.message ?? m.data?.message
      const extra = gv.watchedHands ? ` watched=${JSON.stringify(gv.watchedHands).slice(0, 300)}` : ''
      console.log(`  [${tag}] ${m.method}${text ? ` :: ${String(text).slice(0, 80)}` : ''}${extra}`)
    }
    if (m.type === 'result') {
      const list = pending.get(m.action) ?? []
      const res = list.shift()
      if (res) res(m)
    } else if (m.type === 'error') {
      console.log(`  nota [${tag}]: error del proxy: ${m.message}`)
    } else {
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i](m)) waiters.splice(i, 1)
      }
    }
  }
  const opened = new Promise((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error(`[${tag}] no se pudo conectar al proxy`))
  })
  const send = (action, args) => {
    ws.send(JSON.stringify({ action, args }))
    return new Promise((resolve) => {
      const list = pending.get(action) ?? []
      list.push(resolve)
      pending.set(action, list)
    })
  }
  const waitEvent = (pred, label, ms = 30000) => {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(waiter)
        if (i >= 0) waiters.splice(i, 1)
        reject(new Error(`timeout esperando ${label}`))
      }, ms)
      const waiter = (ev) => {
        if (pred(ev)) {
          clearTimeout(timer)
          resolve(ev)
          return true
        }
        return false
      }
      waiters.push(waiter)
    })
  }
  // Like waitEvent but with no clock of its own: the caller owns the deadline, so an
  // event that arrives before the request is issued (or between retries) is captured
  // instead of being lost to a timer that started too early.
  const expectEvent = (pred) => {
    return new Promise((resolve) => {
      const waiter = (ev) => {
        if (pred(ev)) {
          resolve(ev)
          return true
        }
        return false
      }
      waiters.push(waiter)
    })
  }
  // Bucle de supervivencia del humano: keep en mulligan, pasa prioridades y
  // elige starting player (él mismo). Sin esto la partida se atasca y el
  // espectador no recibe vistas nuevas.
  const autoPlay = (myPlayerId, gameId) => {
    waiters.push((ev) => {
      try {
        // The prompt text travels in data.message (GameClientMessage), not ev.message:
        // with the old check no mulligan was ever answered and the game sat at turn 1.
        const question = ev.message ?? ev.data?.message ?? ''
        if (ev.method === 'GAME_ASK' && /mulligan/i.test(question)) {
          void send('sendPlayerBoolean', { gameId, value: false })
          return false
        }
        if (ev.method === 'GAME_SELECT') {
          void send('sendPlayerBoolean', { gameId, value: false })
          return false
        }
        if (ev.method === 'GAME_TARGET' && /starting player/i.test(question)) {
          if (myPlayerId) void send('sendPlayerUUID', { gameId, value: myPlayerId })
          return false
        }
      } catch { /* noop */ }
      return false
    })
  }
  return { ws, send, waitEvent, expectEvent, opened, autoPlay, autoStart }

  // The engine's starting-player GAME_TARGET arrives BEFORE GAME_INIT, so autoPlay (which
  // needs myPlayerId from the init view) is too late to answer it. Register this before
  // startMatch: the game thread blocks in choose() until the prompt gets a player UUID.
  function autoStart() {
    waiters.push((ev) => {
      const id = startingPlayerTargetId(ev)
      if (id) void send('sendPlayerUUID', { gameId: ev.objectId, value: id })
      return false
    })
  }
}

function gameViewOf(ev) {
  return ev.data?.gameView ?? ev.data ?? {}
}

async function main() {
  console.log(`[hand-permission] A=${USER_A} (jugador) B=${USER_B} (espectador) contra ${WS_URL}…`)
  const A = makeConn('A')
  const B = makeConn('B')
  let tableId = null
  let gameId = null

  try {
    await Promise.race([A.opened, timeout(10000, 'apertura WS de A')])
    await Promise.race([B.opened, timeout(10000, 'apertura WS de B')])
    check('WebSockets al proxy (2 sesiones)', true)

    let res = await Promise.race([
      A.send('connect', { host: SERVER_HOST, port: SERVER_PORT, username: USER_A, password: 'x' }),
      timeout(15000, 'connect de A'),
    ])
    if (!check('connect/login A', !!res.ok, `lastError='${res.error ?? ''}'`)) return
    res = await Promise.race([
      B.send('connect', { host: SERVER_HOST, port: SERVER_PORT, username: USER_B, password: 'x' }),
      timeout(15000, 'connect de B'),
    ])
    if (!check('connect/login B (sesión aislada)', !!res.ok, `lastError='${res.error ?? ''}'`)) return

    res = await Promise.race([
      A.send('createTable', {
        name: `hand-perm-${SUFFIX}`,
        gameType: 'Two Player Duel',
        deckType: 'Constructed - Modern',
        winsNeeded: 1,
        playerTypes: ['HUMAN', 'COMPUTER_MAD'],
        watchingAllowed: true,
        spectatorsAllowed: true,
        skipInitShuffling: true,
        skipStartingPlayerChoice: true,
        quitRatio: 100,
      }),
      timeout(15000, 'createTable'),
    ])
    tableId = res.ok ? (res.data?.tableId ?? res.data?.table?.tableId ?? null) : null
    if (!check('createTable HUMAN vs IA', !!tableId, res.ok ? '' : (res.error ?? ''))) return

    res = await Promise.race([
      A.send('joinTable', { tableId, playerName: USER_A, playerType: 'HUMAN', skill: 1, deck: STARTER_DECK }),
      timeout(15000, 'joinTable HUMAN'),
    ])
    if (!check('joinTable HUMAN (A)', !!res.ok, res.error ?? '')) return

    res = await Promise.race([
      A.send('joinTable', { tableId, playerName: 'Computer', playerType: 'COMPUTER_MAD', skill: 1, deck: AI_LANDS_DECK }),
      timeout(15000, 'joinTable IA'),
    ])
    if (!check('joinTable IA', !!res.ok, res.error ?? '')) return

    // START_GAME arrives as soon as the server creates the match and carries the gameId;
    // the human GAME_INIT only arrives once its GameSessionPlayer joins, and without
    // joinGame that happens 10 s later via the "forced join". Waiting for GAME_INIT
    // before joining made the whole script (and B's watch) depend on that forced start.
    // The order the sibling scripts use is: START_GAME -> joinGame -> GAME_INIT.
    const startP = A.expectEvent((m) => m.method === 'START_GAME')
    const initP = A.expectEvent((m) => m.method === 'GAME_INIT')
    A.autoStart()
    res = await Promise.race([A.send('startMatch', { tableId }), timeout(20000, 'startMatch')])
    if (!check('startMatch', !!res.ok, res.error ?? '')) return

    try {
      const startEv = await Promise.race([startP, timeout(20000, 'START_GAME de A')])
      gameId = startEv.objectId ?? null
    } catch (e) {
      check('START_GAME de A', false, e.message)
      return
    }
    if (!gameId) {
      check('START_GAME de A', false, 'sin gameId')
      return
    }
    // Mulligan/GAME_SELECT can arrive as soon as joinGame starts the match, before we
    // have myPlayerId from GAME_INIT: autoPlay is registered BEFORE joining (myPlayerId
    // is only needed for the starting player, which skipStartingPlayerChoice disables).
    A.autoPlay(null, gameId)
    res = await Promise.race([A.send('joinGame', { gameId }), timeout(15000, 'joinGame de A')])
    if (!res.ok) {
      check('joinGame de A', false, res.error ?? '')
      return
    }

    let initEv = null
    try {
      const startEv = await Promise.race([startP, timeout(30000, 'START_GAME de A')])
      const startGameId = startEv.objectId ?? null
      res = await Promise.race([A.send('joinGame', { gameId: startGameId }), timeout(15000, 'joinGame de A')])
      check('joinGame de A tras START_GAME', !!res.ok, res.error ?? '')
      initEv = await Promise.race([initP, timeout(30000, 'GAME_INIT de A')])
    } catch (e) {
      check('GAME_INIT de A', false, e.message)
      return
    }
    const gvA = gameViewOf(initEv)
    const meA = (gvA.players ?? []).find((p) => p.name === USER_A) ?? {}
    const myPlayerId = meA.playerId ?? meA.id ?? null
    if (!check('GAME_INIT con jugador propio', !!myPlayerId, `gameId=${String(gameId).slice(0, 8)}…`)) return

    // B observes the running game. A watcher event is a single delivery attempt: if the
    // server callback is lost, the spectator never receives GAME_INIT. `watchGame` refuses
    // a second watch for the same user ("can't watch a game you already watch"), so the
    // state retry is a full stopWatching -> watchTable -> watchGame cycle. The predicate
    // stays installed for the whole budget, and the budget starts when the watch is
    // requested, not at watchTable: the old single timer could be consumed by WATCHGAME
    // itself and expire before GAME_INIT had its window.
    const refreshTableWatch = async () => {
      try { await Promise.race([B.send('watchTable', { tableId }), timeout(15000, 're-watchTable de B')]) } catch { /* noop */ }
    }
    const refreshGameWatch = async () => {
      try { await Promise.race([B.send('stopWatching', { gameId }), timeout(5000, 'stopWatching de B')]) } catch { /* noop */ }
      await refreshTableWatch()
      try { await Promise.race([B.send('watchGame', { gameId }), timeout(15000, 're-watchGame de B')]) } catch { /* noop */ }
    }
    const waitWithRewatch = async (evP, label, { ms = 30000, retryMs = 5000, retry = refreshGameWatch } = {}) => {
      const deadline = Date.now() + ms
      let attempts = 0
      for (;;) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) throw new Error(`timeout esperando ${label} (${ms}ms, ${attempts} re-observaciones)`)
        const hit = await Promise.race([
          evP.then((ev) => ({ ev })),
          new Promise((resolve) => setTimeout(() => resolve(null), Math.min(retryMs, remaining))),
        ])
        if (hit) return hit.ev
        attempts++
        console.log(`  nota: ${label} no llegó en ${retryMs / 1000}s; re-observando (intento ${attempts})…`)
        await retry()
      }
    }

    const bInitP = B.expectEvent((m) => m.method === 'GAME_INIT')
    res = await Promise.race([B.send('watchTable', { tableId }), timeout(15000, 'watchTable de B')])
    if (!check('watchTable (B espectador)', !!res.ok, res.error ?? '')) return
    try {
      const wgev = await waitWithRewatch(B.expectEvent((m) => m.method === 'WATCHGAME'), 'WATCHGAME de B', {
        retry: refreshTableWatch,
      })
      gameId = wgev.objectId ?? gameId
    } catch (e) {
      check('WATCHGAME de B', false, e.message)
      return
    }
    res = await Promise.race([B.send('watchGame', { gameId }), timeout(15000, 'watchGame de B')])
    if (!check('watchGame de B', !!res.ok, res.error ?? '')) return
    try {
      await waitWithRewatch(bInitP, 'GAME_INIT de B')
      check('GAME_INIT de B (observando)', true)
    } catch (e) {
      check('GAME_INIT de B (observando)', false, e.message)
      return
    }

    // B ya observa: su próxima vista (GAME_UPDATE en vivo) debe traer
    // watchedHands con la mano de A. El waiter se registra ANTES de pedir,
    // porque las vistas con la mano pueden llegar justo tras conceder.
    const watchedPred = (m) => {
      if (m.method !== 'GAME_INIT' && m.method !== 'GAME_UPDATE' && m.method !== 'GAME_UPDATE_AND_INFORM') return false
      const gv = gameViewOf(m)
      const wh = gv.watchedHands ?? {}
      return Object.values(wh).some((hand) => hand && Object.keys(hand).length > 0)
    }
    const freshP = B.expectEvent(watchedPred)
    // B pide ver la mano de A -> A debe recibir el diálogo con Accept + relatedUserId.
    const dialogP = A.waitEvent(
      (m) => m.method === 'USER_REQUEST_DIALOG' && JSON.stringify(m.data ?? {}).includes('ADD_PERMISSION_TO_SEE_HAND_CARDS'),
      'USER_REQUEST_DIALOG en A',
      30000,
    )
    res = await Promise.race([
      B.send('sendPlayerAction', { action: 'REQUEST_PERMISSION_TO_SEE_HAND_CARDS', gameId, data: myPlayerId }),
      timeout(15000, 'request de B'),
    ])
    if (!check('B pide permiso (REQUEST_PERMISSION_TO_SEE_HAND_CARDS)', !!res.ok, res.error ?? '')) return

    let relatedUserId = null
    try {
      const dlg = await Promise.race([dialogP, timeout(30000, 'USER_REQUEST_DIALOG en A')])
      relatedUserId = dlg.data?.relatedUserId ?? null
      check('A recibe diálogo con relatedUserId', !!relatedUserId, relatedUserId ? `related=${String(relatedUserId).slice(0, 8)}…` : 'sin relatedUserId')
    } catch (e) {
      check('A recibe diálogo con relatedUserId', false, e.message)
      return
    }
    if (!relatedUserId) return

    // A acepta con el relatedUserId como data (igual que el desktop).
    res = await Promise.race([
      A.send('sendPlayerAction', { action: 'ADD_PERMISSION_TO_SEE_HAND_CARDS', gameId, data: relatedUserId }),
      timeout(15000, 'accept de A'),
    ])
    if (!check('A concede (ADD_PERMISSION_TO_SEE_HAND_CARDS)', !!res.ok, res.error ?? '')) return

    const watchedDesc = (fresh) => {
      const wh = gameViewOf(fresh).watchedHands ?? {}
      const cards = Object.values(wh).reduce((n, hand) => n + Object.keys(hand ?? {}).length, 0)
      return { cards, keys: Object.keys(wh).join(',') || '?' }
    }
    // The server emits the watchedHands view from informOthers, when the game waits on
    // another player. If the game is waiting on the AI after the grant, B receives nothing
    // until A's next prompt; an A pass (what autoPlay already does for GAME_SELECT/GAME_ASK)
    // forces that report without changing the game state.
    const waitFresh = async (p, ms, label) => {
      const nudge = setInterval(() => {
        void Promise.race([A.send('sendPlayerBoolean', { gameId, value: false }), timeout(5000, 'nudge de A')]).catch(() => {})
      }, 2000)
      try {
        return await Promise.race([p, timeout(ms, label)])
      } finally {
        clearInterval(nudge)
      }
    }
    try {
      const fresh = await waitFresh(freshP, 20000, 'vista con watchedHands en B')
      const { cards, keys } = watchedDesc(fresh)
      check('watchedHands con cartas en B (en vivo)', cards > 0, `${cards} cartas en: ${keys}`)
    } catch {
      // Fallback determinista: re-observar genera un GAME_INIT bajo demanda
      // con las vistas ya concedidas (no depende del flujo de la partida).
      console.log('  nota: sin updates en vivo, re-observando…')
      const reP = B.expectEvent(watchedPred)
      await refreshGameWatch()
      try {
        const fresh = await waitWithRewatch(reP, 'GAME_INIT con watchedHands en B', { ms: 30000, retryMs: 8000 })
        const { cards, keys } = watchedDesc(fresh)
        check('watchedHands con cartas en B (re-watch)', cards > 0, `${cards} cartas en: ${keys}`)
      } catch (e) {
        check('watchedHands con cartas en B (re-watch)', false, e.message)
      }
    }

    // Disparadores del menú (G12-2): ver sideboard/mazo propio -> eventos.
    const sbP = A.waitEvent((m) => m.method === 'VIEW_SIDEBOARD', 'VIEW_SIDEBOARD en A', 20000)
    res = await Promise.race([
      A.send('sendPlayerAction', { action: 'VIEW_SIDEBOARD', gameId, data: myPlayerId }),
      timeout(15000, 'view sideboard de A'),
    ])
    if (check('A pide ver sideboard (VIEW_SIDEBOARD)', !!res.ok, res.error ?? '')) {
      try {
        await Promise.race([sbP, timeout(20000, 'VIEW_SIDEBOARD en A')])
        check('evento VIEW_SIDEBOARD recibido', true)
      } catch (e) {
        check('evento VIEW_SIDEBOARD recibido', false, e.message)
      }
    }
    const deckP = A.waitEvent((m) => m.method === 'VIEW_LIMITED_DECK', 'VIEW_LIMITED_DECK en A', 20000)
    res = await Promise.race([
      A.send('sendPlayerAction', { action: 'VIEW_LIMITED_DECK', gameId, data: myPlayerId }),
      timeout(15000, 'view deck de A'),
    ])
    if (check('A pide ver mazo (VIEW_LIMITED_DECK)', !!res.ok, res.error ?? '')) {
      try {
        await Promise.race([deckP, timeout(20000, 'VIEW_LIMITED_DECK en A')])
        check('evento VIEW_LIMITED_DECK recibido', true)
      } catch (e) {
        check('evento VIEW_LIMITED_DECK recibido', false, e.message)
      }
    }
  } catch (e) {
    check('flujo global', false, e.message)
  } finally {
    if (gameId) {
      try {
        await Promise.race([A.send('quitMatch', { gameId }), timeout(10000, 'quitMatch')])
      } catch { /* noop */ }
    }
    if (tableId) {
      try {
        await Promise.race([A.send('removeTable', { tableId }), timeout(10000, 'removeTable')])
      } catch { /* noop */ }
    }
    // log out before dropping the sockets: otherwise the proxy holds both sessions for the
    // whole grace period and the next script pays for them
    try { await Promise.race([A.send('disconnect', {}), timeout(5000, 'disconnect')]) } catch { /* noop */ }
    try { await Promise.race([B.send('disconnect', {}), timeout(5000, 'disconnect')]) } catch { /* noop */ }
    try { A.ws.close() } catch { /* noop */ }
    try { B.ws.close() } catch { /* noop */ }

    // Every early `return` above lands here, so the summary and the exit code live in the
    // finally too: leaving them after the try block made every failed check exit 0 (the
    // return skipped them) and test.mjs scored the script green.
    console.log('')
    console.log(`[hand-permission] RESULTADO: ${failCount === 0 ? 'TODO PASS' : `${failCount} FALLOS`} (${passCount} pass, ${failCount} fail)`)
    process.exit(failCount === 0 ? 0 : 1)
  }
}

await main()
