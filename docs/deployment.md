# Deployment — stack, logs, builds, dashboard

> **LLMage Nexus documentation:** for the current guide see [Deployment](operator-guide/deployment.md). This page is inherited from upstream XMage Nexus and may lag behind the client.

## Stack control

- `node scripts/ctl.mjs start|stop|restart|status [server|proxy|vite|all]` — normal control (non-blocking).
- `node scripts/dev.mjs start|stop|status|restart` — direct diagnostics (blocks the shell).
- `node scripts/tail.mjs [server|proxy|vite|all] [lines]` — log reader. Files in `.run/*.log` (`server.out.log`, `proxy.out.log`, `proxy.err.log`, `vite.out.log`, `*.pid`).
- Restarting `server` also restarts `proxy` (stale JBoss Remoting sessions corrupt the bridge). Never restart only the proxy to fix a login hang; restart all.

## Ports

XMage `17171` (testMode) · proxy WS `8787` · proxy HTTP page `8788/index.html` · Vite `5173` · fake E2E `8789` + Vite `5175`. The proxy test page owns 8788 whenever the stack is up; fake mode never uses it.

## Builds

- `node scripts/build.mjs proxy` — proxy jar only (requires the fork in `~/.m2` once per XMage release; stops the proxy itself first for the Windows lock). Output: `Mage.Proxy/target/mage-proxy-1.4.63.jar`. Afterwards `node scripts/ctl.mjs restart proxy`.
- `node scripts/build.mjs` — full (server + plugins + proxy; copies plugins to `local-server/plugins/`).
- `node scripts/install.mjs` — zero-setup from scratch (Maven build + plugins + npm install), then `ctl.mjs start` + `test.mjs`.
- Requirements: JDK 17 (Homebrew `openjdk@17`; `/usr/bin/java` stub breaks daemons — `scripts/lib.mjs` resolves the real binary), Maven 3.9, Node 20.19+ (20.x) or 22.12+ for the web client and the scripts (**Node ≥24 for `mcp/`**, which runs TypeScript directly via native type stripping). Server and proxy must run with `--add-opens=java.base/java.io=ALL-UNNAMED` (jboss-serialization on JDK 17).
- XMage version `1.4.63-V2` (upstream 1.4.63-V2; `MageVersion` release info V2).
  Strict version checks mean a mismatched server rejects the proxy, so every
  target must run `1.4.63-V2`. A bump means merging the release into the fork and
  rebuilding every module (45 poms carry the version), not a one-line edit. An
  operator-side cron can run `node scripts/check-upstream-release.mjs` to report a
  newer upstream tag.

## LLM-capable dev server (`NEXUS_FORK_DIR`)

`forkDir()` (`scripts/lib.mjs`) resolves the engine checkout in this order:
`NEXUS_FORK_DIR` → `../xmage-fork` (the **stock** Adamychen fork — no
`COMPUTER_LLM`/`COMPUTER_P1`, so `capabilities.llm` is `false`) → this repo.
For LLM-live work point it at the LLM trunk, e.g.
`NEXUS_FORK_DIR=/path/to/llmage-engine node scripts/ctl.mjs start all`.
This is a deliberate dev-only affordance, not a default: the stock fork stays the
default so the dev stack matches what upstream ships.

Three gotchas when flipping an existing runtime:

- `local-server/config/config.xml` is seeded **once** from whatever fork `forkDir()`
  resolved to at first start. After switching forks, delete `local-server/` (gitignored
  runtime) so the seed re-reads the new fork's release config (the LLM trunk registers
  `Computer - LLM`).
- `.run/server-deps.txt` (server 3rd-party classpath cache) is keyed by pom mtime and
  survives fork switches — delete it too when changing `NEXUS_FORK_DIR`.
- The seeded config expects **versioned** plugin jars (`mage-player-llm-<v>.jar`)
  but `Mage.Server.Plugins/Mage.Player.LLM|P1` build unversioned `finalName`s; after
  `copyPluginJars`, copy `mage-player-llm.jar` → `mage-player-llm-<XMAGE_VERSION>.jar`
  (currently `1.4.63`; same for `-p1`) inside `local-server/plugins/`, and remove stale
  `*-1.4.61.jar` leftovers copied from the engine's old `target/` dirs.

A bare `COMPUTER_LLM` seat probes a localhost Ollama at construction
(`LLMConfig.fetchModelContextWindow`) and fails with `Connection refused` when none
runs; to instantiate a seat without a live backend use a client-key config
(`useClientKey: true` + explicit `modelContextWindow`, see `LlmConfigs.java`).

## LLM seat endpoints: who dials what

The same `apiEndpoint` string means a different machine depending on the seat's key mode:

| Seat config | Dialled by | `localhost` means |
|---|---|---|
| `apiKey` empty (server key) | the **XMage server** JVM (`LLMPlayer` → `LLMClient`) | the server's own loopback |
| `apiKey` filled (browser key → `useClientKey`) | the **player's browser** (`llm_prompt` → `llm_decision`) | the player's machine |

Operator consequences (the player-side browser recipe is documented in `docs/user-manual.md`):

- Seat `apiEndpoint`s are validated at `createTable` against `--allowedModelHosts` (default
  `localhost,127.0.0.1,::1`; an explicit allowlist — an unlisted host is rejected, an empty value
  rejects every seat endpoint). Letting players point a seat at their own GPU therefore needs
  `localhost` on that list. The list gates the **string**, not the route: in client-key mode the
  browser does the dialling, so the operator's loopback is never involved.
- Prod runs `--allowedModelHosts api.openai.com,openrouter.ai,api.groq.com,opencode.ai,ollama.com,hyper.charm.land,api.commandcode.ai,localhost,127.0.0.1,::1`
  plus `--llmRelayEnabled true`. A tunnel hostname (`*.trycloudflare.com`, `*.ngrok-free.app`, a
  private host) is rejected at create time until it is added there. That list lives in the image
  CMD, so adding a host means overriding the container command in the deployment's compose override
  (or rebuilding the image with the updated allowlist) and recreating the container.
- `/llm-relay` is dialled by the proxy — its own loopback — so it can never reach a player's
  localhost. A locally hosted model has to stay browser-direct; that is why the provider table
  marks `Local Ollama` `needsRelay: false` and leaves custom URLs on other hosts browser-direct in
  `web/src/lobby/CreateTable/llmConfig.ts`. Relay hosts are the CORS-less providers plus Command
  Code: its `x-cmd-zdr` policy header is not CORS-allowed, so `LlmRelay` injects `x-cmd-zdr: 1`
  on every relayed request to `api.commandcode.ai`.
- Client-key seats must carry an explicit `modelContextWindow`: `LLMPlayer.init` throws
  `requires an explicit modelContextWindow` at seat construction, because the server has no key
  to probe the model with (`applyOverrides` fails the same way — `changed model/endpoint without
  an explicit modelContextWindow` — if the model or endpoint changes later).
  The web client does not auto-fill it — there is no provider context-length lookup — so the wizard
  relies on the player setting **Summarization → Context Window**; a raw WS client creating seats
  has to send the field itself.
- `fetchModels` runs on the proxy's bounded pool, so it lists remote providers but never a
  player's local endpoint. The seat form keeps the model field free-text for exactly that case.
- The player-side prerequisites (Ollama `OLLAMA_ORIGINS` containing the site origin, Chrome's
  local-network permission) are on the player's machine and cannot be fixed from here; they live in
  `docs/user-manual.md` → “LLM seats”.

## Second flavor: XDHS (`mage.xdhs.net`)

The proxy is also built against the xenohedron fork (XDHS server, tag
`1.6.1-XDHS-r2`) so both servers can be served side by side. One web build,
two proxy processes:

- Build: `patches/xdhs/*.patch` are applied to a `xenohedron/mage` checkout,
  then `mvn -Dmage.version=1.6.1`. `Mage.Proxy/pom.xml` takes the XMage
  dependency version from the `mage.version` property.
- Launcher: the `proxy-xdhs` component (built from `patches/xdhs/`; see
  `patches/xdhs/README.md`) is started by the Tauri shell as a second proxy instance on
  ports 8797/8798 with its own card database (`proxy-xdhs/` under the data
  dir). The web login has an "XDHS" preset; everything else is shared.
- Host: `scripts/deploy/host-xdhs.sh` builds and restarts
  `xmage-proxy-xdhs.service` (first run installs the unit). The beta jar,
  symlink and service are untouched.

## Public multi-user deployment (Cloudflare quick tunnels)

See [`deploy-tunnels.md`](deploy-tunnels.md) for the full guide: run one `Mage.Proxy`
(multi-tenant) on an always-on machine, expose its two ports through Cloudflare
quick tunnels, and point it at a server on the **same release** — ours
(`play.llmage.cc`, 1.4.63-V2) or any other 1.4.63-V2 host. `beta.xmage.today` is a valid
target only when it reports `1.4.63-V2`. Bundle it with `node scripts/deploy-bundle.mjs`; start scripts live in
`scripts/deploy/` (`start-proxy.sh` for Linux/macOS, `start-proxy.bat` for Windows).

## Host status dashboard (LAN only)

`ops/status/` is a dependency-free Node service (`xmage-status.service`) that runs next to the proxy on the
host and serves `http://<host-lan-ip>:8790/`: players online, history/statistics, proxy and tunnel status, host
metrics and restarts, indexed from `journalctl -u xmage-proxy` into SQLite.
It has no public tunnel and rejects every non-LAN client, loopback included (tunnel visitors arrive as `127.x`).
Deploy/update with `ops/status/deploy.sh <user@host>` (never restarts the proxy). Details: `ops/status/README.md`.

## Dashboard (GitHub Pages, zero-build static `site/`)

- `site/content.json` — canonical dashboard copy (project, phases, features, guards). Keep in sync with `ROADMAP.md`. `release.date`/`tag`/`notes`/`highlights` describe the newest published tag; the generator takes `release.version` from `launcher/src-tauri/Cargo.toml`, so bumping the launcher version is what moves the dashboard's version badge.
- `scripts/gen-dashboard.mjs` — merges `content.json` + test artefacts → `site/status.json`.
- `scripts/dashboard-ci.mjs` — lightweight dashboard layers (unit+coverage, typecheck, build, fake-e2e, proxy java); run it locally.
- `scripts/integration-report.mjs` — real-stack run (self-test/human-test/e2e-real) → `reports/integration-result.json`; run it on demand.
- **No CI ships with this repository**, so there is no `.github/workflows/pages.yml`: run the layers above by hand and publish `site/` to any static host (GitHub Pages also works from a branch).
