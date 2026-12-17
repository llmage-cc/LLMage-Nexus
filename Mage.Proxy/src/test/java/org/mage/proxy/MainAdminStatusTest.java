package org.mage.proxy;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpContext;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpPrincipal;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * {@code GET /admin/status} carries the lobby/active-game snapshot the nightly backup guard
 * depends on. It is admin-only by construction: the route is registered only with a token, the
 * token is accepted only as a bearer header, and the new counts are inside that same payload.
 */
class MainAdminStatusTest {

    private static final String TOKEN = "test-admin-token";

    /** Minimal HttpExchange double with request headers the test can set. */
    static final class FakeExchange extends HttpExchange {
        private final Headers requestHeaders = new Headers();
        private final Headers responseHeaders = new Headers();
        private final ByteArrayOutputStream body = new ByteArrayOutputStream();
        private final String method;
        private int status = -1;

        FakeExchange(String method) {
            this.method = method;
        }

        FakeExchange withAuthorization(String value) {
            if (value != null) {
                requestHeaders.add("Authorization", value);
            }
            return this;
        }

        @Override
        public Headers getRequestHeaders() {
            return requestHeaders;
        }

        @Override
        public Headers getResponseHeaders() {
            return responseHeaders;
        }

        @Override
        public URI getRequestURI() {
            return URI.create("http://127.0.0.1:8788/admin/status");
        }

        @Override
        public String getRequestMethod() {
            return method;
        }

        @Override
        public HttpContext getHttpContext() {
            return null;
        }

        @Override
        public void close() {
        }

        @Override
        public InputStream getRequestBody() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public OutputStream getResponseBody() {
            return body;
        }

        @Override
        public void sendResponseHeaders(int rCode, long responseLength) {
            this.status = rCode;
        }

        @Override
        public InetSocketAddress getRemoteAddress() {
            return new InetSocketAddress("127.0.0.1", 12345);
        }

        @Override
        public int getResponseCode() {
            return status;
        }

        @Override
        public InetSocketAddress getLocalAddress() {
            return new InetSocketAddress("127.0.0.1", 8788);
        }

        @Override
        public String getProtocol() {
            return "HTTP/1.1";
        }

        @Override
        public Object getAttribute(String name) {
            return null;
        }

        @Override
        public void setAttribute(String name, Object value) {
        }

        @Override
        public void setStreams(InputStream i, OutputStream o) {
        }

        @Override
        public HttpPrincipal getPrincipal() {
            return null;
        }

        String bodyString() {
            return new String(body.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static Gateway gateway() {
        return new Gateway(Config.parse(new String[0]), 0);
    }

    /** Without a configured admin token the route is never registered, so the path 404s. */
    @Test
    void theRouteDoesNotExistWithoutAnAdminToken() {
        assertFalse(Main.adminStatusEnabled(Config.parse(new String[0])));
        assertTrue(Main.adminStatusEnabled(Config.parse(new String[]{"--adminToken", TOKEN})));
    }

    @Test
    void aMissingOrWrongBearerTokenIsRejected() throws Exception {
        Gateway gateway = gateway();
        for (String auth : new String[]{null, "", "Bearer wrong", TOKEN, "Basic " + TOKEN}) {
            FakeExchange ex = new FakeExchange("GET").withAuthorization(auth);
            Main.serveAdmin(ex, gateway, TOKEN);
            assertEquals(401, ex.getResponseCode(), "auth=" + auth);
            assertEquals("Bearer", ex.getResponseHeaders().getFirst("WWW-Authenticate"));
            assertEquals("", ex.bodyString(), "a rejected request must not leak any payload");
        }
    }

    @Test
    void aNonGetRequestIsRejected() throws Exception {
        FakeExchange ex = new FakeExchange("POST").withAuthorization("Bearer " + TOKEN);
        Main.serveAdmin(ex, gateway(), TOKEN);
        assertEquals(405, ex.getResponseCode());
    }

    /**
     * The authenticated payload keeps every existing field and adds the lobby aggregate plus the
     * top-level counts the backup guard reads.
     */
    @Test
    void thePayloadAddsLobbyCountsWithoutRemovingSessionDetail() throws Exception {
        FakeExchange ex = new FakeExchange("GET").withAuthorization("Bearer " + TOKEN);
        Main.serveAdmin(ex, gateway(), TOKEN);

        assertEquals(200, ex.getResponseCode());
        assertEquals("no-store", ex.getResponseHeaders().getFirst("Cache-Control"));
        assertTrue(ex.getResponseHeaders().getFirst("Content-Type").startsWith("application/json"));

        JsonObject json = JsonParser.parseString(ex.bodyString()).getAsJsonObject();
        // pre-existing fields, unchanged
        assertTrue(json.has("uptimeSeconds"));
        assertTrue(json.has("openConnections"));
        assertTrue(json.has("totalConnections"));
        assertTrue(json.has("liveSessions"));
        assertTrue(json.get("users").isJsonArray());
        assertTrue(json.get("events").isJsonArray());
        assertTrue(json.get("runtime").isJsonObject());
        assertTrue(json.get("sessions").isJsonArray());
        // additive fields the backup guard reads
        assertTrue(json.get("tables").isJsonPrimitive());
        assertEquals(0, json.get("tables").getAsInt());
        assertTrue(json.get("activeGames").isJsonPrimitive());
        assertEquals(0, json.get("activeGames").getAsInt());

        JsonObject lobby = json.getAsJsonObject("lobby");
        assertFalse(lobby.get("observed").getAsBoolean(),
                "an idle proxy has no session to observe the lobby, and must say so");
        assertFalse(lobby.get("busy").getAsBoolean());
        assertEquals(0, lobby.get("tables").getAsInt());

        System.out.println("admin-status-sample " + json);
    }
}
