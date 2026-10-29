# web — Mage.Proxy web client

React 19 + Vite + TypeScript client. It communicates **only** with the
proxy over a JSON WebSocket and contains **no XMage/Java code**.

## Scope

- This folder is fully isolated from the Java proxy and the XMage fork.
- You do **not** need Java, Maven, or the XMage fork to work here.
- The only deliberate coupling to the proxy is the protocol contract:
  `web/schema/contract.schema.json` → `web/src/net/types.generated.ts`
  (regenerate with `npm run gen-types` after editing the schema).

## Everyday workflow (no stack needed)

- `npm install` (once)
- `npm run dev` — Vite dev server (port 5173)
- `npm run test` / `test:coverage` — vitest (pure logic)
- `npm run typecheck` — `tsc -b --noEmit`
- `npm run lint` — oxlint (`.oxlintrc.json`): fails on the rules of hooks, the correctness set and `any` in shipped code; missing effect dependencies are warnings ratcheted per file by `src/lintRatchet.test.ts` (lower the baseline with `UPDATE_LINT_BASELINE=1 npx vitest run src/lintRatchet.test.ts`)
- `npm run build` — `tsc -b && vite build`
- `npm run test:e2e` (alias `test:e2e:fake`) — Playwright against the
  **FakeServer** (`web/fixtures/fake.ts`): a Node WS server that speaks the real
  protocol derived from `web/src/net/types.ts`. No proxy, no server, no flakes.
  Dynamic port per test (`FakeServer.start(0)` + `setFakePort`; 8788 is the Java
  proxy's HTTP test page — never use it here), `fullyParallel` with up to 6
  workers (`E2E_WORKERS` to override; ~10.5 min for the whole suite on 12 cores).
  Vite listens on 5175 unless `E2E_PORT` is set, so two runs can share the tree.
- `npm run test:e2e:changed` — only the specs the diff against `origin/master` reaches
  (Playwright `--only-changed`): the default loop while iterating. It selects specs through their
  imports, so a diff that touches only `src/` usually selects ZERO specs and passes without running
  anything; run the related specs by name too (`npx playwright test e2e/<spec>.spec.ts`).
- `npm run test:e2e:timing` — the `@timing` lane (wall-clock / animation-order specs; CI
  runs it as its own job with retries and excludes it from the shards).
- `E2E_BACKEND=real npm run test:e2e:real` — against a live stack (needs the
  proxy running; see `Mage.Proxy/AGENTS.md`). Use only as the anti-drift net.
- `#/gallery` — P3 gallery of states (dev only): 160+ entries (the builder
  reads `web/fixtures/recorded/manifest.json` dynamically: 125 recorded frames
  today + prompts + screens/variants), no stack needed. `npx playwright test
  e2e/gallery.spec.ts` walks every entry (0 page errors); visual regression is
  opt-in (`E2E_VISUAL=1`) with baselines per platform/browser/viewport, matrix
  in `scripts/gallery-visual.mjs` (`--update` to regenerate).

## Rules

- After touching `web/`: run `unit` and `typecheck` (and `build` if the build
  changed).
- Do not hand-edit `web/src/net/types.generated.ts` — regenerate it.
- The protocol contract in `web/schema/contract.schema.json` is the single
  source of truth for the wire format.
- `web/COMPONENT_PARITY.md` tracks Desktop↔Web feature parity per module
  (15 units): when closing a unit audit, update its row (Estado + Evidencia +
  Última verif.) and mirror only `yes/partial/no` into `site/content.json`.
- **Card/token IMAGES resolve from the offline index — never the API.**
  `web/src/cards/offlineIndex.ts` loads three generated assets
  (`web/src/data/scryfall-{cards,printings,token-arts}.generated.json`, rebuilt by
  `node scripts/build-scryfall-image-index.mjs` from the Scryfall bulk files) and builds
  direct `cards.scryfall.io` CDN URLs (`…/{size}/{front|back}/{id0}/{id1}/{uuid}.jpg`) —
  that CDN is not rate-limited, while `api.scryfall.com` caps `/cards/named` + `/cards/search`
  at 2 req/s and a full board was a 30-60 request burst (the 2026-10-09 blank-art incident).
  A map miss renders the card-text placeholder; there is NO live-API fallback (fail-fast
  policy, same decision as LLMage's `ScryfallImageMap`). Do not use `…?format=image` API URLs
  as `<img src>`, and do not add `/cards/named|search` calls back to the image path — guarded
  by `e2e/scryfall-budget.spec.ts` (asserts zero API image-resolution requests on a rendered board).
- **Deck metadata / import / printing search / localized text still use `api.scryfall.com`** —
  every such request goes through `web/src/cards/scryfallClient.ts`
  (`scryfallFetch` / `scryfallJson`, or `fetchCardJson` in `scryfallCards.ts` for cards):
  one global queue (150 ms spacing, 3 in flight, common pause + `Retry-After` on 429),
  in-memory + IndexedDB cache. The queue clock and the 429 pause are shared across tabs
  over a `BroadcastChannel` (`xmage-scryfall-budget`), because Scryfall's limit is per IP,
  not per tab. Anything that resolves card JSON must use the cache-backed
  `scryfallJson` path (never raw `scryfallFetch`) unless it needs the `Response` itself.
  Never call `fetch('https://api.scryfall.com/…')` directly.
  Use `{ urgent: true }` only for user-driven requests.
- Do not commit unless explicitly requested.
