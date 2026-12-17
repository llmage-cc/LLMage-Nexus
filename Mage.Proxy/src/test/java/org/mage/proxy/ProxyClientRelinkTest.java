package org.mage.proxy;

import com.google.gson.JsonObject;
import mage.remote.Connection;
import org.java_websocket.WebSocket;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.util.List;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The session lifecycle around a lost link: a probe that says nothing must not be read as a miss,
 * three definite misses are needed before a relink, a disconnect notification is verified before it
 * ends a session, and a session another login took over is retried instead of dropped for good.
 */
class ProxyClientRelinkTest {

    static final class ProbedClient extends ProxyClient {
        volatile SessionProbe.Answer answer;
        volatile int probes = 0;

        ProbedClient(Gateway gateway, SessionProbe.Answer answer) {
            super(gateway.getConfig(), gateway);
            this.answer = answer;
        }

        @Override
        SessionProbe.Answer probeAnswer(long timeoutMs) {
            probes++;
            return answer;
        }
    }

    private ProxyClientStreamTest.RecordingGateway gateway = new ProxyClientStreamTest.RecordingGateway();
    private ProbedClient client;

    @AfterEach
    void stop() {
        if (client != null) {
            client.shutdown();
        }
    }

    private static WebSocket conn() {
        return (WebSocket) Proxy.newProxyInstance(WebSocket.class.getClassLoader(), new Class<?>[]{WebSocket.class},
                (proxy, method, args) -> {
                    if (method.getName().equals("equals")) {
                        return proxy == args[0];
                    }
                    if (method.getName().equals("hashCode")) {
                        return System.identityHashCode(proxy);
                    }
                    return method.getReturnType() == boolean.class ? Boolean.TRUE : null;
                });
    }

    /** A logged-in client whose link probe answers {@code answer}. */
    private WebSocket loggedIn(SessionProbe.Answer answer) throws Exception {
        client = new ProbedClient(gateway, answer);
        connected();
        return page();
    }

    /**
     * A logged-in client whose relink logins run against {@code session} (so they fail at once),
     * with the shortest relink window the config allows.
     */
    private WebSocket loggedInFailingRelinks(ProxyClientLifecycleTest.GatedSession session) throws Exception {
        gateway = new ProxyClientStreamTest.RecordingGateway(
                Config.parse(new String[]{"--wsPort", "0", "--simRoster", "none", "--relinkSecs", "1"}));
        assertEquals(1, gateway.getConfig().getRelinkSecs(), "the test needs the shortest relink window");
        client = new ProbedClient(gateway, SessionProbe.Answer.NO_ANSWER);
        set("session", session);
        connected();
        return page();
    }

    private void connected() throws Exception {
        set("connected", true);
        Connection c = new Connection();
        c.setHost("127.0.0.1");
        c.setPort(17171);
        c.setUsername("relink-test");
        set("lastConnection", c);
    }

    private WebSocket page() {
        WebSocket page = conn();
        client.attach(page, "1", null, -1);
        return page;
    }

    private void set(String field, Object value) throws Exception {
        Field f = ProxyClient.class.getDeclaredField(field);
        f.setAccessible(true);
        f.set(client, value);
    }

    /** Inside the superseded window: this client logged in again a moment ago. */
    private void justRelinked() throws Exception {
        set("lastLoginWasRelink", true);
        set("lastLoginAt", System.currentTimeMillis());
    }

    private List<String> linkStates(WebSocket page, int expected) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 5000;
        List<String> states;
        do {
            states = states(page);
            if (states.size() >= expected) {
                return states;
            }
            Thread.sleep(10);
        } while (System.currentTimeMillis() < deadline);
        return states;
    }

    private List<String> states(WebSocket page) {
        return gateway.to(page).stream()
                .filter(f -> "serverLink".equals(f.get("type").getAsString()))
                .map(f -> f.get("state").getAsString())
                .collect(Collectors.toList());
    }

    /** The first {@code serverLink} frame of that state, or null when it never came. */
    private JsonObject awaitLinkState(WebSocket page, String state, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        do {
            for (JsonObject f : gateway.to(page)) {
                if ("serverLink".equals(f.get("type").getAsString()) && state.equals(f.get("state").getAsString())) {
                    return f;
                }
            }
            Thread.sleep(5);
        } while (System.currentTimeMillis() < deadline);
        return null;
    }

    private boolean sawDisconnected(WebSocket page) {
        return gateway.to(page).stream().anyMatch((JsonObject f) -> "disconnected".equals(f.get("type").getAsString()));
    }

    private int misses() {
        return client.diagnostics().get("failedKeepAlives").getAsInt();
    }

    private static void awaitNotRelinking(ProxyClient client) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 5000;
        while (client.isRelinking() && System.currentTimeMillis() < deadline) {
            Thread.sleep(5);
        }
        assertFalse(client.isRelinking(), "the link handling finished");
    }

    @Test
    void aFalseAlarmKeepsTheHealthySession() throws Exception {
        WebSocket page = loggedIn(SessionProbe.Answer.ANSWERS);
        client.disconnected(true, true);
        assertEquals(java.util.Arrays.asList("lost", "restored"), linkStates(page, 2));
        assertTrue(client.isConnected(), "the session was kept");
        assertFalse(client.isRelinking());
        assertFalse(sawDisconnected(page));
    }

    @Test
    void aSessionTheServerNoLongerAnswersIsLoggedInAgain() throws Exception {
        WebSocket page = loggedIn(SessionProbe.Answer.NO_ANSWER);
        client.disconnected(true, true);
        List<String> states = linkStates(page, 2);
        assertEquals("lost", states.get(0));
        assertEquals("retrying", states.get(1));
        assertTrue(client.isRelinking());
    }

    /**
     * Counter policy pinned: three DEFINITE misses are needed, and two keep the session (no
     * {@code serverLink} frame at all, so the browser never sees a banner for a link that is fine).
     */
    @Test
    void threeDefiniteMissesAreRequiredAndTwoKeepTheSession() throws Exception {
        WebSocket page = loggedIn(SessionProbe.Answer.NO_ANSWER);
        client.pingServer();
        assertEquals(1, misses());
        client.pingServer();
        assertEquals(2, misses());
        assertTrue(client.isConnected(), "two missed pings are tolerated");
        assertEquals(0, states(page).size(), "two misses emit no serverLink frame");

        client.pingServer();
        assertEquals("lost", linkStates(page, 1).get(0), "the third definite miss relinks");
    }

    /**
     * Counter policy pinned: an UNKNOWN probe (a previous ping of this session still waiting on the
     * server, or an unaskable one) neither counts as a miss nor resets the count - it skips the
     * tick, so a stuck cancelled RPC can no longer produce two "consecutive" misses seconds apart.
     */
    @Test
    void anUnknownProbeNeitherCountsAsAMissNorResetsTheMisses() throws Exception {
        WebSocket page = loggedIn(SessionProbe.Answer.NO_ANSWER);
        client.pingServer();
        assertEquals(1, misses());

        client.answer = SessionProbe.Answer.UNKNOWN;
        client.pingServer();
        assertEquals(1, misses(), "unknown does not count as a miss");

        client.answer = SessionProbe.Answer.NO_ANSWER;
        client.pingServer();
        assertEquals(2, misses(), "and it did not reset the count either");

        client.answer = SessionProbe.Answer.UNKNOWN;
        client.pingServer();
        assertEquals(2, misses());
        assertTrue(client.isConnected());
        assertEquals(0, states(page).size(), "no relink from unknown probes");

        client.answer = SessionProbe.Answer.NO_ANSWER;
        client.pingServer();
        assertEquals("lost", linkStates(page, 1).get(0), "the third definite miss still relinks");
        assertTrue(client.probes >= 4, "the ticks above really asked the probe");
    }

    /**
     * The 2026-11-14 incident: a stale disconnect notification arrived for a session that was still
     * answering (LLM prompts kept arriving on it) and the superseded guard ended it. Only a session
     * that does not answer may be treated as superseded.
     */
    @Test
    void aStaleDisconnectOfASupersededSessionThatStillAnswersIsIgnored() throws Exception {
        WebSocket page = loggedIn(SessionProbe.Answer.ANSWERS);
        justRelinked();

        client.disconnected(true, true);
        awaitNotRelinking(client);

        assertEquals(1, client.probes, "the session itself was asked before anything was ended");
        assertTrue(client.isConnected(), "a session that answers is still the session");
        assertEquals(0, states(page).size(), "no serverLink frame for a stale notification");
        assertFalse(sawDisconnected(page), "no disconnected frame for a stale notification");
    }

    /**
     * A session another login really took over (it does not answer) is not given up on the first
     * notification: the retries run on the injected short schedule inside the (shortened) relink
     * window, and only after the whole schedule is spent are {@code failed(superseded)} and
     * {@code disconnected} sent - the frames of today, with no new wire state.
     */
    @Test
    void aGenuineSupersededSessionRetriesBeforeReportingFailed() throws Exception {
        ProxyClientLifecycleTest.GatedSession session = new ProxyClientLifecycleTest.GatedSession(false);
        session.gate.countDown();
        WebSocket page = loggedInFailingRelinks(session);
        client.supersededRetryDelaysMs = new long[]{200, 300};
        justRelinked();

        long started = System.nanoTime();
        client.disconnected(true, true);
        JsonObject failed = awaitLinkState(page, "failed", 5000);
        long elapsedMs = (System.nanoTime() - started) / 1_000_000L;

        assertNotNull(failed, "the superseded session ends with the failed frame it always sent");
        assertEquals(2, session.starts.get(), "both scheduled retries logged in before giving up");
        assertEquals(java.util.Arrays.asList("retrying", "retrying", "failed"), states(page),
                "the retries come before the failure, and no lost frame is added");
        assertEquals("superseded", failed.get("reason").getAsString());
        assertTrue(sawDisconnected(page), "the browser is told after the retries");
        assertTrue(elapsedMs >= 480, "the whole injected retry schedule was spent first (" + elapsedMs + " ms)");
        assertTrue(elapsedMs < 4500, "and the retries stayed inside the shortened relink window (" + elapsedMs + " ms)");
        assertFalse(client.isConnected());
        assertFalse(client.isRelinking());
    }

    /** The relink window is the bound: a retry that cannot finish inside it is not attempted. */
    @Test
    void aSupersededRetryThatCannotFitTheWindowIsNotAttempted() throws Exception {
        ProxyClientLifecycleTest.GatedSession session = new ProxyClientLifecycleTest.GatedSession(false);
        session.gate.countDown();
        WebSocket page = loggedInFailingRelinks(session);
        client.supersededRetryDelaysMs = new long[]{5000};
        justRelinked();

        client.disconnected(true, true);
        JsonObject failed = awaitLinkState(page, "failed", 3000);
        awaitNotRelinking(client);

        assertNotNull(failed, "the window is over before the retry could start: report at once");
        assertEquals("superseded", failed.get("reason").getAsString());
        assertEquals(0, session.starts.get(), "no login outside the relink window");
        assertFalse(states(page).contains("retrying"), "no retry was attempted");
        assertFalse(client.isConnected());
    }
}
