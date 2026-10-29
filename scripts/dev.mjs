#!/usr/bin/env node
// Development stack control for Mage.Proxy (server + proxy + vite).
// Direct diagnostics: node scripts/dev.mjs start|stop|status|restart|check|reset-config [server|proxy|vite|all]
// To avoid blocking the shell use: node scripts/ctl.mjs start|stop|status|restart|check|reset-config [server|proxy|vite|all]

import fs from 'node:fs'
import path from 'node:path'
import { auditConfigSeed, defaultSeedTargets, printAudit, readSeedStamp, STRICT_ENV, writeSeed } from './config-seed.mjs'
import { awaitChildListening, buildServerClasspath, copyPluginJars, daemon, ensureStartable, forkDir, isAlive, livePid, log, logError, logFileFor, PORTS, portOwnerPid, readPid, SERVER_ADD_OPENS, stopPid, tailFile, waitForPort, waitForPortDown, XMAGE_VERSION } from './lib.mjs'

const arg = process.argv[2] ?? 'status'
const target = process.argv[3] ?? 'all'
const VALID = new Set(['server', 'proxy', 'vite', 'all'])
if (!VALID.has(target)) {
  console.error(`invalid target: ${target} (server|proxy|vite|all)`)
  process.exit(1)
}

/** Lista de componentes a detener/arrancar según target (con sus dependencias). */
function targetsOf() {
  const list = target === 'all' ? ['server', 'proxy', 'vite'] : [target]
  // el proxy guarda la sesión del servidor: reiniciar el servidor sin reiniciar el
  // proxy deja a JBoss Remoting con estado corrupto (NoClassDefFoundError en
  // InternalTransporterServices) y todo connect falla hasta reiniciar el proxy
  if (target === 'server' && !list.includes('proxy')) list.splice(list.indexOf('server') + 1, 0, 'proxy')
  return list
}

/** local-server/ is runtime state (gitignored): only plugins/ exists on CI or a new machine.
 *  Without config/config.xml the server does not boot, so seed it from the resolved fork
 *  and record where it came from in .seed-source.json. */
function ensureLocalServerDirs() {
  const dir = `${import.meta.dirname}/../local-server`
  for (const sub of ['config', 'db', 'extensions', 'gamesHistory', 'plugins', 'saved']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true })
  }
  const { configPath, stampPath } = defaultSeedTargets()
  if (fs.existsSync(configPath)) return
  const { info } = writeSeed({ configPath, stampPath, fork: forkDir() })
  log(
    `config seed created: ${configPath} (engine ${info.version}, fork ${info.forkDir}, source ${info.sourceConfig}` +
      `${info.sourceFallback ? ' — FALLBACK release config: the fork has no canonical Mage.Server/config/config.xml' : ''})`,
  )
  const { ok } = configAudit()
  if (!ok) process.exit(1)
}

function configAudit({ strict = process.env[STRICT_ENV] === '1' } = {}) {
  const { configPath, stampPath, pluginsDir } = defaultSeedTargets()
  let fork = null
  let forkError = null
  try {
    fork = forkDir()
  } catch (e) {
    forkError = e.message
  }
  const report = auditConfigSeed({ configPath, stampPath, pluginsDir, fork, forkError })
  const ok = printAudit(report, { strict })
  return { report, ok, strict }
}

function resetConfig() {
  const { configPath, stampPath } = defaultSeedTargets()
  const { stamp: oldStamp } = readSeedStamp(stampPath)
  const hadConfig = fs.existsSync(configPath)
  let backup = null
  if (hadConfig) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    backup = `${configPath}.bak-${ts}`
    fs.copyFileSync(configPath, backup)
  }
  const { info, stamp } = writeSeed({ configPath, stampPath, fork: forkDir() })
  log(`config reset: ${configPath}`)
  log(`  previous seed source: ${oldStamp?.forkDir ?? (hadConfig ? 'unknown (config predates the seed stamp)' : 'absent (no config.xml)')}`)
  log(
    `  new seed source:      ${stamp.sourceConfig} (engine ${info.version}, fork ${info.forkDir}${info.commit ? `, commit ${info.commit.slice(0, 12)}` : ''}, ` +
      `${stamp.sourceKind === 'canonical' ? 'canonical config' : 'FALLBACK release config'})`,
  )
  log(`  previous file:        ${backup ?? '(none)'}`)
  const { ok } = configAudit()
  if (!ok) process.exit(1)
}

/** Each start* returns the child pid, or null when the component cannot be launched. */
function startServer() {
  log('starting XMage server (headless, testMode)…')
  try {
    ensureLocalServerDirs()
    copyPluginJars()
    const cp = buildServerClasspath()
    const args = [...SERVER_ADD_OPENS, '-cp', cp, 'mage.server.Main', '-testMode']
    return daemon('server', 'java', args, { cwd: `${import.meta.dirname}/../local-server` })
  } catch (e) {
    logError(e.message)
    return null
  }
}

function startProxy() {
  const repoRoot = path.join(import.meta.dirname, '..')
  const jar = path.join(repoRoot, 'Mage.Proxy', 'target', `mage-proxy-${XMAGE_VERSION}.jar`)
  if (!fs.existsSync(jar)) {
    logError(`proxy jar missing — run: node scripts/build.mjs`)
    return null
  }
  log('starting proxy…')
  // SIM bots and the LLM relay are dev/test-harness only: the release artifacts (Docker,
  // bundle, launcher) launch the proxy with neither, so no deployment runs a bot or exposes
  // /llm-relay. The replay dir must be absolute: the proxy resolves a relative --replayDir
  // against its own CWD (Mage.Proxy/), while the server saves under local-server/saved.
  return daemon(
    'proxy',
    'java',
    [
      ...SERVER_ADD_OPENS,
      '-cp', jar,
      'org.mage.proxy.Main',
      '--sim', 'on',
      '--llmRelayEnabled', 'true',
      '--replayDir', path.join(repoRoot, 'local-server', 'saved'),
    ],
    { cwd: path.join(repoRoot, 'Mage.Proxy') },
  )
}

function startVite() {
  // se lanza el binario de vite con node directamente (sin npm.cmd ni shells):
  // así el pidfile apunta al proceso real y la salida va a .run/
  const viteBin = path.join(import.meta.dirname, '..', 'web', 'node_modules', 'vite', 'bin', 'vite.js')
  if (!fs.existsSync(viteBin)) {
    logError(`vite missing from node_modules — run: npm install (in web)`)
    return null
  }
  log('starting vite dev…')
  return daemon('vite', 'node', [viteBin, 'dev'], { cwd: `${import.meta.dirname}/../web` })
}

async function stopTargets(list) {
  // orden inverso de arranque: vite primero, proxy, servidor al final
  if (list.includes('vite')) await stopPid('vite')
  if (list.includes('proxy')) await stopPid('proxy')
  if (list.includes('server')) await stopPid('server')
}

const PORT_OF = {
  server: [PORTS.server, 'XMage server'],
  proxy: [PORTS.proxy, 'proxy WebSocket'],
  vite: [PORTS.vite, 'Vite'],
}

/**
 * Waits for the ports of the listed components to stop answering, instead of sleeping a fixed
 * 1.5 s and hoping. The proxy's shutdown hook walks every session before it releases the port, so
 * with a few sessions alive the old process still held 8787 when the new one started: the new
 * WebSocket server failed to bind (`BindException: Address already in use`) but the process stayed
 * up anyway. A port still held after the wait is an error: starting on top of it is never right.
 */
async function waitForPortsDown(list) {
  for (const name of ['proxy', 'server', 'vite']) {
    if (!list.includes(name)) continue
    const [port, label] = PORT_OF[name]
    try {
      await waitForPortDown(port, 60_000)
    } catch (e) {
      const owner = portOwnerPid(port)
      throw new Error(`${label}: ${e.message}${owner ? ` — held by pid ${owner}` : ''}. Not starting on top of it`)
    }
  }
}

function status() {
  const rows = []
  for (const name of ['server', 'proxy', 'vite']) {
    const pid = livePid(name)
    rows.push({ name, pid, state: pid ? 'RUNNING' : 'stopped' })
  }
  console.table(rows)
  for (const name of ['server', 'proxy', 'vite']) {
    const logs = logFileFor(name)
    if (logs.length) tailFile(name, logs[0], 6)
  }
}

/**
 * Stops the component, refuses to start if its port still answers (someone else owns it), starts
 * it and waits until the port is served by the child it just started (failing at once if that
 * child dies on the way, e.g. a BindException).
 */
async function startComponent(name, timeoutMs, start) {
  const [port, label] = PORT_OF[name]
  await stopPid(name)
  await ensureStartable({ port, label })
  const pid = start()
  if (!pid) throw new Error(`${label} could not be started`)
  await awaitChildListening({ pid, port, label, timeoutMs })
  log(`${label} OK (port ${port})`)
}

async function startAll(only) {
  const list = only ?? targetsOf()
  // CI (cold runner) does the full card scan on first run, so the default wait is generous;
  // locally the DB is cached and this is never noticed.
  if (list.includes('server')) await startComponent('server', Number(process.env.NEXUS_SERVER_WAIT_MS ?? 600_000), startServer)
  if (list.includes('proxy')) await startComponent('proxy', 30_000, startProxy)
  if (list.includes('vite')) await startComponent('vite', 60_000, startVite)
  status()
}

const ACTIONS = new Set(['start', 'stop', 'status', 'restart', 'check', 'reset-config'])

async function main() {
  if (!ACTIONS.has(arg)) {
    console.error('uso: node scripts/dev.mjs start|stop|status|restart|check|reset-config [server|proxy|vite|all]')
    process.exit(1)
  }
  if (arg !== 'stop' && arg !== 'reset-config') {
    const { ok } = configAudit()
    if (!ok) process.exit(1)
  }
  switch (arg) {
    case 'start':
      await startAll()
      break
    case 'stop':
      await stopTargets(targetsOf())
      break
    case 'restart': {
      const list = targetsOf()
      await stopTargets(list)
      await waitForPortsDown(list)
      await startAll(list)
      break
    }
    case 'status':
      status()
      break
    case 'check':
      break
    case 'reset-config':
      resetConfig()
      break
    default:
      console.error('usage: node scripts/dev.mjs start|stop|status|restart [server|proxy|vite|all]')
      process.exit(1)
  }
}

try {
  await main()
} catch (e) {
  logError(e.message)
  process.exit(1)
}
