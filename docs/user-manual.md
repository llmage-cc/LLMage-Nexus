# User manual — playing on XMage Nexus

> **LLMage Nexus documentation:** for the current guides see [Lobby](player-guide/lobby.md) and [Board and controls](player-guide/board-and-controls.md). This page is inherited from upstream XMage Nexus.

The web client implements the full XMage experience in the browser: no install, one link, same rules engine as desktop.

## Login

The login screen has two independent sections:

- **Proxy** (host/port, default `127.0.0.1:8787`): the WebSocket bridge. For zero-install play, point this at a shared proxy.
- **XMage Server** (host/port, default `localhost:17171` or `beta.xmage.today:17171`): the target game server.

Note: anonymous login to the public server (`beta.xmage.today`) **works** — it was measured at 17/17 logins (~1.6 s each) — **on a matching XMage version only**. This build is on 1.4.63-V2, the same release as the public server, so a login there works; `play.llmage.cc` also runs 1.4.63-V2. If a login is refused for another reason, it is not a handshake flake: the server rejects any username longer than `maxUserNameLength` (**14**), and the `Can't receive server state before other data` line in the logs is only the symptom of a refused login. The login form caps the name at 14 characters for that reason.

## Lobby

- Live tables, users, and room chat (broadcast ~2s). Filters, finished matches, leaderboard, and deck gallery/manager.
- **Create table** (wizard): game type, format/deck type, AI count, time limits, seats. The deck must be compatible with the chosen game (the dialog validates; `quitRatio` defaults to 100). A table with an LLM seat also carries a **Share LLM Chat Live** checkbox: whether opponents and spectators can read the LLM chat during live play (default: public only when no seat is human; replays always include it).
- **Join table**: pick a deck first. If the deck has printings the server will reject (unknown set/number or unimplemented card), a pre-join dialog lists each card with the reason, one-click suggestions for implemented printings, or "remove N and play". A refused join shows a short reason; the server log keeps the full one. A table whose seats are all bots has no joinable human seat and offers **Spectate** instead.
- **Waiting room** (player mode): shows roster + chat. Owner starts when ready; anyone can leave; owner can delete the table (the right follows the owner's account, so a disconnect and reconnect keeps it). "Back to lobby" keeps your seat; the table card shows "go to table" to re-enter. Spectating a table that has not started opens the waiting room in spectator mode; the board takes over when the game begins.

## LLM seats

An LLM seat is a bot whose moves are chosen by an OpenAI-compatible model. Two ways to run it:

- **Deployment key** — leave `API Key` empty. The seat uses the deployment's own key (and its
  default endpoint, unless you pick a **Provider**); nothing else to configure. This is the normal
  choice on `play.llmage.cc`.
- **Your key / your machine** — type anything into `API Key`. The key stays in this browser
  (memory only, never written to disk; it leaves the browser only inside the provider call
  itself) and **your browser makes the model call** for that seat. The seat is bound to the
  endpoint you submitted it with, so a server cannot redirect the key to a different endpoint.
  Providers that send no CORS headers (`ollama.com`, `opencode.ai`) route through the
  deployment's `/llm-relay` instead — the proxy then forwards the call, key included (the proxy
  reads and stores nothing; it only echoes bytes and adds CORS headers).
- **API Dialect** (Core tab): offers `chat-completions` (default), `openai-responses` and
  `anthropic-messages`. Since 2026-10-29 the proxy forwards your choice to the seat, so the
  dialect you pick is the one the seat speaks; leaving it at `default` inherits the server's
  dialect, and the engine rejects an unknown value at seat construction instead of silently
  falling back.

### A model on your own GPU

This works from the public site — no public host, no tunnel, no port forwarding — because the
request comes from your browser, not from the server.

1. **Create table** → set a seat to the LLM player type → **Provider**: `Local Ollama`, or
   `Other… (custom URL)` and paste `http://localhost:11434/v1/chat/completions`.
2. **API Key**: any non-empty value (e.g. `ollama`). Ollama ignores it; the field decides **who
   dials the endpoint**. Empty means the server dials it, and then `localhost` is the *server's*
   loopback, so the seat fails with `Connection refused`.
3. **Model**: the exact name `ollama list` prints (e.g. `qwen3:14b`). The **Fetch list** button
   asks the proxy, which cannot see your machine — for a local endpoint it always fails. The field
   is free text; what you type is what the seat uses.
4. **Summarization → Context Window (0=auto)**: set a real number, e.g. `32768`. A client-key seat
   left at 0 is refused at table creation (`requires an explicit modelContextWindow`): the server
   cannot probe a model it has no key for, so this value cannot be auto-detected.
5. Leave `Timeout (sec)` at 600 unless you want a stalled seat to give up sooner.

Two things must hold on the machine running the browser:

- **Ollama must allow this site's origin.** Its default CORS list is localhost only, so the
  preflight is refused. Start it with `OLLAMA_ORIGINS=https://play.llmage.cc` (the variable
  **replaces** the default list, so include any other origin you still need):
  - macOS: `launchctl setenv OLLAMA_ORIGINS "https://play.llmage.cc"`, then quit and reopen Ollama.
  - Linux: `systemctl edit ollama` → `[Service]` / `Environment=OLLAMA_ORIGINS=https://play.llmage.cc`,
    then `systemctl restart ollama`.
- **The browser must allow the page to reach localhost.** Chrome asks once for permission to use
  devices on your local network — allow it, or the fetch fails. Safari is the likeliest to refuse
  `http://localhost` from an https page; Chrome or Firefox are the safe choices.

Keep the tab open: every decision is a round-trip to **the browser that created the table**
(prompts never go to opponents), and a refresh forgets the key until you re-enter it. A closed tab
stalls the seat until its timeout expires.

**Needing the call to come from the server** (a seat you don't own, or the model must stay
reachable without a tab open) is a different problem: the endpoint must be public, e.g.
`cloudflared tunnel --url http://localhost:11434`, and its host must be on the deployment's
model-endpoint allowlist (`--allowedModelHosts`). `play.llmage.cc` allows the named providers plus
loopback, so a `*.trycloudflare.com` URL is rejected at create time there. Ollama has **no
authentication** — a bare tunnel lets anyone who finds it spend your GPU, so put a token-checking
reverse proxy in front and keep the URL out of public posts.

## During the game

- **Board**: your hand fans at the bottom (hover lifts it), battlefield bands (lands / creatures / other), stack, graveyard/exile/library piles with top-card preview, command zone, turn-order ring in multiplayer.
- **Priority**: when you have priority the action button lights up (orb on the board edge). `Space`/`Enter` passes, `F4` passes until something happens, `F9` passes to end of turn, holding `Ctrl` holds priority. Auto-pass settings are in the game screen; E2E never enables them.
- **Mana**: the server sends no color hints. By default the client taps your sources for you (`Settings → Gameplay → Mana payment`, auto-payment is on); turn on **Smart mana payment** to have it pick the exact sources for the cost being paid while keeping colors open for instants in your hand. Click any source yourself at any time to take over — the manual path (tap your lands on the board first, then pay from the pool) always works. X-costs use the stepper.
- **Targeting**: valid targets glow; dotted animated arrows show the source. Arrows to players aim at the avatar.
- **Combat**: floating declare-attackers / declare-blockers UI; attackers tap and nudge toward the defender. The blocker prompt lists only creatures that can legally block at least one attacking group and is skipped when none can. Multi-blocker damage order is auto-assigned.
- **Mulligan**: London rules. Keep or mulligan down to N, then bottom N cards via the targeting prompt.
- **Card selection** (tutors, scry/surveil, hand reveal): HD grid modal; click to pick, multi-select where allowed. Thoughtseize-style discard: click the revealed card to discard it.
- **Sideboard** (Bo3/Bo5): two-column editor between games with drag/click swap and a submit timer.
- **Chat tabs**: game log (rules events) vs table talk are separate channels; the action feed shows match events only.
- **New table interface** (on by default; choose Standard, Pod or Arena under `Settings → Board` to go back to the classic one): the phases become a dial of six pips (Upkeep, Draw, Main 1, Combat, Main 2, End) around the pass button, which is blue to pass, gold to resolve and grey while you wait (each pip is a stop: click for your turn, right-click for the opponents'; Combat covers beginning and end of combat); the stack is a card deck at the right edge (the next object to resolve in full, one tab per object under it, hover a tab to preview it, expand for the full timeline); every player gets a portrait in their seat colour with life, the cards in hand on the avatar, library/graveyard/exile counts you can click, mechanic chips (monarch, initiative, Ring, dungeon, speed, City's blessing) and one chip per commander that damaged them; log, chat, commander damage, mechanics and tracker share one side panel opened from the top bar; your own portrait, mana pool and the last four actions sit at the bottom left, and a combat damage window lists who hit whom after damage is dealt.

## Deck builder

- Live Scryfall search with full syntax (`t:creature c:red cmc<=3 o:haste`), filters, CMC sort, curve chart + color donut.
- Main + sideboard (the sideboard section is always visible; drag cards onto it or use the swap button).
- Import: paste list, `.dck`/text file, drag-drop, clipboard; normalizes Arena/plain formats across 9 locales.
- Export: Plain / DCK / Arena + clipboard. Live server validation marks bad printings with a badge and a top banner (repair or swap printing without leaving the builder).
- Sample-hand (Goldfish T1-3: land drops + playables), card inspector, alternate printings picker.

## Formats

- 1v1 Constructed (Standard/Modern/Pioneer/Legacy/Vintage/Pauper) at full parity: clocks, DFC/MDFC back-face, Sagas, sideboarding.
- Commander, Two-Headed Giant, Booster Draft/Sealed (8→4, 40-card build), Swiss/bracket tournaments, replay viewer. Free-for-all tables go up to **10 players** (Commander FFA and Plain FFA both accept 3-10 seats): with 4 or fewer you get the pod (2x2) or Arena view, with 5+ the board switches to the standard layout with an opponent switcher bar, because a pod only paints four seats.

## Troubleshooting for players

- Stuck login: check proxy address first, then server address. A refusal on the public server is a real rejection, not a flake — check the username length (≤ 14) and whether the server moved to a newer XMage release than the proxy (the client says so explicitly when that happens).
- "Card not found" on join: use the suggested printing or remove the card; the server matches by (set, number), not by name.
- Table disappeared after create: re-enter from the table card ("go to table"); if the owner left before start, the server deletes it.
- LLM seat refused at create with `requires an explicit modelContextWindow`: open the seat's
  **Summarization** tab and set **Context Window** to a real number — a browser-key seat cannot be
  auto-detected server-side. See **LLM seats** above.
- LLM seat errors with `No API key is stored for this seat in this browser` or the decision never
  arrives after a reload: browser keys live in memory only — re-enter the seat's `API Key`.
- Every LLM decision times out: the model endpoint is unreachable from the browser. Check that
  Ollama runs, that the model name matches `ollama list`, that `OLLAMA_ORIGINS` includes this site,
  and that the browser's local-network permission was granted; the browser console names the
  CORS/network refusal.
- **Fetch list** fails while the seat still plays: expected for an endpoint only your machine can
  reach — the list is fetched by the proxy, the calls are made by the browser.
- A local seat works with `127.0.0.1` but not `localhost`: Ollama binds IPv4 only by default, so
  paste the literal `http://127.0.0.1:11434/v1/chat/completions` in **Provider**. The seat's
  `Origin` is still the site's, so `OLLAMA_ORIGINS` does not change for this.
- Create refused with `LLM endpoint host '…' is not in the model-endpoint allowlist`: the
  deployment's operator has to allow that host (`--allowedModelHosts`); loopback is allowed on
  `play.llmage.cc`, arbitrary tunnel hostnames are not.
- No sound: browsers require a first click before audio unlocks; check Master/SFX sliders.
