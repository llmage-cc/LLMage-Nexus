#!/usr/bin/env node
/**
 * Run the web unit suite against the XMage engine trunk.
 *
 * Two unit guards read the engine's Java sources and diff them against committed
 * fixtures: src/state/engineViewCoverage.test.ts and
 * src/state/serverStateCoverage.test.ts. Both reach the engine through forkDir()
 * (scripts/lib.mjs), which resolves NEXUS_FORK_DIR, else the sibling
 * ../xmage-fork. That sibling is a stock/upstream checkout kept for the local
 * proxy build (it carries no Mage.Player.LLM), so a plain `npm test` reds both
 * guards with a diff that is not client drift.
 *
 * This entry point sets NEXUS_FORK_DIR to the engine checkout — the tree that
 * carries Mage.Server.Plugins/Mage.Player.LLM — and then runs the normal
 * `npm test`, exactly like CI does:
 *
 *   npm run test:local                        # whole unit layer
 *   npm run test:local -- src/state/x.test.ts # one spec (args reach vitest)
 *
 * Resolution: NEXUS_FORK_DIR when it is an engine checkout, else the sibling
 * ../../xmage of web/, else exit 1 with the export line to run. forkDir()'s own
 * resolution order is untouched; this only supplies the environment variable.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE_MARKER = path.join('Mage.Server.Plugins', 'Mage.Player.LLM')

/** Is `dir` the engine trunk (the fork checkout that has the LLM player)? */
function isEngineTrunk(dir) {
  try {
    return fs.statSync(path.join(dir, ENGINE_MARKER)).isDirectory()
  } catch {
    return false
  }
}

/** Repo root of the checkout this worktree belongs to (null without git). */
function mainCheckoutRoot() {
  const res = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: webRoot,
    encoding: 'utf8',
  })
  if (res.status !== 0 || !res.stdout.trim()) return null
  return path.dirname(res.stdout.trim())
}

/** A real engine checkout to name in the error message, or null. */
function engineTrunkHint() {
  const mainRoot = mainCheckoutRoot()
  const candidates = [path.resolve(webRoot, '..', '..', 'xmage')]
  if (mainRoot) candidates.push(path.resolve(mainRoot, '..', 'xmage'))
  return candidates.find(isEngineTrunk) ?? null
}

const fromEnv = process.env.NEXUS_FORK_DIR ? path.resolve(process.env.NEXUS_FORK_DIR) : null
const sibling = path.resolve(webRoot, '..', '..', 'xmage')
let engine = null

if (fromEnv && isEngineTrunk(fromEnv)) {
  engine = fromEnv
} else {
  if (fromEnv) {
    console.error(
      `[test:local] ignoring NEXUS_FORK_DIR=${fromEnv}: no ${ENGINE_MARKER} (not the engine trunk)`,
    )
  }
  if (isEngineTrunk(sibling)) engine = sibling
}

if (!engine) {
  const hint = engineTrunkHint()
  const tried = fromEnv
    ? `NEXUS_FORK_DIR=${fromEnv} and ${sibling} are not engine checkouts`
    : `NEXUS_FORK_DIR is unset and ${sibling} is not an engine checkout`
  console.error(
    [
      'test:local: no XMage engine fork for the local coverage guards.',
      `  ${tried} (neither carries ${ENGINE_MARKER}).`,
      '  The stock ../xmage-fork is upstream-based and makes both guards red;',
      '  the guards need the engine trunk this client targets.',
      '',
      hint
        ? `  export NEXUS_FORK_DIR=${hint}\n  npm run test:local`
        : '  export NEXUS_FORK_DIR=/path/to/xmage   # the engine trunk\n  npm run test:local',
    ].join('\n'),
  )
  process.exit(1)
}

console.error(`[test:local] engine fork: ${engine}`)

const args = process.argv.slice(2)
const child = spawn(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['run', 'test', ...(args.length ? ['--', ...args] : [])],
  {
    cwd: webRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, NEXUS_FORK_DIR: engine },
  },
)

child.on('error', (err) => {
  console.error(`test:local: could not start npm: ${err.message}`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`test:local: vitest was terminated by ${signal}`)
    process.exit(1)
  }
  process.exit(code ?? 1)
})
