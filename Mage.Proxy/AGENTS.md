# Mage.Proxy — XMage bridge (Java)

Java WebSocket proxy that joins a real XMage session (`SessionImpl`) and
re-exposes it as JSON over WebSocket for the web client. Standalone Maven module
(no parent pom); compiles against the `org.mage` artifacts of the LLMage fork
(artifact version `1.4.63`, release `1.4.63-V2`) that `~/.m2` holds.

## Scope

- Java only. You need JDK 17 + Maven.
- The web client lives in the sibling `web/` folder; do not edit it from here.
- The XMage fork (`Mage.*`) is a separate, large codebase that you rarely touch.

## Fork dependency (read this)

- The proxy depends **only on the stable client-facing API** of the fork:
  `mage.interfaces.MageClient`, `mage.remote.SessionImpl`, `mage.view.*`
  (serialized by reflection in `JsonUtil`, so new view fields need no proxy
  change), `mage.constants.*`, `mage.players.*`. It does **not** use engine
  internals, so the churning `mage.game`/card code never affects it.
- The fork lives in a SEPARATE checkout (`../xmage-fork` or `NEXUS_FORK_DIR`,
  resolved by `scripts/lib.mjs` `forkDir()`); it is NOT part of this repo.
- The pom is **standalone**: `mvn -f Mage.Proxy/pom.xml test` against the
  `org.mage` artifacts in `~/.m2` (`ensureMageArtifacts()` installs them from
  the fork checkout when missing). `<version>` is `1.4.63` and
  `mage.version` defaults to `${project.version}`, i.e. the fork's own 1.4.63
  release (product release `1.4.63-V2`), which carries the fork-only symbols the proxy references
  (`PlayerType.COMPUTER_LLM`, `LLMPlayerConfig`, `P1DeckPool`). The **stock**
  upstream 1.4.63 artifacts lack them, so never point the build at those; a
  XMage release bump is that one version line + recompile, not a code edit.
  Override for another server release with `-Dmage.version=` (XDHS: `1.6.1`).
- Fork-side code and symbols the proxy depends on: the test-mode propagation in
  `Mage.Server/src/main/java/mage/server/TableController.java`
  (`skipInitShuffling` / `skipStartingPlayerChoice`), the P1 cheat channel
  (`cheatSetup` across `MageServer`/`Testable`/`SessionImpl` in `Mage.Common`
  and `MageServerImpl`/`GameManager`/`GameController` in `Mage.Server`,
  testMode-gated, sync boolean result), plus the fork-only
  `PlayerType.COMPUTER_LLM` / `LLMPlayerConfig` / `P1DeckPool` types, the
  `LLM_PROMPT` callback, `SessionImpl.llmDecision`, and `Replays.seekTo`.
  Adjust only when changing test mode or these interfaces.

## Build & run

- Full build (server + plugins + proxy): `node scripts/build.mjs`
- Proxy only (after the fork is in `.m2`): `node scripts/build.mjs proxy`
- Run: `node scripts/ctl.mjs start proxy` (or `node scripts/dev.mjs`)
- Java tests: `mvn -f Mage.Proxy/pom.xml test` (the standalone pom; `node scripts/test.mjs java` runs the same thing and needs the fork artifacts in `~/.m2`)
- After editing Java: rebuild the jar (`build.mjs proxy`) and restart the proxy.

## Rules

- After touching proxy Java: run the `java` layer + rebuild jar + restart proxy.
- Do not commit unless explicitly requested.
