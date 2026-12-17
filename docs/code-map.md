# Code map — where things live


> **LLMage Nexus documentation:** for the current guide see [Code map](developer-guide/code-map.md). This page is inherited from upstream XMage Nexus and may lag behind the client.

Counts are `wc -l` / `find | wc -l` output from the working tree, so re-run them before trusting a number
here (`find web/src -type f | wc -l`, `find Mage.Proxy/src/main -name '*.java' | xargs wc -l | tail -1`,
etc.). The **refactor queue** of the 2026-09-05 version of this file is finished: every file it listed at
1 000+ lines was split then. In the proxy the hand-written sources still above 1 000 lines are
`ProxyClient.java` (1 789, grown back with the relink / sequencer / probe work) and `SimPlayer.java`
(1 054). In the web client the files over 1 000 lines are mostly generated data or presentation: the
9 locales (2 934–2 941 each), `data/mtgKeywords.ts` (2 951) and the dev-only `dev/galleryFixtures.ts`
(5 536); hand-written logic over 1 000 lines is `lobby/tv/controller.ts` (2 193) and
`board/gameTransitionEngine.ts` (1 672), alongside tests, a fixture and the largest CSS files.
What is left below is a locator, not a to-do list.

## `web/src` — 1 377 files (707 `.ts` + 466 `.tsx` + 188 `.css` + 10 `.json` + 6 `.svg`; tests sit next to their source)

| Folder | Files | What lives here |
|---|---|---|
| `game/` | 316 (57 css) | Match flow: `GameScreen` (layout router), `FeedbackDialog` (prompt router) + `feedback/` (`types/detect/record/text/parse`) + `feedbackModes/` (per-mode UI: `AskBar`, `ManaBar`, `TargetBar`, `CombatBar`, `GenericDialog`, …), `PhaseBar`, `StackZone`, `ActionFeed`, `SideboardScreen`, `DraftScreen`/`ConstructScreen`/`DraftHelper`, `PlayerInfoBar` (v1 + v2 portrait), `MobileSpectator`, `rewind.ts`/`RewindBar`, `replayFile.ts`, `smartManaPayment.ts`, `smartStops.ts`, `triggerOrderPlan.ts`, `mulliganEvaluator.ts`, `deckTracker.ts`, `combatLedgerModel.ts`, `llmTranscript.ts`, dialogs (Mulligan, Voting, Planeswalker, LibraryOrder, Rollback, TriggerOrder) |
| `board/` | 316 (45 css) | Battlefield rendering in DOM/CSS: `ArenaBoard`/`GameBoard`/`PodBoard`/`TwoHeadedBoard`, `BoardShell`, `BoardZone` (shared zone layout), `PlayerZone`/`OpponentZone`, `CardSlot` (classic + compact + rendered), `HandBar`, `HandRow`/`HandRail`, `StackZone`/`StackDeck`, `CommandZone`, `PileOverlay`, overlays (`Targeting`, `CombatArrowsOverlay`, `FloatingCardOverlay`), `bandFit.ts`, `combatStrikes.ts`, `gameTransitionEngine.ts`, `commanders.ts`, `designations.ts`, `ptTrend.ts`, `targetZones.ts`, `sceneBridge` (publishes `window.__mageScene` for E2E) |
| `lobby/` | 226 (33 css) | `LoginScreen`, `LobbyScreen`, `CreateTableDialog` + `CreateTable/`, `JoinTableDialog`, staging (`SpectatorStagingScreen`), chat, decks gallery/manager, `TournamentBracket`/`TournamentStandings`, leaderboard, bug-report dialog (`system/report.ts`) |
| `decks/` | 163 (28 css) | `DeckBuilder`, search/list panels, Scryfall integration, import/export, curve chart, `formatRules.ts`, `deckIssues.ts`, `starterDecks.ts`, `metaDeckCatalog.ts`, validation issues |
| `state/` | 74 (`events/` + `slices/`) | `state.ts` (`AppState`), `store.ts` (facade + `__mageStore`), `actions.ts`, `selectors.ts`, `persistence.ts`, `gateway.ts`, `eventHandler.ts` + `events/` (chat/game/prompts/sideboard/draft/tournament/replay/views), `gameUtils.ts`, `engineViewRegistry.ts`, and the coverage guards (see below) |
| `ui/` | 57 (9 css) | `Modal`/`DialogShell`, `Field`, `Input`, selectors, plus the style ratchets |
| `system/` | 28 (1 css) | `AboutModal`, diagnostics export, bug-report assembly (`report.ts`), `desktopCsp.test.ts` |
| `appearance/` | 24 (3 css) | Playmat/sleeve/card-image settings + modals, custom art uploads (`playmats.ts` catalog kept separate from `playmatIdentity.ts`, which is game-aware) |
| `settings/` | 29 (6 css) | Gameplay presets (`gameplayPresets.ts`) and the settings screens |
| `cards/` | 24 (1 css) | `offlineIndex.ts` + `cardImages.ts` (offline Scryfall index → CDN URLs), `cardLocalization.ts`, `scryfallClient.ts` (global budget), custom card images |
| `i18n/` | 23 (1 css) | `types.ts` (TranslationSchema, master), `index.ts`, 9 locales (2 934–2 941 lines each), `LanguageSelector`, `i18n.coverage.test.ts` |
| `audio/` | 19 | `soundManager`, `soundSynthesizer`, `gameSoundDispatcher` |
| `net/` | 19 | `types.ts` (protocol truth: envelopes + `EVENT_METHODS`), `types.generated.ts` (generated, do not hand-edit), `Gateway.ts` (WS + reconnect), `commands.ts` (action wrappers) + tests |
| `data/` | 12 | `mtgKeywords.ts` (2 951, generated via `scripts/extract-keywords.mjs`), the generated Scryfall/token indexes, extractor |
| `dev/` | 10 (2 css) | `#/gallery` harness + `galleryFixtures.ts` (5 536, dev-only) |
| `setup/` | 8 (1 css) | First-run SetupWizard (its `skip()` persists no connection on purpose — see `AGENTS.md`) |
| `utils/` | 8 | Timer, fullscreen, misc |
| `llm/` | 2 | `bridge.ts` (client-key LLM prompt/decision plumbing) + its test |
| `__fixtures__/` | 1 | Shared test fixture data |
| root | 18 (1 css) | `App.tsx`, `main.tsx`, `styles.css`, `test-setup.ts`, root-level guards |

## Biggest files today (context, not a queue)

Test files, generated data and CSS dominate. The top of `wc -l` is `dev/galleryFixtures.ts` (5 536,
dev-only), `data/mtgKeywords.ts` (2 951, generated) and the 9 locales (2 934–2 941 each), then
`lobby/tv/controller.ts` (2 193), the deck fixture `decks/__fixtures__/archidekt-deck-15000794.json`
(1 922), CSS (`lobby/LobbyScreen.css` 1 808, `board/CardSlot.css` 1 800,
`board/ImpactOverlay.css` 1 510, `game/PlayerInfoBar.css` 1 295,
`lobby/SpectatorStagingScreen.css` 1 250), tests (`state/store.test.ts` 1 674,
`lobby/CreateTable/useCreateTableForm.test.ts` 1 115, `board/CardSlot.test.tsx` 1 063,
`state/tvSession.test.ts` 1 046, `lobby/CreateTableDialog.test.tsx` 1 013), the logic
`board/gameTransitionEngine.ts` (1 672), data `decks/metaDeckCatalogData.ts` (1 024),
`lobby/CreateTable/useCreateTableForm.ts` (1 013), `decks/DeckBuilder.tsx` (994),
`state/persistence.ts` (922) and `board/BoardZone.tsx` (907). Re-run
`find web/src -type f -exec wc -l {} + | sort -rn | head` before trusting a number.

Cross-cutting rules that still hold: `state/slices/*` may only import dependency-free modules (a helper that
reaches `board/*` creates an import cycle and a TDZ crash at store init); fixed-size boxes use
`overflow: clip`, not `hidden`; board effects use `translate`/`scale` so they compose with the tap
`transform`; every decorative animation needs its `html.fx-off` + `prefers-reduced-motion` opt-out.

## Guards that read the code (run in the `unit` layer)

`state/callbackCoverage.test.ts` (every server callback has a handler or is in `KNOWN_UNHANDLED`;
the matrix leg reads `web/INTERACTION_COVERAGE.md`, fails fast if missing, and fails when a callback is
missing from the matrix),
`state/mechanicsCoverage.test.ts` + `state/hintCoverage.test.ts` +
`state/serverStateCoverage.test.ts` (contract/schema coverage), `state/engineViewCoverage.test.ts`
(engine→view gap vs `web/fixtures/engine-view-gap.baseline.json`), `ui/styleTokens.test.ts` +
`ui/cssIntegrity.test.ts` + `ui/rawButtons.test.ts` (style ratchets), `lintRatchet.test.ts` (oxlint effect-dep
baseline), `system/desktopCsp.test.ts` (external hosts must be in the Tauri CSP).

## `Mage.Proxy/src/main` — 58 files, 13 755 lines

| Lines | File | Responsibility |
|---|---|---|
| 1 789 | `ProxyClient.java` | `MageClient` bridge: session lifecycle, callback forwarding (`{type:event,method,messageId,objectId,data}`), lobby timer, `connect/attach`, command router, `requiresGameId` |
| 1 054 | `SimPlayer.java` | Deterministic test bot (land/turn, color-aware first payable cast, all-attack/all-block, keep, pass, keep-alive ping); dev-only behind `--sim on` |
| 690 | `DeckValidation.java` | Advisory pre-validation + official `validateDeckFormat`/`commanderEligibility` passthrough, background card-DB build |
| 683 | `Gateway.java` | WS transport: `byConn`/`byAccount`, origin check, rate limit, pre-auth `connect/ping` only, watchdog line |
| 478 | `Main.java` | Entrypoint: WS + HTTP test page, anti-traversal, `/ready`, `/admin/status`, replay download route |
| 369 | `ReportSink.java` | `report_issue` payloads under `--reportsDir`: size/count/rate/fingerprint caps, one `[activity] report …` line, nothing forwarded upstream |
| 360 | `LlmConfigs.java` | `llmConfigs` → `LLMPlayerConfig` (client-key config, model context window, allowed model hosts) |
| 352 | `GameCommands.java` | Replay/deck/preferences/`sendPlayer*` commands |
| 340 | `JsonUtil.java` | Reflection serializer (camelCase 1:1, skips null/static/transient/logger/Class/Throwable, UUID/Enum→string, Date→epoch) |
| 333 | `GameActivity.java` | Per-game journal: `game_start`/`game_end`, commander damage and hidden-commander probes |
| 314 / 303 | `Config.java` / `LlmModelCommands.java` | CLI flags — defaults `beta.xmage.today:17171`, WS 8787 / HTTP 8788 / bind 127.0.0.1; `getModels`/personality listing (fork verbs, typed error frames) |
| 298 | `MatchOptionsParser.java` | `parseMatchOptions`/`parseTournamentOptions` from JSON |
| 254 | `LlmRelay.java` | Relays browser LLM provider calls: request-header allowlist, 4 MiB request / 16 MiB response caps, 30 s connect + 600 s read timeouts |
| 230 | `StatsService.java` | `nexusstats` poller that feeds the public ranking (refresh 60 s, backoff to 5 min) |
| 220 | `SimManager.java` | SIM seats lifecycle (per-table bots, server endpoint, roster) |
| 213 | `LlmDebugBounds.java` | Bounds the live `llmDebug` transcript a browser receives |
| 201 | `DeploymentConfig.java` | Hosted-deployment gates (auth required, hidden server target, pinned target); all no-ops locally |
| 194 | `DeckJson.java` | Deck JSON → `DeckCardLists` + promo/set normalization + printing resolution at the edge |
| 189 | `Activity.java` | The `[activity]` journal lines |
| 188 / 186 | `AuthorizedConnections.java` / `AnonNameGuard.java` | Connection authorization/LAN rules; anonymous same-name collision guard (server is `ANON_IDENTIFY_BY_HOST`) |
| 184 / 180 | `RestoreIds.java` / `CapabilityGate.java` | Per-account `restoreSessionId` (memory + disk); fail-fast gate: LLM wire content or an LLM seat against a server without `capabilities.llm` → typed `CAPABILITY_UNAVAILABLE` before any RPC |
| 179 / 176 | `SimRoster.java` / `PublicStats.java` | On-disk SIM roster so a proxy restart re-logs the bots that were seated; ranking JSON (tiers, divisions) |
| 175 / 173 | `P1DeckSupport.java` / `OnlineDeckCommands.java` | Compile-safe seam over the fork-only `P1DeckPool`; online deck fetching |
| 166 / 165 / 164 | `CardCatalog.java` / `LlmPromptBridge.java` / `OutboundLog.java` | Card-DB lookups (`resolvePrintings`, `cardPrintings`); client-key `LLM_PROMPT` payload bridge; outbound-frame log |
| 161 / 159 / 156 | `StatsApi.java` / `CallbackEvents.java` / `LobbyActivity.java` | `/api/ranking` + `/api/matches` (30 s cache); event plumbing; lobby/active-game summary for the admin-only activity snapshot |
| 153 / 151 / 149 | `SessionProbe.java` / `ReplayCache.java` / `ReplayFiles.java` | Pre-relink probe; prompt/state replay cache; `getReplayFiles` listing (sidecars, non-UUID skip) |
| 148 / 144 / 141 | `TournamentCommands.java` / `LlmDecisionSupport.java` / `TableCommands.java` | Tournament actions; seam over `llmDecision`/`llmError`; table actions |
| 130 / 124 | `InfoCommands.java` / `ServerCapabilities.java` | Info actions; capability probe from `ServerState` |
| 116 / 110 / 110 | `LobbyPublisher.java` / `ReplayFileDownload.java` / `CallbackSequencer.java` | Lobby snapshot polling; replay byte route (UUID allowlist); `messageId` re-sequencing |
| 105 / 100 / 100 / 99 | `ProxyProtocol.java` / `SessionGames.java` / `JsonArgs.java` / `LlmBridgeCommands.java` | `ERR_*` envelopes and protocol plumbing; per-session game set; defensive JSON arg readers; `llm_decision`/`llm_error` bridge verbs |
| 88 / 80 / 73 / 72 | `ReplaySeekSupport.java` / `ServerMessageMailbox.java` / `CommandContext.java` / `P1DeckCommands.java` | Compile-safe `seekTo` seam; last user-facing server message mailbox; command-handler surface; `getP1Decks` listing |
| 69 / 63 / 62 / 60 | `PendingPrompts.java` / `ReplayTracker.java` / `TtlCache.java` / `ErrorClassifier.java` | Newest unanswered `LLM_PROMPT` per session for late attach; replay bookkeeping; timed cache; error-code classification |
| 32 | `ObjectNameFactory.java` | JMX object-name shim, not a vendored copy (see `docs/lessons.md`) |

Tests: `Mage.Proxy/src/test` — **73 files**, including `ProxyClientFailedLoginTest` (thread leak),
`GatewayWatchdogTest`, `RestoreIdsTest`, `SessionProbeTest`, `CallbackSequencerTest`, `GameActivityTest`,
`DeckValidationTest`, `CardCatalogTest`, `MainSecurityTest`/`GatewaySecurityTest`, `SimPlayerTest`,
`ReplayCacheTest`, `GatewayCompressionTest`, `CapabilityGateTest`, `ReportSinkTest`.

## `scripts/` — 72 `.mjs` files, ~20 100 lines

| Group | Files | Notes |
|---|---|---|
| Stack control | `lib.mjs` (955), `dev.mjs`, `ctl.mjs`, `tail.mjs`, `install.mjs` | `.run/*.pid` + `.run/*.log`, `PORTS`, `javaBin()`, `forkDir()`, ulimit warning |
| Test orchestration | `test.mjs` (457) | 13 layers: unit, coverage, typecheck, build, java, self-test, human-test, verify, verify-restart, fuzz, e2e, i18n, scripts |
| Real-stack harnesses | `self-test.mjs`, `human-test.mjs`, `fuzz.mjs`, `warmup.mjs`, `clean-tables.mjs`, `multi-tenant-test.mjs` | Need the stack; `warmup.mjs` exists because of the cold-start callback-socket flake |
| Anti-drift `verify` layer | `verify-player-leave`, `multi-tenant-test`, `verify-wizard-matrix`, `verify-hand-permission`, `verify-spectator-end`, `verify-range-attack`, `verify-rollback-vote`, `verify-swiss`, `verify-tournament-watch`, `verify-report` | Exactly the `VERIFY_SCRIPTS` list (`verify-player-leave` first by design); each logs out before closing its socket. `verify-reconnect` is the separate `verify-restart` layer |
| Fixture recording | `record.mjs` (4 203), `rec-lib.mjs`, `record-sync.mjs`, `drivers/*.mjs` | Real frames → `web/fixtures/recorded/` (128 in `manifest.json`); one driver per mechanic |
| Contract generators | `view-schema.mjs`, `engine-view-schema.mjs`, `server-state-schema.mjs`, `hint-schema.mjs`, `gen-types.mjs`, `gen-zod.mjs`, `gen-splash-i18n.mjs`, `gen-keywords-i18n.mjs`, `gen-showcase-art.mjs`, `extract-keywords.mjs` | Five of them (`gen-types.mjs`, `gen-zod.mjs`, `server-state-schema.mjs`, `gen-splash-i18n.mjs`, `gen-showcase-art.mjs`) have a `--validate` mode, run by hand via `gen-*:validate` npm scripts (no CI ships with this repository); `*_schema.json` outputs live in `web/fixtures/` |
| Release/site | `gen-dashboard.mjs`, `dashboard-ci.mjs`, `integration-report.mjs`, `gen-latest.mjs`, `gen-manifest.mjs`, `gen-release-body.mjs`, `assemble-modules.mjs` | Feed `site/` and the local dashboard artifacts |
| Deploy/host | `deploy-bundle.mjs`, `deploy/*` (`host-xdhs.sh`, …), `check-upstream-release.mjs` | The public host + the 6-hourly upstream release probe |
| MCP tooling | `playwright-mcp.mjs` | Wraps `@playwright/mcp` for browser interaction |

## `mcp/` and `site/`

- `mcp/src` + `mcp/test`: 37 files. `src/index.ts` (entry), `src/tools/` (DevOps tools), `src/xmage/`
  (`wsClient`, `session`, `compactView`, `promptView` — the headless player), `src/resources.ts`.
  38 `mage_*` tools (38 `registerTool` calls), catalogued in `mcp/README.md`.
- `site/`: zero-build static dashboard (`index.html`, `app.js`, `styles.css`, `assets/`) rendering
  `site/status.json` (generated at deploy) from `site/content.json` (canonical copy) + test artifacts.
