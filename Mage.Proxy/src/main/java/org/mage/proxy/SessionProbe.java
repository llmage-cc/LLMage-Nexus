package org.mage.proxy;

import mage.interfaces.MageServer;
import mage.remote.SessionImpl;

import java.lang.reflect.Field;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Asks the XMage server whether it still answers a ping of one session. jboss' connection
 * validator reports a lost link after a 3 s ping timeout, which a server busy with dead sessions'
 * callbacks easily exceeds; logging in again on such a false alarm kicks the healthy session out
 * and leaves one more dead session whose callbacks stall the games.
 */
final class SessionProbe {

    private static final Logger logger = Logger.getLogger(SessionProbe.class.getName());

    private static final ExecutorService PROBES = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "session-probe");
        t.setDaemon(true);
        return t;
    });

    /**
     * What one probe learned. Only {@link #NO_ANSWER} is a lost link; the other two results say
     * nothing about the link and must not be counted as a miss. Conflating them (a boolean that was
     * false both for "the server did not answer in time" and for "a probe of this session is still
     * waiting", until 2026-11-15) let a cancelled-but-stuck JBoss RPC turn two ticks seconds apart
     * into two "consecutive" misses and relink a session that was answering.
     */
    enum Answer {
        /** The server answered the ping of this session within the timeout. */
        ANSWERS,
        /** The server did not answer within the timeout: the one result that really means a lost link. */
        NO_ANSWER,
        /**
         * The probe could not ask, or could not wait for the answer: a probe of this session is
         * still in flight, the reflection into the fork is broken, the pool rejected the task, the
         * wait was interrupted or the call itself failed. Fail-safe: never a lost link.
         */
        UNKNOWN
    }

    /**
     * Resolved once. The probe goes through reflection into the fork, so a field renamed there
     * would otherwise make every probe report a dead link and put every session in a permanent
     * relink loop - a self-inflicted outage with nothing in the log.
     */
    private static final Field SERVER_FIELD = findServerField();

    private SessionProbe() {
    }

    private static Field findServerField() {
        try {
            Field f = SessionImpl.class.getDeclaredField("server");
            f.setAccessible(true);
            return f;
        } catch (ReflectiveOperationException | RuntimeException ex) {
            logger.log(Level.SEVERE, "SessionImpl.server is not reachable by reflection: this proxy "
                    + "build cannot probe the server link and will keep every session until the "
                    + "server's own validator expires it. Rename the field in the fork or update "
                    + "SessionProbe.", ex);
            return null;
        }
    }

    private static final Set<SessionImpl> IN_FLIGHT = Collections.newSetFromMap(new IdentityHashMap<SessionImpl, Boolean>());

    /**
     * {@link Answer#ANSWERS} when the server answered the ping of this session within the timeout,
     * {@link Answer#NO_ANSWER} when it did not answer (the link is really down) or no longer knows
     * the session (another login of the account took it over, or it expired).
     *
     * <p>An unaskable probe - the reflection is broken, the pool rejected the task, the call was
     * interrupted, the ping itself failed - is reported as {@link Answer#UNKNOWN}, never as a lost
     * link: a relink on a false alarm kicks the healthy session out, leaves one more dead session
     * on the server and freezes the game thread, so an unknown result must not act. It is logged
     * loudly instead.
     *
     * <p>The same holds for a session whose previous probe is still waiting on the server: its
     * answer is not known yet, so this call returns {@link Answer#UNKNOWN} at once and the caller
     * skips the tick rather than counting a miss it never measured.
     */
    static Answer probe(SessionImpl session, long timeoutMs) {
        if (SERVER_FIELD == null) {
            return Answer.UNKNOWN;
        }
        synchronized (IN_FLIGHT) {
            if (!IN_FLIGHT.add(session)) {
                logger.info("A ping of this session is still waiting on the server: unknown link state, not a miss");
                return Answer.UNKNOWN;
            }
        }
        Future<Boolean> probe;
        try {
            probe = PROBES.submit(() -> {
                try {
                    return ping(session);
                } finally {
                    synchronized (IN_FLIGHT) {
                        IN_FLIGHT.remove(session);
                    }
                }
            });
        } catch (RuntimeException ex) {
            synchronized (IN_FLIGHT) {
                IN_FLIGHT.remove(session);
            }
            logger.log(Level.WARNING, "Could not run the link probe; the link stays unknown, not lost", ex);
            return Answer.UNKNOWN;
        }
        try {
            return Boolean.TRUE.equals(probe.get(timeoutMs, TimeUnit.MILLISECONDS))
                    ? Answer.ANSWERS
                    : Answer.NO_ANSWER;
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            probe.cancel(true);
            return Answer.UNKNOWN;
        } catch (TimeoutException ex) {
            // the one result that really means a lost link: the server did not answer in time
            probe.cancel(true);
            return Answer.NO_ANSWER;
        } catch (ExecutionException ex) {
            probe.cancel(true);
            logger.log(Level.WARNING, "The link probe failed (" + ex.getCause() + "); the link stays "
                    + "unknown rather than logging in again on an unknown result", ex.getCause());
            return Answer.UNKNOWN;
        }
    }

    /** {@code SessionImpl.ping()} swallows every failure, so the server's ping is called directly. */
    private static boolean ping(SessionImpl session) throws Exception {
        String sessionId = session.getSessionId();
        if (sessionId == null || sessionId.isEmpty()) {
            return false;
        }
        MageServer server = (MageServer) SERVER_FIELD.get(session);
        return server != null && server.ping(sessionId, null);
    }
}
