package org.mage.proxy;

import com.google.gson.JsonObject;
import mage.interfaces.LLMPromptPayload;
import mage.interfaces.callback.ClientCallback;
import mage.interfaces.callback.ClientCallbackMethod;
import org.java_websocket.WebSocket;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * A client-key prompt broadcast while no socket is authorized must reach the connection that
 * attaches next, or the engine waits out its timeout on a request nobody can see.
 */
class PendingPromptReplayTest {

    static final UUID GAME = UUID.fromString("00000000-0000-0000-0000-0000000000aa");
    static final UUID SEAT = UUID.fromString("00000000-0000-0000-0000-0000000000bb");
    static final UUID RID = UUID.fromString("00000000-0000-0000-0000-0000000000cc");
    static final UUID RID2 = UUID.fromString("00000000-0000-0000-0000-0000000000dd");

    static final class RecordingGateway extends Gateway {
        final List<ProxyClientStreamTest.Sent> sent = new ArrayList<>();

        RecordingGateway() {
            super(Config.parse(new String[]{"--wsPort", "0", "--simRoster", "none"}));
        }

        @Override
        public synchronized void send(WebSocket conn, String json) {
            sent.add(new ProxyClientStreamTest.Sent(conn, json));
        }

        synchronized List<JsonObject> to(WebSocket conn) {
            return sent.stream().filter(s -> s.conn == conn).map(s -> s.frame).collect(Collectors.toList());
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

    private static String prompt(UUID requestId) {
        return "{\"type\":\"llm_prompt\",\"requestId\":\"" + requestId + "\",\"seatId\":\"" + SEAT
                + "\",\"gameId\":\"" + GAME + "\",\"playerName\":\"P\",\"stream\":false}";
    }

    private static List<JsonObject> prompts(RecordingGateway gateway, WebSocket conn) {
        return gateway.to(conn).stream()
                .filter(f -> "llm_prompt".equals(f.get("type").getAsString()))
                .collect(Collectors.toList());
    }

    private static JsonObject connectData(RecordingGateway gateway, WebSocket conn) {
        return gateway.to(conn).stream()
                .filter(f -> "result".equals(f.get("type").getAsString()))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no connect result"))
                .getAsJsonObject("data");
    }

    private static AuthorizedConnections connections(RecordingGateway gateway) {
        return new AuthorizedConnections(gateway, ServerCapabilities::none);
    }

    // ── the store ──

    @Test
    void aSecondPromptReplacesTheFirst() {
        PendingPrompts pending = new PendingPrompts();
        pending.remember("{\"seq\":1,\"type\":\"llm_prompt\",\"requestId\":\"" + RID + "\"}");
        pending.remember("{\"seq\":2,\"type\":\"llm_prompt\",\"requestId\":\"" + RID2 + "\"}");
        assertEquals(RID2.toString(), PendingPrompts.requestIdOf(pending.frame()));
    }

    @Test
    void onlyTheAnsweredRequestClearsTheStoredPrompt() {
        PendingPrompts pending = new PendingPrompts();
        pending.remember(prompt(RID));
        pending.clear(RID2);
        assertNotNull(pending.frame(), "an answer to another request leaves this one pending");
        pending.clear(RID);
        assertNull(pending.frame(), "the answered request is no longer pending");
    }

    @Test
    void aFrameWithoutARequestIdIsNotKept() {
        PendingPrompts pending = new PendingPrompts();
        pending.remember("{\"type\":\"llm_prompt\"}");
        assertNull(pending.frame());
        assertNull(PendingPrompts.requestIdOf("not json"));
    }

    // ── attach replay ──

    @Test
    void aPromptStoredWithNoAuthorizedConnectionIsReplayedOnANonResumeAttach() {
        RecordingGateway gateway = new RecordingGateway();
        AuthorizedConnections connections = connections(gateway);
        WebSocket first = conn();
        connections.attach(first, "1", null, -1);
        connections.removeAndCheckEmpty(first);
        assertEquals(0, connections.count(), "no socket is authorized when the prompt is broadcast");
        connections.broadcastPrompt(prompt(RID));

        WebSocket back = conn();
        connections.attach(back, "2", null, -1);

        List<JsonObject> frames = gateway.to(back);
        assertEquals("result", frames.get(0).get("type").getAsString());
        assertEquals("connected", frames.get(1).get("type").getAsString());
        assertEquals("llm_prompt", frames.get(2).get("type").getAsString());
        assertEquals(RID.toString(), frames.get(2).get("requestId").getAsString());
        assertEquals(1, frames.get(2).get("seq").getAsLong(), "the prompt keeps its stream sequence");
        assertFalse(connectData(gateway, back).get("resumed").getAsBoolean());
    }

    @Test
    void aResumeAttachReplaysThePromptFromTheStreamOnlyOnce() {
        RecordingGateway gateway = new RecordingGateway();
        AuthorizedConnections connections = connections(gateway);
        WebSocket first = conn();
        connections.attach(first, "1", null, -1);
        String streamId = connectData(gateway, first).get("streamId").getAsString();
        connections.broadcastPrompt(prompt(RID));
        long lastSeq = prompts(gateway, first).get(0).get("seq").getAsLong();
        connections.removeAndCheckEmpty(first);
        connections.broadcastPrompt(prompt(RID2));

        WebSocket back = conn();
        connections.attach(back, "2", streamId, lastSeq);

        assertTrue(connectData(gateway, back).get("resumed").getAsBoolean());
        List<JsonObject> replayed = prompts(gateway, back);
        assertEquals(1, replayed.size(), "the pending replay must not double the stream replay");
        assertEquals(RID2.toString(), replayed.get(0).get("requestId").getAsString());
        assertEquals(lastSeq + 1, replayed.get(0).get("seq").getAsLong());
    }

    @Test
    void anAnsweredPromptIsNotReplayedOnAttach() {
        RecordingGateway gateway = new RecordingGateway();
        AuthorizedConnections connections = connections(gateway);
        connections.broadcastPrompt(prompt(RID));
        connections.clearPendingPrompt(RID);

        WebSocket back = conn();
        connections.attach(back, "2", null, -1);
        assertEquals(0, prompts(gateway, back).size());
    }

    @Test
    void aNewSessionDropsThePromptOfThePreviousOne() {
        RecordingGateway gateway = new RecordingGateway();
        AuthorizedConnections connections = connections(gateway);
        connections.broadcastPrompt(prompt(RID));
        connections.beginLogin();

        WebSocket back = conn();
        connections.attach(back, "2", null, -1);
        assertEquals(0, prompts(gateway, back).size());
    }

    // ── the ProxyClient wiring: a real callback is kept and a real answer clears it ──

    private static void replaceSession(ProxyClient client, SessionStub session) {
        try {
            java.lang.reflect.Field f = ProxyClient.class.getDeclaredField("session");
            f.setAccessible(true);
            f.set(client, session);
        } catch (ReflectiveOperationException ex) {
            throw new IllegalStateException(ex);
        }
    }

    /** Only the answer verbs matter here; the callback path never touches the session. */
    static final class SessionStub extends mage.remote.SessionImpl {
        SessionStub() {
            super(null);
        }
    }

    private static void llmPromptCallback(ProxyClient client, UUID requestId, int messageId) {
        LLMPromptPayload payload = new LLMPromptPayload(requestId, SEAT, GAME, "P",
                "{\"model\":\"m\"}", "https://api.example.com/v1", false, 9, "tag");
        ClientCallback cb = new ClientCallback(ClientCallbackMethod.LLM_PROMPT, GAME, payload);
        cb.setMessageId(messageId);
        client.onCallback(cb);
    }

    private static void awaitOutboundFrame(ProxyClient client, long previous) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 5000;
        while (System.currentTimeMillis() < deadline) {
            if (client.diagnostics().get("outboundFrames").getAsLong() > previous) {
                return;
            }
            Thread.sleep(10);
        }
        throw new AssertionError("the callback was never broadcast");
    }

    @Test
    void aRealPromptCallbackWithNoConnectionIsReplayedToTheNextAttach() throws Exception {
        RecordingGateway gateway = new RecordingGateway();
        ProxyClient client = new ProxyClient(gateway.getConfig(), gateway);
        try {
            replaceSession(client, new SessionStub());
            WebSocket first = conn();
            client.attach(first, "1", null, -1);
            client.onClientClose(first);
            assertEquals(0, client.diagnostics().get("authorizedConnections").getAsInt());
            long before = client.diagnostics().get("outboundFrames").getAsLong();
            llmPromptCallback(client, RID, 1);
            awaitOutboundFrame(client, before);

            WebSocket back = conn();
            client.attach(back, "2", null, -1);
            List<JsonObject> replayed = prompts(gateway, back);
            assertEquals(1, replayed.size());
            assertEquals(RID.toString(), replayed.get(0).get("requestId").getAsString());
        } finally {
            client.shutdown();
        }
    }

    @Test
    void aClearedPromptIsNotReplayedToTheNextAttach() throws Exception {
        RecordingGateway gateway = new RecordingGateway();
        ProxyClient client = new ProxyClient(gateway.getConfig(), gateway);
        try {
            replaceSession(client, new SessionStub());
            WebSocket first = conn();
            client.attach(first, "1", null, -1);
            long before = client.diagnostics().get("outboundFrames").getAsLong();
            llmPromptCallback(client, RID, 1);
            awaitOutboundFrame(client, before);
            assertEquals(1, prompts(gateway, first).size(), "the live connection still gets it");

            client.clearPendingPrompt(RID);
            client.onClientClose(first);
            WebSocket back = conn();
            client.attach(back, "2", null, -1);
            assertEquals(0, prompts(gateway, back).size());
        } finally {
            client.shutdown();
        }
    }
}
