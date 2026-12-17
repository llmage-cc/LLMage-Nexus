package org.mage.proxy;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.util.UUID;

/**
 * The client-key prompt a session broadcast last and is still waiting to have answered.
 *
 * <p>{@code LLM_PROMPT} is not a game-related callback, so it never reaches {@link ReplayCache}:
 * a connection that attaches without a resume cursor (a headless bridge, or a tab that lost its
 * stream state) would join a session whose engine is blocked on a request it cannot see. Keeping
 * the newest frame here lets {@link AuthorizedConnections#attach} hand it over after the connect
 * result.
 *
 * <p>Keyed by {@code requestId}: a newer prompt replaces the previous one, and only a decision or
 * error for the stored request clears it, so a late answer to a superseded request leaves the
 * current prompt in place.
 */
final class PendingPrompts {

    private String requestId;
    private String frame;

    /**
     * Keeps the newest prompt frame. A frame without a {@code requestId} could never be cleared,
     * so it is not kept.
     */
    synchronized void remember(String json) {
        String id = requestIdOf(json);
        if (id == null) {
            return;
        }
        requestId = id;
        frame = json;
    }

    /** The frame to hand a newly attached connection, or null when no prompt is pending. */
    synchronized String frame() {
        return frame;
    }

    /** Drops the stored prompt when it is the request that was just answered or failed. */
    synchronized void clear(UUID id) {
        if (id != null && id.toString().equals(requestId)) {
            requestId = null;
            frame = null;
        }
    }

    /** A new server session: nothing of the previous one may leak into it. */
    synchronized void clear() {
        requestId = null;
        frame = null;
    }

    /** The {@code requestId} of a prompt frame, or null when it carries none. */
    static String requestIdOf(String json) {
        try {
            JsonObject obj = JsonParser.parseString(json).getAsJsonObject();
            JsonElement id = obj.get("requestId");
            return id == null || id.isJsonNull() ? null : id.getAsString();
        } catch (RuntimeException ex) {
            return null;
        }
    }
}
