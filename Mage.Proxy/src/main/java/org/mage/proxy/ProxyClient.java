package org.mage.proxy;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import mage.interfaces.MageClient;
import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import mage.interfaces.callback.ClientCallbackType;
import mage.players.net.UserData;
import mage.remote.Connection;
import mage.remote.SessionImpl;
import mage.utils.MageVersion;
import mage.view.GameEndView;
import mage.view.GameView;
import org.java_websocket.WebSocket;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Bridge between an XMage server (SessionImpl) and the WebSocket gateway.
 * <p>
 * - implements MageClient to receive server callbacks and forward them as JSON events
 * - routes JSON commands from the web client to domain handlers (Info/Table/Tournament/Game/OnlineDeck)
 *   and maps them to Session calls
 * - polls the lobby (tables/users) periodically and publishes it ({@link LobbyPublisher})
 * <p>
 * State it delegates: the authorized connections and their numbered stream
 * ({@link AuthorizedConnections}), the games of the server session ({@link SessionGames}), the
 * server's error detail for rejected commands ({@link ServerMessageMailbox}) and the latest
 * state/prompt per game ({@link ReplayCache}). What stays here is the session lifecycle: login,
 * attach, relink, grace period and release, all under this object's monitor.
 * <p>
 * Seguridad del protocolo (local-first):
 * - cada conexión WebSocket debe hacer connect antes de cualquier otro comando
 *   (auth por conexión: los comandos ajenos se rechazan con NOT_AUTHORIZED)
 * - respuestas con requestId (echo del comando) y errorCode uniforme
 * - las acciones de partida exigen gameId (GAME_ID_REQUIRED si falta)
 */
public class ProxyClient implements MageClient, CommandContext {

    private static final Logger logger = Logger.getLogger(ProxyClient.class.getName());

    private final Config config;
    private final Gateway gateway;
    /**
     * Deployment gating config (pin, token, branding), resolved once by the gateway. Held so the
     * {@code connect} branch can apply the pinned target to the DIAL, not just to the account key:
     * {@link Gateway#handleConnect} pins its own locals but hands this client the RAW frame, so
     * without this a client could still dial a target the operator pinned away.
     */
    private final DeploymentConfig deployment;
    private final MageVersion version = new MageVersion(ProxyClient.class);
    private final SessionImpl session;

    /** conexiones WebSocket autorizadas (han hecho connect con éxito) */
    private final AuthorizedConnections connections;

    // all commands from web clients are processed in order on one thread
    private final ExecutorService commandExecutor = Executors.newSingleThreadExecutor();
    // server callbacks are processed in order on one thread (recreated on user switch to drain stale ones)
    private volatile ExecutorService callbackExecutor = Executors.newSingleThreadExecutor();
    private ScheduledExecutorService lobbyTimer = Executors.newSingleThreadScheduledExecutor();
    private final ScheduledExecutorService pingTimer = Executors.newSingleThreadScheduledExecutor();
    // the keep-alive probe can wait on a busy server: never on pingTimer (sequencer gaps, grace)
    private final ScheduledExecutorService keepAliveTimer = Executors.newSingleThreadScheduledExecutor();
    // the sequencer's 400 ms gap budget: never on pingTimer either, because expireGrace runs there
    // and blocks for a whole server round-trip, which silently overran the budget for every session
    // whose grace period expired
    private final ScheduledExecutorService sequencerTimer = Executors.newSingleThreadScheduledExecutor();
    private int failedKeepAlives = 0;

    // Out-of-order protection for reconnect/bad network (same logic as the original client).
    /** Highest message id seen for this session. */
    private volatile int highestMessageId = 0;

    private final SessionGames games = new SessionGames();
    private final GameActivity gameActivity = new GameActivity();
    /** Latest state and open prompt per game (replayed when a connection joins the game). */
    private final ReplayCache replay = new ReplayCache();
    /**
     * Replay bookkeeping of this session: whether a replay is loaded (the player-action gate),
     * which game it drives, and the track length of the last forwarded replay frame (the local
     * seek range check).
     */
    private final ReplayTracker replayTracker = new ReplayTracker();
    private final LobbyPublisher lobby;

    /** Login data of the live session, to log in again when the link to the server drops. */
    private volatile Connection lastConnection = null;
    private volatile String lastSessionId = "";
    /** Set while the proxy itself stops or starts the XMage session (not a lost link). */
    private volatile boolean expectDisconnect = false;
    private volatile boolean relinking = false;
    private volatile int relinkAttempts = 0;
    private ExecutorService relinkExecutor = null;
    private volatile long lastLoginAt = 0;
    private volatile boolean lastLoginWasRelink = false;
    /**
     * A session logged in again by the relink that is lost again this soon was taken over by
     * another login of the same account (the server disconnects the older instance of a user,
     * which looks exactly like a lost link): relinking again would start a login fight.
     */
    static final long SUPERSEDED_WINDOW_MS = 120_000;
    /**
     * Backoff of the retries after a session another login took over (see
     * {@link #verifySuperseded()}). The takeover can itself be a stale login the server is about
     * to drop, so giving the account up on the first notification - what this did until
     * 2026-11-15 - ended a session that one login a minute later rebuilt. The delays are sparse
     * because a fast retry loop would only ping-pong the two logins, and the whole schedule stays
     * inside {@link Config#getRelinkSecs()}. Package seam: a test injects a short schedule.
     */
    long[] supersededRetryDelaysMs = {30_000, 60_000};

    private final SimManager simManager;
    private volatile boolean service = false;
    private String accountKey = null;
    private volatile int sessionPort = -1;
    private volatile byte[] passwordHash = null;
    private final byte[] passwordSalt = new byte[16];
    private static final SecureRandom RANDOM = new SecureRandom();
    private volatile String activityUser = null;

    /**
     * What this client registered in {@link AnonNameGuard}. Released on EVERY
     * teardown path via {@link #dispose()} — a registration whose dial then fails must still
     * release. Identity-checked in the guard, so a name re-registered by another browser after this
     * client died is never dropped.
     */
    private volatile AnonNameGuard.ActiveConnect activeConnect = null;

    /** The anon-guard entry this client owns (set by {@link Gateway#handleConnect}); released in dispose(). */
    void setActiveConnect(AnonNameGuard.ActiveConnect active) {
        this.activeConnect = active;
    }

    public String getActivityUser() {
        return activityUser;
    }

    private volatile boolean connected = false;
    /**
     * Capabilities of the connected XMage server, probed at each successful login (connect and
     * relink). Reset to the stock answer while a new login runs, so the C3 gate rejects
     * LLM-carrying requests until the server has proven the capability.
     */
    private volatile ServerCapabilities capabilities = ServerCapabilities.none();

    private volatile boolean loggingIn = false;
    private final List<ClientCallback> handshakeBuffer = new java.util.LinkedList<>();
    private final ServerMessageMailbox serverMessages = new ServerMessageMailbox();

    private volatile ScheduledFuture<?> graceDisconnectTimer = null;
    /**
     * The session is drafting or building its deck for a tournament (see {@link #nextDraftPhase}).
     * A page closed in this state gets the full grace period: a reload that outlasts the short one
     * would drop the player from the tournament on the server.
     */
    private volatile boolean draftPhase = false;
    private volatile boolean released = false;
    /** dispose() is idempotent but reachable from several paths; the counter must be once-only. */
    private boolean disposeCounted = false;

    private final CallbackSequencer<ClientCallback> sequencer = new CallbackSequencer<>(
            ClientCallback::getMessageId,
            cb -> callbackExecutor.execute(() -> processCallback(cb)),
            sequencerTimer,
            CallbackSequencer.GAP_TIMEOUT_MS);

    /**
     * Normaliza el host del servidor para que la clave de sesión
     * (Gateway.handleConnect) y el accountKey coincidan. Ver detalle en connect().
     */
    static String normalizeHost(String host) {
        if ("localhost".equalsIgnoreCase(host)) {
            return "127.0.0.1";
        }
        return host;
    }

    /**
     * The target this client actually DIALS for a connect. With a pin, the pin
     * wins and the client's host/port are ignored; without one the client's values stand. Shared
     * with the gateway through {@link DeploymentConfig#effectiveTarget}, so the account key, the
     * attach match and the dial resolve one deployment to exactly one effective target. Package
     * seam so a unit test can assert the selection without opening a socket.
     */
    DeploymentConfig.Target dialTarget(String clientHost, int clientPort) {
        return deployment.effectiveTarget(clientHost, clientPort);
    }

    /**
     * The {@code Connection.userIdStr} presented to the server: the browser's
     * per-browser id {@code web:<username>:<uuid>}, so the server's admin/shared-IP discrimination
     * (which otherwise sees only the host proxy's identity for every player behind it) can tell
     * users apart. A missing browserId (old clients, direct WS probes) keeps a sane fallback built
     * from the proxy process's own identity, exactly as before the browserId existed.
     */
    static String userIdStr(String browserId) {
        if (browserId != null && !browserId.trim().isEmpty()) {
            return browserId.trim();
        }
        return System.getProperty("user.name") + ":" + System.getProperty("os.name") + ":mage-proxy";
    }

    static String sessionKey(String host, int port, String username) {
        String h = normalizeHost(host);
        return h.length() + ":" + h + ":" + port + ":" + username.toLowerCase(Locale.ROOT);
    }

    public ProxyClient(Config config, Gateway gateway) {
        this(config, gateway, DeploymentConfig.from(config));
    }

    public ProxyClient(Config config, Gateway gateway, DeploymentConfig deployment) {
        this.config = config;
        this.gateway = gateway;
        this.deployment = deployment;
        this.session = new SessionImpl(this);
        this.connections = new AuthorizedConnections(gateway, this::capabilities);
        this.lobby = new LobbyPublisher(connections::broadcastUnnumbered);
        this.simManager = new SimManager(config, this::broadcastError, gateway.simRoster());
        RANDOM.nextBytes(passwordSalt);
        gateway.clientCreated();
        lobbyTimer.scheduleWithFixedDelay(this::publishLobby, 2, 2, TimeUnit.SECONDS);
        // keep the server session alive (the original client pings from its UI; we have no UI)
        keepAliveTimer.scheduleWithFixedDelay(this::pingServer, PING_SERVER_SECS, PING_SERVER_SECS, TimeUnit.SECONDS);
    }

    // must be less than the server's connection timeout (UserManagerImpl.USER_CONNECTION_TIMEOUTS_CHECK_SECS)
    // shared with SimPlayer: its own session also needs periodic pings
    static final int PING_SERVER_SECS = 20;

    /**
     * Keeps the session alive and watches it: jboss' own validator fires only once, so after a
     * false alarm (below) a real loss is only noticed here, after {@link #MISSES_BEFORE_RELINK}
     * consecutive probes in which the server did not answer.
     *
     * <p>A probe that returns {@link SessionProbe.Answer#UNKNOWN} - its own previous ping is still
     * waiting on a server busy with dead sessions' callbacks, or it could not ask at all - says
     * nothing about the link: it neither counts as a miss nor resets the count, it just skips the
     * tick. Counting it as a miss (what this did until 2026-11-15) let a cancelled-but-stuck JBoss
     * RPC turn two ticks seconds apart into two "consecutive" misses and relink a live session.
     */
    void pingServer() {
        if (!connected || relinking || released) {
            failedKeepAlives = 0;
            return;
        }
        SessionProbe.Answer answer = probeAnswer(KEEP_ALIVE_PROBE_TIMEOUT_MS);
        if (answer == SessionProbe.Answer.UNKNOWN) {
            logger.info("The keep-alive probe of this session gave no answer yet (in flight or unaskable): "
                    + "unknown link state, skipping this tick");
            return;
        }
        if (answer == SessionProbe.Answer.ANSWERS) {
            failedKeepAlives = 0;
            return;
        }
        if (++failedKeepAlives >= MISSES_BEFORE_RELINK && connected && !relinking && !released) {
            failedKeepAlives = 0;
            logger.info("The XMage server stopped answering this session's pings ("
                    + MISSES_BEFORE_RELINK + " consecutive misses)");
            connected = false;
            if (lastConnection != null) {
                startRelink();
            } else {
                broadcastDisconnected();
            }
        }
    }

    static final long KEEP_ALIVE_PROBE_TIMEOUT_MS = 15_000;
    /** A server busy with dead sessions' callbacks can take ~40-60 s to answer. */
    static final long LOST_LINK_PROBE_TIMEOUT_MS = 45_000;

    /**
     * Definite misses in a row before the link is declared lost. Three 15 s probes on a 20 s tick
     * put the declaration ~85-105 s after the last answered ping, and the 45 s confirmation at the
     * top of {@link #relinkLoop()} keeps the whole detection under the server's 180 s session
     * expiry (UserManagerImpl), so the relink still finds the session alive enough to restore the
     * player's tables.
     */
    static final int MISSES_BEFORE_RELINK = 3;

    /**
     * Tri-state answer of this session's link probe (see {@link SessionProbe}). Only
     * {@code NO_ANSWER} means the server did not answer; {@code UNKNOWN} must never act, and in
     * particular must never be counted as a miss.
     */
    SessionProbe.Answer probeAnswer(long timeoutMs) {
        return SessionProbe.probe(session, timeoutMs);
    }

    @Override
    public SessionImpl session() {
        return session;
    }

    @Override
    public Gateway gateway() {
        return gateway;
    }

    public boolean isConnected() {
        return connected;
    }

    /** Capabilities of the connected XMage server (stock answer until a login proved them). */
    @Override
    public ServerCapabilities capabilities() {
        return capabilities;
    }

    public boolean isReleased() {
        return released;
    }

    /**
     * Proxy shutdown (restart, deploy). The XMage session is deliberately NOT disconnected:
     * an explicit disconnect is DisconnectedByUser on the server, which removes the player from
     * every table (the game counts as abandoned). When the process exits the server sees a lost
     * connection instead, keeps the tables for its session-expiry window and restores them on
     * the next login (User.onReconnect).
     */
    public synchronized void shutdown() {
        cancelGraceTimer();
        dispose();
    }

    /**
     * Releases the six per-client executors and marks the client unusable.
     *
     * <p>Every {@code ProxyClient} spawns its threads in the constructor
     * ({@code lobbyTimer} and {@code keepAliveTimer} at construction, the rest on first use) and
     * they are all non-daemon. A client that never gets an XMage session - a login that failed
     * (wrong password, a username over the server limit, the "already connected" retry loop) or
     * a link that could not be restored - can never use them again, and nothing else reaches it:
     * the grace timer is only armed for a connected or relinking client, and the process shutdown
     * hook walks {@link Gateway#getSessions()}, which only holds the clients still registered
     * under an account key. Without this those threads, and their 2 s lobby / 20 s keep-alive
     * tasks, pile up for the life of the process and also keep the JVM from exiting.
     */
    public synchronized void dispose() {
        released = true;
        // once per client, not once per call: shutdown() routes through here, and expireGrace()
        // sets released itself, so "already released" is not a usable guard
        if (!disposeCounted) {
            disposeCounted = true;
            gateway.clientDisposed();
        }
        // Anon-guard release on EVERY teardown path (WS close, failed dial, rejection close). The
        // guard's release is identity-checked and idempotent, so a name re-registered by another
        // browser after this client died is never dropped, and a double teardown cannot double-free.
        AnonNameGuard.ActiveConnect active = activeConnect;
        activeConnect = null;
        AnonNameGuard.shared().release(active);
        List<Runnable> queued = commandExecutor.shutdownNow();
        for (Runnable task : queued) {
            if (task instanceof QueuedCommand) {
                ((QueuedCommand) task).refuse();
            }
        }
        callbackExecutor.shutdownNow();
        lobbyTimer.shutdownNow();
        pingTimer.shutdownNow();
        keepAliveTimer.shutdownNow();
        sequencerTimer.shutdownNow();
        synchronized (relinkLock) {
            if (relinkExecutor != null) {
                relinkExecutor.shutdownNow();
            }
        }
    }

    /**
     * True when this client can never serve a session again, so closing its last WebSocket
     * should also release it. Requires no pending grace timer: that timer is scheduled on
     * {@link #pingTimer} and its whole job is the server-side cleanup, so disposing here would
     * silently cancel it and leave the session alive on the server until it expires.
     */
    public boolean isDisposable() {
        return released || (!connected && !relinking && !loggingIn && lastConnection == null && graceDisconnectTimer == null);
    }

    void disposeSoon() {
        try {
            pingTimer.execute(() -> {
                if (isDisposable()) {
                    dispose();
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
        }
    }

    /**
     * What one session is doing, for the admin endpoint. Every field here already existed and was
     * reachable (some of it through accessors nothing ever called); a session that is stuck on a
     * silent relink, an unbounded replay cache or a lobby that stopped publishing is otherwise
     * indistinguishable from a player who simply went away.
     */
    JsonObject diagnostics() {
        JsonObject out = new JsonObject();
        out.addProperty("user", activityUser);
        out.addProperty("account", accountKey);
        out.addProperty("connected", connected);
        out.addProperty("relinking", relinking);
        out.addProperty("released", released);
        out.addProperty("authorizedConnections", connections.count());
        out.addProperty("graceRemainingSecs", graceRemainingSecs());
        out.addProperty("gamesInProgress", games.inProgressCount());
        out.addProperty("pendingGapEvents", sequencer.pending());
        out.addProperty("outboundFrames", connections.outboundFrames());
        out.addProperty("outboundChars", connections.outboundChars());
        out.addProperty("replayStates", replay.stateCount());
        out.addProperty("replayPrompts", replay.promptCount());
        out.addProperty("sessionGameIds", games.ownedCount());
        out.addProperty("failedKeepAlives", failedKeepAlives);
        out.addProperty("lobbyPublishFailures", lobby.failures());
        out.addProperty("relinkAttempts", relinkAttempts);
        out.addProperty("lastLoginWasRelink", lastLoginWasRelink);
        out.addProperty("lastLoginAt", lastLoginAt);
        out.addProperty("simsAlive", simManager.aliveCount());
        return out;
    }

    /**
     * The last successful lobby observation of this session, for the admin activity snapshot
     * (the nightly backup guard). Null until the session's first successful lobby publish.
     */
    LobbyActivity.Snapshot lobbyActivity() {
        return lobby.snapshot();
    }

    /** The games this session is playing or watching right now; the gateway dedupes the union. */
    Set<UUID> inProgressGameIds() {
        return games.inProgressIds();
    }

    private synchronized void cancelGraceTimer() {
        if (graceDisconnectTimer != null) {
            graceDisconnectTimer.cancel(false);
            graceDisconnectTimer = null;
        }
    }

    /**
     * No WebSocket came back within the grace period: the player is gone. The session is closed
     * for good (the server removes the player from its tables) and the client is released.
     * Closing it with keepMySessionActive instead leaves a zombie session on the server whose
     * callbacks block server threads for a minute each and that expires with the same table
     * removal three minutes later.
     */
    private synchronized void expireGrace() {
        graceDisconnectTimer = null;
        if (connections.count() != 0 || released) {
            return;
        }
        boolean linkUsable = connected || relinking;
        if (!linkUsable) {
            // The grace expired with the XMage link already down, so there is nothing to
            // disconnect (the round trip would fail and be swallowed). The local cleanup below
            // is still owed: returning early here left the account registered in byAccount and
            // the user listed in Activity forever, and the threads alive.
            logger.info("Grace period expired while the XMage link was already down. Releasing the "
                    + "local session only (games " + games.describeInProgress() + ").");
            releaseLocalOnly();
            return;
        }
        logger.info("Grace period expired without client reconnect. Cleaning up XMage session (server link "
                + (session.isConnected() ? "up" : "DOWN") + ", games " + games.describeInProgress() + ").");
        simManager.stopSims();
        stopSession(false);
        connected = false;
        releaseLocalOnly();
    }

    /** Everything {@link #expireGrace()} releases apart from the server round trip. */
    private void releaseLocalOnly() {
        released = true;
        gameActivity.closeAll("grace_expired");
        Activity.sessionEnd(activityUser, "grace_expired");
        if (accountKey != null) {
            gateway.unregisterSession(accountKey, this);
            accountKey = null;
        }
        dispose();
    }

    /** Stops the XMage session on the proxy's own initiative (never taken for a lost link). */
    private void stopSession(boolean keepMySessionActive) {
        expectDisconnect = true;
        try {
            session.connectStop(false, keepMySessionActive);
        } catch (Exception ignored) {
        } finally {
            expectDisconnect = false;
        }
    }

    // ============================ websocket client callbacks ============================

    /**
     * Runs on the WebSocket selector thread, so it must never wait for this client's monitor
     * (held by connect() through a whole login, up to a minute on a slow server): that would
     * stall every connection of the proxy. The grace timer is armed from the timer thread.
     */
    public void onClientClose(WebSocket conn) {
        onClientClose(conn, false);
    }

    /**
     * {@code left}: the page announced it was closing, so the session gets the short grace
     * period (a reload is back within seconds); a dropped connection gets the full one.
     */
    public void onClientClose(WebSocket conn, boolean left) {
        boolean noClientsLeft = connections.removeAndCheckEmpty(conn);
        if (noClientsLeft && (connected || relinking)) {
            try {
                pingTimer.execute(() -> startGraceIfIdle(left));
            } catch (java.util.concurrent.RejectedExecutionException ignored) {
                // already released
            }
        }
    }

    private synchronized void startGraceIfIdle(boolean left) {
        if (connections.count() != 0 || (!connected && !relinking) || released) {
            return;
        }
        int secs = graceSecs(config, left, draftPhase);
        logger.info("All WebSocket clients disconnected" + (left ? " (page closed)" : "")
                + (left && draftPhase ? " during draft/construction" : "") + ". Starting " + secs
                + "s grace period before stopping session.");
        if (graceDisconnectTimer != null) {
            graceDisconnectTimer.cancel(false);
        }
        graceDisconnectTimer = pingTimer.schedule(this::expireGrace, secs, TimeUnit.SECONDS);
    }

    /**
     * The grace for a session whose last page is gone. A page that announced it was closing gets
     * the short grace, except while the session is drafting or building its deck: then it gets the
     * full one, like a dropped connection.
     */
    static int graceSecs(Config config, boolean left, boolean inDraft) {
        return left && !inDraft ? config.getLeaveGraceSecs() : config.getGraceSecs();
    }

    /**
     * Tracks the draft/construction phase from the server's callbacks: it starts with the draft
     * (or the construct phase of a sealed event) and ends when the first game of the tournament
     * starts or the tournament is over. Other callbacks leave it unchanged.
     */
    static boolean nextDraftPhase(boolean inDraft, ClientCallbackMethod m) {
        switch (m) {
            case START_DRAFT:
            case DRAFT_INIT:
            case CONSTRUCT:
                return true;
            case START_GAME:
            case GAME_INIT:
            case TOURNAMENT_OVER:
                return false;
            default:
                return inDraft;
        }
    }

    /** Seconds left on the grace timer, or -1 when none is running. */
    long graceRemainingSecs() {
        return graceDisconnectTimer == null ? -1 : graceDisconnectTimer.getDelay(TimeUnit.SECONDS);
    }

    /** Reenvía estado solo a conexiones que han autenticado su sesión local. */
    private void broadcastAuthorized(String json) {
        connections.broadcast(json, null);
    }

    /** New server session: nothing of the previous one may leak into it. */
    private void resetSessionState() {
        // message ids restart at 1 on the new session, so the outdated-guard would silently
        // drop every UPDATE event of the new one otherwise
        highestMessageId = 0;
        // the previous login's capabilities describe a server session that is going away:
        // until the new login proves them again, the C3 gate answers the stock (no LLM) answer
        capabilities = ServerCapabilities.none();
        // events of the previous user's still-running games (re-sent by the server over the
        // same channel) must be dropped, not forwarded
        games.clear();
        replay.clear();
        replayTracker.clear();
        // drop callbacks still queued from the previous session instead of replaying them
        // to the new client (e.g. a WATCHGAME that lagged behind the update flood). Done
        // BEFORE connectStart: the reconnect restore of the new session can arrive while
        // the login is still running and must survive it.
        sequencer.reset();
        synchronized (handshakeBuffer) {
            handshakeBuffer.clear();
        }
        callbackExecutor.shutdownNow();
        callbackExecutor = Executors.newSingleThreadExecutor();
        connections.beginLogin();
    }

    @Override
    public void markGameActive(UUID gameId) {
        if (gameId != null) {
            games.markActive(gameId);
        }
    }

    @Override
    public void markGameInactive(UUID gameId) {
        if (gameId != null) {
            games.markInactive(gameId);
        }
    }

    /** True while a replay is loaded or playing: player actions are refused before any RPC. */
    @Override
    public boolean replayActive() {
        return replayTracker.isActive();
    }

    /** Track length of the last forwarded replay frame, or -1 while unknown. */
    @Override
    public int replayStateCount() {
        return replayTracker.stateCount();
    }

    /** True when a game is being played or watched right now: replayGame refuses then. */
    @Override
    public boolean liveGameActive() {
        return games.inProgressCount() > 0;
    }

    @Override
    public void markReplayActive(UUID gameId) {
        replayTracker.loaded(gameId);
    }

    @Override
    public void clearReplay() {
        replayTracker.clear();
    }

    @Override
    public ReplayCache.Prompt takePrompt(UUID gameId, boolean onlySelect) {
        return onlySelect ? replay.takePromptIfSelect(gameId) : replay.takePrompt(gameId);
    }

    @Override
    public void restorePrompt(UUID gameId, ReplayCache.Prompt prompt) {
        replay.restorePrompt(gameId, prompt);
    }

    @Override
    public void clearPendingPrompt(UUID requestId) {
        connections.clearPendingPrompt(requestId);
    }

    public void onClientMessage(WebSocket conn, String message) {
        try {
            commandExecutor.execute(new QueuedCommand(conn, message));
        } catch (java.util.concurrent.RejectedExecutionException ex) {
            // released between the gateway lookup and now: the client retries on a fresh one
            gateway.send(conn, ProxyProtocol.resultJson("", "", false, ProxyProtocol.ERR_FAILED, "session closed, retry"));
        }
    }

    private final class QueuedCommand implements Runnable {
        private final WebSocket conn;
        private final String message;

        QueuedCommand(WebSocket conn, String message) {
            this.conn = conn;
            this.message = message;
        }

        @Override
        public void run() {
            handleCommand(conn, message);
        }

        void refuse() {
            String action = "";
            String requestId = "";
            try {
                JsonObject cmd = JsonParser.parseString(message).getAsJsonObject();
                if (cmd.has("action") && cmd.get("action").isJsonPrimitive()) {
                    action = cmd.get("action").getAsString();
                }
                if (cmd.has("requestId") && cmd.get("requestId").isJsonPrimitive()) {
                    requestId = cmd.get("requestId").getAsString();
                }
            } catch (RuntimeException ignored) {
            }
            gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, ProxyProtocol.ERR_FAILED, "session closed, retry"));
        }
    }

    // ============================ MageClient implementation ============================

    @Override
    public MageVersion getVersion() {
        return version;
    }

    @Override
    public void connected(String message) {
        connected = true;
        JsonObject ev = new JsonObject();
        ev.addProperty("type", "connected");
        ev.addProperty("info", message == null ? "Connected" : message);
        broadcastAuthorized(ev.toString());

        List<ClientCallback> toFlush;
        synchronized (handshakeBuffer) {
            toFlush = new java.util.LinkedList<>(handshakeBuffer);
            handshakeBuffer.clear();
        }
        for (ClientCallback cb : toFlush) {
            callbackExecutor.execute(() -> processCallback(cb));
        }
    }

    /**
     * The server's listener reports a lost connection. A notification is NOT proof that the current
     * session is gone: in the 2026-11-14 incident a stale one arrived twice for a session that kept
     * serving LLM prompts, and the superseded guard below ended it. So when the guard would fire,
     * the session itself is asked first - off the listener thread, because the probe can wait
     * {@link #LOST_LINK_PROBE_TIMEOUT_MS} and this runs on a JBoss timer thread - and only a session
     * that does not answer is superseded. {@code connected} stays true meanwhile: nothing about this
     * client has failed yet.
     */
    @Override
    public void disconnected(boolean askToReconnect, boolean keepMySessionActive) {
        if (expectDisconnect || relinking) {
            // the proxy itself stopped the session, or a relink/verification already owns the link
            connected = false;
            return;
        }
        if (released || lastConnection == null) {
            connected = false;
            broadcastDisconnected();
            return;
        }
        if (isSuperseded(lastLoginWasRelink, lastLoginAt, System.currentTimeMillis())
                && startRelinkWork(this::verifySuperseded)) {
            return;
        }
        connected = false;
        startRelink();
    }

    static boolean isSuperseded(boolean lastLoginWasRelink, long lastLoginAt, long now) {
        return lastLoginWasRelink && now - lastLoginAt < SUPERSEDED_WINDOW_MS;
    }

    /**
     * Asks the live session whether it still answers before accepting a superseded verdict. Runs on
     * the relink executor: the probe can wait {@link #LOST_LINK_PROBE_TIMEOUT_MS}, and the
     * notification that triggered it arrives on a JBoss listener thread that must not block.
     *
     * <p>Only {@link SessionProbe.Answer#NO_ANSWER} makes the session superseded. A session that
     * answers lost nothing (the notification was stale, it may even be a duplicate of one already
     * handled); an {@code UNKNOWN} probe cannot be read as a lost link at all - the fail-safe rule
     * this proxy has always applied to an unaskable probe - so it keeps the session too.
     */
    private void verifySuperseded() {
        SessionProbe.Answer answer = released ? SessionProbe.Answer.UNKNOWN : probeAnswer(LOST_LINK_PROBE_TIMEOUT_MS);
        if (released || expectDisconnect || lastConnection == null) {
            // the user logged out (or the proxy released) while the probe was asking: nothing to do
            relinking = false;
            return;
        }
        if (answer != SessionProbe.Answer.NO_ANSWER) {
            logger.info(answer == SessionProbe.Answer.ANSWERS
                    ? "stale disconnect of a superseded session ignored: the server still answers this session"
                    : "Could not ask whether the superseded session still answers (unknown probe result): "
                            + "keeping it rather than ending a session that may be alive");
            connected = true;
            relinking = false;
            return;
        }
        logger.info("Session lost again right after a relink: another login of this account took over "
                + "(the session does not answer)");
        connected = false;
        supersededRetryLoop();
    }

    /**
     * A session another login took over does not end the client for good: the takeover may be a
     * stale login of the same account that the server is about to drop, and giving up on the first
     * notification leaves the browser without a session for the life of its pages. Retries are
     * sparse ({@link #supersededRetryDelaysMs}) so the two logins cannot ping-pong, and bounded by
     * {@link Config#getRelinkSecs()} exactly like the ordinary relink. Reports
     * {@code serverLink("failed", attempt, "superseded")} + {@code disconnected} as before when the
     * schedule is spent - no new wire states.
     */
    private void supersededRetryLoop() {
        long deadline = System.currentTimeMillis() + config.getRelinkSecs() * 1000L;
        int attempt = 0;
        try {
            for (long delay : supersededRetryDelaysMs) {
                if (released || lastConnection == null) {
                    break;
                }
                if (System.currentTimeMillis() + delay >= deadline) {
                    // the window would be over before this retry could finish: report instead
                    break;
                }
                Thread.sleep(delay);
                if (released || lastConnection == null) {
                    break;
                }
                attempt++;
                relinkAttempts = attempt;
                broadcastLink("retrying", attempt);
                if (relinkOnce()) {
                    logger.info("Link to the XMage server restored after " + attempt + " superseded retry(ies)");
                    relinking = false;
                    broadcastLink("restored", attempt);
                    return;
                }
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } catch (RuntimeException ex) {
            // never leave `relinking` set: a client stuck in that state is never disposed and no
            // later notification can start another attempt
            logger.log(Level.WARNING, "The superseded retry loop failed", ex);
        }
        relinking = false;
        if (!released && lastConnection != null) {
            logger.warning("Could not restore the link to the XMage server: another login of this account "
                    + "took over the session");
            broadcastLink("failed", attempt, "superseded");
            broadcastDisconnected();
        }
    }

    private void broadcastDisconnected() {
        JsonObject ev = new JsonObject();
        ev.addProperty("type", "disconnected");
        ev.addProperty("info", "Disconnected from server");
        broadcastAuthorized(ev.toString());
    }

    private void broadcastLink(String state, int attempt) {
        broadcastLink(state, attempt, null);
    }

    private void broadcastLink(String state, int attempt, String reason) {
        JsonObject ev = new JsonObject();
        ev.addProperty("type", "serverLink");
        ev.addProperty("state", state);
        if (attempt > 0) {
            ev.addProperty("attempt", attempt);
        }
        if (reason != null) {
            ev.addProperty("reason", reason);
        }
        broadcastAuthorized(ev.toString());
    }

    /**
     * The link to the XMage server dropped (network, server hiccup) while the web clients are
     * still attached. The server keeps the player's tables for a few minutes, so the session is
     * logged in again in the background — keeping the old server session hidden and passing its
     * restore id, as the desktop client does — and the server restores the games. The web shows a
     * banner meanwhile instead of dropping the player on the login screen.
     */
    private void startRelink() {
        // called by SessionImpl with its own monitor held: taking this client's monitor here
        // would deadlock against connect(), which holds it while it waits for the session's
        startRelinkWork(this::relinkLoop);
    }

    /**
     * Claims the link and runs {@code work} on the relink executor. Single flight: a duplicate
     * disconnect notification, a keep-alive tick or a user switch that arrives while a relink (or
     * the verification in {@link #verifySuperseded()}) already owns the link gets {@code false} and
     * must not start another one.
     */
    private boolean startRelinkWork(Runnable work) {
        synchronized (relinkLock) {
            if (relinking || released) {
                return false;
            }
            relinking = true;
            if (relinkExecutor == null) {
                relinkExecutor = Executors.newSingleThreadExecutor();
            }
            try {
                relinkExecutor.execute(work);
                return true;
            } catch (java.util.concurrent.RejectedExecutionException ex) {
                relinking = false;
                return false;
            }
        }
    }

    private final Object relinkLock = new Object();

    private void relinkLoop() {
        broadcastLink("lost", 0);
        // a false alarm of jboss' validator must not kick this healthy session out. The probe is
        // tri-state: only a definite NO_ANSWER sends the login; UNKNOWN (an unaskable probe, or one
        // still waiting on the server) is not a lost link and keeps the session, as it always has.
        if (!released) {
            SessionProbe.Answer answer = probeAnswer(LOST_LINK_PROBE_TIMEOUT_MS);
            if (answer != SessionProbe.Answer.NO_ANSWER) {
                logger.info(answer == SessionProbe.Answer.ANSWERS
                        ? "The XMage server still answers this session: false alarm, no relink"
                        : "Could not ask whether the XMage server still answers this session (unknown probe "
                                + "result): keeping it rather than logging in again");
                connected = true;
                relinking = false;
                broadcastLink("restored", 0);
                return;
            }
        }
        logger.info("Lost the link to the XMage server: logging in again");
        long deadline = System.currentTimeMillis() + config.getRelinkSecs() * 1000L;
        long delay = 1000;
        int attempt = 0;
        relinkAttempts = 0;
        try {
            while (!released && lastConnection != null && System.currentTimeMillis() < deadline) {
                attempt++;
                relinkAttempts = attempt;
                broadcastLink("retrying", attempt);
                if (relinkOnce()) {
                    logger.info("Link to the XMage server restored after " + attempt + " attempt(s)");
                    relinking = false;
                    broadcastLink("restored", attempt);
                    return;
                }
                Thread.sleep(delay);
                delay = Math.min(delay * 2, 15000);
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
        relinking = false;
        if (!released && lastConnection != null) {
            logger.warning("Could not restore the link to the XMage server");
            broadcastLink("failed", attempt);
            broadcastDisconnected();
        }
    }

    private synchronized boolean relinkOnce() {
        if (released) {
            return false;
        }
        if (connected) {
            return true;
        }
        Connection connection = lastConnection;
        if (connection == null) {
            return false;
        }
        expectDisconnect = true;
        try {
            try {
                session.connectStop(false, true);
            } catch (Exception ignored) {
            }
            session.setRestoreSessionId(lastSessionId);
            resetSessionState();
            boolean ok;
            try {
                ok = session.connectStart(connection);
            } catch (Exception ex) {
                logger.log(Level.FINE, "relink attempt failed", ex);
                ok = false;
            }
            connections.abandonLogin();
            connected = ok;
            if (ok) {
                Connection live = lastConnection;
                if (live != null) {
                    rememberLiveSession(live.getHost(), live.getUsername());
                }
                capabilities = ServerCapabilities.probe(session);
                lobby.publishSoon();
                lastLoginAt = System.currentTimeMillis();
                lastLoginWasRelink = true;
            }
            return ok;
        } finally {
            expectDisconnect = false;
        }
    }

    /**
     * How long a failed login waits for the detail message of its own attempt: the server's
     * anti-bruteforce paths send {@code SHOW_USERMESSAGE} a few seconds after refusing.
     */
    static final long LOGIN_DETAIL_WAIT_MS = 4500;

    /**
     * Detail of a failed login: whatever the mailbox captured since {@code attemptStartedAt}
     * (which MUST be sampled before {@code connectStart}, because a version refusal is delivered
     * synchronously from inside it), else the session's last error; a bare/empty result becomes
     * {@code FAILED}. Package-private so the window ordering is pinned by a test.
     */
    static String loginFailureDetail(ServerMessageMailbox mailbox, long attemptStartedAt, long timeoutMs, String lastError) {
        String detail = mailbox.await(attemptStartedAt, timeoutMs);
        if (detail == null) detail = ErrorClassifier.stripServerErrorPrefix(lastError);
        if (detail == null || detail.isEmpty() || detail.equalsIgnoreCase("No message")) detail = ProxyProtocol.ERR_FAILED;
        return detail;
    }

    @Override
    public void showMessage(String message) {
        serverMessages.capture(message);
        JsonObject ev = new JsonObject();
        ev.addProperty("type", "info");
        ev.addProperty("message", message);
        broadcastAuthorized(ev.toString());
    }

    @Override
    public void showError(String message) {
        serverMessages.capture(message);
        JsonObject ev = new JsonObject();
        ev.addProperty("type", "error");
        ev.addProperty("message", message);
        ev.addProperty("fatal", true);
        broadcastAuthorized(ev.toString());
    }

    /** Respuesta ok:false con el detalle real del servidor (y su errorCode clasificado). */
    @Override
    public void sendFailure(WebSocket conn, String action, String requestId, long start) {
        String detail = serverMessages.await(start, 1600);
        if (detail == null) detail = ErrorClassifier.stripServerErrorPrefix(session.getLastError());
        if (detail == null || detail.isEmpty() || detail.equalsIgnoreCase("No message")) detail = null;
        String code = detail != null ? ErrorClassifier.classifyErrorCode(detail) : ProxyProtocol.ERR_FAILED;
        gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, code, detail != null ? detail : ProxyProtocol.ERR_FAILED));
    }

    @Override
    public void startSims(JsonObject args, UUID roomId, UUID tableId) {
        simManager.startSims(args, roomId, tableId);
    }

    @Override
    public boolean simEnabled() {
        return config.isSimEnabled();
    }

    /** Aviso no fatal a la web (p.ej. un asiento SIM no pudo unirse). */
    private void broadcastError(String message) {
        JsonObject ev = new JsonObject();
        ev.addProperty("type", "error");
        ev.addProperty("message", message);
        ev.addProperty("fatal", false);
        broadcastAuthorized(ev.toString());
    }

    @Override
    public void onNewConnection() {
        // nothing to do: temp data is per-proxy, not per-connection
    }

    @Override
    public void onCallback(ClientCallback callback) {
        sequencer.offer(callback);
    }

    private void tryCaptureFromCallback(ClientCallback callback) {
        try {
            if (callback.getMethod() == ClientCallbackMethod.SHOW_USERMESSAGE) {
                String text = CallbackEvents.userMessageText(callback.getData());
                if (text != null) {
                    serverMessages.capture(ErrorClassifier.stripServerErrorPrefix(text));
                }
            }
        } catch (Exception ignored) {}
    }

    private void processCallback(ClientCallback callback) {
        try {
            callback.decompressData();
            tryCaptureFromCallback(callback);

            // Buffer MESSAGE callbacks that arrive before the handshake completes.
            // The server may send SHOW_USERMESSAGE (news/disclaimer) before connected()
            // is called; flushing them after connected guarantees correct event ordering.
            if (!connected && callback.getMethod().getType() == ClientCallbackType.MESSAGE) {
                synchronized (handshakeBuffer) {
                    handshakeBuffer.add(callback);
                }
                return;
            }

            // ignore outdated game updates on reconnect/bad network (same logic as original client)
            if (!callback.getMethod().getType().equals(ClientCallbackType.CLIENT_SIDE_EVENT)) {
                int lastAnyMessageId = highestMessageId;
                if (lastAnyMessageId > callback.getMessageId()) {
                    if (callback.getMethod().getType().mustIgnoreOnOutdated()) {
                        logger.info("event DROPPED as outdated: " + callback.getMethod() + " (msgId=" + callback.getMessageId()
                                + " < last=" + lastAnyMessageId + ")");
                        return;
                    }
                }
                if (!callback.getMethod().getType().canComeInAnyOrder()) {
                    if (callback.getMessageId() > highestMessageId) {
                        highestMessageId = callback.getMessageId();
                    }
                }
            }

            // session isolation: drop events of games this session never joined/watched.
            // After a user switch the server re-sends the previous user's still-running games
            // over the same channel; forwarding them floods the single-threaded callback queue
            // and starves real events of the new session (e.g. WATCHGAME arriving 60+ seconds late).
            ClientCallbackMethod m = callback.getMethod();
            draftPhase = nextDraftPhase(draftPhase, m);
            UUID callbackObjectId = callback.getObjectId();
            boolean gameEvent = callbackObjectId != null && CallbackEvents.isGameRelated(m);
            if (gameEvent) {
                if (CallbackEvents.opensGame(m)) {
                    games.markActive(callbackObjectId);
                }
                if (!games.owns(callbackObjectId)) {
                    logger.info("event IGNORED (game not active in this session): " + m
                            + " (msgId=" + callback.getMessageId() + ", obj=" + callbackObjectId + ")");
                    return;
                }
                games.touch();
                trackGame(m, callbackObjectId, callback.getData());
                if (CallbackEvents.endsGame(m)) {
                    games.markInactive(callbackObjectId);
                }
            }

            String eventJson = CallbackEvents.toEventJson(callback);
            // The replay cache keeps the frame UNTRIMMED (its LLM tab rebuilds the cumulative
            // history), so the bound is applied only to the LIVE frame the browser receives. This
            // is the single send site; a short conversation is returned byte-identical.
            String liveJson = LlmDebugBounds.boundLlmDebug(eventJson, m);
            Object data = callback.getData();
            if (logger.isLoggable(Level.FINE) || !CallbackEvents.isGameUpdate(m)) {
                logger.info("event >> " + m + " (msgId=" + callback.getMessageId()
                        + (callbackObjectId != null ? ", obj=" + callbackObjectId : "")
                        + ", data=" + (data == null ? "null" : data.getClass().getSimpleName()) + ")");
            }
            String supersedeKey = null;
            if (gameEvent) {
                if (m == ClientCallbackMethod.GAME_INIT || CallbackEvents.isGameUpdate(m)) {
                    replay.onState(callbackObjectId, eventJson, m == ClientCallbackMethod.GAME_INIT);
                } else if (CallbackEvents.isGamePrompt(m)) {
                    replay.onPrompt(callbackObjectId, m.name(), eventJson);
                } else if (CallbackEvents.endsGame(m)) {
                    replay.onGameEnded(callbackObjectId);
                }
                if (m == ClientCallbackMethod.GAME_UPDATE) {
                    // a plain state snapshot: only the latest one matters to a resuming client
                    supersedeKey = "state:" + callbackObjectId;
                }
            }
            trackReplay(m, callbackObjectId, data);
            // Client-key bridge: the fork-only LLM_PROMPT callback goes out as a
            // TYPED llm_prompt frame, never the generic event envelope. Compared by name so a
            // stock build (no such enum constant) stays compilable; the payload is read by
            // reflection. The REPLAY_*/game paths above are untouched.
            if (LlmPromptBridge.isLlmPrompt(m)) {
                String promptJson = LlmPromptBridge.frame(data);
                if (promptJson != null) {
                    connections.broadcastPrompt(promptJson);
                }
                return;
            }
            connections.broadcast(liveJson, supersedeKey);
        } catch (Throwable ex) {
            // Throwable, not Exception: this runs on callbackExecutor, a single thread, and an
            // Error (a StackOverflowError from the recursive serializer is the realistic one)
            // would kill it for good - ThreadPoolExecutor never replaces a dead thread, so the
            // session would go deaf with nothing at all in the log.
            logger.log(Level.SEVERE, "Error processing callback " + callback.getInfo(), ex);
            JsonObject ev = new JsonObject();
            ev.addProperty("type", "error");
            ev.addProperty("message", "Callback error: " + callback.getMethod() + " - " + ex);
            ev.addProperty("fatal", false);
            broadcastAuthorized(ev.toString());
        }
    }

    private void trackGame(ClientCallbackMethod m, UUID gameId, Object data) {
        if (m == ClientCallbackMethod.START_GAME || m == ClientCallbackMethod.WATCHGAME) {
            gameActivity.opened(gameId, activityUser, m == ClientCallbackMethod.WATCHGAME);
        }
        int turn = GameActivity.turnOf(data);
        if (turn > 0) {
            gameActivity.turn(gameId, turn);
        }
        GameView view = GameActivity.viewOf(data);
        if (view != null) {
            gameActivity.commanderDamage(gameId, view);
        }
        if (m == ClientCallbackMethod.END_GAME_INFO && data instanceof GameEndView) {
            GameEndView end = (GameEndView) data;
            gameActivity.ended(gameId, GameActivity.outcome(end.getClientPlayer() != null, end.hasWon(),
                    end.getGameInfo(), end.getAdditionalInfo()), end.getPlayers().size());
        }
    }

    /** Replay bookkeeping of the frames this session forwards (gate + local seek range check). */
    private void trackReplay(ClientCallbackMethod m, UUID gameId, Object data) {
        if (!CallbackEvents.isReplayEvent(m)) {
            return;
        }
        if (m == ClientCallbackMethod.REPLAY_INIT || m == ClientCallbackMethod.REPLAY_UPDATE) {
            replayTracker.frame(gameId, CallbackEvents.replayStateCount(data));
        } else if (m == ClientCallbackMethod.REPLAY_DONE) {
            // a boundary ("end of replay") keeps the session alive so the user can step back; the
            // other reasons ("stopped replay", a corrupt file) end it
            String result = data != null ? data.toString() : "";
            replayTracker.done("end of replay".equals(result));
        }
    }

    private void trackGameCommand(String action, JsonObject args) {
        UUID gameId = JsonArgs.uuid(args, "gameId", null);
        if (gameId == null) {
            return;
        }
        if ("quitMatch".equals(action) || "stopWatching".equals(action)) {
            gameActivity.left(gameId);
        } else if ("sendPlayerAction".equals(action) && "CONCEDE".equals(JsonArgs.str(args, "action", ""))) {
            gameActivity.conceded(gameId);
        }
    }

    /** Reenvía a una conexión recién adjuntada el último estado y prompt pendiente de esa partida. */
    @Override
    public void replayGameState(WebSocket conn, UUID gameId) {
        for (String json : replay.replay(gameId)) {
            gateway.send(conn, json);
        }
    }

    // ============================ lobby polling ============================

    private void publishLobby() {
        if (!connected) {
            return;
        }
        lobby.publish(session, games);
    }

    // ============================ command handling ============================

    private void handleCommand(WebSocket conn, String message) {
        String requestId = "";
        String action = "";
        JsonObject args = new JsonObject();
        JsonObject cmd;
        try {
            cmd = JsonParser.parseString(message).getAsJsonObject();
        } catch (RuntimeException ex) {
            gateway.send(conn, ProxyProtocol.resultJson("", requestId, false, ProxyProtocol.ERR_BAD_JSON, "Bad JSON: " + ex.getMessage()));
            return;
        }
        if (cmd.has("requestId")) {
            JsonElement rid = cmd.get("requestId");
            if (rid.isJsonPrimitive()) {
                requestId = rid.getAsString();
            }
        }
        if (cmd.has("action") && !cmd.get("action").isJsonPrimitive()) {
            gateway.send(conn, ProxyProtocol.resultJson("", requestId, false, ProxyProtocol.ERR_BAD_JSON, "Bad JSON: action must be a string"));
            return;
        }
        action = cmd.has("action") ? cmd.get("action").getAsString() : "";
        if (cmd.has("args") && cmd.get("args").isJsonObject()) {
            args = cmd.get("args").getAsJsonObject();
        }

        // auth por conexión: connect/ping son públicos; el resto exige sesión autorizada
        boolean isPublic = "connect".equals(action) || "ping".equals(action);
        if (!isPublic && !connections.contains(conn)) {
            gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, ProxyProtocol.ERR_NOT_AUTHORIZED, "not connected: send connect first"));
            return;
        }

        if (!"connect".equals(action) && activityUser != null) {
            Activity.action(activityUser, gateway.ipOf(conn), action, args);
            trackGameCommand(action, args);
        }

        // gameId obligatorio para todas las acciones de partida
        if (requiresGameId(action) && JsonArgs.uuid(args, "gameId", null) == null) {
            gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, ProxyProtocol.ERR_GAME_ID_REQUIRED, "gameId is required"));
            return;
        }

        try {
            switch (action) {
                case "connect": {
                    String host = JsonArgs.str(args, "host", config.getServerHost());
                    int port = JsonArgs.getInt(args, "port", config.getServerPort());
                    // Deployment pin: Gateway.handleConnect pins its OWN locals
                    // for the account key and the attach match, but hands this branch the RAW frame.
                    // Re-applying the pin here is what makes the pin cover the DIAL too — without it
                    // a client could send a different target and this client would dial it, defeating
                    // --pinnedXmageTarget (and --hideServerTarget would hide a field the client
                    // controls). Unpinned: dialTarget returns the client's values unchanged.
                    DeploymentConfig.Target dial = dialTarget(host, port);
                    host = dial.host;
                    port = dial.port;
                    String username = JsonArgs.str(args, "username", config.getUsername());
                    String password = JsonArgs.str(args, "password", config.getPassword());
                    String flagName = JsonArgs.str(args, "flagName", "world.png");
                    int avatarId = JsonArgs.getInt(args, "avatarId", 51);
                    String browserId = JsonArgs.str(args, "browserId", "");
                    connect(conn, requestId, host, port, username, password, flagName, avatarId,
                            resumeStream(args), resumeSeq(args), browserId);
                    break;
                }
                case "disconnect": {
                    cancelGraceTimer();
                    simManager.stopSims();
                    Connection logged = lastConnection;
                    lastConnection = null;
                    if (logged != null) {
                        RestoreIds.clear(logged.getHost(), logged.getUsername());
                    }
                    stopSession(false);
                    connected = false;
                    gameActivity.closeAll("disconnect");
                    Activity.sessionEnd(activityUser, "disconnect");
                    if (accountKey != null) {
                        gateway.unregisterSession(accountKey, this);
                        accountKey = null;
                    }
                    connections.deauthorize(null);
                    gateway.send(conn, ProxyProtocol.resultJson(action, requestId, true, null, null));
                    break;
                }
                case "ping": {
                    gateway.send(conn, ProxyProtocol.resultJson(action, requestId, true, null, "pong"));
                    break;
                }
                case "report_issue": {
                    handleReport(conn, requestId, args);
                    break;
                }
                default: {
                    boolean handled = InfoCommands.handle(action, conn, requestId, args, this)
                            || TableCommands.handle(action, conn, requestId, args, this)
                            || TournamentCommands.handle(action, conn, requestId, args, this)
                            || GameCommands.handle(action, conn, requestId, args, this)
                            || OnlineDeckCommands.handle(action, conn, requestId, args, this)
                            || LlmModelCommands.handle(action, conn, requestId, args, this)
                            || LlmBridgeCommands.handle(action, conn, requestId, args, this)
                            || ReplayFiles.handle(action, conn, requestId, args, this)
                            || P1DeckCommands.handle(action, conn, requestId, args, this);
                    if (!handled) {
                        gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, ProxyProtocol.ERR_UNKNOWN_ACTION, "Unknown action: " + action));
                    }
                    break;
                }
            }
        } catch (IllegalArgumentException ex) {
            String detail = ErrorClassifier.stripServerErrorPrefix(ex.getMessage());
            String code = ErrorClassifier.classifyErrorCode(detail != null ? detail : ex.getMessage());
            if (ProxyProtocol.ERR_FAILED.equals(code) && detail != null && !detail.toLowerCase(Locale.ROOT).contains("invalid argument")) {
                detail = "Invalid argument: " + detail;
            }
            gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, code, detail != null ? detail : "Invalid argument: " + ex.getMessage()));
        } catch (Throwable ex) {
            // Throwable, not Exception: this runs on commandExecutor, a single thread, and an
            // Error would kill it for good with no log line - ThreadPoolExecutor never replaces
            // a dead thread, so the session would stop answering any action at all.
            logger.log(Level.SEVERE, "Command failed: " + action, ex);
            String raw = ex.getMessage() != null ? ex.getMessage() : ex.toString();
            String detail = ErrorClassifier.stripServerErrorPrefix(raw);
            if (detail != null && detail.startsWith("Command failed: ")) detail = detail.substring("Command failed: ".length());
            // si la excepción ya trae "Card not found - ...", no prefijar para no enterrar el pattern
            String payload = detail != null && !detail.isEmpty() ? detail : raw;
            // para errores de cubierta, intentar pescar también el callback que el servidor ya encoló
            String polled = serverMessages.await(System.currentTimeMillis() - 2000, 900);
            if (polled != null && polled.length() > payload.length()) payload = polled;
            String code = ErrorClassifier.classifyErrorCode(payload);
            String msg = payload;
            if (ProxyProtocol.ERR_FAILED.equals(code) && !payload.toLowerCase(Locale.ROOT).startsWith("command failed")) {
                msg = "Command failed: " + payload;
            }
            gateway.send(conn, ProxyProtocol.resultJson(action, requestId, false, code, msg));
        }
    }

    /**
     * A player-submitted report: the only channel from a client to the host that is not about
     * playing. Capped and rate limited, because any logged-in player can reach it and an
     * unbounded one is a spam relay. A report that cannot be stored still answers ok - the
     * alternative is that telling us about a problem costs the player an error message - except
     * when the payload is oversized, which is a client bug and has to stay visible.
     */
    private void handleReport(WebSocket conn, String requestId, JsonObject args) throws IOException {
        String kind = JsonArgs.str(args, "kind", "feedback");
        if (!"bug".equals(kind) && !"feedback".equals(kind)) {
            kind = "feedback";
        }
        String text = JsonArgs.str(args, "text", "");
        if (text.length() > ReportSink.MAX_TEXT_CHARS) {
            text = text.substring(0, ReportSink.MAX_TEXT_CHARS);
        }
        String fingerprint = ReportSink.excerpt(JsonArgs.str(args, "fingerprint", ""), 80);
        JsonElement bundle = args.get("bundle");
        // The whole command goes to the file, not just the bundle: the errors and the viewport sit
        // next to it on the wire, and they are the half a maintainer reads first.
        String payload = args.toString();
        String ip = gateway.ipOf(conn);

        ReportSink.Quota quota = gateway.reportQuotas().of(accountKey != null ? accountKey : "ip:" + ip);
        ReportSink.Result result = ReportSink.store(config, quota, System.currentTimeMillis(),
                activityUser, ip, kind, text, fingerprint, payload);

        StringBuilder detail = new StringBuilder();
        if (result.stored) {
            detail.append("ref=").append(result.id).append(' ');
        } else {
            detail.append("refused=").append(result.reason).append(' ');
        }
        detail.append("kind=").append(kind).append(" bytes=").append(result.bytes);
        String turn = bundleField(bundle, "game", "turn");
        String step = bundleField(bundle, "game", "step");
        if (!turn.isEmpty() || !step.isEmpty()) {
            detail.append(" turn=").append(turn).append(" step=").append(step);
        }
        if (!fingerprint.isEmpty()) {
            detail.append(" fp=\"").append(fingerprint).append('"');
        }
        String excerpt = ReportSink.excerpt(text, ReportSink.EXCERPT_CHARS);
        if (!excerpt.isEmpty()) {
            detail.append(" text=\"").append(excerpt).append('"');
        }
        if (result.stored) {
            detail.append(" file=").append(result.path);
        }
        Activity.report(activityUser, ip, detail.toString());

        if ("too-large".equals(result.reason)) {
            gateway.send(conn, ProxyProtocol.resultJson("report_issue", requestId, false,
                    ProxyProtocol.ERR_INVALID_ARGUMENT,
                    "report too large (" + result.bytes + " bytes, limit " + config.getReportMaxFileBytes() + ")"));
            return;
        }
        JsonObject data = new JsonObject();
        data.addProperty("stored", result.stored);
        if (result.id != null) {
            data.addProperty("id", result.id);
        }
        if (result.reason != null) {
            data.addProperty("reason", result.reason);
        }
        gateway.send(conn, ProxyProtocol.resultJson("report_issue", requestId, true, null, data));
    }

    /** A scalar field of the submitted bundle, for the journal line. Never throws on shapes. */
    private static String bundleField(JsonElement bundle, String object, String field) {
        if (bundle == null || !bundle.isJsonObject()) {
            return "";
        }
        JsonElement holder = bundle.getAsJsonObject().get(object);
        if (holder == null || !holder.isJsonObject()) {
            return "";
        }
        JsonElement value = holder.getAsJsonObject().get(field);
        return value == null || !value.isJsonPrimitive() ? "" : value.getAsString();
    }

    static boolean requiresGameId(String action) {
        switch (action) {
            case "sendPlayerAction":
            case "sendPlayerUUID":
            case "sendPlayerBoolean":
            case "sendPlayerInteger":
            case "sendPlayerString":
            case "sendPlayerManaType":
            case "watchGame":
            case "stopWatching":
            case "joinGame":
            case "quitMatch":
            case "replayGame":
            case "startReplay":
            case "stopReplay":
            case "replayNext":
            case "replayPrevious":
            case "replaySkipForward":
            case "replaySeek":
                return true;
            default:
                return false;
        }
    }

    static String resumeStream(JsonObject args) {
        JsonObject resume = args.has("resume") && args.get("resume").isJsonObject() ? args.getAsJsonObject("resume") : null;
        return resume == null ? null : JsonArgs.str(resume, "streamId", null);
    }

    static long resumeSeq(JsonObject args) {
        JsonObject resume = args.has("resume") && args.get("resume").isJsonObject() ? args.getAsJsonObject("resume") : null;
        if (resume == null || !resume.has("seq") || !resume.get("seq").isJsonPrimitive()) {
            return -1;
        }
        try {
            return resume.get("seq").getAsLong();
        } catch (NumberFormatException ex) {
            return -1;
        }
    }

    private synchronized void connect(WebSocket conn, String requestId, String host, int port, String username, String password,
                                      String flagName, int avatarId, String resumeStreamId, long resumeSeq, String browserId) {
        loggingIn = true;
        try {
            connectSession(conn, requestId, host, port, username, password, flagName, avatarId, resumeStreamId, resumeSeq, browserId);
        } finally {
            loggingIn = false;
        }
    }

    private void connectSession(WebSocket conn, String requestId, String host, int port, String username, String password,
                                String flagName, int avatarId, String resumeStreamId, long resumeSeq, String browserId) {
        // mage.remote.Connection.getURI() replaces "localhost" with the first non-loopback
        // IP it finds while enumerating interfaces (Connection.getLocalAddress). With
        // bridge/tunnel interfaces of active VMs (e.g. 192.168.97.0) that builds an
        // unreachable bisocket locator and the login dies in "client lease". The literal
        // 127.0.0.1 is used as-is and is always correct on the proxy host.
        // (The same normalization runs in Gateway.handleConnect so the session key
        // matches the accountKey registered here.)
        host = normalizeHost(host);
        cancelGraceTimer();
        // idempotent connect: same user + same server already connected (e.g. several browser
        // tabs re-login after a proxy restart). Restarting the session here would kill the
        // server session and start a reconnect loop (test mode kicks duplicate users on the
        // same host), leaving the WebSocket registry empty and broadcasts at 0 connections.
        if ((connected || relinking) && isSameSession(host, port, username)) {
            if (!sameAccountPassword(password)) {
                logger.info("connect: refused a second window of " + username + " at " + host + ":" + port + " with another password");
                Activity.login(username, gateway.ipOf(conn), host, port, false, "wrong password", false);
                gateway.send(conn, ProxyProtocol.resultJson("connect", requestId, false, ProxyProtocol.ERR_PASSWORD, "wrong password"));
                return;
            }
            logger.info("connect: already connected as " + username + " at " + host + ":" + port + " — no session restart");
            attach(conn, requestId, resumeStreamId, resumeSeq);
            return;
        }
        if (conn != null) {
            connections.deauthorize(conn);
        }
        if (connected) {
            // replace the old session instead of rejecting the new client (refresh/reconnect case)
            logger.info("connect: already connected, disconnecting old session first");
            if (accountKey != null) {
                gateway.unregisterSession(accountKey, this);
                accountKey = null;
            }
            simManager.stopSims();
            connections.deauthorize(null);
            stopSession(false);
            connected = false;
            lastConnection = null;
            try {
                Thread.sleep(500);
            } catch (InterruptedException ignored) {
            }
        }
        Connection connection = new Connection();
        connection.setHost(host);
        connection.setPort(port);
        connection.setUsername(username);
        connection.setPassword(password);
        connection.setUserIdStr(userIdStr(browserId));
        String cleanFlag = flagName == null || flagName.isEmpty() ? "world.png" : flagName;
        if (!cleanFlag.endsWith(".png")) {
            cleanFlag = cleanFlag + ".png";
        }
        int avatar = avatarId > 0 ? avatarId : 51;
        UserData userData = UserData.getDefaultUserDataView();
        userData.setFlagName(cleanFlag);
        userData.setAvatarId(avatar);
        // Paridad con el desktop (PreferencesDialog KEY_GAME_ALLOW_REQUEST_SHOW_HAND_CARDS = "true"):
        // sin esto el servidor rechaza de oficio cualquier REQUEST_PERMISSION_TO_SEE_HAND_CARDS.
        userData.setAllowRequestShowHandCards(true);
        connection.setUserData(userData);
        connection.setProxyType(Connection.ProxyType.NONE);

        simManager.setServer(host, port);

        // a fresh ProxyClient (the previous one was disposed after a failed login, or the proxy
        // restarted) has no lastSessionId of its own, so the id the account last used is read
        // from the cross-client store: without it every retry is refused with "already
        // connected" until the server expires the old session, and the same account in another
        // tab cannot take over after an IP change
        session.setRestoreSessionId(restoreIdFor(host, port, username));
        resetSessionState();
        // The refusal detail of a login can arrive DURING connectStart: SessionImpl's
        // MageVersionException catch calls client.showMessage() from inside it, and that is the
        // only carrier of a version refusal (the server's connectUser throws instead of sending a
        // SHOW_USERMESSAGE, so nothing arrives afterwards). The mailbox window must therefore open
        // BEFORE the attempt — the same way every other command path samples its `start` before
        // the RPC. Sampling it after connectStart returned put the message microseconds outside
        // the window, the wait timed out with the mailbox empty and the login answered a bare
        // FAILED (observed on 2 of 9 attempts on 2026-10-15, 10 of 10 at HEAD).
        long attemptStartedAt = System.currentTimeMillis();
        boolean ok;
        expectDisconnect = true;
        try {
            ok = session.connectStart(connection);
        } finally {
            expectDisconnect = false;
        }
        if (ok) {
            sessionPort = port;
            passwordHash = passwordDigest(password);
        }
        connected = ok;
        logger.info("connectStart=" + ok + " lastError='" + session.getLastError() + "'");
        if (ok) {
            // a dead lobby timer (e.g. an uncatchable error during a server restart) must be
            // healed on reconnect, or the lobby UI would never receive table broadcasts again
            lobbyTimer.shutdownNow();
            lobbyTimer = Executors.newSingleThreadScheduledExecutor();
            lobbyTimer.scheduleWithFixedDelay(this::publishLobby, 0, 2, TimeUnit.SECONDS);
            accountKey = sessionKey(host, port, username);
            if (!service) {
                gateway.registerSession(accountKey, this);
            }
            if (activityUser != null && !activityUser.equals(username)) {
                gameActivity.closeAll("user_switch");
            }
            activityUser = username;
            lastConnection = connection;
            rememberLiveSession(host, username);
            // C1: probe once per successful login, before the connect result goes out — the
            // ServerState was fetched during the handshake, so this never blocks. The login
            // and every attach then ship it as data.capabilities.
            capabilities = ServerCapabilities.probe(session);
            lobby.publishSoon();
            lastLoginAt = System.currentTimeMillis();
            lastLoginWasRelink = false;
            Activity.login(username, gateway.ipOf(conn), host, port, true, null, false);
            connections.finishLogin(conn, ProxyProtocol.resultJson("connect", requestId, true, null, connections.connectData(false, false)));
            simManager.setOwner(host + "|" + username);
            if (!service) {
                simManager.restoreSims();
            }
        } else {
            connections.abandonLogin();
            String detail = loginFailureDetail(serverMessages, attemptStartedAt,
                    LOGIN_DETAIL_WAIT_MS, session.getLastError());
            Activity.login(username, gateway.ipOf(conn), host, port, false, detail, false);
            gateway.send(conn, ProxyProtocol.resultJson("connect", requestId, false, ErrorClassifier.classifyLoginFailure(detail), detail));
            if (lastConnection == null && !service) {
                // never logged in: stop holding the account's slot for concurrent logins, and
                // stop holding five non-daemon threads and their timers for a client that can
                // never reach a session. A retry arrives on a new WebSocket, so this client
                // has no further use (onClientMessage answers anything else with "retry").
                gateway.unregisterSession(sessionKey(host, port, username), this);
                dispose();
            }
        }
    }

    public boolean isRelinking() {
        return relinking;
    }

    /**
     * Marks this client as the proxy's own statistics session (see {@link StatsService}): it is
     * never registered under an account key, so no WebSocket login can attach to it, and a failed
     * login keeps the client for the supervisor's next attempt instead of releasing it.
     */
    void markService() {
        service = true;
    }

    /** Logs the statistics session in anonymously, with no WebSocket to answer. */
    synchronized void connectService(String host, int port, String username) {
        connect(null, "", host, port, username, "", "world.png", 51, null, 0L, "");
    }

    /** Logs the statistics session out on the proxy's own initiative (proxy shutdown). */
    synchronized void stopService() {
        cancelGraceTimer();
        Connection logged = lastConnection;
        lastConnection = null;
        if (logged != null) {
            RestoreIds.clear(logged.getHost(), logged.getUsername());
        }
        stopSession(false);
        connected = false;
        Activity.sessionEnd(activityUser, "stats_service_stopped");
        dispose();
    }

    /**
     * Attaches an authenticated connection to this live session (same account, another window or
     * a reload). Runs on the WebSocket selector thread, so it must not take this client's monitor.
     * A connection that names this session's stream and the last frame it processed gets every
     * frame it missed, in order ({@code resumed: true}); otherwise it rejoins its game and gets
     * the latest state and prompt. Done under the broadcast lock, so no frame is lost or doubled
     * between the replay and the live stream.
     */
    public void attach(WebSocket conn, String requestId, String resumeStreamId, long resumeSeq) {
        connections.attach(conn, requestId, resumeStreamId, resumeSeq);
        lobby.publishSoon();
    }

    public boolean isSameSession(String host, int port, String username) {
        try {
            return session.getUserName() != null
                    && session.getUserName().equalsIgnoreCase(username)
                    && session.getServerHost().equalsIgnoreCase(host)
                    && sessionPort == port;
        } catch (Exception ex) {
            return false;
        }
    }

    boolean hasPassword() {
        return passwordHash != null;
    }

    boolean sameAccountPassword(String password) {
        byte[] expected = passwordHash;
        return expected != null && MessageDigest.isEqual(expected, passwordDigest(password));
    }

    private byte[] passwordDigest(String password) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(passwordSalt);
            digest.update(password.getBytes(StandardCharsets.UTF_8));
            return digest.digest();
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException(ex);
        }
    }

    /**
     * Restore id to present on a login: this client's live session id when it is the same
     * account, otherwise the id that account last used through this proxy, so a retry or a
     * reload can take over a session the server still holds (see {@link RestoreIds}).
     */
    String restoreIdFor(String host, int port, String username) {
        Connection previous = lastConnection;
        boolean sameAccount = previous != null && previous.getHost().equalsIgnoreCase(host)
                && previous.getPort() == port && previous.getUsername().equalsIgnoreCase(username);
        if (sameAccount && lastSessionId != null && !lastSessionId.isEmpty()) {
            return lastSessionId;
        }
        return RestoreIds.get(host, username);
    }

    /** The session id just established is the account's restore ticket across clients (see {@link RestoreIds}). */
    void rememberLiveSession(String host, String username) {
        lastSessionId = session.getSessionId();
        RestoreIds.put(host, username, lastSessionId);
    }
}
